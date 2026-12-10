import crypto from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { AuthService } from './auth.js';
import { MetadataStore, type DeviceRow } from './db.js';
import { DEVBRIDGE_TOOLS } from './tools.js';

export interface DevBridgeServerOptions {
  port?: number;
  host?: string;
  publicUrl?: string;
  sqlitePath?: string;
  databaseUrl?: string;
  jwtSecret?: string;
  agentBundlePath?: string;
}

export interface LiveEvent {
  id: string;
  userId: string;
  deviceId: string;
  type:
    | 'tool_started'
    | 'tool_completed'
    | 'tool_failed'
    | 'tool_approval_required'
    | 'device_online'
    | 'device_offline';
  timestamp: string;
  toolName?: string;
  clientLabel?: string;
  args?: Record<string, unknown>;
  durationMs?: number;
  outputPreview?: unknown;
  error?: string;
  approvalId?: string;
  reason?: string;
}

interface PendingApproval {
  id: string;
  userId: string;
  deviceId: string;
  toolName: string;
  clientLabel: string;
  args: Record<string, unknown>;
  reason: string;
  createdAt: string;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

function isDangerousToolCall(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName === 'delete_file') return 'Permanently deletes file or folder';
  if (toolName === 'stop_process') return 'Terminates a running process';
  if (toolName === 'run_command' || toolName === 'start_process') {
    const cmd = String(args.command ?? '');
    if (/\b(rm|rmdir|del|erase|rd|format|diskpart|taskkill|shutdown|restart-computer|stop-process|remove-item)\b/i.test(cmd)) {
      return 'Runs potentially destructive terminal command';
    }
  }
  return null;
}

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class DevBridgeServer {
  public readonly auth: AuthService;
  public readonly store: MetadataStore;

  private readonly host: string;
  private readonly port: number;
  private readonly configuredPublicUrl?: string;
  private readonly agentBundlePath: string;
  private readonly emitter = new EventEmitter();
  private readonly recentEvents = new Map<string, LiveEvent[]>();
  private readonly connectedAgents = new Map<string, { device: DeviceRow; ws: WebSocket }>();
  private readonly pendingRpcs = new Map<string, PendingRpc>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly safetyGuardDisabledUsers = new Set<string>();

  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private boundPort: number | null = null;
  private tunnelProc: ChildProcess | null = null;
  private tunnelState: { running: boolean; publicUrl: string | null; error?: string } = {
    running: false,
    publicUrl: null,
  };

  constructor(options?: DevBridgeServerOptions) {
    this.host = options?.host ?? process.env.HOST ?? '127.0.0.1';
    this.port = options?.port ?? Number(process.env.PORT ?? 4000);
    this.configuredPublicUrl = options?.publicUrl ?? process.env.PUBLIC_URL;
    this.auth = new AuthService(options?.jwtSecret);
    this.store = new MetadataStore({ sqlitePath: options?.sqlitePath, databaseUrl: options?.databaseUrl });
    this.agentBundlePath =
      options?.agentBundlePath ??
      path.resolve(import.meta.dirname, '..', '..', 'agent', 'dist', 'agent-bundle.mjs');
  }

  async start(): Promise<{ host: string; port: number; wsUrl: string }> {
    await this.store.init();

    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    // Prevent 502/fetch-failed race conditions behind Render/Cloudflare load balancers
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 66_000;
    server.requestTimeout = 120_000;

    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (url.pathname !== '/ws/agent') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.handleAgentWs(ws));
    });

    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      server.listen(this.port, this.host, () => resolve());
    });

    this.server = server;
    this.wss = wss;
    const addr = server.address();
    this.boundPort = typeof addr === 'object' && addr ? addr.port : this.port;

    return {
      host: this.host,
      port: this.boundPort,
      wsUrl: `ws://${this.host}:${this.boundPort}/ws/agent`,
    };
  }

  async stop(): Promise<void> {
    this.stopTunnel();
    for (const [, pending] of this.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Server shutting down'));
    }
    this.pendingRpcs.clear();
    if (this.wss) {
      for (const client of this.wss.clients) client.close();
      await new Promise<void>((r) => this.wss!.close(() => r()));
      this.wss = null;
    }
    if (this.server) {
      await new Promise<void>((r) => this.server!.close(() => r()));
      this.server = null;
    }
    await this.store.close();
  }

  private resolvePublicBaseUrl(req?: http.IncomingMessage): string {
    if (this.tunnelState.running && this.tunnelState.publicUrl) {
      return this.tunnelState.publicUrl;
    }
    if (this.configuredPublicUrl && this.configuredPublicUrl.trim().length > 0) {
      return this.configuredPublicUrl.replace(/\/+$/, '');
    }
    if (req?.headers.host) {
      const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      return `${proto}://${req.headers.host}`;
    }
    return `http://127.0.0.1:${this.boundPort ?? this.port}`;
  }

  private toWsUrl(httpBaseUrl: string): string {
    return `${httpBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:')}/ws/agent`;
  }

  private emitEvent(evt: Omit<LiveEvent, 'id' | 'timestamp'>): void {
    const full: LiveEvent = {
      id: `evt_${crypto.randomUUID()}`,
      timestamp: new Date().toISOString(),
      ...evt,
    };
    const list = this.recentEvents.get(evt.userId) ?? [];
    list.unshift(full);
    if (list.length > 100) list.length = 100;
    this.recentEvents.set(evt.userId, list);
    this.emitter.emit(`user:${evt.userId}`, full);
  }

  private handleAgentWs(ws: WebSocket): void {
    let boundDevice: DeviceRow | null = null;

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          token?: string;
          deviceName?: string;
          os?: string;
          accessMode?: 'full_pc' | 'workspace';
          requestId?: string;
          ok?: boolean;
          result?: unknown;
          error?: string;
        };

        if (msg.type === 'agent_hello') {
          const tokenHash = this.auth.hashSecret(String(msg.token ?? ''));
          const device = await this.store.getDeviceByTokenHash(tokenHash);
          if (!device || device.revokedAt) {
            ws.send(JSON.stringify({ type: 'error', error: 'Invalid or revoked device token' }));
            ws.close();
            return;
          }

          boundDevice = {
            ...device,
            deviceName: msg.deviceName ? String(msg.deviceName) : device.deviceName,
            os: msg.os ? String(msg.os) : device.os,
            accessMode: msg.accessMode ?? device.accessMode,
            status: 'online',
            lastActiveAt: new Date().toISOString(),
          };
          await this.store.upsertDevice(boundDevice);
          this.connectedAgents.set(boundDevice.id, { device: boundDevice, ws });
          this.emitEvent({
            userId: boundDevice.userId,
            deviceId: boundDevice.id,
            type: 'device_online',
            outputPreview: { deviceName: boundDevice.deviceName, os: boundDevice.os },
          });

          const owner = await this.store.getUserById(boundDevice.userId);
          ws.send(
            JSON.stringify({
              type: 'agent_ack',
              deviceId: boundDevice.id,
              email: owner?.email ?? 'unknown',
            })
          );
          return;
        }

        if (!boundDevice) {
          ws.close();
          return;
        }

        if (msg.type === 'heartbeat') {
          boundDevice.lastActiveAt = new Date().toISOString();
          return;
        }

        if (msg.type === 'tool_response' && msg.requestId) {
          const pending = this.pendingRpcs.get(msg.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRpcs.delete(msg.requestId);
            if (msg.ok) pending.resolve(msg.result);
            else pending.reject(new Error(msg.error ?? 'Tool execution failed'));
          }
        }
      } catch {
        // ignore invalid frames
      }
    });

    ws.on('close', () => {
      if (boundDevice) {
        this.connectedAgents.delete(boundDevice.id);
        void this.store.upsertDevice({
          ...boundDevice,
          status: 'offline',
          lastActiveAt: new Date().toISOString(),
        });
        this.emitEvent({
          userId: boundDevice.userId,
          deviceId: boundDevice.id,
          type: 'device_offline',
        });
      }
    });
  }

  async dispatchTool(input: {
    userId: string;
    deviceId: string;
    clientLabel: string;
    toolName: string;
    args: Record<string, unknown>;
  }): Promise<unknown> {
    const conn = this.connectedAgents.get(input.deviceId);
    if (!conn || conn.ws.readyState !== 1) {
      throw new Error('Device is offline. Run the PowerShell connect command on your PC.');
    }
    if (conn.device.userId !== input.userId) {
      throw new Error('Forbidden: device belongs to another user');
    }

    const guardEnabled = !this.safetyGuardDisabledUsers.has(input.userId);
    const dangerReason = guardEnabled ? isDangerousToolCall(input.toolName, input.args) : null;
    if (dangerReason) {
      const approvalId = `apr_${crypto.randomUUID()}`;
      this.emitEvent({
        userId: input.userId,
        deviceId: input.deviceId,
        type: 'tool_approval_required',
        toolName: input.toolName,
        clientLabel: input.clientLabel,
        args: input.args,
        approvalId,
        reason: dangerReason,
      });

      const approved = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingApprovals.delete(approvalId);
          resolve(false);
        }, 90_000);
        this.pendingApprovals.set(approvalId, {
          id: approvalId,
          userId: input.userId,
          deviceId: input.deviceId,
          toolName: input.toolName,
          clientLabel: input.clientLabel,
          args: input.args,
          reason: dangerReason,
          createdAt: new Date().toISOString(),
          resolve,
          timer,
        });
      });

      if (!approved) {
        const msg = 'Blocked by DevBridge Safety Guard (rejected or timed out waiting for approval).';
        this.emitEvent({
          userId: input.userId,
          deviceId: input.deviceId,
          type: 'tool_failed',
          toolName: input.toolName,
          clientLabel: input.clientLabel,
          args: input.args,
          error: msg,
        });
        throw new Error(msg);
      }
    }

    const requestId = `req_${crypto.randomUUID()}`;
    const startedAt = Date.now();
    this.emitEvent({
      userId: input.userId,
      deviceId: input.deviceId,
      type: 'tool_started',
      toolName: input.toolName,
      clientLabel: input.clientLabel,
      args: input.args,
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        const err = new Error(`Timed out executing '${input.toolName}'`);
        this.emitEvent({
          userId: input.userId,
          deviceId: input.deviceId,
          type: 'tool_failed',
          toolName: input.toolName,
          clientLabel: input.clientLabel,
          durationMs: Date.now() - startedAt,
          error: err.message,
        });
        reject(err);
      }, 60_000);

      this.pendingRpcs.set(requestId, {
        resolve: (result) => {
          const estTokens = Math.max(
            1,
            Math.ceil((JSON.stringify(input.args ?? {}).length + JSON.stringify(result ?? '').length) / 4)
          );
          void this.store.recordTokenUsage(input.userId, estTokens).catch(() => {});
          this.emitEvent({
            userId: input.userId,
            deviceId: input.deviceId,
            type: 'tool_completed',
            toolName: input.toolName,
            clientLabel: input.clientLabel,
            args: input.args,
            durationMs: Date.now() - startedAt,
            outputPreview: result,
          });
          resolve(result);
        },
        reject: (err) => {
          const estTokens = Math.max(
            1,
            Math.ceil((JSON.stringify(input.args ?? {}).length + err.message.length) / 4)
          );
          void this.store.recordTokenUsage(input.userId, estTokens).catch(() => {});
          this.emitEvent({
            userId: input.userId,
            deviceId: input.deviceId,
            type: 'tool_failed',
            toolName: input.toolName,
            clientLabel: input.clientLabel,
            args: input.args,
            durationMs: Date.now() - startedAt,
            error: err.message,
          });
          reject(err);
        },
        timer,
      });

      conn.ws.send(JSON.stringify({ type: 'tool_request', requestId, toolName: input.toolName, args: input.args }));
    });
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,mcp-session-id,x-api-key');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/health') {
        this.sendJson(res, 200, {
          status: 'ok',
          onlineAgents: this.connectedAgents.size,
          publicUrl: this.resolvePublicBaseUrl(req),
          tunnel: this.tunnelState,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/agent-bundle.mjs') {
        if (!fs.existsSync(this.agentBundlePath)) {
          this.sendJson(res, 404, { error: 'Agent bundle not built yet. Run pnpm build.' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        fs.createReadStream(this.agentBundlePath).pipe(res);
        return;
      }

      if (req.method === 'GET' && pathname === '/connect.ps1') {
        const token = url.searchParams.get('token') ?? '';
        const device = token ? await this.store.getDeviceByTokenHash(this.auth.hashSecret(token)) : null;
        if (!device || device.revokedAt) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Write-Error "Invalid or revoked DevBridge pairing token."');
          return;
        }
        const base = this.resolvePublicBaseUrl(req);
        const wsUrl = this.toWsUrl(base);
        const script = [
          '$ErrorActionPreference = "Stop"',
          'if (-not (Get-Command node -ErrorAction SilentlyContinue)) {',
          '  Write-Error "Node.js >= 20 is required. Install from https://nodejs.org"',
          '  exit 1',
          '}',
          '$dir = Join-Path $env:USERPROFILE ".devbridge"',
          'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
          '$bundle = Join-Path $dir "agent.mjs"',
          `Invoke-WebRequest -UseBasicParsing -Uri "${base}/agent-bundle.mjs" -OutFile $bundle`,
          `node $bundle --server "${wsUrl}" --token "${token}"`,
          '',
        ].join('\n');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(script);
        return;
      }

      if (pathname === '/mcp' || pathname.startsWith('/mcp/c/')) {
        await this.handleMcp(req, res, url);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth/register') {
        const body = await this.readJson(req);
        const email = String(body.email ?? '').trim().toLowerCase();
        const password = String(body.password ?? '');
        if (!email || !email.includes('@') || password.length < 6) {
          this.sendJson(res, 400, { error: 'Valid email and password (min 6 chars) required' });
          return;
        }
        if (await this.store.getUserByEmail(email)) {
          this.sendJson(res, 409, { error: 'Email already registered' });
          return;
        }
        const user = await this.store.createUser({
          id: `usr_${crypto.randomUUID()}`,
          email,
          passwordHash: this.auth.hashPassword(password),
          createdAt: new Date().toISOString(),
        });
        const token = this.auth.signToken(user.id, user.email);
        this.sendJson(res, 201, { user: { id: user.id, email: user.email }, token });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await this.readJson(req);
        const email = String(body.email ?? '').trim().toLowerCase();
        const password = String(body.password ?? '');
        const user = await this.store.getUserByEmail(email);
        if (!user || !this.auth.verifyPassword(password, user.passwordHash)) {
          this.sendJson(res, 401, { error: 'Invalid email or password' });
          return;
        }
        const token = this.auth.signToken(user.id, user.email);
        this.sendJson(res, 200, { user: { id: user.id, email: user.email }, token });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/tunnel/status') {
        this.sendJson(res, 200, this.tunnelState);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tunnel/start') {
        this.requireAuth(req);
        const st = await this.startTunnel();
        this.sendJson(res, 200, st);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/tunnel/stop') {
        this.requireAuth(req);
        this.stopTunnel();
        this.sendJson(res, 200, this.tunnelState);
        return;
      }

      // SSE stream supports ?token=... since browser EventSource cannot set Authorization header
      if (req.method === 'GET' && pathname === '/api/events/stream') {
        const bearer = req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7).trim()
          : url.searchParams.get('token') ?? '';
        const claims = this.auth.verifyToken(bearer);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(
          `data: ${JSON.stringify({ kind: 'snapshot', events: this.recentEvents.get(claims.sub) ?? [] })}\n\n`
        );
        const listener = (evt: LiveEvent) => {
          res.write(`data: ${JSON.stringify({ kind: 'event', event: evt })}\n\n`);
        };
        const ping = setInterval(() => res.write(`: ping\n\n`), 15_000);
        this.emitter.on(`user:${claims.sub}`, listener);
        req.on('close', () => {
          clearInterval(ping);
          this.emitter.off(`user:${claims.sub}`, listener);
        });
        return;
      }

      // Serve static exported Next.js dashboard if present (for unified 1-service deployment)
      if (req.method === 'GET' && !pathname.startsWith('/api/') && this.tryServeDashboard(pathname, res)) {
        return;
      }

      // Authenticated routes
      const claims = this.requireAuth(req);

      if (req.method === 'GET' && pathname === '/api/usage/tokens') {
        const now = new Date();
        const defaultMonth = now.toISOString().slice(0, 7);
        const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') ?? '')
          ? (url.searchParams.get('month') as string)
          : defaultMonth;
        const rows = await this.store.listMonthlyTokenUsage(claims.sub, month);
        const byDay = new Map(rows.map((r) => [r.day, r]));
        const parts = month.split('-').map(Number);
        const y = parts[0] ?? now.getUTCFullYear();
        const m = parts[1] ?? now.getUTCMonth() + 1;
        const daysInMonth = new Date(y, m, 0).getDate();
        const daily = Array.from({ length: daysInMonth }, (_, i) => {
          const dayNum = String(i + 1).padStart(2, '0');
          const day = `${month}-${dayNum}`;
          const rec = byDay.get(day);
          return {
            day,
            label: dayNum,
            tokens: rec?.estimatedTokens ?? 0,
            calls: rec?.toolCalls ?? 0,
          };
        });
        const monthlyTokens = daily.reduce((acc, d) => acc + d.tokens, 0);
        const monthlyCalls = daily.reduce((acc, d) => acc + d.calls, 0);
        const todayKey = now.toISOString().slice(0, 10);
        const todayTokens = byDay.get(todayKey)?.estimatedTokens ?? 0;
        const activeDays = daily.filter((d) => d.tokens > 0).length;
        this.sendJson(res, 200, {
          month,
          monthlyTokens,
          monthlyCalls,
          todayTokens,
          activeDays,
          daily,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/devices/permanent-command') {
        const devices = await this.store.listDevicesByUser(claims.sub);
        let primary = devices.find((d) => !d.revokedAt) ?? null;

        if (!primary) {
          const deviceId = `dev_${crypto.randomUUID()}`;
          const rawToken = this.auth.derivePermanentDeviceToken(claims.sub, deviceId);
          primary = await this.store.upsertDevice({
            id: deviceId,
            userId: claims.sub,
            deviceName: 'Primary-Windows-PC',
            os: 'Windows',
            tokenHash: this.auth.hashSecret(rawToken),
            accessMode: 'full_pc',
            status: 'offline',
            lastActiveAt: null,
            createdAt: new Date().toISOString(),
            revokedAt: null,
          });
        } else {
          // Ensure primary device's tokenHash matches deterministic permanent token so same command always works
          const expectedToken = this.auth.derivePermanentDeviceToken(claims.sub, primary.id);
          const expectedHash = this.auth.hashSecret(expectedToken);
          if (primary.tokenHash !== expectedHash) {
            primary = await this.store.upsertDevice({ ...primary, tokenHash: expectedHash });
          }
        }

        const permToken = this.auth.derivePermanentDeviceToken(claims.sub, primary.id);
        const base = this.resolvePublicBaseUrl(req);
        const wsUrl = this.toWsUrl(base);
        this.sendJson(res, 200, {
          device: { ...primary, tokenHash: undefined, online: this.connectedAgents.has(primary.id) },
          powershellCommand: `irm "${base}/connect.ps1?token=${permToken}" | iex`,
          directNodeCommand: `node agent/dist/cli.js --server "${wsUrl}" --token "${permToken}"`,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/devices') {
        const devices = await this.store.listDevicesByUser(claims.sub);
        this.sendJson(res, 200, {
          devices: devices.map((d) => ({
            ...d,
            tokenHash: undefined,
            online: this.connectedAgents.has(d.id),
          })),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/devices/pair') {
        const body = await this.readJson(req);
        const deviceName = String(body.deviceName ?? 'Windows-PC').trim() || 'Windows-PC';
        const accessMode = body.accessMode === 'workspace' ? 'workspace' : 'full_pc';
        const rawToken = `db_${crypto.randomBytes(24).toString('base64url')}`;
        const device: DeviceRow = {
          id: `dev_${crypto.randomUUID()}`,
          userId: claims.sub,
          deviceName,
          os: 'Windows',
          tokenHash: this.auth.hashSecret(rawToken),
          accessMode,
          status: 'offline',
          lastActiveAt: null,
          createdAt: new Date().toISOString(),
          revokedAt: null,
        };
        await this.store.upsertDevice(device);

        const base = this.resolvePublicBaseUrl(req);
        const wsUrl = this.toWsUrl(base);
        this.sendJson(res, 201, {
          device: { ...device, tokenHash: undefined },
          deviceToken: rawToken,
          powershellCommand: `irm "${base}/connect.ps1?token=${rawToken}" | iex`,
          directNodeCommand: `node agent/dist/cli.js --server "${wsUrl}" --token "${rawToken}"`,
        });
        return;
      }

      if (req.method === 'POST' && /^\/api\/devices\/[^/]+\/access-mode$/.test(pathname)) {
        const deviceId = pathname.split('/')[3]!;
        const device = await this.store.getDeviceById(deviceId);
        if (!device || device.userId !== claims.sub) {
          this.sendJson(res, 404, { error: 'Device not found' });
          return;
        }
        const body = await this.readJson(req);
        const accessMode = body.accessMode === 'workspace' ? 'workspace' : 'full_pc';
        await this.store.upsertDevice({ ...device, accessMode });
        const conn = this.connectedAgents.get(deviceId);
        if (conn && conn.ws.readyState === 1) {
          conn.ws.send(JSON.stringify({ type: 'set_access_mode', accessMode }));
        }
        this.sendJson(res, 200, { deviceId, accessMode });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/safety-guard') {
        const enabled = !this.safetyGuardDisabledUsers.has(claims.sub);
        const pending = [...this.pendingApprovals.values()]
          .filter((a) => a.userId === claims.sub)
          .map(({ id, deviceId, toolName, clientLabel, args, reason, createdAt }) => ({
            id,
            deviceId,
            toolName,
            clientLabel,
            args,
            reason,
            createdAt,
          }));
        this.sendJson(res, 200, { enabled, pending });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/safety-guard') {
        const body = await this.readJson(req);
        const enabled = body.enabled !== false;
        if (enabled) this.safetyGuardDisabledUsers.delete(claims.sub);
        else this.safetyGuardDisabledUsers.add(claims.sub);
        this.sendJson(res, 200, { enabled });
        return;
      }

      if (req.method === 'POST' && /^\/api\/approvals\/[^/]+\/(approve|reject)$/.test(pathname)) {
        const parts = pathname.split('/');
        const approvalId = parts[3]!;
        const decision = parts[4]!;
        const item = this.pendingApprovals.get(approvalId);
        if (!item || item.userId !== claims.sub) {
          this.sendJson(res, 404, { error: 'Approval request not found or already resolved' });
          return;
        }
        clearTimeout(item.timer);
        this.pendingApprovals.delete(approvalId);
        item.resolve(decision === 'approve');
        this.sendJson(res, 200, { approvalId, approved: decision === 'approve' });
        return;
      }

      if (req.method === 'DELETE' && /^\/api\/devices\/[^/]+$/.test(pathname)) {
        const deviceId = pathname.split('/')[3]!;
        const device = await this.store.getDeviceById(deviceId);
        if (!device || device.userId !== claims.sub) {
          this.sendJson(res, 404, { error: 'Device not found' });
          return;
        }
        const conn = this.connectedAgents.get(deviceId);
        if (conn) {
          conn.ws.close();
          this.connectedAgents.delete(deviceId);
        }
        await this.store.upsertDevice({ ...device, status: 'revoked', revokedAt: new Date().toISOString() });
        this.sendJson(res, 200, { revoked: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/keys') {
        const keys = await this.store.listConnectKeysByUser(claims.sub);
        this.sendJson(res, 200, {
          keys: keys.map((k) => ({ ...k, keyHash: undefined })),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/keys') {
        const body = await this.readJson(req);
        const devices = await this.store.listDevicesByUser(claims.sub);
        const deviceId = String(body.deviceId ?? devices[0]?.id ?? '');
        if (!deviceId) {
          this.sendJson(res, 400, { error: 'Connect a device first before creating an MCP key' });
          return;
        }
        const rawKey = `dbk_${crypto.randomBytes(18).toString('base64url')}`;
        const row = await this.store.createConnectKey({
          id: `key_${crypto.randomUUID()}`,
          userId: claims.sub,
          deviceId,
          label: String(body.label ?? 'ChatGPT').trim() || 'ChatGPT',
          keyHash: this.auth.hashSecret(rawKey),
          createdAt: new Date().toISOString(),
          revokedAt: null,
        });
        const base = this.resolvePublicBaseUrl(req);
        this.sendJson(res, 201, {
          id: row.id,
          label: row.label,
          deviceId: row.deviceId,
          key: rawKey,
          mcpUrl: `${base}/mcp/c/${rawKey}`,
          bearerEndpoint: `${base}/mcp`,
        });
        return;
      }

      if (req.method === 'DELETE' && /^\/api\/keys\/[^/]+$/.test(pathname)) {
        const keyId = pathname.split('/')[3]!;
        await this.store.revokeConnectKey(keyId, claims.sub);
        this.sendJson(res, 200, { revoked: true });
        return;
      }

      this.sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal error';
      const status = msg.includes('token') || msg.includes('Authorization') ? 401 : 500;
      this.sendJson(res, status, { error: msg });
    }
  }

  private async handleMcp(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const pathKey = url.pathname.startsWith('/mcp/c/')
      ? url.pathname.slice('/mcp/c/'.length).replace(/\/+$/, '')
      : undefined;
    const queryKey = url.searchParams.get('key') ?? undefined;
    const headerKey = req.headers['x-api-key'] ? String(req.headers['x-api-key']).trim() : undefined;
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : undefined;

    const candidateKey = pathKey || queryKey || headerKey || (bearer?.startsWith('dbk_') ? bearer : undefined);
    let userId: string;
    let deviceId: string;
    let clientLabel = 'MCP Client';

    if (candidateKey) {
      const row = await this.store.getConnectKeyByHash(this.auth.hashSecret(candidateKey));
      if (!row || row.revokedAt) {
        this.sendJson(res, 401, { error: 'Invalid or revoked MCP connect key' });
        return;
      }
      userId = row.userId;
      deviceId = row.deviceId;
      clientLabel = row.label;
    } else if (bearer) {
      const claims = this.auth.verifyToken(bearer);
      userId = claims.sub;
      const devices = await this.store.listDevicesByUser(userId);
      const online = devices.find((d) => this.connectedAgents.has(d.id)) ?? devices[0];
      if (!online) {
        this.sendJson(res, 400, { error: 'No device registered for user' });
        return;
      }
      deviceId = online.id;
    } else {
      this.sendJson(res, 401, { error: 'Missing MCP connect key or Bearer token' });
      return;
    }

    const parsedBody = req.method === 'POST' ? await this.readJson(req) : undefined;
    const mcp = new McpServer({ name: 'devbridge-mcp', version: '1.0.0' });

    for (const def of DEVBRIDGE_TOOLS) {
      mcp.registerTool(
        def.name,
        { description: def.description, inputSchema: def.schema.shape },
        async (args: Record<string, unknown>) => {
          try {
            const result = await this.dispatchTool({ userId, deviceId, clientLabel, toolName: def.name, args });
            return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
          } catch (err) {
            return {
              isError: true,
              content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
            };
          }
        }
      );
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      if (!res.headersSent) {
        this.sendJson(res, 500, { error: err instanceof Error ? err.message : 'MCP transport error' });
      }
    }
  }

  private async startTunnel(): Promise<{ running: boolean; publicUrl: string | null; error?: string }> {
    if (this.tunnelProc && this.tunnelState.running && this.tunnelState.publicUrl) {
      return this.tunnelState;
    }
    this.stopTunnel();
    const port = this.boundPort ?? this.port;
    const candidates = [
      'cloudflared',
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    ];
    let bin = candidates[0]!;
    for (const c of candidates.slice(1)) {
      if (fs.existsSync(c)) {
        bin = c;
        break;
      }
    }
    return new Promise((resolve) => {
      try {
        const proc = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.tunnelProc = proc;
        let done = false;
        const onData = (chunk: Buffer) => {
          const m = chunk.toString('utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
          if (m && !done) {
            done = true;
            this.tunnelState = { running: true, publicUrl: m[0] };
            resolve(this.tunnelState);
          }
        };
        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);
        proc.on('error', (err) => {
          this.tunnelState = { running: false, publicUrl: null, error: err.message };
          if (!done) {
            done = true;
            resolve(this.tunnelState);
          }
        });
        proc.on('exit', () => {
          this.tunnelProc = null;
          this.tunnelState = { running: false, publicUrl: null };
        });
        setTimeout(() => {
          if (!done) {
            done = true;
            this.tunnelState = { running: false, publicUrl: null, error: 'Tunnel startup timed out' };
            resolve(this.tunnelState);
          }
        }, 15_000);
      } catch (err) {
        this.tunnelState = { running: false, publicUrl: null, error: err instanceof Error ? err.message : String(err) };
        resolve(this.tunnelState);
      }
    });
  }

  private stopTunnel(): void {
    if (this.tunnelProc) {
      if (process.platform === 'win32' && this.tunnelProc.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(this.tunnelProc.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } catch {
          this.tunnelProc.kill('SIGKILL');
        }
      } else {
        this.tunnelProc.kill('SIGKILL');
      }
      this.tunnelProc = null;
    }
    this.tunnelState = { running: false, publicUrl: null };
  }

  private tryServeDashboard(pathname: string, res: http.ServerResponse): boolean {
    const outDir = path.resolve(import.meta.dirname, '..', '..', 'dashboard', 'out');
    if (!fs.existsSync(outDir)) return false;

    const cleanPath = decodeURIComponent(pathname).replace(/^\/+/, '');
    const candidate = cleanPath === '' ? path.join(outDir, 'index.html') : path.resolve(outDir, cleanPath);
    if (!candidate.startsWith(outDir)) return false;

    let filePath = candidate;
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    } else if (!fs.existsSync(filePath) && !path.extname(cleanPath)) {
      const htmlAlt = `${candidate}.html`;
      filePath = fs.existsSync(htmlAlt) ? htmlAlt : path.join(outDir, 'index.html');
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;

    const ext = path.extname(filePath).toLowerCase();
    const mime: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.txt': 'text/plain; charset=utf-8',
      '.woff2': 'font/woff2',
    };
    res.writeHead(200, { 'Content-Type': mime[ext] ?? 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
    return true;
  }

  private requireAuth(req: http.IncomingMessage) {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new Error('Missing Authorization Bearer token');
    }
    return this.auth.verifyToken(header.slice(7).trim());
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json');
      res.writeHead(status);
    }
    res.end(JSON.stringify(body));
  }

  private readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }
}

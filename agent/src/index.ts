import os from 'node:os';
import WebSocket from 'ws';
import { AgentPathGuard, LocalToolRunner, type AccessMode } from './tools.js';

export * from './tools.js';

export interface DevBridgeAgentOptions {
  serverWsUrl: string;
  token: string;
  deviceName?: string;
  accessMode?: AccessMode;
  defaultRoot?: string;
  onReady?: (info: { deviceId: string; deviceName: string; email?: string }) => void;
  onToolStart?: (toolName: string, args: Record<string, unknown>) => void;
  onToolDone?: (toolName: string, durationMs: number, result: unknown) => void;
  onToolError?: (toolName: string, durationMs: number, error: string) => void;
}

export class DevBridgeAgent {
  public readonly guard: AgentPathGuard;
  public readonly runner: LocalToolRunner;
  private readonly serverWsUrl: string;
  private readonly token: string;
  private readonly deviceName: string;
  private readonly onReady?: (info: { deviceId: string; deviceName: string; email?: string }) => void;
  private readonly onToolStart?: (toolName: string, args: Record<string, unknown>) => void;
  private readonly onToolDone?: (toolName: string, durationMs: number, result: unknown) => void;
  private readonly onToolError?: (toolName: string, durationMs: number, error: string) => void;

  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private connected = false;

  constructor(options: DevBridgeAgentOptions) {
    this.serverWsUrl = options.serverWsUrl;
    this.token = options.token;
    this.deviceName = options.deviceName ?? os.hostname();
    this.onReady = options.onReady;
    this.onToolStart = options.onToolStart;
    this.onToolDone = options.onToolDone;
    this.onToolError = options.onToolError;
    this.guard = new AgentPathGuard({
      defaultRoot: options.defaultRoot,
      accessMode: options.accessMode ?? 'full_pc',
    });
    this.runner = new LocalToolRunner(this.guard);
  }

  start(): void {
    this.stopping = false;
    this.connect(0);
  }

  stop(): void {
    this.stopping = true;
    this.connected = false;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.runner.stopAllProcesses();
  }

  isConnected(): boolean {
    return this.connected;
  }

  private connect(attempt: number): void {
    if (this.stopping) return;
    const ws = new WebSocket(this.serverWsUrl);
    this.ws = ws;

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'agent_hello',
          token: this.token,
          deviceName: this.deviceName,
          os: `${os.platform()} ${os.release()}`,
          accessMode: this.guard.getAccessMode(),
          defaultRoot: this.guard.getDefaultRoot(),
        })
      );
    });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          requestId?: string;
          deviceId?: string;
          email?: string;
          toolName?: string;
          args?: Record<string, unknown>;
          accessMode?: AccessMode;
          error?: string;
        };

        if (msg.type === 'agent_ack') {
          this.connected = true;
          this.onReady?.({
            deviceId: msg.deviceId ?? 'unknown',
            deviceName: this.deviceName,
            email: msg.email,
          });
          if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'heartbeat' }));
            }
          }, 15_000);
          return;
        }

        if (msg.type === 'set_access_mode' && msg.accessMode) {
          this.guard.setAccessMode(msg.accessMode);
          return;
        }

        if (msg.type === 'tool_request' && msg.requestId && msg.toolName) {
          const startedAt = Date.now();
          const args = msg.args ?? {};
          this.onToolStart?.(msg.toolName, args);
          try {
            const result = await this.runner.execute(msg.toolName, args);
            this.onToolDone?.(msg.toolName, Date.now() - startedAt, result);
            ws.send(JSON.stringify({ type: 'tool_response', requestId: msg.requestId, ok: true, result }));
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.onToolError?.(msg.toolName, Date.now() - startedAt, message);
            ws.send(
              JSON.stringify({
                type: 'tool_response',
                requestId: msg.requestId,
                ok: false,
                error: message,
              })
            );
          }
        }
      } catch {
        // ignore malformed message
      }
    });

    ws.on('close', () => {
      this.connected = false;
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (!this.stopping) {
        const delay = Math.min(30_000, 1000 * Math.pow(2, attempt));
        this.reconnectTimer = setTimeout(() => this.connect(attempt + 1), delay);
      }
    });

    ws.on('error', () => {
      // handled by close
    });
  }
}

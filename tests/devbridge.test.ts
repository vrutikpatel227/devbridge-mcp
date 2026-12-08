import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DevBridgeAgent } from '@devbridge/agent';
import { DevBridgeServer } from '@devbridge/server';

describe('DevBridge MCP End-to-End Tests', () => {
  let tempDir: string;
  let workspaceDir: string;
  let server: DevBridgeServer;
  let agent: DevBridgeAgent | null = null;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbridge-test-'));
    workspaceDir = path.join(tempDir, 'dev-pc');
    fs.mkdirSync(workspaceDir, { recursive: true });
    server = new DevBridgeServer({
      port: 0,
      sqlitePath: path.join(tempDir, 'meta.db'),
    });
  });

  afterEach(async () => {
    if (agent) {
      agent.stop();
      agent = null;
    }
    await server.stop();
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('registers user, pairs PC via /connect.ps1, executes Desktop Commander tools via /mcp/c/:key, and enforces revocation', async () => {
    const info = await server.start();
    const base = `http://${info.host}:${info.port}`;

    // 1. Register Developer User A
    const reg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'dev@example.com', password: 'Password123!' }),
    });
    expect(reg.status).toBe(201);
    const { token } = (await reg.json()) as { token: string };

    // 2. Pair PC -> gets 1-line PowerShell command
    const pair = await fetch(`${base}/api/devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deviceName: 'Dev-Laptop', accessMode: 'full_pc' }),
    });
    expect(pair.status).toBe(201);
    const pairJson = (await pair.json()) as {
      device: { id: string };
      deviceToken: string;
      powershellCommand: string;
    };
    expect(pairJson.powershellCommand).toContain('/connect.ps1?token=');

    // 3. /connect.ps1 serves valid PowerShell script and rejects invalid token
    const psOk = await fetch(`${base}/connect.ps1?token=${encodeURIComponent(pairJson.deviceToken)}`);
    expect(psOk.status).toBe(200);
    expect(await psOk.text()).toContain('agent-bundle.mjs');

    const psBad = await fetch(`${base}/connect.ps1?token=invalid`);
    expect(psBad.status).toBe(401);

    // 4. Connect Agent via WebSocket
    agent = new DevBridgeAgent({
      serverWsUrl: info.wsUrl,
      token: pairJson.deviceToken,
      deviceName: 'Dev-Laptop',
      defaultRoot: workspaceDir,
      accessMode: 'full_pc',
    });
    agent.start();

    for (let i = 0; i < 30; i++) {
      if (agent.isConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(agent.isConnected()).toBe(true);

    // 5. Create MCP Key & invoke tools over /mcp/c/:key
    const keyRes = await fetch(`${base}/api/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ label: 'ChatGPT', deviceId: pairJson.device.id }),
    });
    expect(keyRes.status).toBe(201);
    const keyJson = (await keyRes.json()) as { id: string; mcpUrl: string };

    const callMcp = async (method: string, params: Record<string, unknown>) => {
      const r = await fetch(keyJson.mcpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      });
      return { status: r.status, text: await r.text() };
    };

    const listRes = await callMcp('tools/list', {});
    expect(listRes.status).toBe(200);
    expect(listRes.text).toContain('edit_block');

    const createRes = await callMcp('tools/call', {
      name: 'create_file',
      arguments: { path: path.join(workspaceDir, 'app.ts'), content: 'const port = 3000;\n' },
    });
    expect(createRes.status).toBe(200);

    const editRes = await callMcp('tools/call', {
      name: 'edit_block',
      arguments: {
        path: path.join(workspaceDir, 'app.ts'),
        oldString: 'const port = 3000;',
        newString: 'const port = 8080;',
      },
    });
    expect(editRes.status).toBe(200);
    expect(fs.readFileSync(path.join(workspaceDir, 'app.ts'), 'utf8')).toContain('8080');

    // Protected OS kernel path is still blocked even in full_pc mode
    const sysRes = await callMcp('tools/call', {
      name: 'read_file',
      arguments: { path: 'C:\\Windows\\System32\\cmd.exe' },
    });
    expect(sysRes.text).toContain('Protected OS system path blocked');

    // 5b. Safety Guard: delete_file requires 1-click approval (reject keeps file, approve deletes file)
    const appPath = path.join(workspaceDir, 'app.ts');
    const delPromise1 = callMcp('tools/call', {
      name: 'delete_file',
      arguments: { path: appPath },
    });
    let pendingId = '';
    for (let i = 0; i < 20; i++) {
      const sgRes = await fetch(`${base}/api/safety-guard`, { headers: { Authorization: `Bearer ${token}` } });
      const sgJson = (await sgRes.json()) as { enabled: boolean; pending: Array<{ id: string }> };
      if (sgJson.pending[0]) {
        pendingId = sgJson.pending[0].id;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(pendingId).toBeTruthy();
    await fetch(`${base}/api/approvals/${pendingId}/reject`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const delRes1 = await delPromise1;
    expect(delRes1.text).toContain('Safety Guard');
    expect(fs.existsSync(appPath)).toBe(true);

    const delPromise2 = callMcp('tools/call', {
      name: 'delete_file',
      arguments: { path: appPath },
    });
    let pendingId2 = '';
    for (let i = 0; i < 20; i++) {
      const sgRes = await fetch(`${base}/api/safety-guard`, { headers: { Authorization: `Bearer ${token}` } });
      const sgJson = (await sgRes.json()) as { enabled: boolean; pending: Array<{ id: string }> };
      if (sgJson.pending[0]) {
        pendingId2 = sgJson.pending[0].id;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(pendingId2).toBeTruthy();
    await fetch(`${base}/api/approvals/${pendingId2}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    await delPromise2;
    expect(fs.existsSync(appPath)).toBe(false);

    // 5c. Per-user monthly token usage & permanent command consistency
    const usageRes = await fetch(`${base}/api/usage/tokens`, { headers: { Authorization: `Bearer ${token}` } });
    expect(usageRes.status).toBe(200);
    const usageJson = (await usageRes.json()) as { monthlyTokens: number; monthlyCalls: number };
    expect(usageJson.monthlyTokens).toBeGreaterThan(0);
    expect(usageJson.monthlyCalls).toBeGreaterThanOrEqual(2);

    const perm1 = await fetch(`${base}/api/devices/permanent-command`, { headers: { Authorization: `Bearer ${token}` } });
    const perm2 = await fetch(`${base}/api/devices/permanent-command`, { headers: { Authorization: `Bearer ${token}` } });
    expect(((await perm1.json()) as { powershellCommand: string }).powershellCommand).toBe(
      ((await perm2.json()) as { powershellCommand: string }).powershellCommand
    );

    // 6. Revoke Key -> immediate 401
    await fetch(`${base}/api/keys/${keyJson.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const blocked = await callMcp('tools/list', {});
    expect(blocked.status).toBe(401);
  });
});

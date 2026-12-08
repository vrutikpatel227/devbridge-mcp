import os from 'node:os';
import { DevBridgeAgent } from './index.js';

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv.at(idx + 1) ? process.argv[idx + 1] : undefined;
}

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  white: '\x1b[97m',
  green: '\x1b[92m',
  emerald: '\x1b[32m',
  red: '\x1b[91m',
  cyan: '\x1b[96m',
  blue: '\x1b[94m',
  magenta: '\x1b[95m',
  yellow: '\x1b[93m',
  gray: '\x1b[90m',
};

const BOX_WIDTH = 70;

function stripAnsi(input: string): string {
  return input.replace(/\x1b\[[0-9;]*m/g, '');
}

function fitRow(content: string): string {
  const visible = stripAnsi(content).length;
  const pad = Math.max(0, BOX_WIDTH - 2 - visible);
  return `${C.cyan}│${C.reset} ${content}${' '.repeat(pad)}${C.cyan}│${C.reset}`;
}

function ts(): string {
  return new Date().toLocaleTimeString('en-US', { hour12: false });
}

function formatArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return '(no args)';
  return entries
    .slice(0, 3)
    .map(([k, v]) => {
      const raw = typeof v === 'string' ? v : JSON.stringify(v);
      const clipped = raw.length > 52 ? `${raw.slice(0, 49)}...` : raw;
      return `${C.gray}${k}=${C.white}${clipped}${C.reset}`;
    })
    .join('  ');
}

function summarize(value: unknown): string {
  if (value === undefined || value === null) return 'done';
  if (typeof value === 'string') {
    const clean = value.replace(/\s+/g, ' ').trim();
    return clean.length > 130 ? `${clean.slice(0, 127)}...` : clean;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.message === 'string') return obj.message;
  if (typeof obj.path === 'string') return obj.path;
  const text = JSON.stringify(value);
  return text.length > 130 ? `${text.slice(0, 127)}...` : text;
}

const serverWsUrl = parseArg('--server') ?? process.env.DEVBRIDGE_SERVER ?? 'ws://127.0.0.1:4000/ws/agent';
const token = parseArg('--token') ?? process.env.DEVBRIDGE_TOKEN ?? '';
const deviceName = parseArg('--name') ?? process.env.DEVBRIDGE_DEVICE_NAME ?? os.hostname();
const accessMode = (parseArg('--sandbox') ? 'workspace' : 'full_pc') as 'full_pc' | 'workspace';

if (!token) {
  console.error(`${C.red}✖ Error: --token is required. Copy the PowerShell command from the DevBridge Dashboard.${C.reset}`);
  process.exit(1);
}

console.log(`${C.gray}${ts()}${C.reset}  ${C.cyan}◐${C.reset} Connecting ${C.white}${deviceName}${C.reset} ${C.gray}→ ${serverWsUrl}${C.reset}`);

let bannerShown = false;

const agent = new DevBridgeAgent({
  serverWsUrl,
  token,
  deviceName,
  accessMode,
  onReady: (info) => {
    if (bannerShown) {
      console.log(`${C.gray}${ts()}${C.reset}  ${C.green}● RECONNECTED${C.reset}  ${C.white}${info.deviceName}${C.reset} ${C.gray}(${info.email ?? 'registered'})${C.reset}`);
      return;
    }
    bannerShown = true;
    const modeLabel =
      agent.guard.getAccessMode() === 'full_pc'
        ? `${C.yellow}FULL PC${C.reset} ${C.gray}(Desktop, Drives, Repos)${C.reset}`
        : `${C.blue}WORKSPACE${C.reset} ${C.gray}(Sandboxed)${C.reset}`;
    const top = `${C.cyan}╭${'─'.repeat(BOX_WIDTH - 1)}╮${C.reset}`;
    const sep = `${C.cyan}├${'─'.repeat(BOX_WIDTH - 1)}┤${C.reset}`;
    const bot = `${C.cyan}╰${'─'.repeat(BOX_WIDTH - 1)}╯${C.reset}`;
    const title = `${C.magenta}${C.bold}⚡ DEVBRIDGE MCP${C.reset}  ${C.gray}•${C.reset}  ${C.white}${C.bold}REMOTE DEVELOPER AGENT${C.reset}`;
    const acct = `${C.gray}Account  :${C.reset} ${C.white}${C.bold}${info.email ?? 'registered-user'}${C.reset}`;
    const dev = `${C.gray}Device   :${C.reset} ${C.white}${info.deviceName}${C.reset} ${C.gray}(${info.deviceId.slice(0, 16)}...)${C.reset}`;
    const sys = `${C.gray}Runtime  :${C.reset} ${C.white}${os.platform()} ${os.arch()}${C.reset} ${C.gray}• Node ${process.version}${C.reset}`;
    const acc = `${C.gray}Access   :${C.reset} ${modeLabel}`;
    const srv = `${C.gray}Endpoint :${C.reset} ${C.blue}${serverWsUrl}${C.reset}`;
    const st = `${C.gray}Status   :${C.reset} ${C.green}${C.bold}● ONLINE${C.reset}  ${C.gray}• Listening for ChatGPT / Claude / Cursor${C.reset}`;

    console.log('');
    console.log(top);
    console.log(fitRow(title));
    console.log(sep);
    console.log(fitRow(acct));
    console.log(fitRow(dev));
    console.log(fitRow(sys));
    console.log(fitRow(acc));
    console.log(fitRow(srv));
    console.log(fitRow(st));
    console.log(bot);
    console.log(`${C.gray}  Live AI tool execution stream (press Ctrl+C to stop):${C.reset}\n`);
  },
  onToolStart: (toolName, args) => {
    console.log(`${C.gray}${ts()}${C.reset}  ${C.cyan}${C.bold}▶ ${toolName.padEnd(20)}${C.reset} ${formatArgs(args)}`);
  },
  onToolDone: (toolName, ms, result) => {
    console.log(
      `${C.gray}${ts()}${C.reset}  ${C.green}${C.bold}✓ ${toolName.padEnd(20)}${C.reset} ${C.gray}[${ms}ms]${C.reset} ${C.emerald}→${C.reset} ${C.white}${summarize(result)}${C.reset}`
    );
  },
  onToolError: (toolName, ms, error) => {
    console.log(
      `${C.gray}${ts()}${C.reset}  ${C.red}${C.bold}✗ ${toolName.padEnd(20)}${C.reset} ${C.gray}[${ms}ms]${C.reset} ${C.red}→ ${error}${C.reset}`
    );
  },
});

agent.start();

const shutdown = () => {
  console.log(`\n${C.yellow}${ts()}  ■ Disconnecting DevBridge Agent cleanly...${C.reset}`);
  agent.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

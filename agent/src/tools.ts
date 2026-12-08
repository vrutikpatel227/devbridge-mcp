import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';

export type AccessMode = 'full_pc' | 'workspace';

const PROTECTED_SYSTEM_PATHS = ['c:\\windows\\system32', 'c:\\windows\\syswow64', 'c:\\windows\\winsxs'];

const BLOCKED_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(format|diskpart|bcdedit|bootrec)\b/i, reason: 'Disk/boot modification commands are blocked' },
  { pattern: /\b(reg\s+(delete|add|import)|regedit)\b/i, reason: 'Registry modification commands are blocked' },
  { pattern: /\b(net\s+(user|localgroup)|runas)\b/i, reason: 'Account/privilege escalation commands are blocked' },
  { pattern: /\b(invoke-expression|iex)\b/i, reason: 'Dynamic expression evaluation is blocked' },
  { pattern: /-(?:e|en|enc|encodedcommand)\s+[A-Za-z0-9+/=]{8,}/i, reason: 'Encoded PowerShell commands are blocked' },
  { pattern: /(^|[;&|`])\s*(rm\s+-rf\s+\/|del\s+\/f\s+\/s\s+\/q\s+[a-z]:\\)/i, reason: 'Root wipe command is blocked' },
];

export class AgentPathGuard {
  private readonly defaultRoot: string;
  private accessMode: AccessMode;

  constructor(options?: { defaultRoot?: string; accessMode?: AccessMode }) {
    this.defaultRoot = path.resolve(
      options?.defaultRoot ?? (process.platform === 'win32' ? os.homedir() : process.cwd())
    );
    this.accessMode = options?.accessMode ?? 'full_pc';
  }

  getAccessMode(): AccessMode {
    return this.accessMode;
  }

  setAccessMode(mode: AccessMode): void {
    this.accessMode = mode;
  }

  getDefaultRoot(): string {
    return this.defaultRoot;
  }

  resolvePath(targetPath: string): string {
    if (!targetPath || targetPath.includes('\0')) {
      throw new Error('Invalid path: empty or contains null byte');
    }
    if (/^\\\\[.?]\\/.test(targetPath) || targetPath.startsWith('\\\\')) {
      throw new Error('UNC and Windows device paths are blocked');
    }

    const candidate = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(this.defaultRoot, targetPath);

    const canonical = this.resolveRealPathWithFallback(candidate);
    const norm = process.platform === 'win32' ? canonical.toLowerCase() : canonical;

    if (PROTECTED_SYSTEM_PATHS.some((sys) => norm === sys || norm.startsWith(`${sys}\\`))) {
      throw new Error(`Protected OS system path blocked: ${canonical}`);
    }

    if (this.accessMode === 'workspace') {
      const rootCanon = this.resolveRealPathWithFallback(this.defaultRoot);
      const normRoot = process.platform === 'win32' ? rootCanon.toLowerCase() : rootCanon;
      const rootSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
      if (norm !== normRoot && !norm.startsWith(rootSep)) {
        throw new Error(`Access denied outside workspace: ${canonical}`);
      }
    }

    return canonical;
  }

  private resolveRealPathWithFallback(targetPath: string): string {
    const missing: string[] = [];
    let current = path.resolve(targetPath);
    while (!fsSync.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) break;
      missing.unshift(path.basename(current));
      current = parent;
    }
    const base = fsSync.existsSync(current) ? fsSync.realpathSync(current) : current;
    return path.resolve(base, ...missing);
  }
}

export function validateCommand(command: string): void {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.length > 4096) {
    throw new Error('Invalid command');
  }
  for (const rule of BLOCKED_COMMAND_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      throw new Error(`Blocked command: ${rule.reason}`);
    }
  }
}

export interface TrackedProcess {
  processId: string;
  pid?: number;
  command: string;
  cwd: string;
  status: 'running' | 'completed' | 'failed' | 'timed_out' | 'stopped';
  exitCode: number | null;
  startedAt: string;
  completedAt?: string;
  stdout: string[];
  stderr: string[];
}

export class LocalToolRunner {
  private readonly processes = new Map<string, { info: TrackedProcess; child?: ChildProcess }>();

  constructor(public readonly guard: AgentPathGuard) {}

  stopAllProcesses(): void {
    for (const [id, entry] of this.processes.entries()) {
      if (entry.info.status === 'running') {
        this.stopProcess(id);
      }
    }
  }

  async execute(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    switch (toolName) {
      case 'list_files': {
        const dir = this.guard.resolvePath(String(args.path ?? '.'));
        const entries = await fs.readdir(dir, { withFileTypes: true });
        const includeHidden = Boolean(args.includeHidden);
        return Promise.all(
          entries
            .filter((e) => includeHidden || !e.name.startsWith('.'))
            .map(async (e) => {
              const full = path.join(dir, e.name);
              const stat = await fs.lstat(full);
              return {
                name: e.name,
                path: full,
                type: e.isDirectory() ? 'directory' : e.isSymbolicLink() ? 'symlink' : 'file',
                size: stat.size,
                modifiedAt: stat.mtime.toISOString(),
              };
            })
        );
      }

      case 'create_folder': {
        const dir = this.guard.resolvePath(String(args.path));
        await fs.mkdir(dir, { recursive: args.recursive !== false });
        return { path: dir, created: true };
      }

      case 'create_file': {
        const filePath = this.guard.resolvePath(String(args.path));
        if (!args.overwrite && fsSync.existsSync(filePath)) {
          throw new Error(`File already exists: ${filePath}`);
        }
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        const content = String(args.content ?? '');
        await fs.writeFile(filePath, content, 'utf8');
        return { path: filePath, bytesWritten: Buffer.byteLength(content, 'utf8') };
      }

      case 'read_file': {
        const filePath = this.guard.resolvePath(String(args.path));
        const stat = await fs.stat(filePath);
        if (stat.isDirectory()) throw new Error(`Path is a directory: ${filePath}`);
        const maxBytes = Number(args.maxBytes ?? 1_048_576);
        const encoding = (args.encoding === 'base64' ? 'base64' : 'utf8') as BufferEncoding;
        const handle = await fs.open(filePath, 'r');
        try {
          const toRead = Math.min(stat.size, maxBytes);
          const buf = Buffer.alloc(toRead);
          await handle.read(buf, 0, toRead, 0);
          const raw = buf.toString(encoding);
          const offset = args.offset !== undefined ? Number(args.offset) : undefined;
          const length = args.length !== undefined ? Number(args.length) : undefined;
          if (encoding === 'utf8' && (offset !== undefined || length !== undefined)) {
            const lines = raw.split(/\r?\n/);
            const start =
              offset === undefined ? 0 : offset < 0 ? Math.max(0, lines.length + offset) : Math.max(0, offset);
            const count = length ?? lines.length - start;
            const sliced = lines.slice(start, start + count);
            return {
              path: filePath,
              content: sliced.join('\n'),
              totalLines: lines.length,
              startLine: start + 1,
              endLine: start + sliced.length,
            };
          }
          return { path: filePath, content: raw, size: stat.size, truncated: stat.size > maxBytes };
        } finally {
          await handle.close();
        }
      }

      case 'read_multiple_files': {
        const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
        return Promise.all(
          paths.map(async (p) => {
            try {
              return await this.execute('read_file', { path: p });
            } catch (err) {
              return { path: p, error: err instanceof Error ? err.message : String(err) };
            }
          })
        );
      }

      case 'write_file': {
        const filePath = this.guard.resolvePath(String(args.path));
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        const content = String(args.content ?? '');
        if (args.append) {
          await fs.appendFile(filePath, content, 'utf8');
        } else {
          await fs.writeFile(filePath, content, 'utf8');
        }
        return { path: filePath, bytesWritten: Buffer.byteLength(content, 'utf8') };
      }

      case 'edit_block': {
        const filePath = this.guard.resolvePath(String(args.path));
        const original = await fs.readFile(filePath, 'utf8');
        const usesCrlf = original.includes('\r\n');
        const normOrig = original.replace(/\r\n/g, '\n');
        const normOld = String(args.oldString).replace(/\r\n/g, '\n');
        const normNew = String(args.newString).replace(/\r\n/g, '\n');
        const expected = Number(args.expectedReplacements ?? 1);
        const count = normOrig.split(normOld).length - 1;
        if (count === 0) throw new Error(`Target block not found in ${filePath}`);
        if (count !== expected) {
          throw new Error(`Expected ${expected} replacement(s), found ${count} in ${filePath}`);
        }
        const updated = normOrig.split(normOld).join(normNew);
        const final = usesCrlf ? updated.replace(/\n/g, '\r\n') : updated;
        await fs.writeFile(filePath, final, 'utf8');
        return { path: filePath, replacements: count, bytesWritten: Buffer.byteLength(final, 'utf8') };
      }

      case 'rename_file': {
        const oldPath = this.guard.resolvePath(String(args.path));
        const newName = String(args.newName);
        if (newName.includes('/') || newName.includes('\\') || newName.includes('..')) {
          throw new Error('newName must be a filename only');
        }
        const newPath = this.guard.resolvePath(path.join(path.dirname(oldPath), newName));
        await fs.rename(oldPath, newPath);
        return { oldPath, newPath };
      }

      case 'copy_file': {
        const src = this.guard.resolvePath(String(args.sourcePath));
        const dst = this.guard.resolvePath(String(args.destinationPath));
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await fs.cp(src, dst, { recursive: true, force: Boolean(args.overwrite) });
        return { sourcePath: src, destinationPath: dst };
      }

      case 'move_file': {
        const src = this.guard.resolvePath(String(args.sourcePath));
        const dst = this.guard.resolvePath(String(args.destinationPath));
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await fs.rename(src, dst);
        return { sourcePath: src, destinationPath: dst };
      }

      case 'delete_file': {
        const target = this.guard.resolvePath(String(args.path));
        await fs.rm(target, { recursive: Boolean(args.recursive), force: false });
        return { deletedPath: target };
      }

      case 'search_files': {
        const root = this.guard.resolvePath(String(args.path ?? '.'));
        const needle = String(args.query).toLowerCase();
        const contentMatch = Boolean(args.contentMatch);
        const maxResults = Number(args.maxResults ?? 100);
        const matches: Array<{ path: string; name: string; matchedIn: 'name' | 'content' }> = [];
        const walk = async (dir: string): Promise<void> => {
          if (matches.length >= maxResults) return;
          const entries = await fs.readdir(dir, { withFileTypes: true });
          for (const e of entries) {
            if (matches.length >= maxResults) return;
            if (e.name === 'node_modules' || e.name === '.git') continue;
            const full = path.join(dir, e.name);
            if (e.name.toLowerCase().includes(needle)) {
              matches.push({ path: full, name: e.name, matchedIn: 'name' });
            } else if (contentMatch && e.isFile()) {
              try {
                const st = await fs.stat(full);
                if (st.size <= 512_000) {
                  const txt = await fs.readFile(full, 'utf8');
                  if (txt.toLowerCase().includes(needle)) {
                    matches.push({ path: full, name: e.name, matchedIn: 'content' });
                  }
                }
              } catch {
                // skip unreadable
              }
            }
            if (e.isDirectory()) await walk(full);
          }
        };
        await walk(root);
        return matches;
      }

      case 'get_file_info': {
        const target = this.guard.resolvePath(String(args.path));
        const st = await fs.lstat(target);
        return {
          path: target,
          name: path.basename(target),
          type: st.isDirectory() ? 'directory' : st.isSymbolicLink() ? 'symlink' : 'file',
          size: st.size,
          modifiedAt: st.mtime.toISOString(),
        };
      }

      case 'get_directory_tree': {
        const root = this.guard.resolvePath(String(args.path ?? '.'));
        const maxDepth = Number(args.maxDepth ?? 3);
        const build = async (dir: string, depth: number): Promise<Record<string, unknown>> => {
          const node: Record<string, unknown> = { name: path.basename(dir) || dir, path: dir, type: 'directory' };
          if (depth >= maxDepth) return node;
          const entries = await fs.readdir(dir, { withFileTypes: true });
          const children: Array<Record<string, unknown>> = [];
          for (const e of entries) {
            if (e.name === 'node_modules' || e.name === '.git') continue;
            const full = path.join(dir, e.name);
            children.push(e.isDirectory() ? await build(full, depth + 1) : { name: e.name, path: full, type: 'file' });
          }
          node.children = children;
          return node;
        };
        return build(root, 0);
      }

      case 'run_command':
        return this.runCommand({
          command: String(args.command),
          cwd: args.cwd ? String(args.cwd) : '.',
          timeoutMs: Number(args.timeoutMs ?? 30_000),
          background: Boolean(args.background),
        });

      case 'start_process':
        return this.startProcess({
          command: String(args.command),
          cwd: args.cwd ? String(args.cwd) : '.',
          timeoutMs: Number(args.timeoutMs ?? 5000),
        });

      case 'interact_with_process':
        return this.interactWithProcess({
          processId: String(args.processId),
          input: String(args.input ?? ''),
          timeoutMs: Number(args.timeoutMs ?? 3000),
        });

      case 'read_process_output': {
        const entry = this.processes.get(String(args.processId));
        if (!entry) throw new Error(`Process not found: ${args.processId}`);
        const tail = Number(args.tailLines ?? 200);
        return {
          processId: entry.info.processId,
          status: entry.info.status,
          stdout: entry.info.stdout.slice(-tail),
          stderr: entry.info.stderr.slice(-tail),
        };
      }

      case 'stop_process':
        return this.stopProcess(String(args.processId));

      case 'list_processes':
        return Array.from(this.processes.values()).map((e) => ({ ...e.info }));

      case 'get_system_info':
        return {
          os: { platform: os.platform(), release: os.release(), arch: os.arch(), hostname: os.hostname() },
          cpu: { cores: os.cpus().length, model: os.cpus()[0]?.model ?? 'unknown' },
          memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
          accessMode: this.guard.getAccessMode(),
          defaultRoot: this.guard.getDefaultRoot(),
        };

      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  private async runCommand(input: {
    command: string;
    cwd: string;
    timeoutMs: number;
    background: boolean;
  }): Promise<TrackedProcess> {
    validateCommand(input.command);
    const cwd = this.guard.resolvePath(input.cwd);
    const processId = `proc_${crypto.randomUUID()}`;
    const info: TrackedProcess = {
      processId,
      command: input.command,
      cwd,
      status: 'running',
      exitCode: null,
      startedAt: new Date().toISOString(),
      stdout: [],
      stderr: [],
    };
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'sh';
    const shellArgs =
      process.platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command', input.command] : ['-c', input.command];
    const child = spawn(shell, shellArgs, { cwd, windowsHide: true });
    info.pid = child.pid;
    this.processes.set(processId, { info, child });

    child.stdout?.on('data', (c: Buffer) => info.stdout.push(...c.toString('utf8').split(/\r?\n/).filter(Boolean)));
    child.stderr?.on('data', (c: Buffer) => info.stderr.push(...c.toString('utf8').split(/\r?\n/).filter(Boolean)));

    if (input.background) {
      child.on('exit', (code) => {
        if (info.status === 'running') {
          info.status = code === 0 ? 'completed' : 'failed';
          info.exitCode = code;
          info.completedAt = new Date().toISOString();
        }
      });
      return { ...info };
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stopProcess(processId);
        info.status = 'timed_out';
        reject(new Error(`Command timed out after ${input.timeoutMs}ms`));
      }, input.timeoutMs);
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (info.status === 'running') info.status = code === 0 ? 'completed' : 'failed';
        info.exitCode = code;
        info.completedAt = new Date().toISOString();
        resolve();
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        info.status = 'failed';
        reject(err);
      });
    });

    return { ...info };
  }

  private async startProcess(input: {
    command: string;
    cwd: string;
    timeoutMs: number;
  }): Promise<TrackedProcess & { finished: boolean }> {
    validateCommand(input.command);
    const cwd = this.guard.resolvePath(input.cwd);
    const processId = `proc_${crypto.randomUUID()}`;
    const info: TrackedProcess = {
      processId,
      command: input.command,
      cwd,
      status: 'running',
      exitCode: null,
      startedAt: new Date().toISOString(),
      stdout: [],
      stderr: [],
    };
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'sh';
    const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', input.command] : ['-c', input.command];
    const child = spawn(shell, shellArgs, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    info.pid = child.pid;
    this.processes.set(processId, { info, child });

    child.stdout?.on('data', (c: Buffer) => info.stdout.push(...c.toString('utf8').split(/\r?\n/).filter(Boolean)));
    child.stderr?.on('data', (c: Buffer) => info.stderr.push(...c.toString('utf8').split(/\r?\n/).filter(Boolean)));
    child.on('exit', (code) => {
      if (info.status === 'running') {
        info.status = code === 0 ? 'completed' : 'failed';
        info.exitCode = code;
        info.completedAt = new Date().toISOString();
      }
    });

    await new Promise<void>((resolve) => {
      if (info.status !== 'running') return resolve();
      const timer = setTimeout(resolve, input.timeoutMs);
      child.once('exit', () => {
        clearTimeout(timer);
        setTimeout(resolve, 40);
      });
    });

    return { ...info, finished: info.status !== 'running' };
  }

  private async interactWithProcess(input: { processId: string; input: string; timeoutMs: number }) {
    const entry = this.processes.get(input.processId);
    if (!entry || !entry.child || entry.info.status !== 'running' || !entry.child.stdin?.writable) {
      throw new Error(`Process ${input.processId} is not accepting input`);
    }
    if (input.input.trim()) validateCommand(input.input);
    const prevOut = entry.info.stdout.length;
    const prevErr = entry.info.stderr.length;
    entry.child.stdin.write(input.input.endsWith('\n') ? input.input : `${input.input}\n`);

    await new Promise<void>((resolve) => {
      let settled = false;
      let quietTimer: NodeJS.Timeout;
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(maxTimer);
          clearTimeout(quietTimer);
          entry.child?.stdout?.off('data', bump);
          entry.child?.stderr?.off('data', bump);
          resolve();
        }
      };
      const bump = () => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(done, 200);
      };
      quietTimer = setTimeout(done, Math.min(400, input.timeoutMs));
      const maxTimer = setTimeout(done, input.timeoutMs);
      entry.child!.stdout?.on('data', bump);
      entry.child!.stderr?.on('data', bump);
      entry.child!.once('exit', () => setTimeout(done, 50));
    });

    return {
      processId: input.processId,
      status: entry.info.status,
      newStdout: entry.info.stdout.slice(prevOut),
      newStderr: entry.info.stderr.slice(prevErr),
      exitCode: entry.info.exitCode,
    };
  }

  private stopProcess(processId: string): TrackedProcess {
    const entry = this.processes.get(processId);
    if (!entry) throw new Error(`Process not found: ${processId}`);
    if (entry.child && entry.info.status === 'running') {
      if (process.platform === 'win32' && entry.child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(entry.child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } catch {
          entry.child.kill('SIGKILL');
        }
      } else {
        entry.child.kill('SIGKILL');
      }
      entry.info.status = 'stopped';
      entry.info.completedAt = new Date().toISOString();
    }
    return { ...entry.info };
  }
}

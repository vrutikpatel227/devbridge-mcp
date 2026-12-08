import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';

export interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface DeviceRow {
  id: string;
  userId: string;
  deviceName: string;
  os: string;
  tokenHash: string;
  accessMode: 'full_pc' | 'workspace';
  status: 'online' | 'offline' | 'revoked';
  lastActiveAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface ConnectKeyRow {
  id: string;
  userId: string;
  deviceId: string;
  label: string;
  keyHash: string;
  createdAt: string;
  revokedAt: string | null;
}

const SQLITE_DDL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  os TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  access_mode TEXT NOT NULL DEFAULT 'full_pc',
  status TEXT NOT NULL DEFAULT 'offline',
  last_active_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS connect_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  label TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS token_usage (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`;

const POSTGRES_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  os TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  access_mode TEXT NOT NULL DEFAULT 'full_pc',
  status TEXT NOT NULL DEFAULT 'offline',
  last_active_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS connect_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS token_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  tool_calls INTEGER NOT NULL DEFAULT 0,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
`;

/**
 * Minimal, zero-bloat metadata store (< 2 KB per user).
 * Supports embedded SQLite (node:sqlite) locally and PostgreSQL via DATABASE_URL in production.
 */
export class MetadataStore {
  private sqlite: DatabaseSync | null = null;
  private pg: Pool | null = null;

  constructor(private readonly options?: { sqlitePath?: string; databaseUrl?: string }) {}

  async init(): Promise<void> {
    const dbUrl = this.options?.databaseUrl ?? process.env.DATABASE_URL;
    if (dbUrl && dbUrl.trim().length > 0) {
      const isLocal = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
      this.pg = new Pool({
        connectionString: dbUrl,
        max: 10,
        ssl: isLocal ? undefined : { rejectUnauthorized: false },
      });
      await this.pg.query(POSTGRES_DDL);
      return;
    }

    const filePath = this.options?.sqlitePath ?? process.env.SQLITE_PATH ?? './data/devbridge.db';
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
    }
    this.sqlite = new DatabaseSync(filePath === ':memory:' ? ':memory:' : path.resolve(filePath));
    this.sqlite.exec(SQLITE_DDL);
  }

  async close(): Promise<void> {
    if (this.sqlite) {
      this.sqlite.close();
      this.sqlite = null;
    }
    if (this.pg) {
      await this.pg.end();
      this.pg = null;
    }
  }

  async createUser(user: UserRow): Promise<UserRow> {
    if (this.pg) {
      await this.pg.query('INSERT INTO users (id, email, password_hash, created_at) VALUES ($1,$2,$3,$4)', [
        user.id,
        user.email,
        user.passwordHash,
        user.createdAt,
      ]);
      return user;
    }
    this.sqlite!.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)').run(
      user.id,
      user.email,
      user.passwordHash,
      user.createdAt
    );
    return user;
  }

  async getUserByEmail(email: string): Promise<UserRow | null> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM users WHERE email = $1', [email]);
      return res.rows[0] ? this.mapUser(res.rows[0]) : null;
    }
    const row = this.sqlite!.prepare('SELECT * FROM users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUser(row) : null;
  }

  async getUserById(id: string): Promise<UserRow | null> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM users WHERE id = $1', [id]);
      return res.rows[0] ? this.mapUser(res.rows[0]) : null;
    }
    const row = this.sqlite!.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUser(row) : null;
  }

  async upsertDevice(d: DeviceRow): Promise<DeviceRow> {
    if (this.pg) {
      await this.pg.query(
        `INSERT INTO devices (id, user_id, device_name, os, token_hash, access_mode, status, last_active_at, created_at, revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT(id) DO UPDATE SET device_name=EXCLUDED.device_name, os=EXCLUDED.os, token_hash=EXCLUDED.token_hash, access_mode=EXCLUDED.access_mode, status=EXCLUDED.status, last_active_at=EXCLUDED.last_active_at, revoked_at=EXCLUDED.revoked_at`,
        [d.id, d.userId, d.deviceName, d.os, d.tokenHash, d.accessMode, d.status, d.lastActiveAt, d.createdAt, d.revokedAt]
      );
      return d;
    }
    this.sqlite!.prepare(
      `INSERT INTO devices (id, user_id, device_name, os, token_hash, access_mode, status, last_active_at, created_at, revoked_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET device_name=excluded.device_name, os=excluded.os, token_hash=excluded.token_hash, access_mode=excluded.access_mode, status=excluded.status, last_active_at=excluded.last_active_at, revoked_at=excluded.revoked_at`
    ).run(d.id, d.userId, d.deviceName, d.os, d.tokenHash, d.accessMode, d.status, d.lastActiveAt, d.createdAt, d.revokedAt);
    return d;
  }

  async getDeviceByTokenHash(tokenHash: string): Promise<DeviceRow | null> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM devices WHERE token_hash = $1', [tokenHash]);
      return res.rows[0] ? this.mapDevice(res.rows[0]) : null;
    }
    const row = this.sqlite!.prepare('SELECT * FROM devices WHERE token_hash = ?').get(tokenHash) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapDevice(row) : null;
  }

  async getDeviceById(id: string): Promise<DeviceRow | null> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM devices WHERE id = $1', [id]);
      return res.rows[0] ? this.mapDevice(res.rows[0]) : null;
    }
    const row = this.sqlite!.prepare('SELECT * FROM devices WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapDevice(row) : null;
  }

  async listDevicesByUser(userId: string): Promise<DeviceRow[]> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM devices WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
      return res.rows.map((r) => this.mapDevice(r));
    }
    const rows = this.sqlite!.prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY created_at DESC').all(userId) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapDevice(r));
  }

  async createConnectKey(k: ConnectKeyRow): Promise<ConnectKeyRow> {
    if (this.pg) {
      await this.pg.query(
        'INSERT INTO connect_keys (id, user_id, device_id, label, key_hash, created_at, revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [k.id, k.userId, k.deviceId, k.label, k.keyHash, k.createdAt, k.revokedAt]
      );
      return k;
    }
    this.sqlite!.prepare(
      'INSERT INTO connect_keys (id, user_id, device_id, label, key_hash, created_at, revoked_at) VALUES (?,?,?,?,?,?,?)'
    ).run(k.id, k.userId, k.deviceId, k.label, k.keyHash, k.createdAt, k.revokedAt);
    return k;
  }

  async getConnectKeyByHash(keyHash: string): Promise<ConnectKeyRow | null> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM connect_keys WHERE key_hash = $1', [keyHash]);
      return res.rows[0] ? this.mapKey(res.rows[0]) : null;
    }
    const row = this.sqlite!.prepare('SELECT * FROM connect_keys WHERE key_hash = ?').get(keyHash) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapKey(row) : null;
  }

  async listConnectKeysByUser(userId: string): Promise<ConnectKeyRow[]> {
    if (this.pg) {
      const res = await this.pg.query('SELECT * FROM connect_keys WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
      return res.rows.map((r) => this.mapKey(r));
    }
    const rows = this.sqlite!.prepare('SELECT * FROM connect_keys WHERE user_id = ? ORDER BY created_at DESC').all(
      userId
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapKey(r));
  }

  async revokeConnectKey(id: string, userId: string): Promise<void> {
    const now = new Date().toISOString();
    if (this.pg) {
      await this.pg.query('UPDATE connect_keys SET revoked_at = $1 WHERE id = $2 AND user_id = $3', [now, id, userId]);
      return;
    }
    this.sqlite!.prepare('UPDATE connect_keys SET revoked_at = ? WHERE id = ? AND user_id = ?').run(now, id, userId);
  }

  async recordTokenUsage(userId: string, tokens: number, day = new Date().toISOString().slice(0, 10)): Promise<void> {
    const safeTokens = Math.max(1, Math.round(tokens));
    if (this.pg) {
      await this.pg.query(
        `INSERT INTO token_usage (user_id, day, tool_calls, estimated_tokens)
         VALUES ($1, $2, 1, $3)
         ON CONFLICT (user_id, day) DO UPDATE
         SET tool_calls = token_usage.tool_calls + 1,
             estimated_tokens = token_usage.estimated_tokens + EXCLUDED.estimated_tokens`,
        [userId, day, safeTokens]
      );
      return;
    }
    this.sqlite!.prepare(
      `INSERT INTO token_usage (user_id, day, tool_calls, estimated_tokens)
       VALUES (?, ?, 1, ?)
       ON CONFLICT (user_id, day) DO UPDATE
       SET tool_calls = token_usage.tool_calls + 1,
           estimated_tokens = token_usage.estimated_tokens + excluded.estimated_tokens`
    ).run(userId, day, safeTokens);
  }

  async listMonthlyTokenUsage(
    userId: string,
    monthPrefix: string
  ): Promise<Array<{ day: string; toolCalls: number; estimatedTokens: number }>> {
    const likePattern = `${monthPrefix}%`;
    if (this.pg) {
      const res = await this.pg.query(
        'SELECT day, tool_calls, estimated_tokens FROM token_usage WHERE user_id = $1 AND day LIKE $2 ORDER BY day ASC',
        [userId, likePattern]
      );
      return res.rows.map((r: Record<string, unknown>) => ({
        day: String(r.day),
        toolCalls: Number(r.tool_calls ?? 0),
        estimatedTokens: Number(r.estimated_tokens ?? 0),
      }));
    }
    const rows = this.sqlite!.prepare(
      'SELECT day, tool_calls, estimated_tokens FROM token_usage WHERE user_id = ? AND day LIKE ? ORDER BY day ASC'
    ).all(userId, likePattern) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      day: String(r.day),
      toolCalls: Number(r.tool_calls ?? 0),
      estimatedTokens: Number(r.estimated_tokens ?? 0),
    }));
  }

  private mapUser(r: Record<string, any>): UserRow {
    return {
      id: String(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  private mapDevice(r: Record<string, any>): DeviceRow {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      deviceName: String(r.device_name),
      os: String(r.os ?? ''),
      tokenHash: String(r.token_hash),
      accessMode: (r.access_mode === 'workspace' ? 'workspace' : 'full_pc') as 'full_pc' | 'workspace',
      status: r.status,
      lastActiveAt: r.last_active_at ? new Date(r.last_active_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    };
  }

  private mapKey(r: Record<string, any>): ConnectKeyRow {
    return {
      id: String(r.id),
      userId: String(r.user_id),
      deviceId: String(r.device_id),
      label: String(r.label),
      keyHash: String(r.key_hash),
      createdAt: new Date(r.created_at).toISOString(),
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    };
  }
}

import crypto from 'node:crypto';

export interface TokenClaims {
  sub: string;
  email: string;
  iat: number;
  exp: number;
}

export class AuthService {
  private readonly jwtSecret: Buffer;

  constructor(secret = process.env.JWT_SECRET ?? 'devbridge-local-jwt-secret-change-in-production') {
    this.jwtSecret = crypto.createHash('sha256').update(secret).digest();
  }

  hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  verifyPassword(password: string, storedHash: string): boolean {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return false;
    const expected = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, 64);
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  }

  hashSecret(secret: string): string {
    return crypto.createHash('sha256').update(secret).digest('hex');
  }

  derivePermanentDeviceToken(userId: string, deviceId: string): string {
    const raw = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`devbridge-permanent:${userId}:${deviceId}`)
      .digest('base64url');
    return `db_${raw}`;
  }

  signToken(userId: string, email: string, ttlSeconds = 86_400 * 7): string {
    const now = Math.floor(Date.now() / 1000);
    const payload: TokenClaims = { sub: userId, email, iat: now, exp: now + ttlSeconds };
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', this.jwtSecret).update(`${header}.${body}`).digest('base64url');
    return `${header}.${body}.${sig}`;
  }

  verifyToken(token: string): TokenClaims {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new Error('Malformed token');
    }
    const [header, body, sig] = parts;
    const expected = crypto.createHmac('sha256', this.jwtSecret).update(`${header}.${body}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Invalid token signature');
    }
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenClaims;
    if (claims.exp <= Math.floor(Date.now() / 1000)) {
      throw new Error('Token expired');
    }
    return claims;
  }
}

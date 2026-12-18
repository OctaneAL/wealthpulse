import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'wp_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const LOGIN_RATE_LIMIT_MAX = 10;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export interface SessionPayload {
  sub: 'admin';
  iat: number;
  exp: number;
}

function sha256Buffer(input: string): Buffer {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const hashA = sha256Buffer(a);
  const hashB = sha256Buffer(b);
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Generates an scrypt password hash string formatted as `scrypt:<saltHex>:<keyHex>`.
 */
export function hashPasswordScrypt(password: string, saltHex?: string): string {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const derivedKey = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${derivedKey.toString('hex')}`;
}

export function verifyScryptHash(password: string, storedHash: string): boolean {
  const trimmed = storedHash.trim();
  const parts = trimmed.startsWith('scrypt:') ? trimmed.slice(7).split(':') : trimmed.split(':');
  if (parts.length !== 2) return false;

  const [saltHex, keyHex] = parts;
  if (!saltHex || !keyHex || keyHex.length % 2 !== 0) return false;

  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expectedKey = Buffer.from(keyHex, 'hex');
    if (salt.length === 0 || expectedKey.length === 0) return false;

    const derivedKey = crypto.scryptSync(password, salt, expectedKey.length);
    return (
      derivedKey.length === expectedKey.length &&
      crypto.timingSafeEqual(derivedKey, expectedKey)
    );
  } catch {
    return false;
  }
}

export function verifyAdminPassword(
  candidatePassword: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (typeof candidatePassword !== 'string' || candidatePassword.length === 0) {
    return false;
  }

  const passwordHash = env.ADMIN_PASSWORD_HASH?.trim();
  if (passwordHash) {
    return verifyScryptHash(candidatePassword, passwordHash);
  }

  const plainPassword = env.ADMIN_PASSWORD;
  if (typeof plainPassword === 'string' && plainPassword.length > 0) {
    return constantTimeStringEqual(candidatePassword, plainPassword);
  }

  return false;
}

export function getSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.SESSION_SECRET?.trim();
  if (!secret) {
    if (env.NODE_ENV === 'production') {
      throw new Error('SESSION_SECRET environment variable is required in production.');
    }
    return 'wealthpulse-dev-fallback-session-secret-do-not-use-in-prod';
  }
  return secret;
}

export function signSessionCookie(
  secret: string,
  nowMs: number = Date.now(),
  ttlMs: number = SESSION_TTL_MS
): string {
  const payload: SessionPayload = {
    sub: 'admin',
    iat: nowMs,
    exp: nowMs + ttlMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signatureB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');
  return `${payloadB64}.${signatureB64}`;
}

export function verifySessionCookie(
  token: string | undefined | null,
  secret: string,
  nowMs: number = Date.now()
): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;

  const payloadB64 = token.slice(0, dotIdx);
  const providedSigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !providedSigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64, 'utf8')
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(providedSigB64, 'base64url');
  } catch {
    return null;
  }

  if (
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    return null;
  }

  try {
    const rawJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const parsed = JSON.parse(rawJson) as Partial<SessionPayload>;
    if (
      parsed.sub !== 'admin' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= nowMs
    ) {
      return null;
    }
    return {
      sub: 'admin',
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

const MAX_TRACKED_IPS = 5000;

export class LoginRateLimiter {
  private readonly records = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxAttempts = LOGIN_RATE_LIMIT_MAX,
    private readonly windowMs = LOGIN_RATE_LIMIT_WINDOW_MS
  ) {}

  check(ip: string, nowMs: number = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    this.pruneExpired(nowMs);
    const entry = this.records.get(ip);
    if (!entry || entry.resetAt <= nowMs) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordAttempt(ip: string, nowMs: number = Date.now()): void {
    const entry = this.records.get(ip);
    if (!entry || entry.resetAt <= nowMs) {
      if (!entry && this.records.size >= MAX_TRACKED_IPS) {
        this.pruneExpired(nowMs);
        if (this.records.size >= MAX_TRACKED_IPS) {
          const oldestKey = this.records.keys().next().value;
          if (oldestKey !== undefined) {
            this.records.delete(oldestKey);
          }
        }
      }
      this.records.set(ip, { count: 1, resetAt: nowMs + this.windowMs });
    } else {
      entry.count += 1;
    }
  }

  reset(ip: string): void {
    this.records.delete(ip);
  }

  clearAll(): void {
    this.records.clear();
  }

  private pruneExpired(nowMs: number): void {
    if (this.records.size < 200) return;
    for (const [key, entry] of this.records.entries()) {
      if (entry.resetAt <= nowMs) {
        this.records.delete(key);
      }
    }
    while (this.records.size > MAX_TRACKED_IPS) {
      const oldestKey = this.records.keys().next().value;
      if (oldestKey === undefined) break;
      this.records.delete(oldestKey);
    }
  }
}

export const defaultLoginRateLimiter = new LoginRateLimiter();

function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function buildSessionCookieHeader(
  token: string,
  isProduction: boolean,
  maxAgeSeconds: number
): string {
  const directives = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isProduction) {
    directives.push('Secure');
  }
  return directives.join('; ');
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/health' || req.path === '/auth/login') {
    next();
    return;
  }

  let secret: string;
  try {
    secret = getSessionSecret();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Server auth misconfigured' });
    return;
  }

  const cookies = parseCookies(req.headers.cookie);
  const session = verifySessionCookie(cookies[SESSION_COOKIE_NAME], secret);

  if (!session) {
    res.status(401).json({ error: 'Unauthorized', authenticated: false });
    return;
  }

  next();
}

export function createLoginHandler(limiter: LoginRateLimiter = defaultLoginRateLimiter) {
  return (req: Request, res: Response): void => {
    const ip = getClientIp(req);
    const rateCheck = limiter.check(ip);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      res.status(429).json({
        error: `Too many login attempts. Try again in ${Math.ceil(rateCheck.retryAfterSeconds / 60)} min.`,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      });
      return;
    }

    if (!process.env.ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD_HASH) {
      res.status(500).json({
        error: 'ADMIN_PASSWORD or ADMIN_PASSWORD_HASH is not configured on the server.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const isValid = verifyAdminPassword(password);

    if (!isValid) {
      limiter.recordAttempt(ip);
      res.status(401).json({ error: 'Invalid password' });
      return;
    }

    limiter.reset(ip);

    let secret: string;
    try {
      secret = getSessionSecret();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'SESSION_SECRET missing' });
      return;
    }

    const token = signSessionCookie(secret);
    const isProduction = process.env.NODE_ENV === 'production';
    const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, isProduction, maxAgeSeconds));
    res.json({ ok: true, authenticated: true });
  };
}

export function logoutHandler(_req: Request, res: Response): void {
  const isProduction = process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie', buildSessionCookieHeader('', isProduction, 0));
  res.json({ ok: true, authenticated: false });
}

export function meHandler(_req: Request, res: Response): void {
  res.json({ authenticated: true });
}

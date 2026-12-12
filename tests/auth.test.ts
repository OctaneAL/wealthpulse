import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  hashPasswordScrypt,
  LoginRateLimiter,
  SESSION_TTL_MS,
  signSessionCookie,
  verifyAdminPassword,
  verifySessionCookie,
} from '../server/src/auth';
import { createApp } from '../server/src/app';
import type { AppDb } from '../server/src/db/client';

describe('Password Auth & HMAC-SHA256 Session Cookie Signing', () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('signs and verifies valid HMAC-SHA256 session cookies and rejects tampering or expiry', () => {
    const secret = 'test-super-secret-64-bytes-hmac-key';
    const now = 1_750_000_000_000;
    const token = signSessionCookie(secret, now);

    const verified = verifySessionCookie(token, secret, now + 1000);
    expect(verified).toEqual({
      sub: 'admin',
      iat: now,
      exp: now + SESSION_TTL_MS,
    });

    // Wrong secret
    expect(verifySessionCookie(token, 'wrong-secret', now + 1000)).toBeNull();

    // Tampered signature
    const tampered = `${token.slice(0, -2)}ab`;
    expect(verifySessionCookie(tampered, secret, now + 1000)).toBeNull();

    // Expired after 30 days
    expect(verifySessionCookie(token, secret, now + SESSION_TTL_MS + 1)).toBeNull();
  });

  it('verifies plain ADMIN_PASSWORD constant-time and scrypt ADMIN_PASSWORD_HASH', () => {
    const plainEnv = { ADMIN_PASSWORD: 'correct-horse-battery-staple' } as NodeJS.ProcessEnv;
    expect(verifyAdminPassword('correct-horse-battery-staple', plainEnv)).toBe(true);
    expect(verifyAdminPassword('wrong-password', plainEnv)).toBe(false);
    expect(verifyAdminPassword('', plainEnv)).toBe(false);

    const scryptHash = hashPasswordScrypt('vault-secret-2026');
    const hashEnv = { ADMIN_PASSWORD_HASH: scryptHash } as NodeJS.ProcessEnv;
    expect(verifyAdminPassword('vault-secret-2026', hashEnv)).toBe(true);
    expect(verifyAdminPassword('vault-secret-wrong', hashEnv)).toBe(false);
  });

  it('enforces 10 attempts per 15 min rate limit per IP and protects /api/* routes', async () => {
    process.env.ADMIN_PASSWORD = 'my-admin-password';
    process.env.SESSION_SECRET = 'integration-test-session-secret';

    const limiter = new LoginRateLimiter(10, 15 * 60 * 1000);
    const dummyDb = {} as AppDb;
    const app = createApp({ db: dummyDb, loginLimiter: limiter });

    // /api/health is public
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ok');

    // /api/auth/me requires auth -> 401 without cookie
    const unauthMe = await request(app).get('/api/auth/me');
    expect(unauthMe.status).toBe(401);

    // 10 failed login attempts -> 401, 11th -> 429
    for (let i = 0; i < 10; i++) {
      const failRes = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.42')
        .send({ password: 'bad-password' });
      expect(failRes.status).toBe(401);
    }

    const throttledRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.42')
      .send({ password: 'my-admin-password' });
    expect(throttledRes.status).toBe(429);

    // Different IP succeeds and receives HttpOnly wp_session cookie
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.7')
      .send({ password: 'my-admin-password' });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain('wp_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');

    // Authenticated request to /api/auth/me succeeds
    const authMe = await request(app).get('/api/auth/me').set('Cookie', setCookie);
    expect(authMe.status).toBe(200);
    expect(authMe.body.authenticated).toBe(true);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, get, post, TEST_ORIGIN, type TestContext } from './testing/app';

describe('server core', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({
      beforeReady: (app) => {
        app.get('/api/v1/test/boom', () => {
          throw new Error('connection string postgres://admin:supersecret@db');
        });
      },
    });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('GET /healthz reports ok when the database answers', async () => {
    const res = await get(ctx.app, '/healthz');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('sets security headers (helmet)', async () => {
    const res = await get(ctx.app, '/healthz');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  describe('error handling returns ApiErrorBody', () => {
    it('unknown routes -> 404 NOT_FOUND', async () => {
      const res = await get(ctx.app, '/api/v1/nope');
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
    });

    it('invalid bodies -> 400 VALIDATION_ERROR with field paths', async () => {
      const res = await post(ctx.app, '/api/v1/auth/register', { name: 'A', email: 'not-an-email', password: 'short' });
      expect(res.statusCode).toBe(400);
      const body = res.json<{ error: { code: string; details: { path: string; message: string }[] } }>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.details.map((d) => d.path).sort()).toEqual(['email', 'name', 'password']);
    });

    it('malformed JSON -> 400 with the standard shape', async () => {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: '{"email": ',
        headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('BAD_REQUEST');
    });

    it('unexpected errors -> generic 500 that leaks nothing, with a request id for support', async () => {
      const res = await get(ctx.app, '/api/v1/test/boom');
      expect(res.statusCode).toBe(500);
      const body = res.json<{ error: { code: string; message: string; details: { requestId: string } } }>();
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(res.body).not.toContain('supersecret');
      expect(res.body).not.toContain('postgres://');
      expect(body.error.details.requestId).toBeTruthy();
    });
  });

  describe('Origin check on mutating routes (CSRF defence)', () => {
    it('rejects POST with no Origin or a foreign Origin', async () => {
      const none = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@b.com', password: 'x' } });
      expect(none.statusCode).toBe(403);
      expect(none.json<{ error: { code: string } }>().error.code).toBe('FORBIDDEN_ORIGIN');
      const evil = await post(ctx.app, '/api/v1/auth/login', { email: 'a@b.com', password: 'x' }, undefined, { origin: 'https://evil.example' });
      expect(evil.statusCode).toBe(403);
    });

    it('allows our own origin', async () => {
      const res = await post(ctx.app, '/api/v1/auth/login', { email: 'nobody@example.com', password: 'whatever1' });
      expect(res.statusCode).toBe(401);
    });

    it('exempts the Paystack webhook path (HMAC-authenticated, no browser Origin) but nothing else under /webhooks', async () => {
      const webhook = await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/paystack', payload: {} });
      expect(webhook.statusCode).toBe(401); // got past the Origin check and was rejected for its missing HMAC signature
      expect(webhook.json<{ error: { code: string } }>().error.code).toBe('INVALID_SIGNATURE');
      const other = await ctx.app.inject({ method: 'POST', url: '/api/v1/webhooks/other', payload: {} });
      expect(other.statusCode).toBe(403);
    });

    it('never blocks safe methods', async () => {
      expect((await get(ctx.app, '/healthz')).statusCode).toBe(200);
    });
  });

  describe('CORS', () => {
    it('answers preflight for our origin with credentials, and withholds it from others', async () => {
      const allowed = await ctx.app.inject({
        method: 'OPTIONS',
        url: '/api/v1/auth/login',
        headers: { origin: TEST_ORIGIN, 'access-control-request-method': 'POST' },
      });
      expect(allowed.headers['access-control-allow-origin']).toBe(TEST_ORIGIN);
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');
      const denied = await ctx.app.inject({
        method: 'OPTIONS',
        url: '/api/v1/auth/login',
        headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
      });
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  it('serves the OpenAPI document outside production, with the auth routes in it', async () => {
    const res = await get(ctx.app, '/api/docs/json');
    expect(res.statusCode).toBe(200);
    const doc = res.json<{ openapi: string; paths: Record<string, unknown> }>();
    expect(doc.openapi).toMatch(/^3\./);
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/totp/enable']));
  });
});

describe('server: production behaviour', () => {
  it('does not expose /api/docs when isProduction is true', async () => {
    const ctx = await createTestContext({
      config: { isProduction: true, env: 'production', session: { cookieName: 'sid_360events', ttlMs: 60_000, secureCookie: true } },
    });
    try {
      expect((await get(ctx.app, '/api/docs/json')).statusCode).toBe(404);
      const res = await post(ctx.app, '/api/v1/auth/register', { name: 'Prod User', email: 'prod@example.com', password: 'password123' });
      const cookie = res.cookies.find((c) => c.name === 'sid_360events');
      expect(cookie?.secure).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});

describe('server: rate limiting', () => {
  it('limits auth routes per IP and answers with the standard error body', async () => {
    const ctx = await createTestContext({ config: { rateLimit: { globalMax: 1000, authMax: 3, windowMs: 60_000 } } });
    try {
      const statuses: number[] = [];
      let last = '';
      for (let i = 0; i < 5; i += 1) {
        const res = await post(ctx.app, '/api/v1/auth/login', { email: `x${i}@example.com`, password: 'password123' });
        statuses.push(res.statusCode);
        last = res.body;
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
      expect(JSON.parse(last)).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down and try again shortly.' } });
    } finally {
      await ctx.close();
    }
  });
});

describe('server: log redaction', () => {
  it('never writes passwords, TOTP codes, NINs or cookies to the log stream', async () => {
    const lines: string[] = [];
    const ctx = await createTestContext({ config: { logLevel: 'info' }, deps: { logStream: { write: (chunk) => void lines.push(chunk) } } });
    try {
      ctx.app.log.info(
        {
          password: 'hunter2-top-secret',
          user: { newPassword: 'hunter3-top-secret', nin: '12345678901' },
          body: { totpCode: '987654', code: '246810' },
          req: { headers: { cookie: 'sid_360events=SESSIONTOKEN123', authorization: 'Bearer abcdef' } },
        },
        'sensitive payload',
      );
      const output = lines.join('');
      expect(output).toContain('sensitive payload');
      for (const secret of ['hunter2-top-secret', 'hunter3-top-secret', '12345678901', '987654', '246810', 'SESSIONTOKEN123', 'Bearer abcdef']) {
        expect(output).not.toContain(secret);
      }
      expect(output).toContain('[REDACTED]');
    } finally {
      await ctx.close();
    }
  });
});

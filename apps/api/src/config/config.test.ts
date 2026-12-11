import { describe, expect, it } from 'vitest';
import { loadConfig } from './index';

const strong = (label: string): string => `${label}-0123456789abcdef0123456789abcdef`;

const productionEnv = {
  NODE_ENV: 'production',
  APP_URL: 'https://360events.ng',
  CORS_ORIGIN: 'https://360events.ng, https://www.360events.ng/',
  SESSION_SECRET: strong('session'),
  ENCRYPTION_KEY: strong('encryption'),
  QR_SIGNING_SECRET: strong('qrsigning'),
  PAYSTACK_SECRET_KEY: 'sk_live_realvalue',
  R2_ACCOUNT_ID: 'acct',
  R2_ACCESS_KEY_ID: 'akid',
  R2_SECRET_ACCESS_KEY: 'secretkey',
  R2_KYC_BUCKET: 'kyc',
  R2_MEDIA_BUCKET: 'media',
  R2_MEDIA_PUBLIC_URL: 'https://media.360events.ng/',
  RESEND_API_KEY: 're_realvalue',
  EMAIL_FROM: '360Events <noreply@360events.ng>',
} satisfies NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('runs in development with no secrets: dev keys, providers unconfigured, secure cookie off', () => {
    const config = loadConfig({ NODE_ENV: 'development' });
    expect(config.paystack).toBeNull();
    expect(config.r2).toBeNull();
    expect(config.email).toBeNull();
    expect(config.session.secureCookie).toBe(false);
    expect(config.keys.hmac).toHaveLength(32);
    expect(config.allowedOrigins).toEqual(['http://localhost:3000']);
  });

  it('treats .env.example placeholders as not configured outside production', () => {
    const config = loadConfig({ NODE_ENV: 'development', PAYSTACK_SECRET_KEY: 'sk_test_replace_me', RESEND_API_KEY: 're_replace_me' });
    expect(config.paystack).toBeNull();
    expect(config.email).toBeNull();
  });

  it('builds a complete production config: secure cookie, normalised origins, webhook secret defaults to the secret key', () => {
    const config = loadConfig(productionEnv);
    expect(config.isProduction).toBe(true);
    expect(config.session.secureCookie).toBe(true);
    expect(config.allowedOrigins).toEqual(['https://360events.ng', 'https://www.360events.ng']);
    expect(config.paystack?.webhookSecret).toBe('sk_live_realvalue');
    expect(config.r2?.mediaPublicUrl).toBe('https://media.360events.ng');
    expect(config.email?.from).toContain('noreply@360events.ng');
  });

  it('refuses to boot in production with missing, placeholder, short or duplicate secrets', () => {
    expect(() => loadConfig({ ...productionEnv, SESSION_SECRET: undefined })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...productionEnv, SESSION_SECRET: 'replace-with-at-least-32-byte-random-hex-secret' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...productionEnv, ENCRYPTION_KEY: 'too-short' })).toThrow(/ENCRYPTION_KEY/);
    expect(() => loadConfig({ ...productionEnv, ENCRYPTION_KEY: productionEnv.SESSION_SECRET })).toThrow(/different/);
    expect(() => loadConfig({ ...productionEnv, QR_SIGNING_SECRET: undefined })).toThrow(/QR_SIGNING_SECRET/);
    expect(() => loadConfig({ ...productionEnv, PAYSTACK_SECRET_KEY: 'sk_test_replace_me' })).toThrow(/PAYSTACK_SECRET_KEY/);
    expect(() => loadConfig({ ...productionEnv, RESEND_API_KEY: undefined })).toThrow(/RESEND_API_KEY/);
  });
});

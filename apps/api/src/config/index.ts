import { z } from 'zod';
import { deriveKey } from '../lib/crypto';

const PLACEHOLDER = /replace[-_]?(with|me)|changeme/i;

const DEV_SESSION_SECRET = 'dev-only-insecure-session-secret-do-not-use-in-production';
const DEV_QR_SECRET = 'dev-only-insecure-qr-signing-secret-do-not-use-in-production';
const DEV_ENCRYPTION_KEY = 'dev-only-insecure-encryption-key-do-not-use-in-production';

const emptyToUndefined = (value: unknown): unknown => (value === '' ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_URL: z.url().default('http://localhost:3000'),
  CORS_ORIGIN: optionalString,
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  SESSION_SECRET: optionalString,
  ENCRYPTION_KEY: optionalString,
  QR_SIGNING_SECRET: optionalString,
  PAYSTACK_SECRET_KEY: optionalString,
  PAYSTACK_WEBHOOK_SECRET: optionalString,
  PAYSTACK_BASE_URL: z.url().default('https://api.paystack.co'),
  R2_ACCOUNT_ID: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_KYC_BUCKET: optionalString,
  R2_MEDIA_BUCKET: optionalString,
  R2_MEDIA_PUBLIC_URL: optionalString,
  RESEND_API_KEY: optionalString,
  EMAIL_FROM: optionalString,
});

export interface PaystackConfig {
  secretKey: string;
  webhookSecret: string;
  baseUrl: string;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  kycBucket: string;
  mediaBucket: string;
  mediaPublicUrl: string;
}

export interface EmailConfig {
  resendApiKey: string;
  from: string;
}

export interface RateLimitConfig {
  /** Requests per window for every route that has no stricter limit. */
  globalMax: number;
  /** Requests per window, per IP, for login / register / OTP / reset routes. */
  authMax: number;
  windowMs: number;
}

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  appUrl: string;
  /** Exact origins allowed by CORS and by the mutating-request Origin check. */
  allowedOrigins: string[];
  trustProxy: boolean;
  logLevel: string;
  keys: {
    /** HMAC key for session-token and OTP hashes. */
    hmac: Buffer;
    /** AES-256-GCM key for TOTP secrets and NINs at rest. */
    encryption: Buffer;
    /** HMAC key that signs ticket QR credentials. Rotating it invalidates every issued ticket. */
    qr: Buffer;
  };
  session: { cookieName: string; ttlMs: number; secureCookie: boolean };
  rateLimit: RateLimitConfig;
  /** null = not configured (allowed outside production; the provider then refuses calls with 503). */
  paystack: PaystackConfig | null;
  r2: R2Config | null;
  email: EmailConfig | null;
}

function usable(value: string | undefined): value is string {
  return value !== undefined && !PLACEHOLDER.test(value);
}

/**
 * Validates the environment once at startup. Outside production, missing secrets fall back to
 * clearly-marked dev values and missing providers are simply "not configured". In production
 * every secret and provider is mandatory, long enough, and not a .env.example placeholder.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = rawEnvSchema.parse(env);
  const isProduction = raw.NODE_ENV === 'production';
  const problems: string[] = [];

  const requireInProduction = (name: string, value: string | undefined, minLength = 1): string | undefined => {
    if (!isProduction) return usable(value) ? value : undefined;
    if (!usable(value) || value.length < minLength) {
      problems.push(`${name} must be set to a real value (min ${minLength} chars) in production`);
      return undefined;
    }
    return value;
  };

  const sessionSecret = requireInProduction('SESSION_SECRET', raw.SESSION_SECRET, 32) ?? DEV_SESSION_SECRET;
  const encryptionKey = requireInProduction('ENCRYPTION_KEY', raw.ENCRYPTION_KEY, 32) ?? DEV_ENCRYPTION_KEY;
  const qrSecret = requireInProduction('QR_SIGNING_SECRET', raw.QR_SIGNING_SECRET, 32) ?? DEV_QR_SECRET;
  if (isProduction && new Set([sessionSecret, encryptionKey, qrSecret]).size < 3) {
    problems.push('SESSION_SECRET, ENCRYPTION_KEY and QR_SIGNING_SECRET must all be different values');
  }

  const paystackSecret = requireInProduction('PAYSTACK_SECRET_KEY', raw.PAYSTACK_SECRET_KEY);
  const paystackWebhook = usable(raw.PAYSTACK_WEBHOOK_SECRET) ? raw.PAYSTACK_WEBHOOK_SECRET : paystackSecret;

  const r2Values = {
    accountId: requireInProduction('R2_ACCOUNT_ID', raw.R2_ACCOUNT_ID),
    accessKeyId: requireInProduction('R2_ACCESS_KEY_ID', raw.R2_ACCESS_KEY_ID),
    secretAccessKey: requireInProduction('R2_SECRET_ACCESS_KEY', raw.R2_SECRET_ACCESS_KEY),
    kycBucket: requireInProduction('R2_KYC_BUCKET', raw.R2_KYC_BUCKET),
    mediaBucket: requireInProduction('R2_MEDIA_BUCKET', raw.R2_MEDIA_BUCKET),
    mediaPublicUrl: requireInProduction('R2_MEDIA_PUBLIC_URL', raw.R2_MEDIA_PUBLIC_URL),
  };
  const resendApiKey = requireInProduction('RESEND_API_KEY', raw.RESEND_API_KEY);
  const emailFrom = requireInProduction('EMAIL_FROM', raw.EMAIL_FROM);

  if (problems.length > 0) {
    throw new Error(`Invalid production configuration:\n- ${problems.join('\n- ')}`);
  }

  const allowedOrigins = (raw.CORS_ORIGIN ?? raw.APP_URL)
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter((origin) => origin !== '');

  const r2 =
    r2Values.accountId !== undefined &&
    r2Values.accessKeyId !== undefined &&
    r2Values.secretAccessKey !== undefined &&
    r2Values.kycBucket !== undefined &&
    r2Values.mediaBucket !== undefined &&
    r2Values.mediaPublicUrl !== undefined
      ? {
          accountId: r2Values.accountId,
          accessKeyId: r2Values.accessKeyId,
          secretAccessKey: r2Values.secretAccessKey,
          kycBucket: r2Values.kycBucket,
          mediaBucket: r2Values.mediaBucket,
          mediaPublicUrl: r2Values.mediaPublicUrl.replace(/\/$/, ''),
        }
      : null;

  return {
    env: raw.NODE_ENV,
    isProduction,
    port: raw.PORT,
    appUrl: raw.APP_URL.replace(/\/$/, ''),
    allowedOrigins,
    trustProxy: raw.TRUST_PROXY === 'true',
    logLevel: raw.LOG_LEVEL ?? (raw.NODE_ENV === 'test' ? 'silent' : 'info'),
    keys: {
      hmac: deriveKey(sessionSecret, 'hmac-v1'),
      encryption: deriveKey(encryptionKey, 'aes-gcm-v1'),
      qr: deriveKey(qrSecret, 'qr-v1'),
    },
    session: {
      cookieName: 'sid_360events',
      ttlMs: 7 * 24 * 60 * 60 * 1000,
      secureCookie: isProduction,
    },
    rateLimit: { globalMax: 300, authMax: 10, windowMs: 60_000 },
    paystack:
      paystackSecret !== undefined && paystackWebhook !== undefined
        ? { secretKey: paystackSecret, webhookSecret: paystackWebhook, baseUrl: raw.PAYSTACK_BASE_URL.replace(/\/$/, '') }
        : null,
    r2,
    email: resendApiKey !== undefined && emailFrom !== undefined ? { resendApiKey, from: emailFrom } : null,
  };
}

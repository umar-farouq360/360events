const SENSITIVE_FIELDS = [
  'password',
  'newPassword',
  'passwordHash',
  'password_hash',
  'nin',
  'ninEnc',
  'totpCode',
  'totpSecret',
  'totpSecretEnc',
  'secret',
  'code',
  'otp',
  'token',
  'pin',
  'accountNumber',
  'cookie',
  'authorization',
] as const;

/** Pino redaction paths: each sensitive field at the top level and one/two levels deep. */
export const REDACT_PATHS: string[] = [
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
  ...SENSITIVE_FIELDS.flatMap((field) => [field, `*.${field}`, `*.*.${field}`]),
];

export interface LoggerConfig {
  level: string;
  redact: { paths: string[]; censor: string };
}

export function buildLoggerConfig(level: string): LoggerConfig {
  return { level, redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } };
}

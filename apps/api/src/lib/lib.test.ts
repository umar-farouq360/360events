import { describe, expect, it } from 'vitest';
import { decryptSecret, deriveKey, encryptSecret, hmacSha256Hex, randomToken, safeEqual } from './crypto';
import { FailureLimiter } from './failure-limiter';
import { REDACT_PATHS } from './logger';
import { hashPassword, verifyPassword } from './password';

describe('crypto', () => {
  const key = deriveKey('a-master-secret-that-is-long-enough-123', 'test');

  it('derives different keys per purpose and is deterministic', () => {
    expect(deriveKey('secret-secret-secret-secret-12345', 'a').equals(deriveKey('secret-secret-secret-secret-12345', 'a'))).toBe(true);
    expect(deriveKey('secret-secret-secret-secret-12345', 'a').equals(deriveKey('secret-secret-secret-secret-12345', 'b'))).toBe(false);
    expect(key).toHaveLength(32);
  });

  it('round-trips AES-256-GCM and never repeats a ciphertext', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP', key, 'totp:user-1');
    const b = encryptSecret('JBSWY3DPEHPK3PXP', key, 'totp:user-1');
    expect(a).not.toBe(b);
    expect(a).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(a, key, 'totp:user-1')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('refuses a ciphertext moved to another context, tampered with, or under another key', () => {
    const sealed = encryptSecret('secret', key, 'totp:user-1');
    expect(() => decryptSecret(sealed, key, 'totp:user-2')).toThrow();
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key, 'totp:user-1')).toThrow();
    expect(() => decryptSecret(sealed, deriveKey('another-master-secret-long-enough-xyz', 'test'), 'totp:user-1')).toThrow();
    expect(() => decryptSecret('garbage', key, 'x')).toThrow();
  });

  it('generates unique url-safe tokens and compares in constant time', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(hmacSha256Hex(key, 'x')).toBe(hmacSha256Hex(key, 'x'));
    expect(hmacSha256Hex(key, 'x')).not.toBe(hmacSha256Hex(key, 'y'));
  });
});

describe('password hashing', () => {
  it('hashes with Argon2id and verifies; a wrong password or junk hash is simply false', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
    expect(await verifyPassword('!anonymized:abc', 'anything')).toBe(false);
  });
});

describe('FailureLimiter', () => {
  it('locks after N failures inside the window, unlocks as they age out, and resets on success', () => {
    let now = 1_000_000;
    const limiter = new FailureLimiter(3, 10_000, () => now);
    limiter.recordFailure('a');
    limiter.recordFailure('a');
    expect(limiter.isLocked('a')).toBe(false);
    limiter.recordFailure('a');
    expect(limiter.isLocked('a')).toBe(true);
    expect(limiter.isLocked('b')).toBe(false);
    now += 10_001;
    expect(limiter.isLocked('a')).toBe(false);
    limiter.recordFailure('a');
    limiter.reset('a');
    limiter.recordFailure('a');
    limiter.recordFailure('a');
    expect(limiter.isLocked('a')).toBe(false);
  });
});

describe('log redaction paths', () => {
  it('cover cookies, passwords, NIN, TOTP and OTP at several depths', () => {
    for (const path of ['req.headers.cookie', 'password', '*.password', '*.*.password', '*.nin', '*.totpCode', '*.code', 'res.headers["set-cookie"]']) {
      expect(REDACT_PATHS).toContain(path);
    }
  });
});

import { hash, verify } from '@node-rs/argon2';

/** OWASP-recommended Argon2id minimum: 19 MiB memory, 2 iterations, 1 lane. */
/** `algorithm: 2` is Argon2id (the package's const enum cannot be imported under isolatedModules). */
const ARGON2_OPTIONS = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

/** Returns false (never throws) for a wrong password or a malformed/sentinel hash. */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burns the same CPU as a real check. Called when the account does not exist so response time
 * does not reveal which emails are registered.
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(await dummyHash, password);
}

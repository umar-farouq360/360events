import { describe, expect, it } from 'vitest';
import { calculateFeeKobo, createOrderSchema } from '@360events/shared';

// Guards the workspace wiring: the API must be able to import the shared TypeScript source.
describe('@360events/shared is linked into the API workspace', () => {
  it('exposes money math and Zod schemas', () => {
    expect(calculateFeeKobo(1_000_000, { percentageBasisPoints: 500, fixedKobo: 0 })).toBe(50_000);
    expect(createOrderSchema.safeParse({}).success).toBe(false);
  });
});

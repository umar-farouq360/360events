/**
 * Phase 1 placeholder. The Fastify server factory, plugins and worker arrive in Phase 3.
 * This file exists so `pnpm dev`, `pnpm build` and the workspace wiring can be verified now.
 */
import { DEFAULT_PER_ORDER_LIMIT, calculateFeeKobo, formatNaira } from '@360events/shared';

const feeKobo = calculateFeeKobo(1_000_000, { percentageBasisPoints: 500, fixedKobo: 0 });

console.log(
  `[360events/api] workspace OK. Shared package linked: 5% fee on ${formatNaira(1_000_000)} = ${formatNaira(feeKobo)} ` +
    `(max ${DEFAULT_PER_ORDER_LIMIT} tickets/order). Server arrives in Phase 3.`,
);

import { describe, expect, it } from 'vitest';
import {
  adminEventActionSchema,
  createEventSchema,
  createOrderSchema,
  feeConfigSchema,
  loginSchema,
  orderQuoteSchema,
  organizerApplicationSchema,
  registerSchema,
  reviewEventSchema,
  scannerCheckInSchema,
  updateEventDraftSchema,
} from './schemas';

const validOrder = {
  eventId: 'evt-1',
  items: [{ tierId: 'tier-1', quantity: 2 }],
  expectedTotalKobo: 1_050_000,
  idempotencyKey: 'abcd1234abcd1234',
};

describe('auth schemas', () => {
  it('normalises email (trim + lowercase) so uniqueness is case-insensitive', () => {
    const parsed = loginSchema.parse({ email: '  Ada@Example.COM ', password: 'x' });
    expect(parsed.email).toBe('ada@example.com');
  });

  it('enforces password length bounds and cleans phone numbers', () => {
    expect(registerSchema.safeParse({ name: 'Ada', email: 'a@b.co', password: 'short' }).success).toBe(false);
    expect(registerSchema.safeParse({ name: 'Ada', email: 'a@b.co', password: 'x'.repeat(129) }).success).toBe(false);
    const ok = registerSchema.parse({ name: 'Ada', email: 'a@b.co', password: 'longenough1', phone: '0801 234 5678' });
    expect(ok.phone).toBe('08012345678');
  });
});

describe('order schemas', () => {
  it('accepts a well-formed order', () => {
    expect(createOrderSchema.safeParse(validOrder).success).toBe(true);
  });

  it('rejects more than 10 tickets in one order, duplicate tiers and empty carts', () => {
    expect(
      orderQuoteSchema.safeParse({ eventId: 'e', items: [{ tierId: 'a', quantity: 6 }, { tierId: 'b', quantity: 5 }] })
        .success,
    ).toBe(false);
    expect(
      orderQuoteSchema.safeParse({ eventId: 'e', items: [{ tierId: 'a', quantity: 1 }, { tierId: 'a', quantity: 1 }] })
        .success,
    ).toBe(false);
    expect(orderQuoteSchema.safeParse({ eventId: 'e', items: [] }).success).toBe(false);
  });

  it('rejects fractional / negative kobo and weak idempotency keys', () => {
    expect(createOrderSchema.safeParse({ ...validOrder, expectedTotalKobo: 10.5 }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...validOrder, expectedTotalKobo: -1 }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...validOrder, idempotencyKey: 'short' }).success).toBe(false);
  });

  it('silently drops client-supplied prices and fees (server computes them)', () => {
    const parsed = createOrderSchema.parse({ ...validOrder, subtotalKobo: 1, feeKobo: 1, totalKobo: 1 });
    expect(parsed).not.toHaveProperty('subtotalKobo');
    expect(parsed).not.toHaveProperty('feeKobo');
    expect(parsed).not.toHaveProperty('totalKobo');
  });
});

describe('organizer application (DEC-011)', () => {
  const common = { legalName: 'Ada Obi', phone: '08012345678', bankCode: '058', accountNumber: '0123456789' };

  it('requires NIN + DOB for individuals', () => {
    expect(
      organizerApplicationSchema.safeParse({ ...common, accountType: 'individual', dob: '1995-04-12', nin: '12345678901' })
        .success,
    ).toBe(true);
    expect(organizerApplicationSchema.safeParse({ ...common, accountType: 'individual', dob: '1995-04-12' }).success).toBe(
      false,
    );
  });

  it('requires business name, CAC and TIN for businesses', () => {
    expect(
      organizerApplicationSchema.safeParse({
        ...common,
        accountType: 'business',
        businessName: 'Obi Events Ltd',
        cacNumber: 'RC123456',
        tin: '12345678-0001',
      }).success,
    ).toBe(true);
    expect(organizerApplicationSchema.safeParse({ ...common, accountType: 'business' }).success).toBe(false);
  });

  it('never accepts a client-asserted nubanVerified flag', () => {
    const parsed = organizerApplicationSchema.parse({
      ...common,
      accountType: 'individual',
      dob: '1995-04-12',
      nin: '12345678901',
      nubanVerified: true,
    });
    expect(parsed).not.toHaveProperty('nubanVerified');
  });

  it('rejects a NUBAN that is not 10 digits', () => {
    expect(
      organizerApplicationSchema.safeParse({
        ...common,
        accountNumber: '12345',
        accountType: 'individual',
        dob: '1995-04-12',
        nin: '12345678901',
      }).success,
    ).toBe(false);
  });
});

describe('event schemas', () => {
  const tier = {
    name: 'Regular',
    priceKobo: 500_000,
    capacity: 100,
    salesStartAt: '2027-01-01T00:00:00Z',
    salesEndAt: '2027-02-01T00:00:00Z',
  };
  const event = {
    title: 'Lagos Jazz Night',
    description: 'An evening of live jazz.',
    category: 'Music',
    city: 'Lagos',
    venue: 'Terra Kulture',
    startAt: '2027-02-10T18:00:00+01:00',
    endAt: '2027-02-10T23:00:00+01:00',
    tiers: [tier],
  };

  it('applies defaults (timezone, per-order cap, empty FAQ)', () => {
    const parsed = createEventSchema.parse(event);
    expect(parsed.timezone).toBe('Africa/Lagos');
    expect(parsed.faq).toBe('');
    expect(parsed.tiers[0]?.maxPerOrder).toBe(10);
  });

  it('rejects end-before-start, unknown time zones and zero tiers', () => {
    expect(createEventSchema.safeParse({ ...event, endAt: '2027-02-10T10:00:00+01:00' }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...event, timezone: 'Mars/Olympus' }).success).toBe(false);
    expect(createEventSchema.safeParse({ ...event, tiers: [] }).success).toBe(false);
  });

  it('rejects a tier whose per-order cap exceeds the platform cap', () => {
    expect(createEventSchema.safeParse({ ...event, tiers: [{ ...tier, maxPerOrder: 11 }] }).success).toBe(false);
  });
});

describe('admin schemas', () => {
  const stepUp = { password: 'pw', totpCode: '123456' };

  it('requires MFA step-up fields on high-risk actions (§19.3)', () => {
    expect(feeConfigSchema.safeParse({ percentageBasisPoints: 500, fixedKobo: 0 }).success).toBe(false);
    expect(feeConfigSchema.safeParse({ ...stepUp, percentageBasisPoints: 500, fixedKobo: 0 }).success).toBe(true);
    expect(feeConfigSchema.safeParse({ ...stepUp, percentageBasisPoints: 10_001, fixedKobo: 0 }).success).toBe(false);
    expect(adminEventActionSchema.safeParse({ ...stepUp, reason: 'too short' }).success).toBe(false);
    expect(adminEventActionSchema.safeParse({ ...stepUp, reason: 'Suspected fraudulent listing' }).success).toBe(true);
    expect(adminEventActionSchema.safeParse({ reason: 'Suspected fraudulent listing', totpCode: '12345' }).success).toBe(false);
  });

  it('requires a note when an event review is not an approval', () => {
    expect(reviewEventSchema.safeParse({ decision: 'approved' }).success).toBe(true);
    expect(reviewEventSchema.safeParse({ decision: 'rejected' }).success).toBe(false);
    expect(reviewEventSchema.safeParse({ decision: 'changes_requested', note: 'Add a venue address' }).success).toBe(true);
  });
});

describe('scanner schemas', () => {
  it('check-in takes only the credential code; event comes from the scanner token', () => {
    const parsed = scannerCheckInSchema.parse({ code: ' 360-ABC-1234-XYZ12 ', eventId: 'evt-9' });
    expect(parsed).toEqual({ code: '360-ABC-1234-XYZ12' });
  });
});

describe('updateEventDraftSchema (PATCH)', () => {
  it('does not invent values for omitted fields: a PATCH with only a title must not reset faq or timezone', () => {
    const parsed = updateEventDraftSchema.parse({ title: 'Renamed event' });
    expect(parsed).toEqual({ title: 'Renamed event' });
    expect('faq' in parsed).toBe(false);
    expect('timezone' in parsed).toBe(false);
  });

  it('still validates the fields that are present', () => {
    expect(updateEventDraftSchema.safeParse({ faq: 'x'.repeat(5001) }).success).toBe(false);
    expect(updateEventDraftSchema.safeParse({ timezone: 'Not/AZone' }).success).toBe(false);
    expect(updateEventDraftSchema.safeParse({ startAt: '2030-01-02T00:00:00Z', endAt: '2030-01-01T00:00:00Z' }).success).toBe(false);
  });
});

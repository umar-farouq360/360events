import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, organizerApplications, users } from '../../db/schema';
import { createTestContext, get, post, type TestContext } from '../../testing/app';
import { truncateAll } from '../../testing/db';
import { createAdmin, createUser, stepUp, type TestUser } from '../../testing/factory';
import { accountNameMatches, maskNin } from './organizers.service';

let ctx: TestContext;
let admin: TestUser;
let applicant: TestUser;

beforeEach(async () => {
  if (ctx === undefined) ctx = await createTestContext();
  else await truncateAll(ctx.handle.db);
  ctx.queue.clear();
  ctx.clock.value = Date.now();
  ctx.payments.accounts.clear();
  admin = await createAdmin(ctx);
  applicant = await createUser(ctx, { name: 'Chinedu Okafor' });
});
afterAll(async () => {
  await ctx.close();
});

const individual = (overrides: Record<string, unknown> = {}) => ({
  accountType: 'individual',
  legalName: 'Chinedu Okafor',
  phone: '08012345678',
  dob: '1990-05-17',
  nin: '12345678901',
  bankCode: '058',
  accountNumber: '0123456789',
  ...overrides,
});

const business = (overrides: Record<string, unknown> = {}) => ({
  accountType: 'business',
  legalName: 'Chinedu Okafor',
  businessName: 'Okafor Live Entertainment Ltd',
  cacNumber: 'RC1234567',
  tin: '12345678-0001',
  phone: '08012345678',
  bankCode: '058',
  accountNumber: '0123456789',
  ...overrides,
});

describe('accountNameMatches', () => {
  it('is order-insensitive and tolerates a middle name', () => {
    expect(accountNameMatches('Chinedu Okafor', 'OKAFOR CHINEDU EMEKA', 'individual')).toBe(true);
    expect(accountNameMatches('Chinedu Emeka Okafor', 'CHINEDU OKAFOR', 'individual')).toBe(true);
  });
  it('rejects different people, single-name individuals and empty names', () => {
    expect(accountNameMatches('Chinedu Okafor', 'AMINA BELLO', 'individual')).toBe(false);
    expect(accountNameMatches('Chinedu Okafor', 'CHINEDU ADEBAYO', 'individual')).toBe(false);
    expect(accountNameMatches('Madonna', 'MADONNA', 'individual')).toBe(false);
    expect(accountNameMatches('', 'X Y', 'individual')).toBe(false);
  });
  it('ignores corporate suffixes for businesses', () => {
    expect(accountNameMatches('Okafor Live Entertainment Ltd', 'OKAFOR LIVE ENTERTAINMENT LIMITED', 'business')).toBe(true);
    expect(accountNameMatches('Okafor Live Entertainment Ltd', 'ADEBAYO FOODS LTD', 'business')).toBe(false);
  });
  it('masks all but the last four NIN digits', () => {
    expect(maskNin('12345678901')).toBe('*******8901');
  });
});

describe('applicant tools', () => {
  it('lists banks and resolves a NUBAN', async () => {
    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    const banks = await get(ctx.app, '/api/v1/banks');
    expect(banks.json<{ banks: { code: string }[] }>().banks.map((b) => b.code)).toContain('058');
    const resolved = await post(ctx.app, '/api/v1/organizer/nuban/resolve', { bankCode: '058', accountNumber: '0123456789' }, applicant.cookie);
    expect(resolved.json()).toEqual({ accountName: 'CHINEDU OKAFOR', accountNumber: '0123456789' });
    expect((await post(ctx.app, '/api/v1/organizer/nuban/resolve', { bankCode: '058', accountNumber: '0123456789' })).statusCode).toBe(401);
  });

  it('issues a KYC upload URL scoped to the caller', async () => {
    const res = await post(ctx.app, '/api/v1/organizer/kyc/upload-url', { contentType: 'application/pdf', sizeBytes: 1000 }, applicant.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ key: string }>().key.startsWith(`kyc/${applicant.id}/`)).toBe(true);
  });
});

describe('submitting an application', () => {
  it('verifies the account server-side, encrypts the NIN, and never returns it unmasked', async () => {
    ctx.payments.accounts.set('058:0123456789', 'OKAFOR CHINEDU');
    const res = await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie);
    expect(res.statusCode).toBe(201);
    const { application } = res.json<{ application: Record<string, unknown> }>();
    expect(application).toMatchObject({ status: 'submitted', nin: '*******8901', nubanVerified: true, bankName: 'Guaranty Trust Bank', resolvedAccountName: 'OKAFOR CHINEDU' });
    expect(res.body).not.toContain('12345678901');

    const [row] = await ctx.handle.db.select().from(organizerApplications);
    expect(row?.ninEnc).toBeTruthy();
    expect(row?.ninEnc).not.toContain('12345678901');
    expect(ctx.queue.named('send-email')).toHaveLength(1);
    // No organizer privileges merely because an application was submitted (invariant 20).
    const [user] = await ctx.handle.db.select().from(users).where(eq(users.id, applicant.id));
    expect(user?.roles).toEqual(['customer']);
    expect(user?.organizerStatus).toBe('none');
  });

  it('rejects a bank account whose name does not match, an unknown bank, and a foreign document', async () => {
    ctx.payments.accounts.set('058:0123456789', 'AMINA BELLO');
    const mismatch = await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie);
    expect(mismatch.statusCode).toBe(422);
    expect(mismatch.json<{ error: { code: string } }>().error.code).toBe('NUBAN_NAME_MISMATCH');

    ctx.payments.accounts.set('999:0123456789', 'CHINEDU OKAFOR');
    const unknownBank = await post(ctx.app, '/api/v1/organizer/application', individual({ bankCode: '999' }), applicant.cookie);
    expect(unknownBank.json<{ error: { code: string } }>().error.code).toBe('UNKNOWN_BANK');

    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    const foreignDoc = await post(ctx.app, '/api/v1/organizer/application', individual({ documentKey: 'kyc/someone-else/doc.pdf' }), applicant.cookie);
    expect(foreignDoc.json<{ error: { code: string } }>().error.code).toBe('INVALID_DOCUMENT');
    expect(await ctx.handle.db.select().from(organizerApplications)).toHaveLength(0);
  });

  it('requires a verified email, and only one open application at a time', async () => {
    const unverified = await createUser(ctx, { verified: false });
    const blocked = await post(ctx.app, '/api/v1/organizer/application', individual(), unverified.cookie);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('EMAIL_NOT_VERIFIED');

    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    expect((await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie)).statusCode).toBe(201);
    const again = await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('APPLICATION_ALREADY_OPEN');
  });

  it('survives two simultaneous submissions (exactly one wins)', async () => {
    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    const results = await Promise.all([1, 2, 3].map(() => post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie)));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(await ctx.handle.db.select().from(organizerApplications)).toHaveLength(1);
  });

  it('accepts a business application matched against the business name', async () => {
    ctx.payments.accounts.set('058:0123456789', 'OKAFOR LIVE ENTERTAINMENT LIMITED');
    const res = await post(ctx.app, '/api/v1/organizer/application', business(), applicant.cookie);
    expect(res.statusCode).toBe(201);
    expect(res.json<{ application: { businessName: string } }>().application.businessName).toBe('Okafor Live Entertainment Ltd');
  });

  it('can be withdrawn while submitted, but not once under review', async () => {
    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie);
    const withdrawn = await post(ctx.app, '/api/v1/organizer/application/withdraw', {}, applicant.cookie);
    expect(withdrawn.json<{ application: { status: string } }>().application.status).toBe('withdrawn');
    // A fresh application is possible afterwards.
    expect((await post(ctx.app, '/api/v1/organizer/application', individual(), applicant.cookie)).statusCode).toBe(201);
    await ctx.handle.db.update(organizerApplications).set({ status: 'under_review' }).where(eq(organizerApplications.status, 'submitted'));
    const late = await post(ctx.app, '/api/v1/organizer/application/withdraw', {}, applicant.cookie);
    expect(late.json<{ error: { code: string } }>().error.code).toBe('CANNOT_WITHDRAW');
  });
});

describe('admin review', () => {
  async function submitted(): Promise<string> {
    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    const res = await post(ctx.app, '/api/v1/organizer/application', individual({ documentKey: `kyc/${applicant.id}/00000000-0000-4000-8000-000000000001.pdf` }), applicant.cookie);
    return res.json<{ application: { id: string } }>().application.id;
  }

  it('is closed to non-admins and to admins without users:manage', async () => {
    const id = await submitted();
    expect((await get(ctx.app, '/api/v1/admin/organizer-applications', applicant.cookie)).statusCode).toBe(403);
    const limited = await createAdmin(ctx, ['events:approve']);
    expect((await get(ctx.app, '/api/v1/admin/organizer-applications', limited.cookie)).statusCode).toBe(403);
    expect((await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'approved' }, limited.cookie)).statusCode).toBe(403);
  });

  it('lists, filters and opens an application, logging KYC document access', async () => {
    const id = await submitted();
    const list = await get(ctx.app, '/api/v1/admin/organizer-applications?status=submitted', admin.cookie);
    expect(list.json<{ total: number }>().total).toBe(1);
    const none = await get(ctx.app, '/api/v1/admin/organizer-applications?status=approved', admin.cookie);
    expect(none.json<{ total: number }>().total).toBe(0);

    const detail = await get(ctx.app, `/api/v1/admin/organizer-applications/${id}`, admin.cookie);
    expect(detail.json<{ documentUrl: string }>().documentUrl).toContain('download=1');
    const access = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'kyc.document_accessed'));
    expect(access).toHaveLength(1);
    expect(access[0]?.actorId).toBe(admin.id);
  });

  it('approval activates the organizer role, audits, and emails the applicant', async () => {
    const id = await submitted();
    ctx.queue.clear();
    const res = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'approved' }, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ application: { status: string; reviewedBy: string } }>().application).toMatchObject({ status: 'approved', reviewedBy: admin.id });
    const [user] = await ctx.handle.db.select().from(users).where(eq(users.id, applicant.id));
    expect(user).toMatchObject({ organizerStatus: 'active' });
    expect(user?.roles).toEqual(['customer', 'organizer']);
    expect(ctx.queue.named('send-email')[0]?.to).toBe(applicant.email);
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'organizer_application.approved'));
    expect(audit[0]).toMatchObject({ actorId: admin.id, permission: 'users:manage', entityId: id });
  });

  it('rejection and info requests need a note and grant no role; terminal states cannot be re-decided', async () => {
    const id = await submitted();
    const noNote = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'rejected' }, admin.cookie);
    expect(noNote.statusCode).toBe(400);
    const info = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'additional_information_required', note: 'Upload a clearer ID photo.' }, admin.cookie);
    expect(info.json<{ application: { status: string } }>().application.status).toBe('additional_information_required');

    // Applicant answers and resubmits the same application, which returns to review.
    const resubmit = await ctx.app.inject({ method: 'PUT', url: '/api/v1/organizer/application', payload: individual(), headers: { origin: 'http://localhost:3000', cookie: `sid_360events=${applicant.cookie}` } });
    expect(resubmit.json<{ application: { status: string } }>().application.status).toBe('under_review');

    const rejected = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'rejected', note: 'Details could not be verified.' }, admin.cookie);
    expect(rejected.json<{ application: { status: string } }>().application.status).toBe('rejected');
    const [user] = await ctx.handle.db.select().from(users).where(eq(users.id, applicant.id));
    expect(user?.roles).toEqual(['customer']);
    const again = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'approved' }, admin.cookie);
    expect(again.statusCode).toBe(409);
  });

  it('forbids reviewing your own application', async () => {
    const self = await createAdmin(ctx);
    ctx.payments.accounts.set('058:0123456789', 'CHINEDU OKAFOR');
    const submit = await post(ctx.app, '/api/v1/organizer/application', individual(), self.cookie);
    const id = submit.json<{ application: { id: string } }>().application.id;
    const res = await post(ctx.app, `/api/v1/admin/organizer-applications/${id}/review`, { decision: 'approved' }, self.cookie);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('CONFLICT_OF_INTEREST');
  });
});

describe('organizer suspension', () => {
  it('needs step-up, flips status both ways, and audits with the reason', async () => {
    const organizer = await createUser(ctx, { roles: ['customer', 'organizer'], organizerStatus: 'active' });
    const reason = 'Chargeback fraud investigation opened.';
    const denied = await post(ctx.app, `/api/v1/admin/organizers/${organizer.id}/suspend`, { password: 'wrong-wrong', totpCode: '000000', reason }, admin.cookie);
    expect(denied.statusCode).toBe(403);

    const ok = await post(ctx.app, `/api/v1/admin/organizers/${organizer.id}/suspend`, { ...stepUp(ctx, admin), reason }, admin.cookie);
    expect(ok.statusCode).toBe(200);
    expect((await ctx.handle.db.select().from(users).where(eq(users.id, organizer.id)))[0]?.organizerStatus).toBe('suspended');
    const twice = await post(ctx.app, `/api/v1/admin/organizers/${organizer.id}/suspend`, { ...stepUp(ctx, admin), reason }, admin.cookie);
    expect(twice.statusCode).toBe(409);

    await post(ctx.app, `/api/v1/admin/organizers/${organizer.id}/reinstate`, { ...stepUp(ctx, admin), reason: 'Investigation closed, cleared.' }, admin.cookie);
    expect((await ctx.handle.db.select().from(users).where(eq(users.id, organizer.id)))[0]?.organizerStatus).toBe('active');
    const audit = await ctx.handle.db.select().from(auditLogs).where(eq(auditLogs.action, 'organizer.suspended'));
    expect(audit[0]).toMatchObject({ justification: reason, entityId: organizer.id });
  });
});

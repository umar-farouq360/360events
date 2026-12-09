/**
 * Idempotent demo seed (Nigerian data). Safe to run repeatedly: every insert is keyed on a
 * natural key (email, slug, tier name) and skipped if it already exists.
 * Refuses to run in production.
 */
import { pathToFileURL } from 'node:url';
import { hash } from '@node-rs/argon2';
import { count, eq, inArray } from 'drizzle-orm';
import { ADMIN_PERMISSIONS, normalizeEmail } from '@360events/shared';
import { createDb, type Database } from './client';
import { getDatabaseUrl } from './env';
import {
  events,
  feeConfigs,
  organizerApplications,
  settlementConfigs,
  ticketTiers,
  users,
} from './schema';

export const SEED_EMAILS = {
  admin: 'admin@360events.test',
  organizer: 'organizer@360events.test',
  customerOne: 'fatima@360events.test',
  customerTwo: 'tunde@360events.test',
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface SeedSummary {
  usersCreated: number;
  eventsCreated: number;
  tiersCreated: number;
  feeConfigCreated: boolean;
  settlementConfigCreated: boolean;
}

interface SeedEvent {
  slug: string;
  title: string;
  description: string;
  category: (typeof events.$inferInsert)['category'];
  city: (typeof events.$inferInsert)['city'];
  venue: string;
  status: (typeof events.$inferInsert)['status'];
  startInDays: number;
  durationHours: number;
  tiers: { name: string; description: string; priceKobo: number; capacity: number }[];
}

const SEED_EVENTS: readonly SeedEvent[] = [
  {
    slug: 'lagos-afrobeats-live',
    title: 'Lagos Afrobeats Live',
    description: 'A night of live Afrobeats and Amapiano at the Landmark Centre.',
    category: 'Music',
    city: 'Lagos',
    venue: 'Landmark Event Centre, Victoria Island',
    status: 'published',
    startInDays: 30,
    durationHours: 6,
    tiers: [
      { name: 'Regular', description: 'General admission', priceKobo: 500_000, capacity: 800 },
      { name: 'VIP', description: 'Front section and free drinks', priceKobo: 2_500_000, capacity: 150 },
      { name: 'Table for 10', description: 'Reserved table with bottle service', priceKobo: 15_000_000, capacity: 20 },
    ],
  },
  {
    slug: 'abuja-tech-summit',
    title: 'Abuja Tech Summit',
    description: 'Builders, founders and engineers across Nigeria. Talks, workshops and demos.',
    category: 'Tech & Design',
    city: 'Abuja',
    venue: 'Transcorp Hilton, Maitama',
    status: 'published',
    startInDays: 45,
    durationHours: 9,
    tiers: [
      { name: 'Early Bird', description: 'Limited early pricing', priceKobo: 1_000_000, capacity: 300 },
      { name: 'Standard', description: 'Full-day access', priceKobo: 1_500_000, capacity: 500 },
    ],
  },
  {
    slug: 'ibadan-food-and-culture-fair',
    title: 'Ibadan Food & Culture Fair',
    description: 'Street food, crafts and live performances at Agodi Gardens.',
    category: 'Food & Drink',
    city: 'Ibadan',
    venue: 'Agodi Gardens',
    status: 'pending_review',
    startInDays: 60,
    durationHours: 8,
    tiers: [{ name: 'Entry', description: 'Day pass', priceKobo: 300_000, capacity: 1000 }],
  },
];

async function insertUsers(db: Database, password: string): Promise<number> {
  const emails = Object.values(SEED_EMAILS).map(normalizeEmail);
  const existing = await db.select({ email: users.email }).from(users).where(inArray(users.email, emails));
  const existingEmails = new Set(existing.map((row) => row.email));
  const now = new Date();

  const candidates: (typeof users.$inferInsert)[] = [
    {
      name: 'Amina Bello',
      email: SEED_EMAILS.admin,
      phone: '+2348030000001',
      passwordHash: '',
      roles: ['admin'],
      adminPermissions: [...ADMIN_PERMISSIONS],
      emailVerifiedAt: now,
    },
    {
      name: 'Chinedu Okafor',
      email: SEED_EMAILS.organizer,
      phone: '+2348030000002',
      passwordHash: '',
      roles: ['customer', 'organizer'],
      organizerStatus: 'active',
      emailVerifiedAt: now,
    },
    {
      name: 'Fatima Abdullahi',
      email: SEED_EMAILS.customerOne,
      phone: '+2348030000003',
      passwordHash: '',
      emailVerifiedAt: now,
    },
    {
      name: 'Tunde Adeyemi',
      email: SEED_EMAILS.customerTwo,
      phone: '+2348030000004',
      passwordHash: '',
      emailVerifiedAt: now,
    },
  ];

  const missing = candidates.filter((u) => !existingEmails.has(u.email));
  if (missing.length === 0) return 0;

  // Argon2id is the @node-rs/argon2 default algorithm (same hasher Phase 3 auth will use).
  const passwordHash = await hash(password);
  const inserted = await db
    .insert(users)
    .values(missing.map((u) => ({ ...u, passwordHash })))
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  return inserted.length;
}

export async function runSeed(db: Database, password: string): Promise<SeedSummary> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Refusing to seed demo data when NODE_ENV=production.');
  }

  return db.transaction(async (tx) => {
    const usersCreated = await insertUsers(tx, password);

    const [admin] = await tx.select().from(users).where(eq(users.email, SEED_EMAILS.admin));
    const [organizer] = await tx.select().from(users).where(eq(users.email, SEED_EMAILS.organizer));
    if (admin === undefined || organizer === undefined) {
      throw new Error('Seed users are missing after insert.');
    }

    // Append-only policy tables have no natural key: seed the first version only.
    const [{ value: feeRows } = { value: 0 }] = await tx.select({ value: count() }).from(feeConfigs);
    const feeConfigCreated = feeRows === 0;
    if (feeConfigCreated) {
      await tx.insert(feeConfigs).values({ percentageBasisPoints: 500, fixedKobo: 0, updatedBy: admin.id });
    }

    const [{ value: settlementRows } = { value: 0 }] = await tx
      .select({ value: count() })
      .from(settlementConfigs);
    const settlementConfigCreated = settlementRows === 0;
    if (settlementConfigCreated) {
      await tx.insert(settlementConfigs).values({
        daysBeforeEvent: 3,
        preEventCapPercent: 80,
        postEventReserveHours: 48,
        minimumPayoutKobo: 500_000,
        updatedBy: admin.id,
      });
    }

    const existingApplication = await tx
      .select({ id: organizerApplications.id })
      .from(organizerApplications)
      .where(eq(organizerApplications.userId, organizer.id));
    if (existingApplication.length === 0) {
      await tx.insert(organizerApplications).values({
        userId: organizer.id,
        accountType: 'business',
        legalName: 'Chinedu Okafor',
        businessName: 'Okafor Live Entertainment Ltd',
        phone: '+2348030000002',
        cacNumber: 'RC1234567',
        tin: '12345678-0001',
        bankCode: '058',
        bankName: 'Guaranty Trust Bank (GTBank)',
        accountNumber: '0123456789',
        resolvedAccountName: 'OKAFOR LIVE ENTERTAINMENT LTD',
        nubanVerified: true,
        status: 'approved',
        reviewedBy: admin.id,
        reviewedAt: new Date(),
      });
    }

    let eventsCreated = 0;
    let tiersCreated = 0;
    const now = Date.now();
    for (const seedEvent of SEED_EVENTS) {
      const startAt = new Date(now + seedEvent.startInDays * DAY_MS);
      const endAt = new Date(startAt.getTime() + seedEvent.durationHours * HOUR_MS);
      const insertedEvents = await tx
        .insert(events)
        .values({
          organizerId: organizer.id,
          title: seedEvent.title,
          slug: seedEvent.slug,
          description: seedEvent.description,
          category: seedEvent.category,
          city: seedEvent.city,
          venue: seedEvent.venue,
          status: seedEvent.status,
          startAt,
          endAt,
        })
        .onConflictDoNothing({ target: events.slug })
        .returning({ id: events.id });
      eventsCreated += insertedEvents.length;

      const [event] = await tx.select({ id: events.id }).from(events).where(eq(events.slug, seedEvent.slug));
      if (event === undefined) throw new Error(`Event ${seedEvent.slug} missing after insert.`);

      const insertedTiers = await tx
        .insert(ticketTiers)
        .values(
          seedEvent.tiers.map((tier) => ({
            eventId: event.id,
            name: tier.name,
            description: tier.description,
            priceKobo: tier.priceKobo,
            capacity: tier.capacity,
            salesStartAt: new Date(now),
            salesEndAt: new Date(startAt.getTime() - HOUR_MS),
          })),
        )
        .onConflictDoNothing({ target: [ticketTiers.eventId, ticketTiers.name] })
        .returning({ id: ticketTiers.id });
      tiersCreated += insertedTiers.length;
    }

    return { usersCreated, eventsCreated, tiersCreated, feeConfigCreated, settlementConfigCreated };
  });
}

async function main(): Promise<void> {
  const password = process.env['SEED_PASSWORD'] ?? 'Password123!';
  const { db, pool } = createDb(getDatabaseUrl());
  try {
    const summary = await runSeed(db, password);
    console.log('[db:seed] done:', summary);
    console.log(`[db:seed] demo logins: ${Object.values(SEED_EMAILS).join(', ')} (password from SEED_PASSWORD, default "Password123!")`);
  } finally {
    await pool.end();
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error('[db:seed] failed:', error);
    process.exit(1);
  });
}

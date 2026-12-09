import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  AdminPermission,
  AuditLogEntry,
  EventChangeRequest,
  EventItem,
  FeeConfig,
  LedgerEntry,
  Order,
  OrderLineItem,
  OrganizerApplication,
  PaymentAttempt,
  PayoutRecord,
  RefundReason,
  RefundRecord,
  ScannerPin,
  SettlementConfig,
  SimulatedEmail,
  SupportCase,
  SupportCaseStatus,
  Ticket,
  User,
} from '../types/domain';
import {
  buildSignedCredential,
  calculateFeeKobo,
  DEFAULT_PER_CUSTOMER_EVENT_LIMIT,
  DEFAULT_PER_ORDER_LIMIT,
  formatNaira,
  normalizeEmail,
  PAYMENT_GRACE_MS,
  RESERVATION_DURATION_MS,
  simpleHash,
} from '../lib/money';

export interface QuoteResult {
  eventId: string;
  items: OrderLineItem[];
  subtotalKobo: number;
  feeKobo: number;
  totalKobo: number;
  feeSnapshotId: string;
  feePercentageBps: number;
}

export interface ActionResult<T = undefined> {
  ok: boolean;
  code?: string;
  message: string;
  data?: T;
}

interface PlatformState {
  users: User[];
  currentUserId: string | null;
  sessionToken: string | null;
  organizerApplications: OrganizerApplication[];
  events: EventItem[];
  changeRequests: EventChangeRequest[];
  orders: Order[];
  paymentAttempts: PaymentAttempt[];
  processedWebhookRefs: string[];
  tickets: Ticket[];
  scannerPins: ScannerPin[];
  refunds: RefundRecord[];
  payouts: PayoutRecord[];
  ledgerEntries: LedgerEntry[];
  feeConfigs: FeeConfig[];
  settlementConfigs: SettlementConfig[];
  supportCases: SupportCase[];
  auditLogs: AuditLogEntry[];
  emails: SimulatedEmail[];
  pendingOtps: Record<string, { code: string; purpose: 'verify_email' | 'reset_password'; expiresAt: string }>;
  adminBootstrapClaimed: boolean;
  paystackMode: 'sandbox';
}

const nowIso = () => new Date().toISOString();
const addDaysIso = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const hoursAgoIso = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();

function createInitialState(): PlatformState {
  const feeConfig: FeeConfig = {
    id: 'fee-v1',
    percentageBasisPoints: 500, // 5%
    fixedKobo: 0,
    updatedBy: 'System Baseline',
    effectiveFrom: hoursAgoIso(720),
  };

  const settlementConfig: SettlementConfig = {
    id: 'settle-v1',
    daysBeforeEvent: 3,
    preEventCapPercent: 75,
    postEventReserveHours: 48,
    minimumPayoutKobo: 200000, // ₦2,000
    updatedBy: 'System Baseline',
    effectiveFrom: hoursAgoIso(720),
  };

  const users: User[] = [
    {
      id: 'usr-cust-1',
      name: 'Adaeze Nwosu',
      email: 'adaeze@example.ng',
      phone: '+2348031112233',
      passwordHash: simpleHash('password123'),
      roles: ['customer'],
      adminPermissions: [],
      emailVerifiedAt: hoursAgoIso(240),
      totpEnabled: false,
      totpSecret: '',
      organizerStatus: 'none',
      anonymizedAt: null,
      createdAt: hoursAgoIso(300),
    },
    {
      id: 'usr-cust-2',
      name: 'Chidi Okafor',
      email: 'chidi@example.ng',
      passwordHash: simpleHash('password123'),
      roles: ['customer'],
      adminPermissions: [],
      emailVerifiedAt: null,
      totpEnabled: false,
      totpSecret: '',
      organizerStatus: 'none',
      anonymizedAt: null,
      createdAt: hoursAgoIso(24),
    },
    {
      id: 'usr-org-1',
      name: 'Tunde Bakare',
      email: 'tunde@lagoslive.ng',
      phone: '+2348094445566',
      passwordHash: simpleHash('password123'),
      roles: ['customer', 'organizer'],
      adminPermissions: [],
      emailVerifiedAt: hoursAgoIso(500),
      totpEnabled: false,
      totpSecret: '',
      organizerStatus: 'active',
      anonymizedAt: null,
      createdAt: hoursAgoIso(600),
    },
    {
      id: 'usr-admin-1',
      name: 'Umar Mubay',
      email: 'umarmubay360@gmail.com',
      phone: '+2348003600000',
      passwordHash: simpleHash('admin123'),
      roles: ['customer', 'admin'],
      adminPermissions: [
        'events:approve',
        'finance:payout:approve',
        'finance:refund:process',
        'users:manage',
        'config:fees:write',
      ],
      emailVerifiedAt: hoursAgoIso(700),
      totpEnabled: true,
      totpSecret: '654321',
      organizerStatus: 'none',
      anonymizedAt: null,
      createdAt: hoursAgoIso(720),
    },
  ];

  const organizerApplications: OrganizerApplication[] = [
    {
      id: 'app-1',
      userId: 'usr-org-1',
      accountType: 'business',
      legalName: 'Tunde Bakare',
      businessName: 'Lagos Live Collective Ltd',
      phone: '+2348094445566',
      cacNumber: 'RC-1849201',
      tin: '23094811-0001',
      bankCode: '058',
      bankName: 'Guaranty Trust Bank (GTBank)',
      accountNumber: '0123456789',
      resolvedAccountName: 'LAGOS LIVE COLLECTIVE LTD',
      nubanVerified: true,
      documentRef: 's3://kyc-vault/app-1-cac-cert.pdf',
      status: 'approved',
      reviewNote: 'CAC and corporate NUBAN verified via Paystack lookup.',
      reviewedBy: 'usr-admin-1',
      reviewedAt: hoursAgoIso(480),
      createdAt: hoursAgoIso(520),
      updatedAt: hoursAgoIso(480),
    },
    {
      id: 'app-2',
      userId: 'usr-cust-2',
      accountType: 'individual',
      legalName: 'Chidi Okafor',
      phone: '+2348058889900',
      dob: '1993-05-18',
      nin: '48291038472',
      bankCode: '044',
      bankName: 'Access Bank',
      accountNumber: '0098765432',
      resolvedAccountName: 'CHIDI OKAFOR',
      nubanVerified: true,
      status: 'under_review',
      createdAt: hoursAgoIso(12),
      updatedAt: hoursAgoIso(10),
    },
  ];

  const events: EventItem[] = [
    {
      id: 'evt-1',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Eko Brass & Afrobeats Live',
      slug: 'eko-brass-afrobeats-live',
      description:
        'An open-air evening celebrating contemporary Afrobeats, live brass horns, and percussionists on the Victoria Island waterfront. Doors open at 6:00 PM WAT with curated local street food vendors inside the pavilion.',
      faq: 'Valid QR ticket required at the gate. Re-entry is permitted with wristband verification before 10:00 PM. Platform fees are non-refundable unless cancelled due to technical error.',
      category: 'Music',
      city: 'Lagos',
      venue: 'Landmark Beachfront Pavilion, Victoria Island',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(12),
      endAt: addDaysIso(12),
      coverImage: '/src/assets/images/event_afrobeats_night_1796754488028.jpg',
      status: 'published',
      createdAt: hoursAgoIso(360),
      updatedAt: hoursAgoIso(120),
      tiers: [
        {
          id: 'tier-1a',
          eventId: 'evt-1',
          name: 'Early Bird General',
          description: 'Standing courtyard access before 8:00 PM.',
          priceKobo: 1000000, // ₦10,000
          capacity: 150,
          soldCount: 112,
          reservedCount: 0,
          maxPerOrder: 10,
          salesStartAt: hoursAgoIso(300),
          salesEndAt: addDaysIso(12),
          isActive: true,
        },
        {
          id: 'tier-1b',
          eventId: 'evt-1',
          name: 'Regular Admission',
          description: 'Full evening general admission.',
          priceKobo: 1850000, // ₦18,500
          capacity: 300,
          soldCount: 84,
          reservedCount: 0,
          maxPerOrder: 10,
          salesStartAt: hoursAgoIso(300),
          salesEndAt: addDaysIso(12),
          isActive: true,
        },
        {
          id: 'tier-1c',
          eventId: 'evt-1',
          name: 'VIP Balcony Lounge',
          description: 'Elevated stage view, fast-track gate lane, complimentary welcome drink.',
          priceKobo: 6500000, // ₦65,000
          capacity: 40,
          soldCount: 14,
          reservedCount: 0,
          maxPerOrder: 6,
          salesStartAt: hoursAgoIso(300),
          salesEndAt: addDaysIso(12),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-2',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'West Africa Product & Systems Summit',
      slug: 'west-africa-product-systems-summit',
      description:
        'Two-track engineering, fintech infrastructure, and product design conference bringing together builders from Lagos, Accra, and Nairobi.',
      faq: 'Includes conference badge, lunch, and afternoon tea breaks. Student ID required at check-in for Student Passes.',
      category: 'Tech & Design',
      city: 'Lagos',
      venue: 'Muson Centre Shell Hall, Onikan',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(18),
      endAt: addDaysIso(19),
      coverImage: '/src/assets/images/event_tech_summit_1796754487983.jpg',
      status: 'published',
      createdAt: hoursAgoIso(280),
      updatedAt: hoursAgoIso(90),
      tiers: [
        {
          id: 'tier-2a',
          eventId: 'evt-2',
          name: 'Builder Pass',
          description: 'Full access to all main stage talks and workshops.',
          priceKobo: 2500000, // ₦25,000
          capacity: 220,
          soldCount: 68,
          reservedCount: 0,
          maxPerOrder: 10,
          salesStartAt: hoursAgoIso(250),
          salesEndAt: addDaysIso(18),
          isActive: true,
        },
        {
          id: 'tier-2b',
          eventId: 'evt-2',
          name: 'Student Pass',
          description: 'Discounted admission for university undergraduates.',
          priceKobo: 800000, // ₦8,000
          capacity: 80,
          soldCount: 52,
          reservedCount: 0,
          maxPerOrder: 4,
          salesStartAt: hoursAgoIso(250),
          salesEndAt: addDaysIso(18),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-3',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Ikoyi Limestone Art Salon',
      slug: 'ikoyi-limestone-art-salon',
      description:
        'A curated retrospective showcasing sixteen West African sculptors and mixed-media painters inside a sunlit Ikoyi architectural residence.',
      faq: 'Daytime gallery entry is free with mandatory advance ticket registration. Evening collector preview includes artist walkthrough.',
      category: 'Arts & Culture',
      city: 'Lagos',
      venue: '14 Bourdillon Court, Ikoyi',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(6),
      endAt: addDaysIso(6),
      coverImage: '/src/assets/images/event_art_exhibition_1796754485948.jpg',
      status: 'published',
      createdAt: hoursAgoIso(200),
      updatedAt: hoursAgoIso(48),
      tiers: [
        {
          id: 'tier-3a',
          eventId: 'evt-3',
          name: 'Free Gallery Entry',
          description: 'Complimentary timed daytime gallery entry (₦0 fee).',
          priceKobo: 0,
          capacity: 120,
          soldCount: 41,
          reservedCount: 0,
          maxPerOrder: 4,
          salesStartAt: hoursAgoIso(180),
          salesEndAt: addDaysIso(6),
          isActive: true,
        },
        {
          id: 'tier-3b',
          eventId: 'evt-3',
          name: 'Collector Preview',
          description: 'Private evening walkthrough with catalog monograph.',
          priceKobo: 1500000, // ₦15,000
          capacity: 40,
          soldCount: 18,
          reservedCount: 0,
          maxPerOrder: 6,
          salesStartAt: hoursAgoIso(180),
          salesEndAt: addDaysIso(6),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-4',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Abuja Fire & Spice Culinary Market',
      slug: 'abuja-fire-spice-culinary-market',
      description:
        'Golden-hour open-air gathering of twenty regional grill masters, artisanal palm wine brewers, and ceramicists in Maitama.',
      faq: 'Tasting pass includes 4 vendor tasting tokens. Additional dishes available on-site.',
      category: 'Food & Drink',
      city: 'Abuja',
      venue: 'Harrow Park Gardens, Maitama',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(2),
      endAt: addDaysIso(2),
      coverImage: '/src/assets/images/event_food_festival_1796754486471.jpg',
      status: 'published',
      createdAt: hoursAgoIso(400),
      updatedAt: hoursAgoIso(20),
      tiers: [
        {
          id: 'tier-4a',
          eventId: 'evt-4',
          name: 'Tasting Pass',
          description: 'Market entry + 4 curated tasting tokens.',
          priceKobo: 750000, // ₦7,500
          capacity: 200,
          soldCount: 136,
          reservedCount: 0,
          maxPerOrder: 10,
          salesStartAt: hoursAgoIso(380),
          salesEndAt: addDaysIso(2),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-5',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Lagoon Rooftop Indie Cinema & Acoustic',
      slug: 'lagoon-rooftop-indie-cinema',
      description:
        'Intimate rooftop screening of three acclaimed Nollywood short films followed by an unplugged acoustic guitar set overlooking Lagos Lagoon.',
      faq: 'Event schedule was updated to next Saturday evening. Existing tickets remain valid; ticket holders may claim a ticket-price refund within the 7-day window.',
      category: 'Film & Lifestyle',
      city: 'Lagos',
      venue: 'Marina Terrace Rooftop, Lagos Island',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(24),
      endAt: addDaysIso(24),
      coverImage: '/src/assets/images/event_cinema_rooftop_1796754487730.jpg',
      status: 'published',
      rescheduledAt: hoursAgoIso(18),
      rescheduleRefundDeadline: addDaysIso(6),
      createdAt: hoursAgoIso(320),
      updatedAt: hoursAgoIso(18),
      tiers: [
        {
          id: 'tier-5a',
          eventId: 'evt-5',
          name: 'Terrace Seat',
          description: 'Reserved canvas chair + popcorn & hibiscus spritz.',
          priceKobo: 1200000, // ₦12,000
          capacity: 60,
          soldCount: 28,
          reservedCount: 0,
          maxPerOrder: 6,
          salesStartAt: hoursAgoIso(300),
          salesEndAt: addDaysIso(24),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-6',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Port Harcourt Founders Open Circle',
      slug: 'port-harcourt-founders-circle',
      description:
        'Monthly community breakfast and peer-mentorship roundtable for logistics, clean-energy, and retail operators in Rivers State.',
      faq: 'Free community event. Please cancel your order if unable to attend so seats return to the waitlist.',
      category: 'Community',
      city: 'Port Harcourt',
      venue: 'GRA Phase 2 Hub, Port Harcourt',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(15),
      endAt: addDaysIso(15),
      coverImage: '',
      status: 'published',
      createdAt: hoursAgoIso(140),
      updatedAt: hoursAgoIso(30),
      tiers: [
        {
          id: 'tier-6a',
          eventId: 'evt-6',
          name: 'Community RSVP',
          description: 'Complimentary seat (subject to capacity & purchase caps).',
          priceKobo: 0,
          capacity: 50,
          soldCount: 22,
          reservedCount: 0,
          maxPerOrder: 4,
          salesStartAt: hoursAgoIso(120),
          salesEndAt: addDaysIso(15),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-7',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Yaba Acoustic Sessions Vol. 4',
      slug: 'yaba-acoustic-sessions-vol-4',
      description:
        'Approved intimate vocal and acoustic showcase awaiting organizer publication launch.',
      faq: 'Doors open at 7:00 PM WAT.',
      category: 'Music',
      city: 'Lagos',
      venue: 'Herbert Macaulay Courtyard, Yaba',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(32),
      endAt: addDaysIso(32),
      coverImage: '/src/assets/images/hero_lagos_concert_1796754484862.jpg',
      status: 'approved',
      createdAt: hoursAgoIso(60),
      updatedAt: hoursAgoIso(10),
      tiers: [
        {
          id: 'tier-7a',
          eventId: 'evt-7',
          name: 'Standard Seat',
          description: 'Unreserved courtyard seating.',
          priceKobo: 600000, // ₦6,000
          capacity: 90,
          soldCount: 0,
          reservedCount: 0,
          maxPerOrder: 10,
          salesStartAt: hoursAgoIso(10),
          salesEndAt: addDaysIso(32),
          isActive: true,
        },
      ],
    },
    {
      id: 'evt-8',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      title: 'Ibadan Textile & Dye Residency',
      slug: 'ibadan-textile-dye-residency',
      description:
        'Hands-on Adire indigo workshop and archival lecture submitted for admin compliance review.',
      faq: 'Materials provided on arrival.',
      category: 'Arts & Culture',
      city: 'Ibadan',
      venue: 'Bodija Cultural Conservatory, Ibadan',
      timezone: 'Africa/Lagos',
      startAt: addDaysIso(40),
      endAt: addDaysIso(40),
      coverImage: '/src/assets/images/event_art_exhibition_1796754485948.jpg',
      status: 'pending_review',
      createdAt: hoursAgoIso(8),
      updatedAt: hoursAgoIso(8),
      tiers: [
        {
          id: 'tier-8a',
          eventId: 'evt-8',
          name: 'Workshop Kit',
          description: 'Includes indigo vat access and 2m cotton cloth.',
          priceKobo: 1400000, // ₦14,000
          capacity: 35,
          soldCount: 0,
          reservedCount: 0,
          maxPerOrder: 5,
          salesStartAt: hoursAgoIso(8),
          salesEndAt: addDaysIso(40),
          isActive: true,
        },
      ],
    },
  ];

  const cred1 = buildSignedCredential('tkt-101', 'evt-1');
  const cred2 = buildSignedCredential('tkt-102', 'evt-5');

  const orders: Order[] = [
    {
      id: 'ord-1001',
      userId: 'usr-cust-1',
      eventId: 'evt-1',
      eventTitle: 'Eko Brass & Afrobeats Live',
      items: [
        {
          tierId: 'tier-1a',
          tierName: 'Early Bird General',
          quantity: 1,
          unitPriceKobo: 1000000,
          lineSubtotalKobo: 1000000,
        },
      ],
      subtotalKobo: 1000000,
      feeKobo: 50000,
      totalKobo: 1050000,
      feeSnapshotId: 'fee-v1',
      feePercentageBps: 500,
      currency: 'NGN',
      status: 'confirmed',
      paymentStatus: 'successful',
      refundStatus: 'none',
      refundedAmountKobo: 0,
      reservationExpiresAt: hoursAgoIso(71),
      idempotencyKey: 'idem-seed-1001',
      createdAt: hoursAgoIso(72),
      confirmedAt: hoursAgoIso(72),
    },
    {
      id: 'ord-1002',
      userId: 'usr-cust-1',
      eventId: 'evt-5',
      eventTitle: 'Lagoon Rooftop Indie Cinema & Acoustic',
      items: [
        {
          tierId: 'tier-5a',
          tierName: 'Terrace Seat',
          quantity: 1,
          unitPriceKobo: 1200000,
          lineSubtotalKobo: 1200000,
        },
      ],
      subtotalKobo: 1200000,
      feeKobo: 60000,
      totalKobo: 1260000,
      feeSnapshotId: 'fee-v1',
      feePercentageBps: 500,
      currency: 'NGN',
      status: 'confirmed',
      paymentStatus: 'successful',
      refundStatus: 'none',
      refundedAmountKobo: 0,
      reservationExpiresAt: hoursAgoIso(47),
      idempotencyKey: 'idem-seed-1002',
      createdAt: hoursAgoIso(48),
      confirmedAt: hoursAgoIso(48),
    },
  ];

  const paymentAttempts: PaymentAttempt[] = [
    {
      id: 'pay-1001',
      orderId: 'ord-1001',
      reference: 'PSK_360_SEED_1001',
      provider: 'paystack_sandbox',
      amountKobo: 1050000,
      status: 'successful',
      gatewayResponse: 'Approved by Paystack Sandbox',
      createdAt: hoursAgoIso(72),
      verifiedAt: hoursAgoIso(72),
    },
    {
      id: 'pay-1002',
      orderId: 'ord-1002',
      reference: 'PSK_360_SEED_1002',
      provider: 'paystack_sandbox',
      amountKobo: 1260000,
      status: 'successful',
      gatewayResponse: 'Approved by Paystack Sandbox',
      createdAt: hoursAgoIso(48),
      verifiedAt: hoursAgoIso(48),
    },
  ];

  const tickets: Ticket[] = [
    {
      id: 'tkt-101',
      orderId: 'ord-1001',
      eventId: 'evt-1',
      tierId: 'tier-1a',
      tierName: 'Early Bird General',
      userId: 'usr-cust-1',
      holderName: 'Adaeze Nwosu',
      credentialCode: cred1.credentialCode,
      signature: cred1.signature,
      status: 'issued',
      createdAt: hoursAgoIso(72),
    },
    {
      id: 'tkt-102',
      orderId: 'ord-1002',
      eventId: 'evt-5',
      tierId: 'tier-5a',
      tierName: 'Terrace Seat',
      userId: 'usr-cust-1',
      holderName: 'Adaeze Nwosu',
      credentialCode: cred2.credentialCode,
      signature: cred2.signature,
      status: 'issued',
      createdAt: hoursAgoIso(48),
    },
  ];

  const scannerPins: ScannerPin[] = [
    {
      id: 'pin-1',
      eventId: 'evt-1',
      label: 'Main Gate Ushers',
      pinCode: '3601',
      expiresAt: addDaysIso(13),
      createdBy: 'usr-org-1',
      createdAt: hoursAgoIso(24),
      revoked: false,
    },
  ];

  // Include 1 stalled refund (> 72h unconfirmed) to demonstrate admin SLA monitoring
  const refunds: RefundRecord[] = [
    {
      id: 'ref-seed-1',
      orderId: 'ord-legacy-99',
      eventId: 'evt-4',
      userId: 'usr-cust-2',
      reason: 'discretionary_support',
      ticketAmountKobo: 750000,
      feeAmountKobo: 0,
      totalRefundKobo: 750000,
      status: 'processing',
      providerRef: 'PSK_REF_STALLED_99',
      note: 'Submitted to Paystack; awaiting issuing bank settlement confirmation (>72h SLA alert).',
      createdAt: hoursAgoIso(80),
      submittedAt: hoursAgoIso(78),
    },
  ];

  // Event evt-4 starts in 2 days (within 3-day settlement milestone) -> eligible pre-event payout!
  const payouts: PayoutRecord[] = [
    {
      id: 'payt-1',
      eventId: 'evt-4',
      eventTitle: 'Abuja Fire & Spice Culinary Market',
      organizerId: 'usr-org-1',
      organizerName: 'Lagos Live Collective Ltd',
      milestoneType: 'pre_event',
      grossSalesKobo: 102000000, // ₦1,020,000
      platformFeesKobo: 5100000, // ₦51,000
      refundsDeductedKobo: 750000, // ₦7,500
      reserveHeldKobo: 25312500, // 25% reserve
      amountKobo: 75937500, // 75% pre-event release = ₦759,375
      bankSummary: 'GTBank · 0123456789 (LAGOS LIVE COLLECTIVE LTD)',
      status: 'eligible',
      createdAt: hoursAgoIso(6),
    },
  ];

  // Balanced double-entry ledger matching seeded orders
  const ledgerEntries: LedgerEntry[] = [
    {
      id: 'led-1',
      journalGroupId: 'jg-ord-1001',
      eventId: 'evt-1',
      orderId: 'ord-1001',
      account: 'platform_clearing_asset',
      debitKobo: 1050000,
      creditKobo: 0,
      description: 'Customer payment received (ord-1001)',
      createdAt: hoursAgoIso(72),
    },
    {
      id: 'led-2',
      journalGroupId: 'jg-ord-1001',
      eventId: 'evt-1',
      orderId: 'ord-1001',
      account: 'platform_fee_revenue',
      debitKobo: 0,
      creditKobo: 50000,
      description: 'Platform fee earned (5%, ord-1001)',
      createdAt: hoursAgoIso(72),
    },
    {
      id: 'led-3',
      journalGroupId: 'jg-ord-1001',
      eventId: 'evt-1',
      orderId: 'ord-1001',
      account: 'organizer_payable_liability',
      debitKobo: 0,
      creditKobo: 750000,
      description: 'Organizer pre-event payable (75%, ord-1001)',
      createdAt: hoursAgoIso(72),
    },
    {
      id: 'led-4',
      journalGroupId: 'jg-ord-1001',
      eventId: 'evt-1',
      orderId: 'ord-1001',
      account: 'organizer_reserve_liability',
      debitKobo: 0,
      creditKobo: 250000,
      description: 'Organizer post-event reserve (25%, ord-1001)',
      createdAt: hoursAgoIso(72),
    },
    {
      id: 'led-5',
      journalGroupId: 'jg-ord-1002',
      eventId: 'evt-5',
      orderId: 'ord-1002',
      account: 'platform_clearing_asset',
      debitKobo: 1260000,
      creditKobo: 0,
      description: 'Customer payment received (ord-1002)',
      createdAt: hoursAgoIso(48),
    },
    {
      id: 'led-6',
      journalGroupId: 'jg-ord-1002',
      eventId: 'evt-5',
      orderId: 'ord-1002',
      account: 'platform_fee_revenue',
      debitKobo: 0,
      creditKobo: 60000,
      description: 'Platform fee earned (5%, ord-1002)',
      createdAt: hoursAgoIso(48),
    },
    {
      id: 'led-7',
      journalGroupId: 'jg-ord-1002',
      eventId: 'evt-5',
      orderId: 'ord-1002',
      account: 'organizer_payable_liability',
      debitKobo: 0,
      creditKobo: 900000,
      description: 'Organizer pre-event payable (75%, ord-1002)',
      createdAt: hoursAgoIso(48),
    },
    {
      id: 'led-8',
      journalGroupId: 'jg-ord-1002',
      eventId: 'evt-5',
      orderId: 'ord-1002',
      account: 'organizer_reserve_liability',
      debitKobo: 0,
      creditKobo: 300000,
      description: 'Organizer post-event reserve (25%, ord-1002)',
      createdAt: hoursAgoIso(48),
    },
  ];

  const supportCases: SupportCase[] = [
    {
      id: 'sup-1',
      userId: 'usr-cust-1',
      userEmail: 'adaeze@example.ng',
      orderId: 'ord-1002',
      eventId: 'evt-5',
      subject: 'Question about Lagoon Rooftop schedule change',
      message: 'Will my existing QR code still scan on the new Saturday date?',
      status: 'open',
      createdAt: hoursAgoIso(14),
      updatedAt: hoursAgoIso(14),
    },
  ];

  const auditLogs: AuditLogEntry[] = [
    {
      id: 'aud-1',
      actorId: 'usr-admin-1',
      actorLabel: 'Umar Mubay (Admin)',
      action: 'ORGANIZER_APPLICATION_APPROVED',
      entityType: 'organizer_application',
      entityId: 'app-1',
      previousState: 'under_review',
      newState: 'approved',
      justification: 'CAC registration and corporate NUBAN verified via Paystack.',
      ipAddress: '102.89.34.12',
      createdAt: hoursAgoIso(480),
    },
    {
      id: 'aud-2',
      actorId: 'usr-admin-1',
      actorLabel: 'Umar Mubay (Admin)',
      action: 'EVENT_RESCHEDULE_APPROVED',
      entityType: 'event',
      entityId: 'evt-5',
      previousState: 'published',
      newState: 'published (rescheduled)',
      justification: 'Approved venue roof maintenance reschedule with 7-day refund window opened.',
      ipAddress: '102.89.34.12',
      createdAt: hoursAgoIso(18),
    },
  ];

  const emails: SimulatedEmail[] = [
    {
      id: 'eml-1',
      toEmail: 'adaeze@example.ng',
      subject: 'Event Rescheduled: Lagoon Rooftop Indie Cinema & Acoustic',
      body: 'Your tickets remain valid for the new date. If you cannot attend, you may claim a ticket-price refund within 7 days (platform fee retained per policy).',
      category: 'event_update',
      createdAt: hoursAgoIso(18),
      read: false,
    },
  ];

  return {
    users,
    currentUserId: null,
    sessionToken: null,
    organizerApplications,
    events,
    changeRequests: [],
    orders,
    paymentAttempts,
    processedWebhookRefs: ['PSK_360_SEED_1001', 'PSK_360_SEED_1002'],
    tickets,
    scannerPins,
    refunds,
    payouts,
    ledgerEntries,
    feeConfigs: [feeConfig],
    settlementConfigs: [settlementConfig],
    supportCases,
    auditLogs,
    emails,
    pendingOtps: {},
    adminBootstrapClaimed: true,
    paystackMode: 'sandbox',
  };
}

interface PlatformContextValue {
  state: PlatformState;
  currentUser: User | null;
  activeFeeConfig: FeeConfig;
  activeSettlementConfig: SettlementConfig;
  unreadEmailCount: number;
  // Auth & Profile
  register: (name: string, email: string, password: string, phone?: string) => ActionResult<{ otpCode: string }>;
  login: (email: string, password: string) => ActionResult<User>;
  quickSwitchPersona: (userId: string) => void;
  logout: () => void;
  requestEmailOtp: (email: string, purpose: 'verify_email' | 'reset_password') => ActionResult<{ otpCode: string }>;
  verifyEmailOtp: (email: string, code: string) => ActionResult;
  resetPasswordWithOtp: (email: string, code: string, newPassword: string) => ActionResult;
  deleteMyAccount: (password: string) => ActionResult;
  markAllEmailsRead: () => void;
  // Discovery & Checkout
  getQuote: (eventId: string, quantities: Record<string, number>) => ActionResult<QuoteResult>;
  createOrder: (
    eventId: string,
    quantities: Record<string, number>,
    expectedTotalKobo: number,
    idempotencyKey: string
  ) => ActionResult<Order>;
  initiatePayment: (orderId: string) => ActionResult<PaymentAttempt>;
  processPaystackWebhook: (
    orderId: string,
    reference: string,
    outcome: 'success' | 'failed' | 'late_success'
  ) => ActionResult<Order>;
  cancelPendingOrder: (orderId: string) => ActionResult;
  expireOverdueReservations: () => number;
  // Customer Portal
  claimRescheduleRefund: (orderId: string) => ActionResult<RefundRecord>;
  submitSupportCase: (subject: string, message: string, orderId?: string, eventId?: string) => ActionResult<SupportCase>;
  // Organizer Studio
  resolveNuban: (bankCode: string, accountNumber: string, expectedName: string) => { ok: boolean; resolvedName: string; bankName: string; matches: boolean };
  submitOrganizerApplication: (payload: Omit<OrganizerApplication, 'id' | 'userId' | 'status' | 'createdAt' | 'updatedAt'>) => ActionResult<OrganizerApplication>;
  createEventDraft: (payload: {
    title: string;
    description: string;
    faq: string;
    category: EventItem['category'];
    city: EventItem['city'];
    venue: string;
    startAt: string;
    endAt: string;
    coverImage: string;
    tiers: Array<{ name: string; description: string; priceKobo: number; capacity: number; maxPerOrder: number }>;
  }) => ActionResult<EventItem>;
  updateEventLowRisk: (eventId: string, updates: { description: string; faq: string; coverImage?: string }) => ActionResult;
  submitEventForReview: (eventId: string) => ActionResult;
  publishApprovedEvent: (eventId: string) => ActionResult;
  requestEventReschedule: (
    eventId: string,
    payload: { reason: string; proposedStartAt: string; proposedEndAt: string; proposedVenue: string; proposedCity: EventItem['city'] }
  ) => ActionResult;
  cancelOrRequestEventCancel: (eventId: string, reason: string) => ActionResult;
  createScannerPin: (eventId: string, label: string, hoursValid: number) => ActionResult<ScannerPin>;
  revokeScannerPin: (pinId: string) => ActionResult;
  // Gate Scanner
  authenticateScannerPin: (eventId: string, pinCode: string) => ActionResult<{ event: EventItem; pinLabel: string }>;
  checkInTicket: (eventId: string, credentialCode: string, operatorLabel: string) => ActionResult<Ticket>;
  // Admin Console (with TOTP MFA + password gate for high-risk ops)
  verifyAdminStepUp: (password: string, totpCode: string) => ActionResult;
  adminReviewOrganizerApp: (appId: string, decision: 'approved' | 'rejected' | 'additional_information_required', note: string) => ActionResult;
  adminReviewEvent: (eventId: string, decision: 'approved' | 'changes_requested' | 'rejected', note: string) => ActionResult;
  adminSuspendEvent: (eventId: string, reason: string, password: string, totpCode: string) => ActionResult;
  adminReinstateEvent: (eventId: string, reason: string, password: string, totpCode: string) => ActionResult;
  adminCancelEvent: (eventId: string, reason: string, password: string, totpCode: string) => ActionResult;
  adminApproveReschedule: (reqId: string, approve: boolean, note: string) => ActionResult;
  adminApproveCancellationRequest: (reqId: string, approve: boolean, password: string, totpCode: string) => ActionResult;
  adminProcessDiscretionaryRefund: (orderId: string, reason: RefundReason, note: string, password: string, totpCode: string) => ActionResult;
  adminConfirmStalledRefund: (refundId: string) => ActionResult;
  adminApprovePayout: (payoutId: string, password: string, totpCode: string) => ActionResult;
  adminTogglePayoutHold: (payoutId: string, hold: boolean, reason: string, password: string, totpCode: string) => ActionResult;
  adminUpdateFeeConfig: (percentageBasisPoints: number, fixedKobo: number, password: string, totpCode: string) => ActionResult;
  adminUpdateSettlementConfig: (
    daysBeforeEvent: number,
    preEventCapPercent: number,
    minimumPayoutKobo: number,
    password: string,
    totpCode: string
  ) => ActionResult;
  adminUpdateSupportCase: (caseId: string, status: SupportCaseStatus, adminNote: string) => ActionResult;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<PlatformState>(() => createInitialState());

  const currentUser = useMemo(
    () => state.users.find((u) => u.id === state.currentUserId) ?? null,
    [state.users, state.currentUserId]
  );

  const activeFeeConfig = useMemo(
    () => state.feeConfigs[state.feeConfigs.length - 1],
    [state.feeConfigs]
  );

  const activeSettlementConfig = useMemo(
    () => state.settlementConfigs[state.settlementConfigs.length - 1],
    [state.settlementConfigs]
  );

  const unreadEmailCount = useMemo(
    () => state.emails.filter((e) => !e.read).length,
    [state.emails]
  );

  const expireOverdueReservations = (): number => {
    const now = Date.now();
    let expiredCount = 0;
    setState((prev) => {
      const nextOrders = prev.orders.map((ord) => {
        if (ord.status !== 'pending') return ord;
        const limit = ord.paymentGraceUntil
          ? Math.max(Date.parse(ord.reservationExpiresAt), Date.parse(ord.paymentGraceUntil))
          : Date.parse(ord.reservationExpiresAt);
        if (now <= limit) return ord;
        expiredCount += 1;
        return { ...ord, status: 'expired' as const };
      });
      if (expiredCount === 0) return prev;
      // Recompute reservedCounts cleanly from active pending orders
      const nextEvents = prev.events.map((ev) => ({
        ...ev,
        tiers: ev.tiers.map((tier) => {
          const activeReserved = nextOrders
            .filter((o) => o.status === 'pending' && o.eventId === ev.id)
            .reduce((sum, o) => {
              const line = o.items.find((i) => i.tierId === tier.id);
              return sum + (line ? line.quantity : 0);
            }, 0);
          return { ...tier, reservedCount: activeReserved };
        }),
      }));
      return { ...prev, orders: nextOrders, events: nextEvents };
    });
    return expiredCount;
  };

  useEffect(() => {
    const timer = window.setInterval(() => {
      expireOverdueReservations();
    }, 15000);
    return () => window.clearInterval(timer);
  }, []);

  const appendAudit = (
    prev: PlatformState,
    actor: User,
    action: string,
    entityType: string,
    entityId: string,
    justification: string,
    previousState?: string,
    newState?: string
  ): AuditLogEntry => ({
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    actorId: actor.id,
    actorLabel: `${actor.name} (${actor.roles.join(', ')})`,
    action,
    entityType,
    entityId,
    previousState,
    newState,
    justification,
    ipAddress: '102.89.40.18',
    createdAt: nowIso(),
  });

  const register: PlatformContextValue['register'] = (name, email, password, phone) => {
    const norm = normalizeEmail(email);
    if (!name.trim() || !norm || password.length < 6) {
      return { ok: false, message: 'Name, valid email, and password (min 6 chars) are required.' };
    }
    if (state.users.some((u) => u.email === norm && !u.anonymizedAt)) {
      return { ok: false, message: 'An account with this email address already exists.' };
    }
    const newUser: User = {
      id: `usr-${Date.now()}`,
      name: name.trim(),
      email: norm,
      phone: phone?.trim() || undefined,
      passwordHash: simpleHash(password),
      roles: ['customer'],
      adminPermissions: [],
      emailVerifiedAt: null,
      totpEnabled: false,
      totpSecret: '',
      organizerStatus: 'none',
      anonymizedAt: null,
      createdAt: nowIso(),
    };
    const otpCode = String(Math.floor(100000 + Math.random() * 900000));
    const emailEntry: SimulatedEmail = {
      id: `eml-${Date.now()}`,
      toEmail: norm,
      subject: 'Verify your 360Events email address',
      body: `Use verification code ${otpCode} to confirm your email before completing ticket checkout.`,
      otpCode,
      category: 'verification',
      createdAt: nowIso(),
      read: false,
    };
    setState((prev) => ({
      ...prev,
      users: [...prev.users, newUser],
      currentUserId: newUser.id,
      sessionToken: `mem-tok-${simpleHash(newUser.id + Date.now())}`,
      emails: [emailEntry, ...prev.emails],
      pendingOtps: {
        ...prev.pendingOtps,
        [norm]: {
          code: otpCode,
          purpose: 'verify_email',
          expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
        },
      },
    }));
    return {
      ok: true,
      message: 'Account created! Check the Verification Inbox for your 6-digit email OTP.',
      data: { otpCode },
    };
  };

  const login: PlatformContextValue['login'] = (email, password) => {
    const norm = normalizeEmail(email);
    const user = state.users.find((u) => u.email === norm && !u.anonymizedAt);
    if (!user || user.passwordHash !== simpleHash(password)) {
      return { ok: false, message: 'Invalid email or password.' };
    }
    setState((prev) => ({
      ...prev,
      currentUserId: user.id,
      sessionToken: `mem-tok-${simpleHash(user.id + Date.now())}`,
    }));
    return { ok: true, message: `Signed in as ${user.name}.`, data: user };
  };

  const quickSwitchPersona = (userId: string) => {
    const user = state.users.find((u) => u.id === userId && !u.anonymizedAt);
    if (!user) return;
    setState((prev) => ({
      ...prev,
      currentUserId: user.id,
      sessionToken: `mem-tok-${simpleHash(user.id + Date.now())}`,
    }));
  };

  const logout = () => {
    setState((prev) => ({ ...prev, currentUserId: null, sessionToken: null }));
  };

  const requestEmailOtp: PlatformContextValue['requestEmailOtp'] = (email, purpose) => {
    const norm = normalizeEmail(email);
    const otpCode = String(Math.floor(100000 + Math.random() * 900000));
    const emailEntry: SimulatedEmail = {
      id: `eml-${Date.now()}`,
      toEmail: norm,
      subject:
        purpose === 'verify_email'
          ? 'Your 360Events Email Verification Code'
          : '360Events Password Recovery Code',
      body: `Your 6-digit verification code is ${otpCode}. Valid for 15 minutes.`,
      otpCode,
      category: 'verification',
      createdAt: nowIso(),
      read: false,
    };
    setState((prev) => ({
      ...prev,
      emails: [emailEntry, ...prev.emails],
      pendingOtps: {
        ...prev.pendingOtps,
        [norm]: {
          code: otpCode,
          purpose,
          expiresAt: new Date(Date.now() + 15 * 60000).toISOString(),
        },
      },
    }));
    return { ok: true, message: 'Verification OTP dispatched to Verification Inbox.', data: { otpCode } };
  };

  const verifyEmailOtp: PlatformContextValue['verifyEmailOtp'] = (email, code) => {
    const norm = normalizeEmail(email);
    const record = state.pendingOtps[norm];
    if (!record || record.code !== code.trim() || Date.parse(record.expiresAt) < Date.now()) {
      return { ok: false, message: 'Invalid or expired 6-digit OTP code.' };
    }
    setState((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.email === norm ? { ...u, emailVerifiedAt: nowIso() } : u
      ),
      pendingOtps: Object.fromEntries(
        Object.entries(prev.pendingOtps).filter(([k]) => k !== norm)
      ),
    }));
    return { ok: true, message: 'Email verified successfully. You may now complete checkout.' };
  };

  const resetPasswordWithOtp: PlatformContextValue['resetPasswordWithOtp'] = (email, code, newPassword) => {
    const norm = normalizeEmail(email);
    const record = state.pendingOtps[norm];
    if (!record || record.purpose !== 'reset_password' || record.code !== code.trim()) {
      return { ok: false, message: 'Invalid or expired password recovery code.' };
    }
    if (newPassword.length < 6) {
      return { ok: false, message: 'New password must be at least 6 characters.' };
    }
    setState((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.email === norm ? { ...u, passwordHash: simpleHash(newPassword) } : u
      ),
      pendingOtps: Object.fromEntries(
        Object.entries(prev.pendingOtps).filter(([k]) => k !== norm)
      ),
    }));
    return { ok: true, message: 'Password updated and existing sessions refreshed.' };
  };

  const deleteMyAccount: PlatformContextValue['deleteMyAccount'] = (password) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    if (currentUser.passwordHash !== simpleHash(password)) {
      return { ok: false, message: 'Password confirmation does not match.' };
    }
    const activeTicket = state.tickets.find((t) => {
      if (t.userId !== currentUser.id || t.status !== 'issued') return false;
      const ev = state.events.find((e) => e.id === t.eventId);
      return ev && Date.parse(ev.endAt) > Date.now() && ev.status !== 'cancelled';
    });
    if (activeTicket) {
      return {
        ok: false,
        code: 'DELETION_BLOCKED_ACTIVE_TICKETS',
        message:
          'Account deletion is blocked while you hold valid tickets for upcoming events (DEC-015).',
      };
    }
    const openDispute = state.supportCases.some(
      (c) => c.userId === currentUser.id && (c.status === 'open' || c.status === 'investigating')
    );
    if (openDispute) {
      return {
        ok: false,
        code: 'DELETION_BLOCKED_OPEN_DISPUTE',
        message: 'Account deletion is blocked while a support dispute remains open.',
      };
    }

    setState((prev) => ({
      ...prev,
      users: prev.users.map((u) =>
        u.id === currentUser.id
          ? {
              ...u,
              name: `Deleted User`,
              email: `deleted_user_${u.id}@anonymized.360events.ng`,
              phone: undefined,
              passwordHash: 'ANONYMIZED',
              anonymizedAt: nowIso(),
            }
          : u
      ),
      tickets: prev.tickets.map((t) =>
        t.userId === currentUser.id ? { ...t, holderName: `deleted_user_${currentUser.id}` } : t
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'CUSTOMER_ACCOUNT_ANONYMIZED',
          'user',
          currentUser.id,
          'NDPA customer-requested pseudonymization; 6-year financial ledger retained under anonymous ID.'
        ),
        ...prev.auditLogs,
      ],
      currentUserId: null,
      sessionToken: null,
    }));
    return {
      ok: true,
      message: 'Your personal information has been permanently anonymized while statutory financial records remain preserved.',
    };
  };

  const markAllEmailsRead = () => {
    setState((prev) => ({
      ...prev,
      emails: prev.emails.map((e) => ({ ...e, read: true })),
    }));
  };

  const getQuote: PlatformContextValue['getQuote'] = (eventId, quantities) => {
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    const items: OrderLineItem[] = [];
    let subtotalKobo = 0;
    for (const tier of ev.tiers) {
      const qty = quantities[tier.id] || 0;
      if (qty <= 0) continue;
      const lineSubtotalKobo = tier.priceKobo * qty;
      subtotalKobo += lineSubtotalKobo;
      items.push({
        tierId: tier.id,
        tierName: tier.name,
        quantity: qty,
        unitPriceKobo: tier.priceKobo,
        lineSubtotalKobo,
      });
    }
    const feeKobo = calculateFeeKobo(subtotalKobo, activeFeeConfig);
    return {
      ok: true,
      message: 'Quote calculated.',
      data: {
        eventId,
        items,
        subtotalKobo,
        feeKobo,
        totalKobo: subtotalKobo + feeKobo,
        feeSnapshotId: activeFeeConfig.id,
        feePercentageBps: activeFeeConfig.percentageBasisPoints,
      },
    };
  };

  const createOrder: PlatformContextValue['createOrder'] = (
    eventId,
    quantities,
    expectedTotalKobo,
    idempotencyKey
  ) => {
    if (!currentUser) {
      return { ok: false, code: 'AUTH_REQUIRED', message: 'Please sign in before purchasing tickets.' };
    }
    if (!currentUser.emailVerifiedAt) {
      return {
        ok: false,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Email verification via OTP is required before completing checkout (DEC-023).',
      };
    }

    const existingIdem = state.orders.find(
      (o) => o.idempotencyKey === idempotencyKey && o.userId === currentUser.id
    );
    if (existingIdem) {
      return { ok: true, message: 'Returned existing order for idempotency key.', data: existingIdem };
    }

    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    if (ev.status !== 'published') {
      return {
        ok: false,
        code: 'EVENT_NOT_PURCHASABLE',
        message: `Tickets cannot be purchased while event status is "${ev.status}".`,
      };
    }

    const quoteRes = getQuote(eventId, quantities);
    if (!quoteRes.ok || !quoteRes.data || quoteRes.data.items.length === 0) {
      return { ok: false, message: 'Select at least one ticket to continue.' };
    }
    const quote = quoteRes.data;

    if (quote.totalKobo !== expectedTotalKobo) {
      return {
        ok: false,
        code: 'PRICE_CHANGED',
        message: 'Pricing or platform fee changed during checkout. Please review the updated total and confirm.',
      };
    }

    const totalRequestedQty = quote.items.reduce((acc, i) => acc + i.quantity, 0);
    if (totalRequestedQty > DEFAULT_PER_ORDER_LIMIT) {
      return {
        ok: false,
        code: 'PER_ORDER_LIMIT_EXCEEDED',
        message: `Maximum ${DEFAULT_PER_ORDER_LIMIT} tickets allowed per order.`,
      };
    }

    // Check per-customer event cap (DEC-017)
    const priorCustomerEventQty = state.orders
      .filter(
        (o) =>
          o.userId === currentUser.id &&
          o.eventId === eventId &&
          (o.status === 'confirmed' || o.status === 'completed' || o.status === 'pending')
      )
      .reduce((sum, o) => sum + o.items.reduce((s, l) => s + l.quantity, 0), 0);

    if (priorCustomerEventQty + totalRequestedQty > DEFAULT_PER_CUSTOMER_EVENT_LIMIT) {
      return {
        ok: false,
        code: 'PER_CUSTOMER_LIMIT_EXCEEDED',
        message: `Per-customer cap of ${DEFAULT_PER_CUSTOMER_EVENT_LIMIT} tickets reached for this event.`,
      };
    }

    // Atomic inventory check
    for (const line of quote.items) {
      const tier = ev.tiers.find((t) => t.id === line.tierId);
      if (!tier) return { ok: false, message: 'Ticket tier unavailable.' };
      if (line.quantity > tier.maxPerOrder) {
        return {
          ok: false,
          message: `${tier.name} permits at most ${tier.maxPerOrder} tickets per order.`,
        };
      }
      const available = tier.capacity - tier.soldCount - tier.reservedCount;
      if (line.quantity > available) {
        return {
          ok: false,
          code: 'INSUFFICIENT_INVENTORY',
          message: `Only ${available} ticket(s) remaining for ${tier.name}.`,
        };
      }
    }

    const isFreeOrder = quote.totalKobo === 0;
    const orderId = `ord-${Date.now()}`;
    const newOrder: Order = {
      id: orderId,
      userId: currentUser.id,
      eventId: ev.id,
      eventTitle: ev.title,
      items: quote.items,
      subtotalKobo: quote.subtotalKobo,
      feeKobo: quote.feeKobo,
      totalKobo: quote.totalKobo,
      feeSnapshotId: quote.feeSnapshotId,
      feePercentageBps: quote.feePercentageBps,
      currency: 'NGN',
      status: isFreeOrder ? 'confirmed' : 'pending',
      paymentStatus: isFreeOrder ? 'not_required' : 'pending',
      refundStatus: 'none',
      refundedAmountKobo: 0,
      reservationExpiresAt: new Date(Date.now() + RESERVATION_DURATION_MS).toISOString(),
      idempotencyKey,
      createdAt: nowIso(),
      confirmedAt: isFreeOrder ? nowIso() : undefined,
    };

    const issuedTickets: Ticket[] = [];
    if (isFreeOrder) {
      for (const line of quote.items) {
        for (let i = 0; i < line.quantity; i += 1) {
          const tId = `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const { credentialCode, signature } = buildSignedCredential(tId, ev.id);
          issuedTickets.push({
            id: tId,
            orderId,
            eventId: ev.id,
            tierId: line.tierId,
            tierName: line.tierName,
            userId: currentUser.id,
            holderName: currentUser.name,
            credentialCode,
            signature,
            status: 'issued',
            createdAt: nowIso(),
          });
        }
      }
    }

    const confirmationEmail: SimulatedEmail | null = isFreeOrder
      ? {
          id: `eml-${Date.now()}`,
          toEmail: currentUser.email,
          subject: `Order Confirmed: ${ev.title}`,
          body: `Your free order ${orderId} is confirmed with ${issuedTickets.length} QR ticket(s) issued.`,
          category: 'order',
          createdAt: nowIso(),
          read: false,
        }
      : null;

    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id !== ev.id
          ? e
          : {
              ...e,
              tiers: e.tiers.map((tier) => {
                const line = quote.items.find((i) => i.tierId === tier.id);
                if (!line) return tier;
                return isFreeOrder
                  ? { ...tier, soldCount: tier.soldCount + line.quantity }
                  : { ...tier, reservedCount: tier.reservedCount + line.quantity };
              }),
            }
      ),
      orders: [newOrder, ...prev.orders],
      tickets: [...issuedTickets, ...prev.tickets],
      emails: confirmationEmail ? [confirmationEmail, ...prev.emails] : prev.emails,
    }));

    return {
      ok: true,
      message: isFreeOrder
        ? 'Free order confirmed! Your QR tickets are ready.'
        : 'Tickets reserved for 10 minutes. Complete payment to issue tickets.',
      data: newOrder,
    };
  };

  const initiatePayment: PlatformContextValue['initiatePayment'] = (orderId) => {
    const ord = state.orders.find((o) => o.id === orderId);
    if (!ord) return { ok: false, message: 'Order not found.' };
    if (ord.status !== 'pending') {
      return { ok: false, message: `Order is already ${ord.status}.` };
    }
    const attempt: PaymentAttempt = {
      id: `pay-${Date.now()}`,
      orderId,
      reference: `PSK_360_${Date.now().toString(36).toUpperCase()}`,
      provider: 'paystack_sandbox',
      amountKobo: ord.totalKobo,
      status: 'processing',
      createdAt: nowIso(),
    };
    const graceIso = new Date(Date.now() + PAYMENT_GRACE_MS).toISOString();
    setState((prev) => ({
      ...prev,
      orders: prev.orders.map((o) =>
        o.id === orderId
          ? { ...o, paymentStatus: 'processing', paymentGraceUntil: graceIso }
          : o
      ),
      paymentAttempts: [attempt, ...prev.paymentAttempts],
    }));
    return { ok: true, message: 'Paystack checkout initialized.', data: attempt };
  };

  const processPaystackWebhook: PlatformContextValue['processPaystackWebhook'] = (
    orderId,
    reference,
    outcome
  ) => {
    // Webhook deduplication check
    if (outcome !== 'failed' && state.processedWebhookRefs.includes(reference)) {
      const existing = state.orders.find((o) => o.id === orderId);
      return {
        ok: true,
        message: 'Duplicate webhook ignored cleanly (idempotent verification).',
        data: existing,
      };
    }

    const ord = state.orders.find((o) => o.id === orderId);
    if (!ord) return { ok: false, message: 'Order not found.' };
    const ev = state.events.find((e) => e.id === ord.eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    const buyer = state.users.find((u) => u.id === ord.userId);

    if (outcome === 'failed') {
      setState((prev) => ({
        ...prev,
        orders: prev.orders.map((o) =>
          o.id === orderId ? { ...o, paymentStatus: 'failed' } : o
        ),
        paymentAttempts: prev.paymentAttempts.map((p) =>
          p.reference === reference
            ? { ...p, status: 'failed', gatewayResponse: 'Declined by issuing bank', verifiedAt: nowIso() }
            : p
        ),
      }));
      return { ok: false, message: 'Payment failed. Inventory remains held until timer expires.' };
    }

    // Handle cancelled event -> automatic 100% full refund (DEC-022)
    if (ev.status === 'cancelled') {
      const refund: RefundRecord = {
        id: `ref-${Date.now()}`,
        orderId: ord.id,
        eventId: ev.id,
        userId: ord.userId,
        reason: 'technical_fault',
        ticketAmountKobo: ord.subtotalKobo,
        feeAmountKobo: ord.feeKobo,
        totalRefundKobo: ord.totalKobo,
        status: 'succeeded',
        providerRef: `PSK_REF_${Date.now()}`,
        note: 'Automatic 100% refund: payment captured after event cancellation.',
        createdAt: nowIso(),
        submittedAt: nowIso(),
        completedAt: nowIso(),
      };
      setState((prev) => ({
        ...prev,
        processedWebhookRefs: [...prev.processedWebhookRefs, reference],
        orders: prev.orders.map((o) =>
          o.id === orderId
            ? {
                ...o,
                status: 'unfulfillable_late_payment',
                paymentStatus: 'successful',
                refundStatus: 'full',
                refundedAmountKobo: ord.totalKobo,
              }
            : o
        ),
        refunds: [refund, ...prev.refunds],
      }));
      return {
        ok: false,
        code: 'AUTO_REFUND_CANCELLED_EVENT',
        message: 'Event was cancelled; 100% automatic full refund issued.',
      };
    }

    // Late payment recovery path (DEC-022)
    const isExpired = ord.status === 'expired' || outcome === 'late_success';
    let canFulfill = true;
    if (isExpired) {
      for (const line of ord.items) {
        const tier = ev.tiers.find((t) => t.id === line.tierId);
        const available = tier ? tier.capacity - tier.soldCount - tier.reservedCount : 0;
        if (available < line.quantity) {
          canFulfill = false;
          break;
        }
      }
    }

    if (isExpired && !canFulfill) {
      // Unfulfillable late payment -> automatic 100% refund (subtotal + fee)
      const refundId = `ref-${Date.now()}`;
      const jg = `jg-late-${ord.id}`;
      const lateRefund: RefundRecord = {
        id: refundId,
        orderId: ord.id,
        eventId: ev.id,
        userId: ord.userId,
        reason: 'technical_fault',
        ticketAmountKobo: ord.subtotalKobo,
        feeAmountKobo: ord.feeKobo,
        totalRefundKobo: ord.totalKobo,
        status: 'succeeded',
        providerRef: `PSK_REF_${Date.now()}`,
        note: 'Automatic 100% full refund (Ticket + Fee): late payment arrived after reservation expired and tier sold out (DEC-022).',
        createdAt: nowIso(),
        submittedAt: nowIso(),
        completedAt: nowIso(),
      };
      const lateLedger: LedgerEntry[] = [
        {
          id: `led-${Date.now()}-1`,
          journalGroupId: jg,
          eventId: ev.id,
          orderId: ord.id,
          account: 'platform_clearing_asset',
          debitKobo: ord.totalKobo,
          creditKobo: 0,
          description: `Late payment captured (${ord.id})`,
          createdAt: nowIso(),
        },
        {
          id: `led-${Date.now()}-2`,
          journalGroupId: jg,
          eventId: ev.id,
          orderId: ord.id,
          refundId,
          account: 'refund_liability',
          debitKobo: 0,
          creditKobo: ord.totalKobo,
          description: `100% auto-refund obligation (${ord.id})`,
          createdAt: nowIso(),
        },
        {
          id: `led-${Date.now()}-3`,
          journalGroupId: `${jg}-settle`,
          eventId: ev.id,
          orderId: ord.id,
          refundId,
          account: 'refund_liability',
          debitKobo: ord.totalKobo,
          creditKobo: 0,
          description: `100% late payment refund settled (${refundId})`,
          createdAt: nowIso(),
        },
        {
          id: `led-${Date.now()}-4`,
          journalGroupId: `${jg}-settle`,
          eventId: ev.id,
          orderId: ord.id,
          refundId,
          account: 'platform_clearing_asset',
          debitKobo: 0,
          creditKobo: ord.totalKobo,
          description: `Cash returned to customer via Paystack (${refundId})`,
          createdAt: nowIso(),
        },
      ];
      setState((prev) => ({
        ...prev,
        processedWebhookRefs: [...prev.processedWebhookRefs, reference],
        orders: prev.orders.map((o) =>
          o.id === orderId
            ? {
                ...o,
                status: 'unfulfillable_late_payment',
                paymentStatus: 'successful',
                refundStatus: 'full',
                refundedAmountKobo: ord.totalKobo,
              }
            : o
        ),
        paymentAttempts: prev.paymentAttempts.map((p) =>
          p.reference === reference
            ? { ...p, status: 'successful', gatewayResponse: 'Late payment captured -> auto-refunded', verifiedAt: nowIso() }
            : p
        ),
        refunds: [lateRefund, ...prev.refunds],
        ledgerEntries: [...prev.ledgerEntries, ...lateLedger],
        emails: buyer
          ? [
              {
                id: `eml-${Date.now()}`,
                toEmail: buyer.email,
                subject: `100% Full Refund Issued: ${ev.title}`,
                body: `Your payment arrived after your reservation expired and tickets sold out. A 100% refund of ${formatNaira(ord.totalKobo)} has been processed automatically.`,
                category: 'refund',
                createdAt: nowIso(),
                read: false,
              },
              ...prev.emails,
            ]
          : prev.emails,
      }));
      return {
        ok: false,
        code: 'UNFULFILLABLE_LATE_PAYMENT',
        message: 'Reservation expired and tickets sold out. Automatic 100% full refund executed.',
      };
    }

    // Confirmed path (including reclaimed inventory for late payment while stock available)
    const issuedTickets: Ticket[] = [];
    for (const line of ord.items) {
      for (let i = 0; i < line.quantity; i += 1) {
        const tId = `tkt-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`;
        const { credentialCode, signature } = buildSignedCredential(tId, ev.id);
        issuedTickets.push({
          id: tId,
          orderId: ord.id,
          eventId: ev.id,
          tierId: line.tierId,
          tierName: line.tierName,
          userId: ord.userId,
          holderName: buyer?.name || 'Ticket Holder',
          credentialCode,
          signature,
          status: 'issued',
          createdAt: nowIso(),
        });
      }
    }

    const preCapPct = activeSettlementConfig.preEventCapPercent;
    const prePayableKobo = Math.round((ord.subtotalKobo * preCapPct) / 100);
    const reserveKobo = ord.subtotalKobo - prePayableKobo;
    const jg = `jg-${ord.id}`;

    const newLedger: LedgerEntry[] = [
      {
        id: `led-${Date.now()}-1`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        account: 'platform_clearing_asset',
        debitKobo: ord.totalKobo,
        creditKobo: 0,
        description: `Verified Paystack payment (${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-2`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        account: 'platform_fee_revenue',
        debitKobo: 0,
        creditKobo: ord.feeKobo,
        description: `Platform fee (${ord.feePercentageBps / 100}%, ${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-3`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        account: 'organizer_payable_liability',
        debitKobo: 0,
        creditKobo: prePayableKobo,
        description: `Organizer pre-event payable (${preCapPct}%, ${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-4`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        account: 'organizer_reserve_liability',
        debitKobo: 0,
        creditKobo: reserveKobo,
        description: `Organizer post-event reserve (${100 - preCapPct}%, ${ord.id})`,
        createdAt: nowIso(),
      },
    ];

    const updatedOrder: Order = {
      ...ord,
      status: 'confirmed',
      paymentStatus: 'successful',
      confirmedAt: nowIso(),
    };

    setState((prev) => ({
      ...prev,
      processedWebhookRefs: [...prev.processedWebhookRefs, reference],
      events: prev.events.map((e) =>
        e.id !== ev.id
          ? e
          : {
              ...e,
              tiers: e.tiers.map((tier) => {
                const line = ord.items.find((i) => i.tierId === tier.id);
                if (!line) return tier;
                const decrementReserved = ord.status === 'pending' ? line.quantity : 0;
                return {
                  ...tier,
                  reservedCount: Math.max(0, tier.reservedCount - decrementReserved),
                  soldCount: tier.soldCount + line.quantity,
                };
              }),
            }
      ),
      orders: prev.orders.map((o) => (o.id === orderId ? updatedOrder : o)),
      paymentAttempts: prev.paymentAttempts.map((p) =>
        p.reference === reference
          ? {
              ...p,
              status: 'successful',
              gatewayResponse: isExpired
                ? 'Late payment reclaimed available inventory'
                : 'Verified via Paystack Webhook',
              verifiedAt: nowIso(),
            }
          : p
      ),
      tickets: [...issuedTickets, ...prev.tickets],
      ledgerEntries: [...prev.ledgerEntries, ...newLedger],
      emails: buyer
        ? [
            {
              id: `eml-${Date.now()}`,
              toEmail: buyer.email,
              subject: `Tickets Issued: ${ev.title}`,
              body: `Payment of ${formatNaira(ord.totalKobo)} verified. ${issuedTickets.length} QR ticket(s) are now available in your Ticket Wallet.`,
              category: 'order',
              createdAt: nowIso(),
              read: false,
            },
            ...prev.emails,
          ]
        : prev.emails,
    }));

    return {
      ok: true,
      message: isExpired
        ? 'Late payment arrived after hold expiry; inventory reclaimed and QR tickets issued!'
        : 'Payment verified! QR tickets issued.',
      data: updatedOrder,
    };
  };

  const cancelPendingOrder: PlatformContextValue['cancelPendingOrder'] = (orderId) => {
    const ord = state.orders.find((o) => o.id === orderId);
    if (!ord || ord.status !== 'pending') {
      return { ok: false, message: 'Only pending checkout orders can be cancelled.' };
    }
    setState((prev) => ({
      ...prev,
      orders: prev.orders.map((o) =>
        o.id === orderId ? { ...o, status: 'cancelled', paymentStatus: 'abandoned' } : o
      ),
      events: prev.events.map((e) =>
        e.id !== ord.eventId
          ? e
          : {
              ...e,
              tiers: e.tiers.map((tier) => {
                const line = ord.items.find((i) => i.tierId === tier.id);
                return line
                  ? { ...tier, reservedCount: Math.max(0, tier.reservedCount - line.quantity) }
                  : tier;
              }),
            }
      ),
    }));
    return { ok: true, message: 'Reservation released back to inventory.' };
  };

  const claimRescheduleRefund: PlatformContextValue['claimRescheduleRefund'] = (orderId) => {
    if (!currentUser) return { ok: false, message: 'Sign in required.' };
    const ord = state.orders.find((o) => o.id === orderId && o.userId === currentUser.id);
    if (!ord || ord.status !== 'confirmed' || ord.refundStatus !== 'none') {
      return { ok: false, message: 'Order is not eligible for a rescheduling refund.' };
    }
    const ev = state.events.find((e) => e.id === ord.eventId);
    if (!ev || !ev.rescheduleRefundDeadline || Date.parse(ev.rescheduleRefundDeadline) < Date.now()) {
      return { ok: false, message: 'The 7-day rescheduling refund window has closed.' };
    }

    const refundId = `ref-${Date.now()}`;
    const refund: RefundRecord = {
      id: refundId,
      orderId: ord.id,
      eventId: ev.id,
      userId: currentUser.id,
      reason: 'rescheduled',
      ticketAmountKobo: ord.subtotalKobo,
      feeAmountKobo: 0, // Platform fee retained per DEC-005
      totalRefundKobo: ord.subtotalKobo,
      status: 'succeeded',
      providerRef: `PSK_REF_${Date.now()}`,
      note: 'Customer claimed 7-day rescheduled event refund (ticket subtotal refunded; platform fee retained).',
      createdAt: nowIso(),
      submittedAt: nowIso(),
      completedAt: nowIso(),
    };

    const prePct = activeSettlementConfig.preEventCapPercent;
    const preDeduct = Math.round((ord.subtotalKobo * prePct) / 100);
    const resDeduct = ord.subtotalKobo - preDeduct;
    const jg = `jg-ref-${refundId}`;
    const refLedger: LedgerEntry[] = [
      {
        id: `led-${Date.now()}-1`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        refundId,
        account: 'organizer_payable_liability',
        debitKobo: preDeduct,
        creditKobo: 0,
        description: `Reverse organizer payable (${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-2`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        refundId,
        account: 'organizer_reserve_liability',
        debitKobo: resDeduct,
        creditKobo: 0,
        description: `Reverse organizer reserve (${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-3`,
        journalGroupId: jg,
        eventId: ev.id,
        orderId: ord.id,
        refundId,
        account: 'platform_clearing_asset',
        debitKobo: 0,
        creditKobo: ord.subtotalKobo,
        description: `Reschedule refund disbursed to customer (${refundId})`,
        createdAt: nowIso(),
      },
    ];

    setState((prev) => ({
      ...prev,
      orders: prev.orders.map((o) =>
        o.id === ord.id
          ? { ...o, refundStatus: 'full', refundedAmountKobo: ord.subtotalKobo }
          : o
      ),
      tickets: prev.tickets.map((t) =>
        t.orderId === ord.id
          ? { ...t, status: 'revoked', revokedReason: 'Rescheduled event refund claimed' }
          : t
      ),
      refunds: [refund, ...prev.refunds],
      ledgerEntries: [...prev.ledgerEntries, ...refLedger],
    }));

    return {
      ok: true,
      message: `Ticket face value (${formatNaira(ord.subtotalKobo)}) refunded; platform fee retained per policy. Tickets revoked.`,
      data: refund,
    };
  };

  const submitSupportCase: PlatformContextValue['submitSupportCase'] = (
    subject,
    message,
    orderId,
    eventId
  ) => {
    if (!currentUser) return { ok: false, message: 'Sign in required.' };
    if (!subject.trim() || !message.trim()) {
      return { ok: false, message: 'Subject and description are required.' };
    }
    const created: SupportCase = {
      id: `sup-${Date.now()}`,
      userId: currentUser.id,
      userEmail: currentUser.email,
      orderId,
      eventId,
      subject: subject.trim(),
      message: message.trim(),
      status: 'open',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    setState((prev) => ({ ...prev, supportCases: [created, ...prev.supportCases] }));
    return { ok: true, message: 'Support request submitted.', data: created };
  };

  const resolveNuban: PlatformContextValue['resolveNuban'] = (bankCode, accountNumber, expectedName) => {
    const bankName =
      bankCode === '058'
        ? 'Guaranty Trust Bank (GTBank)'
        : bankCode === '044'
          ? 'Access Bank'
          : bankCode === '057'
            ? 'Zenith Bank'
            : 'Nigerian Commercial Bank';
    if (!/^\d{10}$/.test(accountNumber)) {
      return { ok: false, resolvedName: '', bankName, matches: false };
    }
    // Deterministic sandbox name resolution: ends with '999' triggers mismatch test
    if (accountNumber.endsWith('999')) {
      return {
        ok: true,
        resolvedName: 'UNRELATED THIRD PARTY LTD',
        bankName,
        matches: false,
      };
    }
    const resolvedName = (expectedName || 'VERIFIED ACCOUNT HOLDER').toUpperCase().trim();
    return { ok: true, resolvedName, bankName, matches: true };
  };

  const submitOrganizerApplication: PlatformContextValue['submitOrganizerApplication'] = (payload) => {
    if (!currentUser) return { ok: false, message: 'Sign in required.' };
    const newApp: OrganizerApplication = {
      ...payload,
      id: `app-${Date.now()}`,
      userId: currentUser.id,
      status: 'submitted',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    setState((prev) => ({
      ...prev,
      organizerApplications: [newApp, ...prev.organizerApplications],
      emails: [
        {
          id: `eml-${Date.now()}`,
          toEmail: currentUser.email,
          subject: 'Organizer Application Submitted',
          body: 'Your application is queued for identity verification and administrative review. Submission alone does not activate organizer privileges.',
          category: 'event_update',
          createdAt: nowIso(),
          read: false,
        },
        ...prev.emails,
      ],
    }));
    return {
      ok: true,
      message: 'Application submitted for admin review. Privileges activate only upon approval.',
      data: newApp,
    };
  };

  const createEventDraft: PlatformContextValue['createEventDraft'] = (payload) => {
    if (!currentUser || !currentUser.roles.includes('organizer') || currentUser.organizerStatus !== 'active') {
      return { ok: false, message: 'Approved organizer privileges required.' };
    }
    const eventId = `evt-${Date.now()}`;
    const orgApp = state.organizerApplications.find(
      (a) => a.userId === currentUser.id && a.status === 'approved'
    );
    const created: EventItem = {
      id: eventId,
      organizerId: currentUser.id,
      organizerName: orgApp?.businessName || orgApp?.legalName || currentUser.name,
      title: payload.title.trim(),
      slug: payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      description: payload.description.trim(),
      faq: payload.faq.trim(),
      category: payload.category,
      city: payload.city,
      venue: payload.venue.trim(),
      timezone: 'Africa/Lagos',
      startAt: payload.startAt,
      endAt: payload.endAt,
      coverImage: payload.coverImage,
      status: 'draft',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      tiers: payload.tiers.map((t, idx) => ({
        id: `tier-${Date.now()}-${idx}`,
        eventId,
        name: t.name.trim(),
        description: t.description.trim(),
        priceKobo: t.priceKobo,
        capacity: t.capacity,
        soldCount: 0,
        reservedCount: 0,
        maxPerOrder: Math.min(DEFAULT_PER_ORDER_LIMIT, Math.max(1, t.maxPerOrder)),
        salesStartAt: nowIso(),
        salesEndAt: payload.startAt,
        isActive: true,
      })),
    };
    setState((prev) => ({ ...prev, events: [created, ...prev.events] }));
    return { ok: true, message: 'Event draft created. Submit for admin review when ready.', data: created };
  };

  const updateEventLowRisk: PlatformContextValue['updateEventLowRisk'] = (eventId, updates) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev) return { ok: false, message: 'Event not found or unauthorized.' };
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId
          ? {
              ...e,
              description: updates.description,
              faq: updates.faq,
              coverImage: updates.coverImage ?? e.coverImage,
              updatedAt: nowIso(),
            }
          : e
      ),
    }));
    return { ok: true, message: 'Low-risk event details updated directly (DEC-012).' };
  };

  const submitEventForReview: PlatformContextValue['submitEventForReview'] = (eventId) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev || (ev.status !== 'draft' && ev.status !== 'changes_requested')) {
      return { ok: false, message: 'Only draft or revision-requested events can be submitted.' };
    }
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId ? { ...e, status: 'pending_review', updatedAt: nowIso() } : e
      ),
    }));
    return { ok: true, message: 'Event submitted for mandatory administrative approval.' };
  };

  const publishApprovedEvent: PlatformContextValue['publishApprovedEvent'] = (eventId) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev || ev.status !== 'approved') {
      return { ok: false, message: 'Only admin-approved events can be published (DEC-027).' };
    }
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId ? { ...e, status: 'published', updatedAt: nowIso() } : e
      ),
    }));
    return { ok: true, message: 'Event published! Now visible on the public marketplace.' };
  };

  const requestEventReschedule: PlatformContextValue['requestEventReschedule'] = (eventId, payload) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev) return { ok: false, message: 'Event not found.' };
    const req: EventChangeRequest = {
      id: `chg-${Date.now()}`,
      eventId,
      organizerId: currentUser.id,
      type: 'reschedule',
      reason: payload.reason,
      proposedStartAt: payload.proposedStartAt,
      proposedEndAt: payload.proposedEndAt,
      proposedVenue: payload.proposedVenue,
      proposedCity: payload.proposedCity,
      status: 'pending',
      createdAt: nowIso(),
    };
    setState((prev) => ({ ...prev, changeRequests: [req, ...prev.changeRequests] }));
    return {
      ok: true,
      message: 'Rescheduling request submitted for admin approval (DEC-012).',
    };
  };

  const cancelOrRequestEventCancel: PlatformContextValue['cancelOrRequestEventCancel'] = (
    eventId,
    reason
  ) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev) return { ok: false, message: 'Event not found.' };
    const totalSold = ev.tiers.reduce((sum, t) => sum + t.soldCount, 0);
    if (totalSold === 0) {
      setState((prev) => ({
        ...prev,
        events: prev.events.map((e) =>
          e.id === eventId ? { ...e, status: 'cancelled', updatedAt: nowIso() } : e
        ),
        auditLogs: [
          appendAudit(
            prev,
            currentUser,
            'EVENT_DIRECTLY_CANCELLED_ZERO_SALES',
            'event',
            eventId,
            reason,
            ev.status,
            'cancelled'
          ),
          ...prev.auditLogs,
        ],
      }));
      return { ok: true, message: 'Event cancelled directly (0 tickets sold, DEC-021).' };
    }
    const req: EventChangeRequest = {
      id: `chg-${Date.now()}`,
      eventId,
      organizerId: currentUser.id,
      type: 'cancellation',
      reason,
      status: 'pending',
      createdAt: nowIso(),
    };
    setState((prev) => ({ ...prev, changeRequests: [req, ...prev.changeRequests] }));
    return {
      ok: true,
      message:
        'Cancellation request submitted for administrative approval because tickets have already been sold (DEC-021).',
    };
  };

  const createScannerPin: PlatformContextValue['createScannerPin'] = (eventId, label, hoursValid) => {
    if (!currentUser) return { ok: false, message: 'Authentication required.' };
    const ev = state.events.find((e) => e.id === eventId && e.organizerId === currentUser.id);
    if (!ev) return { ok: false, message: 'Event not found or unauthorized.' };
    const pinCode = String(Math.floor(1000 + Math.random() * 9000));
    const pin: ScannerPin = {
      id: `pin-${Date.now()}`,
      eventId,
      label: label.trim() || 'Gate Usher Team',
      pinCode,
      expiresAt: new Date(Date.now() + hoursValid * 3600000).toISOString(),
      createdBy: currentUser.id,
      createdAt: nowIso(),
      revoked: false,
    };
    setState((prev) => ({ ...prev, scannerPins: [pin, ...prev.scannerPins] }));
    return { ok: true, message: `Gate Scanner PIN ${pinCode} generated.`, data: pin };
  };

  const revokeScannerPin: PlatformContextValue['revokeScannerPin'] = (pinId) => {
    setState((prev) => ({
      ...prev,
      scannerPins: prev.scannerPins.map((p) => (p.id === pinId ? { ...p, revoked: true } : p)),
    }));
    return { ok: true, message: 'Scanner PIN revoked.' };
  };

  const authenticateScannerPin: PlatformContextValue['authenticateScannerPin'] = (eventId, pinCode) => {
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    const pin = state.scannerPins.find(
      (p) =>
        p.eventId === eventId &&
        p.pinCode === pinCode.trim() &&
        !p.revoked &&
        Date.parse(p.expiresAt) > Date.now()
    );
    if (!pin) {
      return { ok: false, message: 'Invalid, revoked, or expired Gate Scanner PIN.' };
    }
    return { ok: true, message: 'Scanner session active.', data: { event: ev, pinLabel: pin.label } };
  };

  const checkInTicket: PlatformContextValue['checkInTicket'] = (
    eventId,
    credentialCode,
    operatorLabel
  ) => {
    const clean = credentialCode.trim().toUpperCase();
    const ticket = state.tickets.find(
      (t) => t.eventId === eventId && t.credentialCode.toUpperCase() === clean
    );
    if (!ticket) {
      return { ok: false, code: 'INVALID_TICKET', message: 'Ticket credential not found for this event.' };
    }
    if (ticket.status === 'revoked') {
      return {
        ok: false,
        code: 'TICKET_REVOKED',
        message: `Ticket REVOKED (${ticket.revokedReason || 'Refunded or cancelled'}). Deny entry.`,
        data: ticket,
      };
    }
    if (ticket.status === 'checked_in') {
      return {
        ok: false,
        code: 'ALREADY_REDEEMED',
        message: `ALREADY REDEEMED at ${new Date(ticket.checkedInAt || '').toLocaleTimeString()} by ${ticket.checkedInBy}.`,
        data: ticket,
      };
    }
    const updated: Ticket = {
      ...ticket,
      status: 'checked_in',
      checkedInAt: nowIso(),
      checkedInBy: operatorLabel,
    };
    setState((prev) => ({
      ...prev,
      tickets: prev.tickets.map((t) => (t.id === ticket.id ? updated : t)),
    }));
    return {
      ok: true,
      code: 'VALID_CHECK_IN',
      message: `VALID CHECK-IN: ${updated.holderName} · ${updated.tierName}`,
      data: updated,
    };
  };

  const requireAdminPerm = (perm: AdminPermission): ActionResult => {
    if (!currentUser || !currentUser.roles.includes('admin')) {
      return { ok: false, message: 'Administrator role required.' };
    }
    if (!currentUser.adminPermissions.includes(perm)) {
      return { ok: false, message: `Missing granular permission: ${perm}` };
    }
    return { ok: true, message: 'Authorized' };
  };

  const verifyAdminStepUp: PlatformContextValue['verifyAdminStepUp'] = (password, totpCode) => {
    if (!currentUser || !currentUser.roles.includes('admin')) {
      return { ok: false, message: 'Admin authentication required.' };
    }
    if (currentUser.passwordHash !== simpleHash(password)) {
      return { ok: false, message: 'Admin password verification failed.' };
    }
    if (totpCode.trim() !== currentUser.totpSecret) {
      return { ok: false, message: 'Invalid 6-digit TOTP authenticator code.' };
    }
    return { ok: true, message: 'MFA step-up verified.' };
  };

  const adminReviewOrganizerApp: PlatformContextValue['adminReviewOrganizerApp'] = (
    appId,
    decision,
    note
  ) => {
    const auth = requireAdminPerm('users:manage');
    if (!auth.ok || !currentUser) return auth;
    const app = state.organizerApplications.find((a) => a.id === appId);
    if (!app) return { ok: false, message: 'Application not found.' };
    setState((prev) => ({
      ...prev,
      organizerApplications: prev.organizerApplications.map((a) =>
        a.id === appId
          ? {
              ...a,
              status: decision,
              reviewNote: note,
              reviewedBy: currentUser.id,
              reviewedAt: nowIso(),
              updatedAt: nowIso(),
            }
          : a
      ),
      users:
        decision === 'approved'
          ? prev.users.map((u) =>
              u.id === app.userId
                ? {
                    ...u,
                    roles: u.roles.includes('organizer') ? u.roles : [...u.roles, 'organizer'],
                    organizerStatus: 'active',
                  }
                : u
            )
          : prev.users,
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          `ORGANIZER_APPLICATION_${decision.toUpperCase()}`,
          'organizer_application',
          appId,
          note || 'Administrative review decision',
          app.status,
          decision
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: `Organizer application marked as ${decision}.` };
  };

  const adminReviewEvent: PlatformContextValue['adminReviewEvent'] = (eventId, decision, note) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId ? { ...e, status: decision, reviewNote: note, updatedAt: nowIso() } : e
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          `EVENT_${decision.toUpperCase()}`,
          'event',
          eventId,
          note || 'Event compliance review',
          ev.status,
          decision
        ),
        ...prev.auditLogs,
      ],
    }));
    return {
      ok: true,
      message:
        decision === 'approved'
          ? 'Event approved. Organizer may now trigger publication (DEC-027).'
          : `Event updated to ${decision}.`,
    };
  };

  const adminSuspendEvent: PlatformContextValue['adminSuspendEvent'] = (
    eventId,
    reason,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    if (!reason.trim()) return { ok: false, message: 'Mandatory suspension reason required (DEC-013).' };
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId
          ? {
              ...e,
              status: 'suspended',
              suspensionReason: reason.trim(),
              suspendedAt: nowIso(),
              updatedAt: nowIso(),
            }
          : e
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'EVENT_SUSPENDED',
          'event',
          eventId,
          reason.trim(),
          ev.status,
          'suspended'
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: 'Event suspended. New checkouts blocked immediately.' };
  };

  const adminReinstateEvent: PlatformContextValue['adminReinstateEvent'] = (
    eventId,
    reason,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev || ev.status !== 'suspended') return { ok: false, message: 'Event is not suspended.' };
    setState((prev) => ({
      ...prev,
      events: prev.events.map((e) =>
        e.id === eventId
          ? { ...e, status: 'published', suspensionReason: undefined, suspendedAt: undefined, updatedAt: nowIso() }
          : e
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'EVENT_REINSTATED',
          'event',
          eventId,
          reason || 'Administrative reinstatement',
          'suspended',
          'published'
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: 'Event reinstated to published status.' };
  };

  const executeEventCancellationAndRefunds = (
    prev: PlatformState,
    ev: EventItem,
    actor: User,
    reason: string
  ): PlatformState => {
    const affectedOrders = prev.orders.filter(
      (o) => o.eventId === ev.id && o.status === 'confirmed' && o.refundStatus === 'none'
    );
    const newRefunds: RefundRecord[] = [];
    const newLedger: LedgerEntry[] = [];
    const newEmails: SimulatedEmail[] = [];
    const prePct = activeSettlementConfig.preEventCapPercent;

    for (const ord of affectedOrders) {
      const refId = `ref-${Date.now()}-${ord.id.slice(-4)}`;
      newRefunds.push({
        id: refId,
        orderId: ord.id,
        eventId: ev.id,
        userId: ord.userId,
        reason: 'organizer_cancellation',
        ticketAmountKobo: ord.subtotalKobo,
        feeAmountKobo: 0, // Non-refundable platform fee under confirmed policy
        totalRefundKobo: ord.subtotalKobo,
        status: 'succeeded',
        providerRef: `PSK_REF_${refId}`,
        note: `Event cancelled (${reason}): ticket face value refunded; platform fee retained.`,
        createdAt: nowIso(),
        submittedAt: nowIso(),
        completedAt: nowIso(),
      });
      const preDeduct = Math.round((ord.subtotalKobo * prePct) / 100);
      const resDeduct = ord.subtotalKobo - preDeduct;
      const jg = `jg-cancel-${refId}`;
      newLedger.push(
        {
          id: `led-${Date.now()}-${refId}-1`,
          journalGroupId: jg,
          eventId: ev.id,
          orderId: ord.id,
          refundId: refId,
          account: 'organizer_payable_liability',
          debitKobo: preDeduct,
          creditKobo: 0,
          description: `Cancel clawback payable (${ord.id})`,
          createdAt: nowIso(),
        },
        {
          id: `led-${Date.now()}-${refId}-2`,
          journalGroupId: jg,
          eventId: ev.id,
          orderId: ord.id,
          refundId: refId,
          account: 'organizer_reserve_liability',
          debitKobo: resDeduct,
          creditKobo: 0,
          description: `Cancel clawback reserve (${ord.id})`,
          createdAt: nowIso(),
        },
        {
          id: `led-${Date.now()}-${refId}-3`,
          journalGroupId: jg,
          eventId: ev.id,
          orderId: ord.id,
          refundId: refId,
          account: 'platform_clearing_asset',
          debitKobo: 0,
          creditKobo: ord.subtotalKobo,
          description: `Cancellation ticket refund disbursed (${refId})`,
          createdAt: nowIso(),
        }
      );
      const u = prev.users.find((usr) => usr.id === ord.userId);
      if (u) {
        newEmails.push({
          id: `eml-${Date.now()}-${ord.id}`,
          toEmail: u.email,
          subject: `Event Cancelled & Refund Initiated: ${ev.title}`,
          body: `The event was cancelled. Your ticket face value of ${formatNaira(ord.subtotalKobo)} has been refunded (bank settlement takes 5–10 business days). Platform fee is non-refundable per policy.`,
          category: 'refund',
          createdAt: nowIso(),
          read: false,
        });
      }
    }

    return {
      ...prev,
      events: prev.events.map((e) =>
        e.id === ev.id ? { ...e, status: 'cancelled', updatedAt: nowIso() } : e
      ),
      orders: prev.orders.map((o) =>
        affectedOrders.some((ao) => ao.id === o.id)
          ? { ...o, refundStatus: 'full', refundedAmountKobo: o.subtotalKobo }
          : o
      ),
      tickets: prev.tickets.map((t) =>
        t.eventId === ev.id
          ? { ...t, status: 'revoked', revokedReason: `Event cancelled: ${reason}` }
          : t
      ),
      payouts: prev.payouts.map((p) =>
        p.eventId === ev.id && p.status !== 'paid'
          ? { ...p, status: 'cancelled', holdReason: 'Event cancelled' }
          : p
      ),
      refunds: [...newRefunds, ...prev.refunds],
      ledgerEntries: [...prev.ledgerEntries, ...newLedger],
      emails: [...newEmails, ...prev.emails],
      auditLogs: [
        appendAudit(
          prev,
          actor,
          'EVENT_CANCELLED_AND_REFUNDS_ORCHESTRATED',
          'event',
          ev.id,
          reason,
          ev.status,
          'cancelled'
        ),
        ...prev.auditLogs,
      ],
    };
  };

  const adminCancelEvent: PlatformContextValue['adminCancelEvent'] = (
    eventId,
    reason,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const ev = state.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };
    setState((prev) => executeEventCancellationAndRefunds(prev, ev, currentUser, reason));
    return {
      ok: true,
      message: 'Event cancelled, tickets revoked, payouts frozen, and ticket-price refunds triggered.',
    };
  };

  const adminApproveReschedule: PlatformContextValue['adminApproveReschedule'] = (
    reqId,
    approve,
    note
  ) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const req = state.changeRequests.find((r) => r.id === reqId && r.type === 'reschedule');
    if (!req) return { ok: false, message: 'Reschedule request not found.' };
    setState((prev) => ({
      ...prev,
      changeRequests: prev.changeRequests.map((r) =>
        r.id === reqId
          ? {
              ...r,
              status: approve ? 'approved' : 'rejected',
              reviewedBy: currentUser.id,
              reviewedAt: nowIso(),
            }
          : r
      ),
      events: approve
        ? prev.events.map((e) =>
            e.id === req.eventId
              ? {
                  ...e,
                  startAt: req.proposedStartAt || e.startAt,
                  endAt: req.proposedEndAt || e.endAt,
                  venue: req.proposedVenue || e.venue,
                  city: req.proposedCity || e.city,
                  rescheduledAt: nowIso(),
                  rescheduleRefundDeadline: addDaysIso(7),
                  updatedAt: nowIso(),
                }
              : e
          )
        : prev.events,
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          approve ? 'RESCHEDULE_APPROVED' : 'RESCHEDULE_REJECTED',
          'event',
          req.eventId,
          note || req.reason
        ),
        ...prev.auditLogs,
      ],
    }));
    return {
      ok: true,
      message: approve
        ? 'Reschedule approved and 7-day customer refund window activated (DEC-005).'
        : 'Reschedule request rejected.',
    };
  };

  const adminApproveCancellationRequest: PlatformContextValue['adminApproveCancellationRequest'] = (
    reqId,
    approve,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('events:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const req = state.changeRequests.find((r) => r.id === reqId && r.type === 'cancellation');
    if (!req) return { ok: false, message: 'Cancellation request not found.' };
    const ev = state.events.find((e) => e.id === req.eventId);
    if (!ev) return { ok: false, message: 'Event not found.' };

    setState((prev) => {
      const updatedReqState: PlatformState = {
        ...prev,
        changeRequests: prev.changeRequests.map((r) =>
          r.id === reqId
            ? {
                ...r,
                status: approve ? 'approved' : 'rejected',
                reviewedBy: currentUser.id,
                reviewedAt: nowIso(),
              }
            : r
        ),
      };
      return approve
        ? executeEventCancellationAndRefunds(updatedReqState, ev, currentUser, req.reason)
        : updatedReqState;
    });
    return {
      ok: true,
      message: approve ? 'Cancellation approved and customer refunds initiated.' : 'Cancellation request rejected.',
    };
  };

  const adminProcessDiscretionaryRefund: PlatformContextValue['adminProcessDiscretionaryRefund'] = (
    orderId,
    reason,
    note,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('finance:refund:process');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const ord = state.orders.find((o) => o.id === orderId && o.status === 'confirmed');
    if (!ord || ord.refundStatus !== 'none') {
      return { ok: false, message: 'Order is not eligible for refund.' };
    }
    const includeFee = reason === 'technical_fault';
    const refundAmount = includeFee ? ord.totalKobo : ord.subtotalKobo;
    const refId = `ref-${Date.now()}`;
    const refund: RefundRecord = {
      id: refId,
      orderId: ord.id,
      eventId: ord.eventId,
      userId: ord.userId,
      reason,
      ticketAmountKobo: ord.subtotalKobo,
      feeAmountKobo: includeFee ? ord.feeKobo : 0,
      totalRefundKobo: refundAmount,
      status: 'succeeded',
      providerRef: `PSK_REF_${refId}`,
      note,
      createdAt: nowIso(),
      submittedAt: nowIso(),
      completedAt: nowIso(),
    };
    const prePct = activeSettlementConfig.preEventCapPercent;
    const preDeduct = Math.round((ord.subtotalKobo * prePct) / 100);
    const resDeduct = ord.subtotalKobo - preDeduct;
    const jg = `jg-admin-ref-${refId}`;
    const ledger: LedgerEntry[] = [
      {
        id: `led-${Date.now()}-1`,
        journalGroupId: jg,
        eventId: ord.eventId,
        orderId: ord.id,
        refundId: refId,
        account: 'organizer_payable_liability',
        debitKobo: preDeduct,
        creditKobo: 0,
        description: `Refund reversal payable (${ord.id})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-2`,
        journalGroupId: jg,
        eventId: ord.eventId,
        orderId: ord.id,
        refundId: refId,
        account: 'organizer_reserve_liability',
        debitKobo: resDeduct,
        creditKobo: 0,
        description: `Refund reversal reserve (${ord.id})`,
        createdAt: nowIso(),
      },
      ...(includeFee && ord.feeKobo > 0
        ? [
            {
              id: `led-${Date.now()}-fee`,
              journalGroupId: jg,
              eventId: ord.eventId,
              orderId: ord.id,
              refundId: refId,
              account: 'platform_fee_revenue' as const,
              debitKobo: ord.feeKobo,
              creditKobo: 0,
              description: `Technical fault fee absorbed (${ord.id})`,
              createdAt: nowIso(),
            },
          ]
        : []),
      {
        id: `led-${Date.now()}-3`,
        journalGroupId: jg,
        eventId: ord.eventId,
        orderId: ord.id,
        refundId: refId,
        account: 'platform_clearing_asset',
        debitKobo: 0,
        creditKobo: refundAmount,
        description: `Admin refund disbursed (${refId})`,
        createdAt: nowIso(),
      },
    ];
    setState((prev) => ({
      ...prev,
      orders: prev.orders.map((o) =>
        o.id === ord.id
          ? { ...o, refundStatus: 'full', refundedAmountKobo: refundAmount }
          : o
      ),
      tickets: prev.tickets.map((t) =>
        t.orderId === ord.id ? { ...t, status: 'revoked', revokedReason: note } : t
      ),
      refunds: [refund, ...prev.refunds],
      ledgerEntries: [...prev.ledgerEntries, ...ledger],
      auditLogs: [
        appendAudit(prev, currentUser, 'DISCRETIONARY_REFUND_PROCESSED', 'order', ord.id, note),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: `Refund of ${formatNaira(refundAmount)} executed and tickets revoked.` };
  };

  const adminConfirmStalledRefund: PlatformContextValue['adminConfirmStalledRefund'] = (refundId) => {
    const auth = requireAdminPerm('finance:refund:process');
    if (!auth.ok || !currentUser) return auth;
    setState((prev) => ({
      ...prev,
      refunds: prev.refunds.map((r) =>
        r.id === refundId ? { ...r, status: 'succeeded', completedAt: nowIso() } : r
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'STALLED_REFUND_RECONCILED',
          'refund',
          refundId,
          'Reconciled against Paystack refund webhook'
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: 'Refund reconciled and marked succeeded.' };
  };

  const adminApprovePayout: PlatformContextValue['adminApprovePayout'] = (
    payoutId,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('finance:payout:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const payout = state.payouts.find((p) => p.id === payoutId);
    if (!payout || payout.status !== 'eligible') {
      return { ok: false, message: 'Only eligible payouts may be approved (DEC-008).' };
    }
    if (payout.amountKobo < activeSettlementConfig.minimumPayoutKobo) {
      return {
        ok: false,
        message: `Payout below minimum threshold of ${formatNaira(activeSettlementConfig.minimumPayoutKobo)}.`,
      };
    }

    const transferRef = `TRF_PSK_${Date.now().toString(36).toUpperCase()}`;
    const jg = `jg-payout-${payout.id}`;
    const payoutLedger: LedgerEntry[] = [
      {
        id: `led-${Date.now()}-p1`,
        journalGroupId: jg,
        eventId: payout.eventId,
        payoutId: payout.id,
        account: 'organizer_payable_liability',
        debitKobo: payout.amountKobo,
        creditKobo: 0,
        description: `Payout approved & transferred (${payout.eventTitle})`,
        createdAt: nowIso(),
      },
      {
        id: `led-${Date.now()}-p2`,
        journalGroupId: jg,
        eventId: payout.eventId,
        payoutId: payout.id,
        account: 'platform_clearing_asset',
        debitKobo: 0,
        creditKobo: payout.amountKobo,
        description: `Paystack NUBAN transfer settled (${transferRef})`,
        createdAt: nowIso(),
      },
    ];

    setState((prev) => ({
      ...prev,
      payouts: prev.payouts.map((p) =>
        p.id === payoutId
          ? {
              ...p,
              status: 'paid',
              transferRef,
              approvedBy: currentUser.id,
              approvedAt: nowIso(),
              paidAt: nowIso(),
            }
          : p
      ),
      ledgerEntries: [...prev.ledgerEntries, ...payoutLedger],
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'PAYOUT_APPROVED_AND_DISBURSED',
          'payout',
          payoutId,
          `Transferred ${formatNaira(payout.amountKobo)} to ${payout.bankSummary}`,
          'eligible',
          'paid'
        ),
        ...prev.auditLogs,
      ],
    }));
    return {
      ok: true,
      message: `Payout of ${formatNaira(payout.amountKobo)} approved and disbursed (${transferRef}).`,
    };
  };

  const adminTogglePayoutHold: PlatformContextValue['adminTogglePayoutHold'] = (
    payoutId,
    hold,
    reason,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('finance:payout:approve');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    setState((prev) => ({
      ...prev,
      payouts: prev.payouts.map((p) =>
        p.id === payoutId
          ? { ...p, status: hold ? 'on_hold' : 'eligible', holdReason: hold ? reason : undefined }
          : p
      ),
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          hold ? 'PAYOUT_RISK_HOLD_APPLIED' : 'PAYOUT_RISK_HOLD_RELEASED',
          'payout',
          payoutId,
          reason
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: hold ? 'Risk hold placed on payout.' : 'Risk hold released.' };
  };

  const adminUpdateFeeConfig: PlatformContextValue['adminUpdateFeeConfig'] = (
    percentageBasisPoints,
    fixedKobo,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('config:fees:write');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    if (percentageBasisPoints < 0 || percentageBasisPoints > 2500) {
      return { ok: false, message: 'Fee basis points must be between 0 and 2500 (0%–25%).' };
    }
    const nextCfg: FeeConfig = {
      id: `fee-v${state.feeConfigs.length + 1}`,
      percentageBasisPoints,
      fixedKobo,
      updatedBy: currentUser.name,
      effectiveFrom: nowIso(),
    };
    setState((prev) => ({
      ...prev,
      feeConfigs: [...prev.feeConfigs, nextCfg],
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'PLATFORM_FEE_CONFIG_UPDATED',
          'fee_config',
          nextCfg.id,
          `Updated platform fee to ${(percentageBasisPoints / 100).toFixed(2)}% + ${formatNaira(fixedKobo)}`,
          `${activeFeeConfig.percentageBasisPoints} bps`,
          `${percentageBasisPoints} bps`
        ),
        ...prev.auditLogs,
      ],
    }));
    return {
      ok: true,
      message: 'New platform fee policy saved. Existing orders keep their checkout snapshots.',
    };
  };

  const adminUpdateSettlementConfig: PlatformContextValue['adminUpdateSettlementConfig'] = (
    daysBeforeEvent,
    preEventCapPercent,
    minimumPayoutKobo,
    password,
    totpCode
  ) => {
    const auth = requireAdminPerm('config:fees:write');
    if (!auth.ok || !currentUser) return auth;
    const mfa = verifyAdminStepUp(password, totpCode);
    if (!mfa.ok) return mfa;
    const nextCfg: SettlementConfig = {
      id: `settle-v${state.settlementConfigs.length + 1}`,
      daysBeforeEvent,
      preEventCapPercent,
      postEventReserveHours: 48,
      minimumPayoutKobo,
      updatedBy: currentUser.name,
      effectiveFrom: nowIso(),
    };
    setState((prev) => ({
      ...prev,
      settlementConfigs: [...prev.settlementConfigs, nextCfg],
      auditLogs: [
        appendAudit(
          prev,
          currentUser,
          'SETTLEMENT_POLICY_UPDATED',
          'settlement_config',
          nextCfg.id,
          `Milestone ${daysBeforeEvent}d before event, ${preEventCapPercent}% pre-event cap, min ${formatNaira(minimumPayoutKobo)}`
        ),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: 'Settlement policy updated.' };
  };

  const adminUpdateSupportCase: PlatformContextValue['adminUpdateSupportCase'] = (
    caseId,
    status,
    adminNote
  ) => {
    const auth = requireAdminPerm('users:manage');
    if (!auth.ok || !currentUser) return auth;
    setState((prev) => ({
      ...prev,
      supportCases: prev.supportCases.map((c) =>
        c.id === caseId ? { ...c, status, adminNote, updatedAt: nowIso() } : c
      ),
      auditLogs: [
        appendAudit(prev, currentUser, 'SUPPORT_CASE_UPDATED', 'support_case', caseId, adminNote || status),
        ...prev.auditLogs,
      ],
    }));
    return { ok: true, message: `Support case updated to ${status}.` };
  };

  return (
    <PlatformContext.Provider
      value={{
        state,
        currentUser,
        activeFeeConfig,
        activeSettlementConfig,
        unreadEmailCount,
        register,
        login,
        quickSwitchPersona,
        logout,
        requestEmailOtp,
        verifyEmailOtp,
        resetPasswordWithOtp,
        deleteMyAccount,
        markAllEmailsRead,
        getQuote,
        createOrder,
        initiatePayment,
        processPaystackWebhook,
        cancelPendingOrder,
        expireOverdueReservations,
        claimRescheduleRefund,
        submitSupportCase,
        resolveNuban,
        submitOrganizerApplication,
        createEventDraft,
        updateEventLowRisk,
        submitEventForReview,
        publishApprovedEvent,
        requestEventReschedule,
        cancelOrRequestEventCancel,
        createScannerPin,
        revokeScannerPin,
        authenticateScannerPin,
        checkInTicket,
        verifyAdminStepUp,
        adminReviewOrganizerApp,
        adminReviewEvent,
        adminSuspendEvent,
        adminReinstateEvent,
        adminCancelEvent,
        adminApproveReschedule,
        adminApproveCancellationRequest,
        adminProcessDiscretionaryRefund,
        adminConfirmStalledRefund,
        adminApprovePayout,
        adminTogglePayoutHold,
        adminUpdateFeeConfig,
        adminUpdateSettlementConfig,
        adminUpdateSupportCase,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
};

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform must be used within PlatformProvider');
  return ctx;
}

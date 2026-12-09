import React, { useMemo, useState } from 'react';
import { Plus, CheckCircle2, KeyRound, CalendarClock, XCircle, Building2, UserCheck } from 'lucide-react';
import { usePlatform } from '../services/platformStore';
import { EventItem } from '../types/domain';
import { formatDateTime, formatNaira, NIGERIAN_BANKS } from '../lib/money';

interface OrganizerStudioProps {
  onOpenAuth: () => void;
  onGoScanner: () => void;
}

export const OrganizerStudio: React.FC<OrganizerStudioProps> = ({
  onOpenAuth,
  onGoScanner,
}) => {
  const {
    state,
    currentUser,
    activeSettlementConfig,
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
  } = usePlatform();

  const [tab, setTab] = useState<'events' | 'finance' | 'pins'>('events');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Onboarding form state
  const [accountType, setAccountType] = useState<'individual' | 'business'>('individual');
  const [legalName, setLegalName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [phone, setPhone] = useState('+23480');
  const [dob, setDob] = useState('1992-04-12');
  const [nin, setNin] = useState('');
  const [cacNumber, setCacNumber] = useState('');
  const [tin, setTin] = useState('');
  const [bankCode, setBankCode] = useState('058');
  const [accountNumber, setAccountNumber] = useState('');
  const [nubanPreview, setNubanPreview] = useState<{
    ok: boolean;
    resolvedName: string;
    bankName: string;
    matches: boolean;
  } | null>(null);

  // Create Draft modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [evTitle, setEvTitle] = useState('');
  const [evDesc, setEvDesc] = useState('');
  const [evFaq, setEvFaq] = useState('Valid QR required at gate. Platform fees are non-refundable on organizer cancellation.');
  const [evCategory, setEvCategory] = useState<EventItem['category']>('Music');
  const [evCity, setEvCity] = useState<EventItem['city']>('Lagos');
  const [evVenue, setEvVenue] = useState('');
  const [evStart, setEvStart] = useState(() => new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 16));
  const [tierName, setTierName] = useState('Regular Pass');
  const [tierPriceNaira, setTierPriceNaira] = useState('10000');
  const [tierCap, setTierCap] = useState('100');

  // Edit / Reschedule / Cancel modals
  const [editingLowRiskId, setEditingLowRiskId] = useState<string | null>(null);
  const [lowRiskDesc, setLowRiskDesc] = useState('');
  const [lowRiskFaq, setLowRiskFaq] = useState('');
  const [rescheduleId, setRescheduleId] = useState<string | null>(null);
  const [resReason, setResReason] = useState('');
  const [resVenue, setResVenue] = useState('');
  const [resDate, setResDate] = useState('');
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Scanner PIN state
  const [pinEventId, setPinEventId] = useState('');
  const [pinLabel, setPinLabel] = useState('Main Door Ushers');

  const myApplications = useMemo(
    () => (currentUser ? state.organizerApplications.filter((a) => a.userId === currentUser.id) : []),
    [state.organizerApplications, currentUser]
  );

  const myEvents = useMemo(
    () => (currentUser ? state.events.filter((e) => e.organizerId === currentUser.id) : []),
    [state.events, currentUser]
  );

  const myPayouts = useMemo(
    () => (currentUser ? state.payouts.filter((p) => p.organizerId === currentUser.id) : []),
    [state.payouts, currentUser]
  );

  const myOrdersSummary = useMemo(() => {
    const evIds = new Set(myEvents.map((e) => e.id));
    const confirmed = state.orders.filter((o) => evIds.has(o.eventId) && o.status === 'confirmed');
    const grossKobo = confirmed.reduce((s, o) => s + o.subtotalKobo, 0);
    const feesKobo = confirmed.reduce((s, o) => s + o.feeKobo, 0);
    const refundedKobo = confirmed.reduce((s, o) => s + o.refundedAmountKobo, 0);
    const netKobo = Math.max(0, grossKobo - refundedKobo);
    const preCap = activeSettlementConfig.preEventCapPercent;
    const preEligibleKobo = Math.round((netKobo * preCap) / 100);
    const reserveKobo = netKobo - preEligibleKobo;
    const paidKobo = myPayouts
      .filter((p) => p.status === 'paid')
      .reduce((s, p) => s + p.amountKobo, 0);
    return { grossKobo, feesKobo, refundedKobo, preEligibleKobo, reserveKobo, paidKobo };
  }, [myEvents, state.orders, myPayouts, activeSettlementConfig]);

  if (!currentUser) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-[#161513]">Organizer Studio</h1>
        <p className="text-sm text-[#5C5852]">
          Sign in to apply for verified organizer status or manage your events, check-in PINs, and NUBAN payouts.
        </p>
        <button
          type="button"
          onClick={onOpenAuth}
          className="px-5 py-2.5 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  const isApprovedOrganizer =
    currentUser.roles.includes('organizer') && currentUser.organizerStatus === 'active';

  const handleLookupNuban = () => {
    const expected = accountType === 'business' ? businessName : legalName || currentUser.name;
    const res = resolveNuban(bankCode, accountNumber, expected);
    setNubanPreview(res);
  };

  const handleSubmitApplication = (e: React.FormEvent) => {
    e.preventDefault();
    const expected = accountType === 'business' ? businessName : legalName || currentUser.name;
    const nuban = resolveNuban(bankCode, accountNumber, expected);
    if (!nuban.ok) {
      setFeedback({ ok: false, text: 'Enter a valid 10-digit NUBAN account number.' });
      return;
    }
    if (!nuban.matches) {
      setFeedback({
        ok: false,
        text: `NUBAN resolved to "${nuban.resolvedName}" which does not match your legal/business name (DEC-011).`,
      });
      return;
    }
    const res = submitOrganizerApplication({
      accountType,
      legalName: legalName || currentUser.name,
      businessName: accountType === 'business' ? businessName : undefined,
      phone,
      dob: accountType === 'individual' ? dob : undefined,
      nin: accountType === 'individual' ? nin : undefined,
      cacNumber: accountType === 'business' ? cacNumber : undefined,
      tin: accountType === 'business' ? tin : undefined,
      bankCode,
      bankName: nuban.bankName,
      accountNumber,
      resolvedAccountName: nuban.resolvedName,
      nubanVerified: true,
    });
    setFeedback({ ok: res.ok, text: res.message });
  };

  if (!isApprovedOrganizer) {
    const latestApp = myApplications[0];
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-8 py-10 space-y-8">
        <div className="border-b border-[#E6E2DC] pb-5">
          <p className="text-xs text-[#5C5852]">Organizer Verification (DEC-011)</p>
          <h1 className="font-display text-3xl font-bold text-[#161513] mt-1">
            Apply to Host Events on 360Events
          </h1>
          <p className="text-sm text-[#5C5852] mt-2">
            Submitting an application does not automatically grant organizer privileges. An administrator must verify your identity and NUBAN match first.
          </p>
        </div>

        {feedback && (
          <div
            className={`p-3.5 text-xs rounded border ${
              feedback.ok
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {latestApp && (
          <div className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[#161513]">Latest Application ({latestApp.id})</span>
              <span className="text-xs font-mono uppercase font-semibold text-[#B45309]">
                {latestApp.status.replace(/_/g, ' ')}
              </span>
            </div>
            <p className="text-xs text-[#5C5852]">
              {latestApp.accountType === 'business' ? latestApp.businessName : latestApp.legalName} ·{' '}
              {latestApp.bankName} ({latestApp.accountNumber})
            </p>
            {latestApp.reviewNote && (
              <p className="text-xs text-[#161513] pt-1">Reviewer note: {latestApp.reviewNote}</p>
            )}
          </div>
        )}

        <form
          onSubmit={handleSubmitApplication}
          className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-5"
        >
          <div className="flex items-center gap-2 p-1 bg-[#F7F5F2] rounded-md w-fit">
            <button
              type="button"
              onClick={() => setAccountType('individual')}
              className={`px-4 py-1.5 text-xs font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer ${
                accountType === 'individual' ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Individual Organizer
            </button>
            <button
              type="button"
              onClick={() => setAccountType('business')}
              className={`px-4 py-1.5 text-xs font-semibold rounded inline-flex items-center gap-1.5 cursor-pointer ${
                accountType === 'business' ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              Corporate / Business
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1">Legal Full Name *</label>
              <input
                type="text"
                required
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder={currentUser.name}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Phone Number *</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>

            {accountType === 'individual' ? (
              <>
                <div>
                  <label className="block text-xs font-semibold mb-1">Date of Birth *</label>
                  <input
                    type="date"
                    required
                    value={dob}
                    onChange={(e) => setDob(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">11-Digit NIN *</label>
                  <input
                    type="text"
                    required
                    minLength={11}
                    maxLength={11}
                    value={nin}
                    onChange={(e) => setNin(e.target.value)}
                    placeholder="48291038472"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-semibold mb-1">Registered Business Name *</label>
                  <input
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="Lagos Live Collective Ltd"
                    className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">CAC RC / BN Number *</label>
                  <input
                    type="text"
                    required
                    value={cacNumber}
                    onChange={(e) => setCacNumber(e.target.value)}
                    placeholder="RC-1849201"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Tax Identification Number (TIN) *</label>
                  <input
                    type="text"
                    required
                    value={tin}
                    onChange={(e) => setTin(e.target.value)}
                    placeholder="23094811-0001"
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
              </>
            )}
          </div>

          <div className="pt-4 border-t border-[#E6E2DC] space-y-3">
            <h3 className="text-sm font-bold text-[#161513]">Nigerian Bank Account (NUBAN Verification)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div>
                <label className="block text-xs font-semibold mb-1">Bank</label>
                <select
                  value={bankCode}
                  onChange={(e) => setBankCode(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
                >
                  {NIGERIAN_BANKS.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">10-Digit NUBAN Account *</label>
                <input
                  type="text"
                  required
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="0123456789 (end 999 to test mismatch)"
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                />
              </div>
              <button
                type="button"
                onClick={handleLookupNuban}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded-md hover:bg-[#F7F5F2] cursor-pointer"
              >
                Verify NUBAN Name
              </button>
            </div>
            {nubanPreview && (
              <div
                className={`p-3 text-xs rounded border ${
                  nubanPreview.ok && nubanPreview.matches
                    ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                    : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                }`}
              >
                {nubanPreview.ok
                  ? `Resolved Account Name: ${nubanPreview.resolvedName} (${nubanPreview.matches ? 'Matches Applicant' : 'Name Mismatch'})`
                  : 'Invalid 10-digit account number.'}
              </div>
            )}
          </div>

          <button
            type="submit"
            className="px-6 py-2.5 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md cursor-pointer"
          >
            Submit Organizer Application
          </button>
        </form>
      </div>
    );
  }

  const handleCreateDraft = (e: React.FormEvent) => {
    e.preventDefault();
    const priceKobo = Math.max(0, Math.round(Number(tierPriceNaira || 0) * 100));
    const cap = Math.max(1, Number(tierCap || 50));
    const res = createEventDraft({
      title: evTitle,
      description: evDesc,
      faq: evFaq,
      category: evCategory,
      city: evCity,
      venue: evVenue,
      startAt: new Date(evStart).toISOString(),
      endAt: new Date(new Date(evStart).getTime() + 4 * 3600000).toISOString(),
      coverImage: '/src/assets/images/hero_lagos_concert_1796754484862.jpg',
      tiers: [
        {
          name: tierName,
          description: 'Standard tier admission.',
          priceKobo,
          capacity: cap,
          maxPerOrder: 10,
        },
      ],
    });
    setFeedback({ ok: res.ok, text: res.message });
    if (res.ok) {
      setShowCreateModal(false);
      setEvTitle('');
      setEvDesc('');
      setEvVenue('');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#E6E2DC]">
        <div>
          <p className="text-xs text-[#5C5852]">Verified Organizer Studio · {currentUser.name}</p>
          <h1 className="font-display text-3xl font-bold text-[#161513] mt-1">Event &amp; Settlement Workspace</h1>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#EAE6DF] rounded-md">
            {(
              [
                { id: 'events', label: 'My Events' },
                { id: 'finance', label: 'Sales & Payouts' },
                { id: 'pins', label: 'Gate Scanner PINs' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
                  tab === t.id ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            New Event Draft
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 text-xs rounded-md border ${
            feedback.ok
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {tab === 'events' && (
        <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                  <th className="py-3 px-4">Event</th>
                  <th className="py-3 px-4">Schedule</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Sold / Cap</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E2DC]">
                {myEvents.map((ev) => {
                  const sold = ev.tiers.reduce((s, t) => s + t.soldCount, 0);
                  const cap = ev.tiers.reduce((s, t) => s + t.capacity, 0);
                  return (
                    <tr key={ev.id} className="hover:bg-[#FAFAFA]">
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-[#161513]">{ev.title}</div>
                        <div className="text-xs text-[#5C5852]">
                          {ev.category} · {ev.city}
                        </div>
                        {ev.reviewNote && (
                          <div className="text-xs text-[#B45309] mt-0.5">Admin note: {ev.reviewNote}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-mono tabular-nums text-[#5C5852]">
                        {formatDateTime(ev.startAt)}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`text-xs font-semibold capitalize ${
                            ev.status === 'published'
                              ? 'text-[#15803D]'
                              : ev.status === 'suspended' || ev.status === 'cancelled' || ev.status === 'rejected'
                                ? 'text-[#B91C1C]'
                                : 'text-[#B45309]'
                          }`}
                        >
                          {ev.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        {sold} / {cap}
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                        {(ev.status === 'draft' || ev.status === 'changes_requested') && (
                          <button
                            type="button"
                            onClick={() => {
                              const r = submitEventForReview(ev.id);
                              setFeedback({ ok: r.ok, text: r.message });
                            }}
                            className="px-2.5 py-1 text-xs font-semibold bg-[#121210] text-white rounded cursor-pointer"
                          >
                            Submit for Review
                          </button>
                        )}
                        {ev.status === 'approved' && (
                          <button
                            type="button"
                            onClick={() => {
                              const r = publishApprovedEvent(ev.id);
                              setFeedback({ ok: r.ok, text: r.message });
                            }}
                            className="px-2.5 py-1 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer inline-flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Publish Live
                          </button>
                        )}
                        {(ev.status === 'published' || ev.status === 'approved') && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingLowRiskId(ev.id);
                                setLowRiskDesc(ev.description);
                                setLowRiskFaq(ev.faq);
                              }}
                              className="px-2.5 py-1 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#F7F5F2] cursor-pointer"
                            >
                              Edit Details
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRescheduleId(ev.id);
                                setResVenue(ev.venue);
                                setResDate(ev.startAt.slice(0, 16));
                                setResReason('');
                              }}
                              className="px-2.5 py-1 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#F7F5F2] cursor-pointer inline-flex items-center gap-1"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                              Reschedule
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCancelId(ev.id);
                                setCancelReason('');
                              }}
                              className="px-2.5 py-1 text-xs font-semibold text-[#B91C1C] border border-[#FECACA] rounded hover:bg-[#FEF2F2] cursor-pointer inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'finance' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              { label: 'Gross Ticket Sales', value: formatNaira(myOrdersSummary.grossKobo) },
              { label: 'Platform Fees (Customer Paid)', value: formatNaira(myOrdersSummary.feesKobo) },
              { label: 'Refunds Deducted', value: formatNaira(myOrdersSummary.refundedKobo) },
              {
                label: `Pre-Event Eligible (${activeSettlementConfig.preEventCapPercent}%)`,
                value: formatNaira(myOrdersSummary.preEligibleKobo),
              },
              {
                label: `Post-Event Reserve (${100 - activeSettlementConfig.preEventCapPercent}%)`,
                value: formatNaira(myOrdersSummary.reserveKobo),
              },
            ].map((m) => (
              <div key={m.label} className="bg-white border border-[#E6E2DC] rounded-lg p-4 space-y-1">
                <p className="text-xs text-[#5C5852]">{m.label}</p>
                <p className="font-mono text-lg font-bold tabular-nums text-[#161513]">{m.value}</p>
              </div>
            ))}
          </div>

          <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E6E2DC] flex items-center justify-between">
              <h2 className="font-display font-bold text-[#161513]">Settlement &amp; Payout History</h2>
              <span className="text-xs text-[#5C5852]">
                Policy: {activeSettlementConfig.daysBeforeEvent}d before event · Min{' '}
                {formatNaira(activeSettlementConfig.minimumPayoutKobo)}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                    <th className="py-3 px-4">Payout ID</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">NUBAN Destination</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Reserve Held</th>
                    <th className="py-3 px-4 text-right">Payable Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E2DC]">
                  {myPayouts.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 px-4 font-mono text-xs">{p.id}</td>
                      <td className="py-3 px-4 font-medium">{p.eventTitle}</td>
                      <td className="py-3 px-4 text-xs text-[#5C5852]">{p.bankSummary}</td>
                      <td className="py-3 px-4 text-xs font-semibold capitalize">
                        {p.status.replace(/_/g, ' ')}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-[#5C5852]">
                        {formatNaira(p.reserveHeldKobo)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                        {formatNaira(p.amountKobo)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'pins' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-[#161513]">Generate Gate Scanner PIN</h2>
            <p className="text-xs text-[#5C5852]">
              Share time-bound PINs with ushers and bouncers so they can scan QR tickets at the door without accessing your sales or payouts (DEC-024).
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">Select Event</label>
              <select
                value={pinEventId || myEvents[0]?.id || ''}
                onChange={(e) => setPinEventId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              >
                {myEvents.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} ({e.status})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Gate Team Label</label>
              <input
                type="text"
                value={pinLabel}
                onChange={(e) => setPinLabel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  const target = pinEventId || myEvents[0]?.id;
                  if (!target) return;
                  const r = createScannerPin(target, pinLabel, 24);
                  setFeedback({ ok: r.ok, text: r.message });
                }}
                className="flex-1 py-2.5 text-xs font-semibold text-white bg-[#121210] rounded-md cursor-pointer inline-flex items-center justify-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Generate 24h PIN
              </button>
              <button
                type="button"
                onClick={onGoScanner}
                className="px-4 py-2.5 text-xs font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
              >
                Open Gate Scanner
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 bg-white border border-[#E6E2DC] rounded-lg divide-y divide-[#E6E2DC]">
            <div className="px-6 py-4 font-display font-bold text-[#161513]">Active &amp; Revoked PINs</div>
            {state.scannerPins
              .filter((p) => myEvents.some((e) => e.id === p.eventId))
              .map((p) => {
                const ev = myEvents.find((e) => e.id === p.eventId);
                return (
                  <div key={p.id} className="p-5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-[#161513]">
                        {ev?.title} — <span className="font-mono text-[#B45309]">PIN {p.pinCode}</span>
                      </div>
                      <div className="text-xs text-[#5C5852]">
                        {p.label} · Expires {formatDateTime(p.expiresAt)}
                      </div>
                    </div>
                    {p.revoked ? (
                      <span className="text-xs font-semibold text-[#B91C1C]">Revoked</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => revokeScannerPin(p.id)}
                        className="px-3 py-1 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#FEF2F2] hover:text-[#B91C1C] cursor-pointer"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Create Event Draft Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleCreateDraft}
            className="bg-white border border-[#E6E2DC] rounded-lg max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h2 className="font-display text-xl font-bold text-[#161513]">Create Event Draft</h2>
            <div>
              <label className="block text-xs font-semibold mb-1">Event Title *</label>
              <input
                type="text"
                required
                value={evTitle}
                onChange={(e) => setEvTitle(e.target.value)}
                placeholder="e.g., Lagos Jazz & Spoken Word"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Category</label>
                <select
                  value={evCategory}
                  onChange={(e) => setEvCategory(e.target.value as EventItem['category'])}
                  className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
                >
                  {['Music', 'Tech & Design', 'Arts & Culture', 'Food & Drink', 'Film & Lifestyle', 'Community'].map(
                    (c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">City</label>
                <select
                  value={evCity}
                  onChange={(e) => setEvCity(e.target.value as EventItem['city'])}
                  className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
                >
                  {['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Online'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Venue / Address *</label>
              <input
                type="text"
                required
                value={evVenue}
                onChange={(e) => setEvVenue(e.target.value)}
                placeholder="Terra Kulture Arena, Victoria Island"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Start Date &amp; Time *</label>
              <input
                type="datetime-local"
                required
                value={evStart}
                onChange={(e) => setEvStart(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Description *</label>
              <textarea
                required
                rows={3}
                value={evDesc}
                onChange={(e) => setEvDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div className="pt-2 border-t border-[#E6E2DC] grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Tier Name *</label>
                <input
                  type="text"
                  required
                  value={tierName}
                  onChange={(e) => setTierName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Price (NGN) *</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={tierPriceNaira}
                  onChange={(e) => setTierPriceNaira(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Capacity *</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={tierCap}
                  onChange={(e) => setTierCap(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-semibold bg-[#B45309] text-white rounded-md cursor-pointer"
              >
                Save Draft
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Low-Risk Edit Modal */}
      {editingLowRiskId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-[#E6E2DC] rounded-lg max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Low-Risk Edit (No Re-Review Required)</h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Description</label>
              <textarea
                rows={3}
                value={lowRiskDesc}
                onChange={(e) => setLowRiskDesc(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">FAQ &amp; Attendance Notes</label>
              <textarea
                rows={2}
                value={lowRiskFaq}
                onChange={(e) => setLowRiskFaq(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingLowRiskId(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const r = updateEventLowRisk(editingLowRiskId, {
                    description: lowRiskDesc,
                    faq: lowRiskFaq,
                  });
                  setFeedback({ ok: r.ok, text: r.message });
                  setEditingLowRiskId(null);
                }}
                className="px-4 py-2 text-xs font-semibold bg-[#121210] text-white rounded cursor-pointer"
              >
                Save Updates
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule Request Modal */}
      {rescheduleId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-[#E6E2DC] rounded-lg max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold">Request Event Reschedule (Admin Review)</h3>
            <p className="text-xs text-[#5C5852]">
              High-risk date or venue edits require admin approval and automatically grant ticket holders a 7-day refund window (DEC-005, DEC-012).
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">New Start Date &amp; Time</label>
              <input
                type="datetime-local"
                value={resDate}
                onChange={(e) => setResDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Venue</label>
              <input
                type="text"
                value={resVenue}
                onChange={(e) => setResVenue(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Reason for Reschedule *</label>
              <input
                type="text"
                value={resReason}
                onChange={(e) => setResReason(e.target.value)}
                placeholder="Venue maintenance / artist travel delay"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRescheduleId(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const r = requestEventReschedule(rescheduleId, {
                    reason: resReason || 'Schedule adjustment',
                    proposedStartAt: new Date(resDate).toISOString(),
                    proposedEndAt: new Date(new Date(resDate).getTime() + 4 * 3600000).toISOString(),
                    proposedVenue: resVenue,
                    proposedCity: 'Lagos',
                  });
                  setFeedback({ ok: r.ok, text: r.message });
                  setRescheduleId(null);
                }}
                className="px-4 py-2 text-xs font-semibold bg-[#B45309] text-white rounded cursor-pointer"
              >
                Submit Request
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Request Modal */}
      {cancelId && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-[#E6E2DC] rounded-lg max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-[#B91C1C]">Cancel Event</h3>
            <p className="text-xs text-[#5C5852]">
              If 0 tickets are sold, cancellation takes effect immediately. If tickets have been sold, this submits a mandatory cancellation review to administrators to orchestrate customer refunds (DEC-021).
            </p>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Mandatory cancellation reason..."
              className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelId(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                onClick={() => {
                  const r = cancelOrRequestEventCancel(cancelId, cancelReason || 'Organizer requested cancellation');
                  setFeedback({ ok: r.ok, text: r.message });
                  setCancelId(null);
                }}
                className="px-4 py-2 text-xs font-semibold bg-[#B91C1C] text-white rounded cursor-pointer"
              >
                Confirm Cancellation Action
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import { Plus, CheckCircle2, KeyRound, CalendarClock, XCircle, Building2, UserCheck } from 'lucide-react';
import { formatDateTime, formatNaira, type EventItem } from '@360events/shared';
import { useCurrentUser } from '../api/auth';
import { errorText } from '../api/client';
import { useCancelEvent, useCreateEvent, useEditEvent, usePublishEvent, useRescheduleEvent, useSubmitEvent, useMyEvents } from '../api/organizerEvents';
import { useCreatePin, useEventFinancials, useMyPayouts, useRevokePin, useScannerPins } from '../api/organizerMoney';
import { useBanks, useMyApplication, useResolveNuban, useSubmitApplication } from '../api/organizer';
import { DOCUMENT_TYPES, IMAGE_TYPES, uploadCoverImage, uploadKycDocument } from '../api/uploads';
import { FileField } from './FileField';

interface OrganizerStudioProps {
  onOpenAuth: () => void;
  onGoScanner: () => void;
}

export const OrganizerStudio: React.FC<OrganizerStudioProps> = ({
  onOpenAuth,
  onGoScanner,
}) => {
  const currentUser = useCurrentUser().data ?? null;
  const banks = useBanks().data ?? [];
  const resolveMutation = useResolveNuban();
  const submitMutation = useSubmitApplication();
  const eventsQuery = useMyEvents(currentUser?.organizerStatus === 'active');
  const createEvent = useCreateEvent();
  const editEvent = useEditEvent();
  const submitEvent = useSubmitEvent();
  const publishEvent = usePublishEvent();
  const cancelEvent = useCancelEvent();
  const rescheduleEvent = useRescheduleEvent();
  const applicationQuery = useMyApplication(currentUser !== null);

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
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [newCoverFile, setNewCoverFile] = useState<File | null>(null);
  const [nubanPreview, setNubanPreview] = useState<{ resolvedName: string } | null>(null);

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

  const myEvents = eventsQuery.data ?? [];

  const myPayouts = useMyPayouts(currentUser?.organizerStatus === 'active').data ?? [];
  const financeQueries = useEventFinancials(myEvents.map((e) => e.id));
  const totals = financeQueries.reduce(
    (sum, q) => ({
      gross: sum.gross + (q.data?.grossSalesKobo ?? 0),
      fees: sum.fees + (q.data?.platformFeesKobo ?? 0),
      refunded: sum.refunded + (q.data?.refundsDeductedKobo ?? 0),
      payable: sum.payable + (q.data?.payableKobo ?? 0),
      paidOut: sum.paidOut + (q.data?.paidOutKobo ?? 0),
      inFlight: sum.inFlight + (q.data?.inFlightKobo ?? 0),
    }),
    { gross: 0, fees: 0, refunded: 0, payable: 0, paidOut: 0, inFlight: 0 },
  );
  const activePinEventId = pinEventId || myEvents[0]?.id;
  const pinsQuery = useScannerPins(activePinEventId);
  const createPin = useCreatePin();
  const revokePin = useRevokePin();
  const [issuedPin, setIssuedPin] = useState<{ code: string; label: string } | null>(null);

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

  const handleLookupNuban = async (): Promise<void> => {
    setNubanPreview(null);
    try {
      const { accountName } = await resolveMutation.mutateAsync({ bankCode, accountNumber });
      setNubanPreview({ resolvedName: accountName });
      setFeedback(null);
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
    }
  };

  const handleSubmitApplication = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const base = { legalName: legalName || currentUser.name, phone, bankCode, accountNumber };
    setSending(true);
    try {
      const document = documentFile === null ? {} : { documentKey: await uploadKycDocument(documentFile) };
      await submitMutation.mutateAsync(
        accountType === 'business'
          ? { ...base, ...document, accountType, businessName, cacNumber, tin }
          : { ...base, ...document, accountType, dob, nin },
      );
      setFeedback({ ok: true, text: 'Application sent. An admin will review it and email you.' });
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
    } finally {
      setSending(false);
    }
  };

  if (!isApprovedOrganizer) {
    const latestApp = applicationQuery.data ?? undefined;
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
          onSubmit={(e) => void handleSubmitApplication(e)}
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
                  {banks.map((b) => (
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
                  placeholder="0123456789"
                  className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleLookupNuban()}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded-md hover:bg-[#F7F5F2] cursor-pointer"
              >
                Verify NUBAN Name
              </button>
            </div>
            {nubanPreview && (
              <div className="p-3 text-xs rounded border bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]">
                Account name: {nubanPreview.resolvedName}. It must match your legal or business name, or the application is rejected.
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[#E6E2DC]">
            <FileField
              id="kyc-document"
              label={`${accountType === 'business' ? 'CAC certificate' : 'ID document'} (optional; PDF or image, 5 MB max)`}
              accept={DOCUMENT_TYPES}
              onSelect={setDocumentFile}
            />
          </div>

          <button
            type="submit"
            disabled={sending}
            className="px-6 py-2.5 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] disabled:opacity-45 rounded-md cursor-pointer"
          >
            {sending ? 'Sending…' : 'Submit Organizer Application'}
          </button>
        </form>
      </div>
    );
  }

  /** Runs one organizer action and reports the outcome in the page banner. */
  const act = async (work: () => Promise<unknown>, success: string): Promise<boolean> => {
    try {
      await work();
      setFeedback({ ok: true, text: success });
      return true;
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
      return false;
    }
  };

  const handleCreateDraft = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const startAt = new Date(evStart);
    setSending(true);
    const created = await act(
      async () =>
        createEvent.mutateAsync({
          ...(coverFile === null ? {} : { coverImage: await uploadCoverImage(coverFile) }),
          title: evTitle,
          description: evDesc,
          faq: evFaq,
          category: evCategory,
          city: evCity,
          venue: evVenue,
          timezone: 'Africa/Lagos',
          startAt: startAt.toISOString(),
          endAt: new Date(startAt.getTime() + 4 * 3600000).toISOString(),
          tiers: [
            {
              name: tierName,
              description: 'Standard tier admission.',
              priceKobo: Math.max(0, Math.round(Number(tierPriceNaira || 0) * 100)),
              capacity: Math.max(1, Number(tierCap || 50)),
              maxPerOrder: 10,
              salesStartAt: new Date().toISOString(),
              salesEndAt: startAt.toISOString(),
            },
          ],
        }),
      'Draft saved. Submit it for review when it is ready.',
    );
    setSending(false);
    if (created) {
      setCoverFile(null);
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
                            onClick={() => void act(() => submitEvent.mutateAsync(ev.id), 'Sent for review.')}
                            className="px-2.5 py-1 text-xs font-semibold bg-[#121210] text-white rounded cursor-pointer"
                          >
                            Submit for Review
                          </button>
                        )}
                        {ev.status === 'approved' && (
                          <button
                            type="button"
                            onClick={() => void act(() => publishEvent.mutateAsync(ev.id), 'Event published.')}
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
                                setNewCoverFile(null);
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
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {[
              { label: 'Gross Ticket Sales', value: formatNaira(totals.gross) },
              { label: 'Platform Fees (Customer Paid)', value: formatNaira(totals.fees) },
              { label: 'Refunds Deducted', value: formatNaira(totals.refunded) },
              { label: 'Payable Now', value: formatNaira(totals.payable) },
              { label: 'In Transit', value: formatNaira(totals.inFlight) },
              { label: 'Paid Out', value: formatNaira(totals.paidOut) },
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
                  if (activePinEventId === undefined) return;
                  void createPin
                    .mutateAsync({ eventId: activePinEventId, label: pinLabel, hoursValid: 24 })
                    .then(({ pin }) => {
                      setIssuedPin({ code: pin, label: pinLabel });
                      setFeedback(null);
                    })
                    .catch((error: unknown) => setFeedback({ ok: false, text: errorText(error) }));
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
            {issuedPin !== null && (
              <div role="status" className="p-5 bg-[#FFFBEB] text-[#92400E] text-sm">
                <p className="font-semibold">
                  PIN for {issuedPin.label}: <span className="font-mono text-base tabular-nums">{issuedPin.code}</span>
                </p>
                <p className="text-xs mt-1">This is the only time the PIN is shown. Copy it now and give it to your gate team.</p>
              </div>
            )}
            {(pinsQuery.data ?? []).map((p) => (
              <div key={p.id} className="p-5 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-[#161513]">{p.label}</div>
                  <div className="text-xs text-[#5C5852]">Expires {formatDateTime(p.expiresAt)}</div>
                </div>
                {p.revoked ? (
                  <span className="text-xs font-semibold text-[#B91C1C]">Revoked</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void revokePin.mutateAsync({ eventId: p.eventId, pinId: p.id }).catch((error: unknown) => setFeedback({ ok: false, text: errorText(error) }))}
                    className="px-3 py-1 text-xs font-semibold border border-[#E6E2DC] rounded hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create Event Draft Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void handleCreateDraft(e)}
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
            <FileField
              id="cover-image"
              label="Cover image (JPG, PNG or WebP, 5 MB max)"
              accept={IMAGE_TYPES}
              onSelect={setCoverFile}
            />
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
            {feedback && !feedback.ok && (
              <p role="alert" className="text-xs text-[#B91C1C]">
                {feedback.text}
              </p>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowCreateModal(false);
                  setCoverFile(null);
                }}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={sending}
                className="px-5 py-2 text-xs font-semibold bg-[#B45309] text-white rounded-md disabled:opacity-45 cursor-pointer"
              >
                {sending ? 'Saving…' : 'Save Draft'}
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
            <FileField
              id="replace-cover-image"
              label="Replace cover image (optional)"
              accept={IMAGE_TYPES}
              onSelect={setNewCoverFile}
            />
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
                  const id = editingLowRiskId;
                  const file = newCoverFile;
                  setEditingLowRiskId(null);
                  setNewCoverFile(null);
                  void act(
                    async () =>
                      editEvent.mutateAsync({
                        id,
                        description: lowRiskDesc,
                        faq: lowRiskFaq,
                        ...(file === null ? {} : { coverImage: await uploadCoverImage(file) }),
                      }),
                    'Event details saved.',
                  );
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
                  const id = rescheduleId;
                  const target = myEvents.find((x) => x.id === id);
                  setRescheduleId(null);
                  void act(
                    () =>
                      rescheduleEvent.mutateAsync({
                        id,
                        body: {
                          reason: resReason || 'Schedule adjustment',
                          proposedStartAt: new Date(resDate).toISOString(),
                          proposedEndAt: new Date(new Date(resDate).getTime() + 4 * 3600000).toISOString(),
                          ...(resVenue.trim() === '' ? {} : { proposedVenue: resVenue.trim() }),
                          ...(target === undefined ? {} : { proposedCity: target.city }),
                        },
                      }),
                    'Reschedule request sent to an admin.',
                  );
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
                  const id = cancelId;
                  const hasSales = (myEvents.find((x) => x.id === id)?.tiers ?? []).some((t) => t.soldCount > 0);
                  setCancelId(null);
                  void act(
                    () => cancelEvent.mutateAsync({ id, hasSales, reason: cancelReason || 'Organizer requested cancellation' }),
                    hasSales ? 'Cancellation request sent to an admin.' : 'Event cancelled.',
                  );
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

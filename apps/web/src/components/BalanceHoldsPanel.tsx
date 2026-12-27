import React, { useState } from 'react';
import { errorText } from '../api/client';
import { useAdminHolds, usePlaceHold, useReleaseHold } from '../api/admin';
import { formatDateTime } from '@360events/shared';

/** Freezes payouts for an organizer or an event (DEC-009). Placing and releasing both need a password and code. */
export const BalanceHoldsPanel: React.FC = () => {
  const holds = useAdminHolds(true).data ?? [];
  const place = usePlaceHold();
  const release = useReleaseHold();
  const [scope, setScope] = useState<'organizer' | 'event'>('event');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async (work: () => Promise<unknown>, success: string): Promise<void> => {
    try {
      await work();
      setMessage({ ok: true, text: success });
      setReason('');
      setPassword('');
      setTotpCode('');
    } catch (error: unknown) {
      setMessage({ ok: false, text: errorText(error) });
    }
  };

  const input = 'px-3 py-2 text-sm border border-[#E6E2DC] rounded bg-white';

  return (
    <section className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-4">
      <h2 className="font-display font-bold text-[#161513]">Balance holds</h2>
      <p className="text-xs text-[#5C5852]">
        A hold stops every payout for that organizer or event until it is released. Money already sent cannot be recalled.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <select aria-label="Hold scope" value={scope} onChange={(e) => setScope(e.target.value === 'organizer' ? 'organizer' : 'event')} className={input}>
          <option value="event">One event</option>
          <option value="organizer">All of an organizer&apos;s events</option>
        </select>
        <input aria-label="Event or organizer ID" placeholder="Event or organizer ID" value={targetId} onChange={(e) => setTargetId(e.target.value)} className={input} />
        <input aria-label="Reason" placeholder="Reason (at least 10 characters)" value={reason} onChange={(e) => setReason(e.target.value)} className={`${input} sm:col-span-2`} />
        <input aria-label="Your password" type="password" autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} className={input} />
        <input aria-label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" placeholder="Authenticator code" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} className={input} />
      </div>
      <button
        type="button"
        disabled={place.isPending || targetId.trim() === ''}
        onClick={() => void run(() => place.mutateAsync({ scope, targetId: targetId.trim(), reason, password, totpCode }), 'Hold placed.')}
        className="px-3 py-1.5 text-xs font-semibold bg-[#B91C1C] text-white rounded disabled:opacity-50 cursor-pointer"
      >
        Place hold
      </button>
      {message !== null && (
        <p role="status" className={`text-xs ${message.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>{message.text}</p>
      )}
      <ul className="divide-y divide-[#E6E2DC] text-xs">
        {holds.map((h) => (
          <li key={h.id} className="py-3 flex items-start justify-between gap-4">
            <div>
              <p className="font-semibold text-[#161513]">
                {h.eventId !== null ? `Event ${h.eventId}` : `Organizer ${h.organizerId ?? ''}`}
                <span className="ml-2 uppercase text-[#B45309]">{h.releasedAt === null ? 'active' : 'released'}</span>
              </p>
              <p className="text-[#5C5852]">{h.reason} · {formatDateTime(h.placedAt)}</p>
            </div>
            {h.releasedAt === null && (
              <button
                type="button"
                onClick={() => void run(() => release.mutateAsync({ id: h.id, reason, password, totpCode }), 'Hold released.')}
                className="px-2.5 py-1 font-semibold border border-[#E6E2DC] rounded cursor-pointer shrink-0"
              >
                Release (uses the reason and codes above)
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

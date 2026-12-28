import React, { useState } from 'react';
import { QrCode, CheckCircle2, XCircle, LogOut } from 'lucide-react';
import { ApiError, errorText } from '../api/client';
import { usePublicEvents } from '../api/events';
import { useCheckIn, useScannerLogin, type ScannerSession } from '../api/scanner';
import { formatDateTime } from '@360events/shared';

interface ScanEntry {
  id: number;
  ok: boolean;
  title: string;
  detail: string;
}

export const GateScannerView: React.FC = () => {
  const events = usePublicEvents({ pageSize: 100 }).data?.items ?? [];
  const login = useScannerLogin();
  const checkIn = useCheckIn();

  const [selectedEventId, setSelectedEventId] = useState('');
  const [pinInput, setPinInput] = useState('');
  // Kept in memory only: a refresh locks the scanner, so a lost phone does not leave a live session behind.
  const [session, setSession] = useState<ScannerSession | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [history, setHistory] = useState<ScanEntry[]>([]);
  const [admittedCount, setAdmittedCount] = useState(0);

  const eventId = selectedEventId || events[0]?.id || '';

  const lock = (): void => {
    setSession(null);
    setPinInput('');
    setHistory([]);
    setAdmittedCount(0);
  };

  const handlePinLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setLoginError(null);
    try {
      setSession(await login.mutateAsync({ eventId, pin: pinInput }));
      setPinInput('');
    } catch (error: unknown) {
      setLoginError(errorText(error));
    }
  };

  const record = (entry: Omit<ScanEntry, 'id'>): void =>
    setHistory((prev) => [{ ...entry, id: Date.now() + prev.length }, ...prev].slice(0, 8));

  const handleCheckIn = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (session === null) return;
    const code = codeInput.trim();
    setCodeInput('');
    try {
      const result = await checkIn.mutateAsync({ token: session.token, code });
      setAdmittedCount((n) => n + 1);
      record({ ok: true, title: result.holderName, detail: `${result.tierName} · admitted` });
    } catch (error: unknown) {
      if (error instanceof ApiError && error.code === 'INVALID_SCANNER_TOKEN') {
        lock();
        setLoginError(error.message);
        return;
      }
      record({ ok: false, title: error instanceof ApiError ? error.code : 'ERROR', detail: errorText(error) });
    }
  };

  const latest = history[0];

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#121210] text-white py-12 px-4 sm:px-8">
      <div className="max-w-2xl mx-auto space-y-8">
        <div className="border-b border-[#2A2824] pb-5 flex items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-bold">Gate Check-In Scanner</h1>
            <p className="text-xs text-[#A8A29E] mt-1">
              Gate staff sign in with the event PIN only. Balances, payouts and admin controls are not reachable from here.
            </p>
          </div>
          {session !== null && (
            <button
              type="button"
              onClick={lock}
              className="px-3 py-1.5 text-xs font-semibold border border-[#3E3B36] rounded hover:bg-[#1E1D1A] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Lock scanner
            </button>
          )}
        </div>

        {session === null ? (
          <form onSubmit={(e) => void handlePinLogin(e)} className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 space-y-5">
            <div>
              <label htmlFor="scanner-event" className="block text-xs font-semibold text-[#D6D0C6] mb-1.5">Event</label>
              <select
                id="scanner-event"
                value={eventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="w-full px-3 py-2.5 text-sm bg-[#121210] border border-[#3E3B36] rounded-md text-white"
              >
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>{ev.title} ({ev.city})</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="scanner-pin" className="block text-xs font-semibold text-[#D6D0C6] mb-1.5">Scanner PIN</label>
              <input
                id="scanner-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                className="w-full px-3 py-2.5 text-sm font-mono tracking-widest bg-[#121210] border border-[#3E3B36] rounded-md text-white"
              />
            </div>
            {loginError !== null && (
              <div role="alert" className="p-3 text-xs bg-[#450A0A] border border-[#991B1B] text-[#FCA5A5] rounded">{loginError}</div>
            )}
            <button
              type="submit"
              disabled={login.isPending || eventId === ''}
              className="w-full py-3 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] disabled:opacity-50 text-white rounded-md cursor-pointer"
            >
              Unlock scanner
            </button>
          </form>
        ) : (
          <div className="space-y-6">
            <div className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs text-[#A8A29E]">{formatDateTime(session.event.startAt)} · {session.event.venue}</p>
                <h2 className="font-display text-xl font-bold mt-0.5">{session.event.title}</h2>
              </div>
              <div className="text-right">
                <p className="text-xs text-[#A8A29E]">Admitted on this device</p>
                <p className="font-mono text-2xl font-bold tabular-nums">{admittedCount}</p>
              </div>
            </div>

            <form onSubmit={(e) => void handleCheckIn(e)} className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 space-y-3">
              <label htmlFor="scanner-code" className="block text-xs font-semibold text-[#D6D0C6]">Ticket code</label>
              <p className="text-xs text-[#A8A29E]">Scan with a barcode scanner, or type or paste the code under the QR.</p>
              <div className="flex gap-3">
                <input
                  id="scanner-code"
                  type="text"
                  required
                  autoFocus
                  autoComplete="off"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  className="flex-1 px-3 py-2.5 text-sm font-mono bg-[#121210] border border-[#3E3B36] rounded-md text-white"
                />
                <button
                  type="submit"
                  disabled={checkIn.isPending}
                  className="px-5 py-2.5 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] disabled:opacity-50 text-white rounded-md inline-flex items-center gap-2 cursor-pointer"
                >
                  <QrCode className="w-4 h-4" />
                  Check in
                </button>
              </div>
            </form>

            {latest !== undefined && (
              <div
                role="status"
                className={`p-5 rounded-lg border flex items-start gap-3 ${
                  latest.ok ? 'bg-[#052E16] border-[#166534] text-[#86EFAC]' : 'bg-[#450A0A] border-[#991B1B] text-[#FCA5A5]'
                }`}
              >
                {latest.ok ? <CheckCircle2 className="w-6 h-6 shrink-0" /> : <XCircle className="w-6 h-6 shrink-0" />}
                <div>
                  <p className="text-lg font-bold">{latest.title}</p>
                  <p className="text-sm mt-0.5">{latest.detail}</p>
                </div>
              </div>
            )}

            {history.length > 1 && (
              <ul className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg divide-y divide-[#2E2C27] text-xs">
                {history.slice(1).map((h) => (
                  <li key={h.id} className="px-5 py-3 flex items-center justify-between gap-4">
                    <span className={h.ok ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>{h.title}</span>
                    <span className="text-[#A8A29E]">{h.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

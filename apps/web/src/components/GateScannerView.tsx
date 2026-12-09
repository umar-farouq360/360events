import React, { useMemo, useState } from 'react';
import { QrCode, CheckCircle2, XCircle, LogOut } from 'lucide-react';
import { usePlatform } from '../services/platformStore';
import { formatDateTime } from '../lib/money';

export const GateScannerView: React.FC = () => {
  const { state, authenticateScannerPin, checkInTicket } = usePlatform();

  const [selectedEventId, setSelectedEventId] = useState<string>('evt-1');
  const [pinInput, setPinInput] = useState<string>('');
  const [scannerSession, setScannerSession] = useState<{
    eventId: string;
    eventTitle: string;
    pinLabel: string;
  } | null>(null);
  const [credentialInput, setCredentialInput] = useState('');
  const [scanResult, setScanResult] = useState<{
    ok: boolean;
    code?: string;
    message: string;
  } | null>(null);

  const eventTickets = useMemo(
    () =>
      scannerSession
        ? state.tickets.filter((t) => t.eventId === scannerSession.eventId)
        : [],
    [state.tickets, scannerSession]
  );

  const checkedInCount = eventTickets.filter((t) => t.status === 'checked_in').length;
  const totalIssuedCount = eventTickets.filter((t) => t.status !== 'revoked').length;

  const handlePinLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const res = authenticateScannerPin(selectedEventId, pinInput);
    if (!res.ok || !res.data) {
      setScanResult({ ok: false, message: res.message });
      return;
    }
    setScannerSession({
      eventId: res.data.event.id,
      eventTitle: res.data.event.title,
      pinLabel: res.data.pinLabel,
    });
    setScanResult(null);
  };

  const handleCheckIn = (codeToScan: string) => {
    if (!scannerSession) return;
    const res = checkInTicket(scannerSession.eventId, codeToScan, scannerSession.pinLabel);
    setScanResult({ ok: res.ok, code: res.code, message: res.message });
    if (res.ok) setCredentialInput('');
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#121210] text-white py-12 px-4 sm:px-8">
      <div className="max-w-2xl mx-auto space-y-8">
        <div className="border-b border-[#2A2824] pb-5 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-mono text-[#D97706]">Delegated Door Terminal (DEC-024)</p>
            <h1 className="font-display text-3xl font-bold mt-1">Gate Check-In Scanner</h1>
            <p className="text-xs text-[#A8A29E] mt-1">
              Isolated scanner mode. Financial balances, payout settings, and admin controls are strictly inaccessible.
            </p>
          </div>
          {scannerSession && (
            <button
              type="button"
              onClick={() => {
                setScannerSession(null);
                setScanResult(null);
                setPinInput('');
              }}
              className="px-3 py-1.5 text-xs font-semibold border border-[#3E3B36] rounded hover:bg-[#1E1D1A] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Lock Scanner
            </button>
          )}
        </div>

        {!scannerSession ? (
          <form
            onSubmit={handlePinLogin}
            className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 space-y-5"
          >
            <div>
              <label className="block text-xs font-semibold text-[#D6D0C6] mb-1.5">Assigned Event</label>
              <select
                value={selectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="w-full px-3 py-2.5 text-sm bg-[#121210] border border-[#3E3B36] rounded-md text-white"
              >
                {state.events
                  .filter((e) => e.status === 'published' || e.status === 'suspended')
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title} ({e.city})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#D6D0C6] mb-1.5">
                Time-Bound Scanner PIN
              </label>
              <input
                type="password"
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Enter 4-digit PIN (seeded for Eko Brass: 3601)"
                className="w-full px-3 py-2.5 text-sm font-mono tracking-widest bg-[#121210] border border-[#3E3B36] rounded-md text-white"
              />
            </div>

            {scanResult && !scanResult.ok && (
              <div className="p-3 text-xs bg-[#450A0A] border border-[#991B1B] text-[#FCA5A5] rounded">
                {scanResult.message}
              </div>
            )}

            <button
              type="submit"
              className="w-full py-3 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] text-white rounded-md cursor-pointer"
            >
              Unlock Gate Scanner
            </button>
          </form>
        ) : (
          <div className="space-y-6">
            <div className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs text-[#A8A29E]">{scannerSession.pinLabel}</p>
                <h2 className="font-display text-xl font-bold text-white mt-0.5">
                  {scannerSession.eventTitle}
                </h2>
              </div>
              <div className="text-right">
                <p className="text-xs text-[#A8A29E]">Checked In</p>
                <p className="font-mono text-2xl font-bold tabular-nums text-white">
                  {checkedInCount} / {totalIssuedCount}
                </p>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleCheckIn(credentialInput);
              }}
              className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg p-6 space-y-4"
            >
              <label className="block text-xs font-semibold text-[#D6D0C6]">
                Scan or Enter Ticket Credential Code
              </label>
              <div className="flex gap-3">
                <input
                  type="text"
                  required
                  value={credentialInput}
                  onChange={(e) => setCredentialInput(e.target.value)}
                  placeholder="360-T-1-..."
                  className="flex-1 px-3 py-2.5 text-sm font-mono bg-[#121210] border border-[#3E3B36] rounded-md text-white"
                />
                <button
                  type="submit"
                  className="px-5 py-2.5 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] text-white rounded-md inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4" />
                  Validate Ticket
                </button>
              </div>
            </form>

            {scanResult && (
              <div
                className={`p-5 rounded-lg border flex items-start gap-3 ${
                  scanResult.ok
                    ? 'bg-[#052E16] border-[#166534] text-[#86EFAC]'
                    : 'bg-[#450A0A] border-[#991B1B] text-[#FCA5A5]'
                }`}
              >
                {scanResult.ok ? (
                  <CheckCircle2 className="w-6 h-6 shrink-0" />
                ) : (
                  <XCircle className="w-6 h-6 shrink-0" />
                )}
                <div>
                  <p className="font-mono text-sm font-bold">{scanResult.code || 'ERROR'}</p>
                  <p className="text-sm mt-0.5">{scanResult.message}</p>
                </div>
              </div>
            )}

            {/* Event Ticket Quick-Scan Roster for Sandbox Testing */}
            <div className="bg-[#1E1D1A] border border-[#2E2C27] rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#2E2C27] text-xs font-semibold text-[#D6D0C6]">
                Event Ticket Credentials (Click Scan to test atomic single check-in)
              </div>
              <div className="divide-y divide-[#2E2C27]">
                {eventTickets.length === 0 ? (
                  <div className="p-6 text-xs text-[#A8A29E]">No tickets issued for this event yet.</div>
                ) : (
                  eventTickets.map((t) => (
                    <div key={t.id} className="px-5 py-3.5 flex items-center justify-between gap-4 text-xs">
                      <div>
                        <p className="font-mono font-semibold text-white">{t.credentialCode}</p>
                        <p className="text-[#A8A29E]">
                          {t.holderName} · {t.tierName} · Status:{' '}
                          <span className="uppercase font-semibold">{t.status}</span>
                          {t.checkedInAt ? ` (${formatDateTime(t.checkedInAt)})` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCheckIn(t.credentialCode)}
                        className="px-3 py-1.5 font-semibold bg-[#2E2C27] hover:bg-[#3E3B36] text-white rounded cursor-pointer whitespace-nowrap"
                      >
                        Simulate Scan
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

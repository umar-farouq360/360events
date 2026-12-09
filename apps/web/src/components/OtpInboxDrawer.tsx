import React from 'react';
import { X, Mail } from 'lucide-react';
import { usePlatform } from '../services/platformStore';
import { formatDateTime } from '../lib/money';

interface OtpInboxDrawerProps {
  open: boolean;
  onClose: () => void;
}

export const OtpInboxDrawer: React.FC<OtpInboxDrawerProps> = ({ open, onClose }) => {
  const { state, markAllEmailsRead } = usePlatform();

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Simulated Email and OTP Inbox"
    >
      <div className="bg-white w-full max-w-md h-full border-l border-[#E6E2DC] flex flex-col">
        <div className="px-6 py-4 border-b border-[#E6E2DC] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#B45309]" />
            <h2 className="font-display text-lg font-bold text-[#161513]">Verification &amp; Event Inbox</h2>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={markAllEmailsRead}
              className="text-xs font-medium text-[#5C5852] hover:text-[#161513] cursor-pointer"
            >
              Mark all read
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inbox"
              className="p-1 text-[#5C5852] hover:text-[#161513] cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-4 bg-[#F7F5F2] border-b border-[#E6E2DC] text-xs text-[#5C5852]">
          Simulated email outbox for Phase A verification. OTP codes, ticket confirmations, and refund notifications appear here in real time.
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#E6E2DC]">
          {state.emails.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#5C5852]">No messages delivered yet.</div>
          ) : (
            state.emails.map((eml) => (
              <div key={eml.id} className="p-5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-[#5C5852]">
                  <span className="font-medium text-[#161513] truncate">{eml.toEmail}</span>
                  <span className="font-mono tabular-nums shrink-0">{formatDateTime(eml.createdAt)}</span>
                </div>
                <div className="text-sm font-semibold text-[#161513]">{eml.subject}</div>
                <p className="text-xs text-[#5C5852] leading-relaxed">{eml.body}</p>
                {eml.otpCode && (
                  <div className="pt-1 flex items-center gap-2">
                    <span className="text-xs text-[#5C5852]">OTP Code:</span>
                    <span className="font-mono text-sm font-bold tracking-widest px-2.5 py-1 bg-[#F7F5F2] border border-[#E6E2DC] rounded text-[#161513]">
                      {eml.otpCode}
                    </span>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

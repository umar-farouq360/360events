import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useEnableTotp, useSetupTotp } from '../api/auth';
import { errorText } from '../api/client';
import { QrCodeGraphic } from './QrCodeGraphic';

const input = 'px-3 py-2 text-sm border border-[#E6E2DC] rounded bg-white';
const button =
  'px-4 py-2 text-xs font-semibold bg-[#121210] text-white rounded-md disabled:opacity-45 cursor-pointer';

/** Shown to an administrator without an authenticator: every password-and-code action needs one. */
export function AdminTotpSetup() {
  const setup = useSetupTotp();
  const enable = useEnableTotp();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const error = enable.error ?? setup.error;

  return (
    <section className="bg-[#FFFBEB] border border-[#FDE68A] rounded-lg p-5 space-y-3">
      <h2 className="font-semibold text-sm text-[#92400E] flex items-center gap-2">
        <ShieldCheck className="w-4 h-4" />
        Set up your authenticator app
      </h2>
      <p className="text-xs text-[#92400E]">
        Payouts, holds, suspensions and policy changes are blocked until you add one.
      </p>

      {setup.data === undefined ? (
        <div className="flex flex-wrap gap-2">
          <input
            type="password"
            autoComplete="current-password"
            aria-label="Your password"
            placeholder="Your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={input}
          />
          <button
            type="button"
            disabled={password === '' || setup.isPending}
            onClick={() => setup.mutate({ password })}
            className={button}
          >
            Show QR code
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <QrCodeGraphic payload={setup.data.otpauthUrl} size={180} label="Authenticator setup QR code" />
          <p className="text-xs text-[#92400E]">
            Scan it, or type this key into the app:{' '}
            <code className="font-mono break-all">{setup.data.secret}</code>
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              aria-label="6-digit code"
              placeholder="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className={input}
            />
            <button
              type="button"
              disabled={code.length !== 6 || enable.isPending}
              onClick={() => enable.mutate({ code })}
              className={button}
            >
              Turn on authenticator
            </button>
          </div>
        </div>
      )}

      {error !== null && (
        <p role="alert" className="text-xs text-[#B91C1C]">
          {errorText(error)}
        </p>
      )}
    </section>
  );
}

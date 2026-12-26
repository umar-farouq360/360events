import { Link, useSearchParams } from 'react-router';
import type { PaymentOutcome } from '@360events/shared';
import { ApiError } from '../api/client';
import { usePaymentVerification } from '../api/orders';

interface OutcomeCopy {
  title: string;
  body: string;
  tone: 'good' | 'warn' | 'bad';
}

const OUTCOMES: Record<PaymentOutcome, OutcomeCopy> = {
  confirmed: { tone: 'good', title: 'Payment confirmed', body: 'Your tickets are ready in My Tickets.' },
  already_processed: { tone: 'good', title: 'Payment confirmed', body: 'Your tickets are ready in My Tickets.' },
  not_successful: {
    tone: 'warn',
    title: 'Payment not completed',
    body: 'Paystack did not report a successful payment. Go back to the event to try again.',
  },
  unknown_reference: { tone: 'bad', title: 'Payment not found', body: 'We could not match this payment to an order.' },
  amount_mismatch: {
    tone: 'bad',
    title: 'Payment needs review',
    body: 'The amount paid does not match your order. Contact support with your payment reference.',
  },
  unfulfillable_refunded: {
    tone: 'warn',
    title: 'Payment refunded',
    body: 'Your order expired or sold out before payment arrived, so the money is being returned to you.',
  },
  duplicate_refunded: {
    tone: 'warn',
    title: 'Duplicate payment refunded',
    body: 'This order was already paid. The extra payment is being returned to you.',
  },
};

const TONE: Record<OutcomeCopy['tone'], string> = {
  good: 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]',
  warn: 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]',
  bad: 'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]',
};

export function CheckoutCallback({ onOpenAuth }: { onOpenAuth: () => void }) {
  const [params] = useSearchParams();
  const reference = params.get('reference') ?? params.get('trxref');
  const { data, error, isPending } = usePaymentVerification(reference);

  let copy: OutcomeCopy | null = null;
  if (reference === null) {
    copy = { tone: 'bad', title: 'No payment to check', body: 'This link is missing its payment reference.' };
  } else if (data !== undefined) {
    copy = OUTCOMES[data.outcome];
  } else if (error instanceof ApiError && error.status === 401) {
    copy = { tone: 'warn', title: 'Sign in to see this payment', body: 'Use the account you paid with.' };
  } else if (error !== null) {
    copy = { tone: 'bad', title: 'Could not check this payment', body: 'Refresh to try again. Your tickets appear in My Tickets once payment is confirmed.' };
  }

  return (
    <div className="max-w-xl mx-auto px-4 sm:px-8 py-16">
      {isPending && reference !== null ? (
        <p role="status" className="text-sm text-[#5C5852]">Checking your payment…</p>
      ) : (
        copy !== null && (
          <section role="status" className={`rounded-lg border p-6 ${TONE[copy.tone]}`}>
            <h1 className="text-lg font-semibold">{copy.title}</h1>
            <p className="mt-2 text-sm">{copy.body}</p>
            <div className="mt-5 flex gap-3 text-sm font-semibold">
              {error instanceof ApiError && error.status === 401 ? (
                <button type="button" onClick={onOpenAuth} className="underline cursor-pointer">Sign in</button>
              ) : (
                <Link to="/tickets" className="underline">Go to My Tickets</Link>
              )}
              <Link to="/" className="underline">Browse events</Link>
            </div>
          </section>
        )
      )}
    </div>
  );
}

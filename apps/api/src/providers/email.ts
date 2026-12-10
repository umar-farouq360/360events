import type { EmailConfig } from '../config';
import { AppError } from '../lib/errors';
import type { EmailMessage, EmailProvider } from './types';

export class EmailDeliveryError extends AppError {
  constructor(message: string) {
    super('EMAIL_DELIVERY_FAILED', message, 502);
    this.name = 'EmailDeliveryError';
  }
}

export interface ResendOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

/** Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export class ResendEmailProvider implements EmailProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(
    private readonly config: EmailConfig,
    options: ResendOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.baseUrl = options.baseUrl ?? 'https://api.resend.com';
  }

  async send(message: EmailMessage): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/emails`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: this.config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          ...(message.html === undefined ? {} : { html: message.html }),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new EmailDeliveryError('Could not reach the email service.');
    }
    if (!response.ok) throw new EmailDeliveryError(`Email service responded with HTTP ${response.status}.`);
  }
}

export interface MinimalLogger {
  info(obj: Record<string, unknown>, msg: string): void;
}

/**
 * Development fallback when RESEND_API_KEY is absent: prints the email (including OTP codes)
 * to the server log. config.ts guarantees this is never used in production.
 */
export class ConsoleEmailProvider implements EmailProvider {
  constructor(private readonly logger: MinimalLogger) {}

  send(message: EmailMessage): Promise<void> {
    this.logger.info({ to: message.to, subject: message.subject, text: message.text }, '[dev email] not sent, printed instead');
    return Promise.resolve();
  }
}

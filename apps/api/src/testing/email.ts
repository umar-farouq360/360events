import type { EmailMessage, EmailProvider } from '../providers';

/** Captures outgoing email so tests can read OTP codes. */
export class MemoryEmailProvider implements EmailProvider {
  readonly sent: EmailMessage[] = [];
  failNext = false;

  send(message: EmailMessage): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('simulated email outage'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }

  /** The most recent 6-digit code sent to an address. */
  lastCode(to: string): string {
    const message = [...this.sent].reverse().find((m) => m.to === to);
    const code = message?.text.match(/\b(\d{6})\b/)?.[1];
    if (code === undefined) throw new Error(`No OTP email found for ${to}`);
    return code;
  }

  countTo(to: string): number {
    return this.sent.filter((m) => m.to === to).length;
  }
}

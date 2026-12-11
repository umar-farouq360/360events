import type { JobQueue } from '../../jobs/queue';
import type { EmailMessage } from '../../providers';
import { composeEmail, type EmailContent } from './templates';

/**
 * Business emails go through the send-email queue (retryable, observable, de-duplicated by key), so a
 * mail-provider outage never fails or rolls back the business operation that triggered it (§17).
 */
export class Notifier {
  constructor(private readonly queue: JobQueue) {}

  async send(message: EmailMessage, dedupeKey?: string): Promise<void> {
    await this.queue.enqueue('send-email', message, dedupeKey === undefined ? {} : { singletonKey: dedupeKey });
  }

  async notify(to: string, content: EmailContent, dedupeKey?: string): Promise<void> {
    await this.send(composeEmail(to, content), dedupeKey);
  }
}

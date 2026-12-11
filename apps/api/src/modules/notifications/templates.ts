import type { EmailMessage } from '../../providers';

export interface EmailContent {
  subject: string;
  paragraphs: string[];
  /** Optional call-to-action line appended as plain text and as a link. */
  action?: { label: string; url: string };
}

const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function composeEmail(to: string, content: EmailContent): EmailMessage {
  const text = [...content.paragraphs, ...(content.action === undefined ? [] : [`${content.action.label}: ${content.action.url}`])].join('\n\n');
  const html =
    content.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('') +
    (content.action === undefined ? '' : `<p><a href="${escapeHtml(content.action.url)}">${escapeHtml(content.action.label)}</a></p>`);
  return { to, subject: content.subject, text, html };
}

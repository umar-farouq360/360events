import type { OtpPurpose } from '@360events/shared';
import type { EmailMessage } from '../../providers';

export function otpEmail(to: string, purpose: OtpPurpose, code: string, ttlMinutes: number): EmailMessage {
  const verify = purpose === 'verify_email';
  const subject = verify ? 'Verify your 360Events email' : 'Reset your 360Events password';
  const lead = verify ? 'Use this code to verify your email address:' : 'Use this code to reset your password:';
  const text = `${lead}\n\n${code}\n\nIt expires in ${ttlMinutes} minutes. If you did not request it, you can ignore this email; nobody can use it without access to your inbox.`;
  const html = `<p>${lead}</p><p style="font-size:28px;letter-spacing:6px;font-weight:700">${code}</p><p>It expires in ${ttlMinutes} minutes. If you did not request it, you can ignore this email.</p>`;
  return { to, subject, text, html };
}

export function passwordChangedEmail(to: string): EmailMessage {
  return {
    to,
    subject: 'Your 360Events password was changed',
    text: 'Your password was just changed and all devices were signed out. If this was not you, reset your password immediately and contact support.',
  };
}

export function accountDeletedEmail(to: string): EmailMessage {
  return {
    to,
    subject: 'Your 360Events account has been deleted',
    text: 'Your account was deleted and your personal details were anonymised. Records we must legally keep (orders and financial entries) are retained without your personal information.',
  };
}

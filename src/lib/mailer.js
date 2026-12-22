// Provider-agnostic mailer (Batch 2, Dec 18 2026).
//
// Configuration (env only, never commit values):
//   Resend:  RESEND_API_KEY (+ MAIL_FROM, e.g. "cuteyea <hello@yourdomain>")
//   SMTP:    SMTP_HOST, SMTP_PORT (587 default), SMTP_USER, SMTP_PASS,
//            SMTP_SECURE=true for implicit TLS (port 465), MAIL_FROM
//   MAIL_FROM / EMAIL_FROM / SMTP_FROM set the From header for either.
//
// If no provider is configured the message is NOT sent: the full text
// (including the action link) is written to the server log only, so the
// flow stays testable end-to-end before an email provider exists. The
// link/token is never returned in an API response.
//
// sendMail never throws: auth flows (signup, forgot-password) must not
// fail because mail is down. It resolves to
// { delivered, provider: 'resend'|'smtp'|'none', error? }.
import nodemailer from 'nodemailer';
import { logError } from './monitoring.js';

const fromAddress = () =>
  process.env.MAIL_FROM || process.env.EMAIL_FROM || process.env.SMTP_FROM || '';

export function mailerProvider() {
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.SMTP_HOST) return 'smtp';
  return 'none';
}

async function sendViaResend({ to, subject, text, html, replyTo }) {
  const from = fromAddress() || 'cuteyea <onboarding@resend.dev>';
  if (!fromAddress()) {
    console.warn('[mailer] MAIL_FROM not set; using Resend onboarding sender (delivers only to the Resend account owner). Set MAIL_FROM to an address on a verified sending domain.');
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, text, html,
      ...(replyTo ? { reply_to: replyTo } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend ${res.status}: ${body.slice(0, 300)}`);
  }
}

let smtpTransport = null;
async function sendViaSmtp({ to, subject, text, html, replyTo }) {
  if (!smtpTransport) {
    const port = Number(process.env.SMTP_PORT || 587);
    smtpTransport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE === 'true' || port === 465,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' }
        : undefined,
    });
  }
  await smtpTransport.sendMail({
    from: fromAddress() || process.env.SMTP_USER || 'cuteyea@localhost',
    to, subject, text, html, ...(replyTo ? { replyTo } : {}),
  });
}

export async function sendMail({ to, subject, text, html, replyTo, redactLog }) {
  const provider = mailerProvider();
  if (provider === 'none') {
    // Server log only — this is the pre-provider test path. Do not add
    // the link to any API response. redactLog (contact form): sender
    // details/message must never reach the log, so log nothing of it.
    if (redactLog) {
      console.log('[mailer:unconfigured] No RESEND_API_KEY / SMTP_HOST set; email not sent (content redacted).');
    } else {
      console.log(`[mailer:unconfigured] No RESEND_API_KEY / SMTP_HOST set; email not sent.\nTo: ${to}\nSubject: ${subject}\n${text}`);
    }
    return { delivered: false, provider };
  }
  try {
    if (provider === 'resend') await sendViaResend({ to, subject, text, html, replyTo });
    else await sendViaSmtp({ to, subject, text, html, replyTo });
    return { delivered: true, provider };
  } catch (err) {
    logError('mailer', err, { detail: `provider ${provider} send failed` });
    return { delivered: false, provider, error: String(err && err.message ? err.message : err) };
  }
}

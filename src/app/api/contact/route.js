import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { clientIp, dbHit, rateLimited, LIMITS } from '@/lib/rate-limit';
import {
  validateContactInput, storeContactMessage, markContactEmailNotified,
} from '@/lib/contact';
import { sendMail, mailerProvider } from '@/lib/mailer';
import { logError } from '@/lib/monitoring';

export const dynamic = 'force-dynamic';

// Contact form (Dec 22 2026): POST {name, email, topic, message}.
// Stored in ContactMessage (lazy DDL, shared emus-db) and read in
// /addy; an email notification goes to hello@cuteyea.com (override with
// CONTACT_NOTIFY_EMAIL) with reply-to set to the sender, when a mail
// provider is configured. The stored copy is the source of truth — a
// mail failure never loses the message or fails the request.
// Anti-spam: honeypot field + DB-backed rate limits per IP and per
// email (hashed keys; no raw IP/email in the rate-limit table).
// Privacy: sender details are never returned publicly or logged; the
// contact filter blocks phone/links/other platforms in name/message
// (the email field itself is exempt so the team can reply).

const escHtml = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const SUCCESS = {
  ok: true,
  message: 'Thank you — your message has been sent. We will reply to the email address you gave.',
};

export async function POST(req) {
  const body = await req.json().catch(() => ({}));

  // Honeypot: real visitors never see/fill this field. Bots get a fake
  // success; nothing is stored or emailed.
  if (String(body.company || '').trim()) {
    return NextResponse.json(SUCCESS, { status: 201 });
  }

  const input = validateContactInput(body);
  if (!input.ok) {
    if (input.status === 422) {
      // Contact filter hit: log reason/context only, never the text.
      await db.filterAttempt.create({ data: {
        userId: null, participantId: null, context: 'CONTACT_FORM',
        reason: input.reason || 'contact details', excerpt: '' } }).catch(() => {});
    }
    return NextResponse.json({ error: input.error, field: input.field },
      { status: input.status || 400 });
  }

  const ipRetry = await dbHit(LIMITS.contactIp.bucket,
    `ip:${clientIp(req)}`, LIMITS.contactIp.limit, LIMITS.contactIp.windowMs);
  if (ipRetry) {
    return rateLimited(ipRetry,
      'Too many messages — please wait a bit and try again.');
  }
  const emailRetry = await dbHit(LIMITS.contactEmail.bucket,
    `email:${input.email}`, LIMITS.contactEmail.limit, LIMITS.contactEmail.windowMs);
  if (emailRetry) {
    return rateLimited(emailRetry,
      'Too many messages from this email address — please wait a bit and try again.');
  }

  let id;
  try {
    id = await storeContactMessage(input);
  } catch (err) {
    logError('contact', err, { detail: 'contact message store failed' });
    return NextResponse.json({
      error: 'Your message could not be sent right now. Please try again in a few minutes.',
    }, { status: 500 });
  }

  // Email notification (best-effort; stored copy above is authoritative).
  // redactLog: if no provider is configured, the mailer must not write
  // the sender's details/message to the server log.
  if (mailerProvider() !== 'none') {
    const to = (process.env.CONTACT_NOTIFY_EMAIL || 'hello@cuteyea.com').trim();
    const text = [
      `New cuteyea contact message (${input.topic})`,
      '',
      `Name: ${input.name}`,
      `Email: ${input.email}`,
      `Topic: ${input.topic}`,
      '',
      input.message,
      '',
      'Reply to this email to answer the sender. The message is also stored in /addy (Contact messages).',
    ].join('\n');
    const html = `<p><b>New cuteyea contact message (${escHtml(input.topic)})</b></p>`
      + `<p>Name: ${escHtml(input.name)}<br>Email: ${escHtml(input.email)}<br>`
      + `Topic: ${escHtml(input.topic)}</p>`
      + `<p>${escHtml(input.message).replace(/\n/g, '<br>')}</p>`
      + '<p>Reply to this email to answer the sender. The message is also stored in /addy (Contact messages).</p>';
    const sent = await sendMail({
      to,
      subject: `[cuteyea contact] ${input.topic}`,
      text, html,
      replyTo: input.email,
      redactLog: true,
    }).catch(() => ({ delivered: false }));
    if (sent.delivered) {
      await markContactEmailNotified(id).catch(() => {});
    }
  }

  return NextResponse.json(SUCCESS, { status: 201 });
}

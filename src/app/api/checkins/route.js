import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { checkContact, crisisCheck, CRISIS_REASON, DELETED_NOTICE } from '@/lib/filter';
import {
  CHECKIN_TEMPLATES, templateById, parseScheduledFor,
  deliverCheckin, processDueCheckins,
} from '@/lib/checkins';

export const dynamic = 'force-dynamic';

// Surprise check-ins & jokes (Batch 4). CAF composes to active subscribers
// (all, or selected), send now or schedule (stored UTC; composer timezone
// kept for display). Delivery = diary DM (kind CHECKIN|JOKE) + notification.
// Due scheduled rows are processed on API polls — no cron service at $0.

function shapeCheckin(c) {
  return {
    id: c.id, kind: c.kind, body: c.body, templateId: c.templateId,
    audience: c.audience, status: c.status,
    scheduledFor: c.scheduledFor, timezone: c.timezone, sentAt: c.sentAt,
    deliveredCount: c.deliveredCount, skippedCount: c.skippedCount,
    recipientCount: c.audience === 'SELECTED'
      ? c.recipientIds.split(',').filter(Boolean).length : null,
    createdAt: c.createdAt,
  };
}

export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  await processDueCheckins();
  const base = {
    templates: CHECKIN_TEMPLATES,
    checkinsOptIn: me.checkinsOptIn !== false,
    role: me.role,
  };
  if (me.role !== 'CAF') return NextResponse.json({ ...base, checkins: [], subscribers: [] });
  const [mine, subs] = await Promise.all([
    db.checkin.findMany({ where: { cafId: me.id }, orderBy: { createdAt: 'desc' }, take: 50 }).catch(() => []),
    db.subscription.findMany({
      where: { cafId: me.id, status: 'ACTIVE' }, include: { client: true },
      orderBy: { createdAt: 'desc' },
    }).catch(() => []),
  ]);
  const now = new Date();
  return NextResponse.json({
    ...base,
    checkins: mine.map(shapeCheckin),
    subscribers: subs
      .filter((s) => !s.currentPeriodEnd || s.currentPeriodEnd > now)
      .map((s) => ({
        ...publicUser(s.client),
        checkinsOptIn: s.client.checkinsOptIn !== false,
        since: s.createdAt, priceCents: s.priceCents,
      })),
  });
}

export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.status !== 'ACTIVE') return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));

  // Explicit due-processing endpoint (also happens on polls).
  if (b.action === 'process-due') {
    const r = await processDueCheckins({ force: true });
    return NextResponse.json({ ok: true, processed: r.processed });
  }

  if (me.role !== 'CAF') {
    return NextResponse.json({ error: 'Only CAFs send surprise check-ins to subscribers.' }, { status: 403 });
  }

  if (b.action === 'cancel') {
    const row = await db.checkin.findUnique({ where: { id: String(b.id || '') } }).catch(() => null);
    if (!row || row.cafId !== me.id) return NextResponse.json({ error: 'Check-in not found.' }, { status: 404 });
    if (row.status !== 'SCHEDULED') {
      return NextResponse.json({ error: 'Only a scheduled check-in can be cancelled.' }, { status: 409 });
    }
    const updated = await db.checkin.update({ where: { id: row.id }, data: { status: 'CANCELLED' } });
    return NextResponse.json({ ok: true, checkin: shapeCheckin(updated) });
  }

  // Compose: template or own words. Contact filter + crisis check both run
  // server-side; a hit blocks the broadcast entirely (nothing is stored or
  // sent) and logs a FilterAttempt with no excerpt, like DMs.
  const template = b.templateId ? templateById(String(b.templateId)) : null;
  if (b.templateId && !template) return NextResponse.json({ error: 'Unknown template.' }, { status: 400 });
  const kind = (b.kind === 'JOKE' || template?.kind === 'JOKE') && b.kind !== 'CHECKIN' ? 'JOKE' : 'CHECKIN';
  const body = String(b.body || template?.body || '').trim().slice(0, 1000);
  if (!body) return NextResponse.json({ error: 'Pick a template or write your check-in first.' }, { status: 400 });

  const crisis = crisisCheck(body);
  const contact = checkContact(body);
  if (contact.blocked || crisis) {
    await db.filterAttempt.create({
      data: { userId: me.id, context: 'CHECKIN', reason: contact.blocked ? contact.reason : CRISIS_REASON, excerpt: '' },
    }).catch(() => {});
    if (contact.blocked) {
      return NextResponse.json({ error: DELETED_NOTICE, deleted: true, reason: contact.reason, crisis }, { status: 422 });
    }
    // Crisis language is never broadcast as a surprise: block, and the UI
    // shows the sender the 988 card (crisis:true), same as DMs.
    return NextResponse.json({
      error: 'That wording sounds like crisis language, so it was not sent. If you or someone you know needs help, call or text 988 (US) or local emergency.',
      deleted: true, crisis: true,
    }, { status: 422 });
  }

  const audience = b.audience === 'SELECTED' ? 'SELECTED' : 'ALL';
  let recipientIds = '';
  if (audience === 'SELECTED') {
    const handles = Array.isArray(b.recipientHandles)
      ? [...new Set(b.recipientHandles.map((h) => String(h).toLowerCase()).filter(Boolean))]
      : [];
    if (!handles.length) return NextResponse.json({ error: 'Pick at least one subscriber, or send to all.' }, { status: 400 });
    const subs = await db.subscription.findMany({
      where: { cafId: me.id, status: 'ACTIVE' }, include: { client: true },
    });
    const byHandle = new Map(subs.map((s) => [s.client.handle, s.client]));
    const invalid = handles.filter((h) => !byHandle.has(h));
    if (invalid.length) {
      return NextResponse.json({
        error: `Check-ins go to your active subscribers only — not subscribed: ${invalid.map((h) => '@' + h).join(', ')}.`,
      }, { status: 400 });
    }
    recipientIds = handles.map((h) => byHandle.get(h).id).join(',');
  } else {
    const activeCount = await db.subscription.count({ where: { cafId: me.id, status: 'ACTIVE' } });
    if (!activeCount && !b.scheduledFor) {
      return NextResponse.json({ error: 'You have no active subscribers yet — check-ins unlock when a friend subscribes.' }, { status: 409 });
    }
  }

  const { date: scheduledFor, error: scheduleError } = parseScheduledFor(b.scheduledFor);
  if (scheduleError) return NextResponse.json({ error: scheduleError }, { status: 400 });
  const timezone = typeof b.timezone === 'string' && b.timezone.length <= 64 ? b.timezone : me.timezone;

  const row = await db.checkin.create({
    data: {
      cafId: me.id, kind, body,
      templateId: template && body === template.body ? template.id : null,
      audience, recipientIds,
      status: scheduledFor ? 'SCHEDULED' : 'SENDING',
      scheduledFor, timezone,
    },
  });
  if (scheduledFor) {
    return NextResponse.json({ ok: true, scheduled: true, checkin: shapeCheckin(row) });
  }
  const { delivered, skipped } = await deliverCheckin(row);
  const fresh = await db.checkin.findUnique({ where: { id: row.id } });
  return NextResponse.json({
    ok: true, scheduled: false, delivered, skipped, checkin: shapeCheckin(fresh || row),
  });
}

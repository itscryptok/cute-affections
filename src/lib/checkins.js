// Surprise check-ins & jokes (Batch 4, Dec 18 2026).
//
// A CAF composes a platonic check-in or gentle joke to their active
// subscribers: send now, or schedule (composer picks a wall-clock time in a
// timezone; the API stores it UTC). Delivery creates a diary DM from the CAF
// (Message.kind CHECKIN|JOKE, checkinId set) plus a CHECKIN_RECEIVED
// notification. Friends opt in/out with User.checkinsOptIn — DEFAULT ON with
// a clear opt-out toggle in Subs/Profile (owner choice for Batch 4: surprise
// check-ins are part of the friendship; opting out stops all future ones,
// including already-scheduled broadcasts, because opt-in is re-checked at
// delivery time).
//
// Scheduling at $0: there is no cron service. Due check-ins are processed
// opportunistically on API requests/polls (presence heartbeat, notifications
// list, conversations, diary thread poll, check-ins endpoints), throttled
// per instance. Limitation: if nobody uses the app (and the free API is
// asleep), a scheduled check-in waits until the next request after its time
// — it is never lost, just delivered late. A real scheduler/cron is the
// upgrade path when the app leaves the free tier.
import { db } from './db';
import { logError } from './monitoring.js';
import { notify } from './notify';
import { flagCheck } from './filter';

export { CHECKIN_TEMPLATES, templateById, parseScheduledFor } from './checkin-templates';

// Active subscribers of a CAF who may receive a check-in right now:
// subscription ACTIVE and not past period end, friend opted in, account
// active, no block in either direction. `onlyIds` (SELECTED audience)
// narrows the set; everyone else counts as skipped at delivery.
export async function eligibleRecipients(cafId, onlyIds = null) {
  const subs = await db.subscription.findMany({
    where: { cafId, status: 'ACTIVE' },
    include: { client: true },
  });
  const now = new Date();
  const wanted = onlyIds && onlyIds.length ? new Set(onlyIds) : null;
  const blocks = await db.block.findMany({
    where: { OR: [{ blockerId: cafId }, { blockedId: cafId }] },
    select: { blockerId: true, blockedId: true },
  }).catch(() => []);
  const blockedWith = new Set(blocks.map((b) => (b.blockerId === cafId ? b.blockedId : b.blockerId)));
  const eligible = [];
  let skipped = 0;
  for (const s of subs) {
    const friend = s.client;
    const inAudience = !wanted || wanted.has(friend.id);
    if (!inAudience) continue; // not part of this broadcast at all
    const ok = friend.status === 'ACTIVE'
      && friend.checkinsOptIn !== false
      && !blockedWith.has(friend.id)
      && (!s.currentPeriodEnd || s.currentPeriodEnd > now);
    if (ok) eligible.push(friend); else skipped += 1;
  }
  // SELECTED ids who are no longer active subscribers also count as skipped.
  if (wanted) {
    const subIds = new Set(subs.map((s) => s.clientId));
    for (const id of wanted) if (!subIds.has(id)) skipped += 1;
  }
  return { eligible, skipped };
}

// Deliver one check-in now: DM (kind CHECKIN|JOKE) + notification per
// eligible recipient. Idempotent per recipient via Message.checkinId, so a
// retry after a partial failure never double-sends.
export async function deliverCheckin(checkin) {
  const caf = await db.user.findUnique({ where: { id: checkin.cafId } });
  if (!caf || caf.status !== 'ACTIVE') { // Batch 6: deleted CAF check-ins never send
    await db.checkin.update({ where: { id: checkin.id }, data: { status: 'CANCELLED' } }).catch(() => {});
    return { delivered: 0, skipped: 0 };
  }
  const onlyIds = checkin.audience === 'SELECTED'
    ? checkin.recipientIds.split(',').map((s) => s.trim()).filter(Boolean)
    : null;
  const { eligible, skipped } = await eligibleRecipients(caf.id, onlyIds);
  const flagReason = flagCheck(checkin.body);
  let delivered = 0;
  for (const friend of eligible) {
    const already = await db.message.findFirst({
      where: { checkinId: checkin.id, receiverId: friend.id }, select: { id: true },
    }).catch(() => null);
    if (already) { delivered += 1; continue; }
    await db.message.create({
      data: {
        senderId: caf.id, receiverId: friend.id, body: checkin.body,
        kind: checkin.kind === 'JOKE' ? 'JOKE' : 'CHECKIN',
        checkinId: checkin.id,
        flagged: !!flagReason, flagReason,
      },
    });
    await notify(friend.id, {
      type: 'CHECKIN_RECEIVED',
      title: checkin.kind === 'JOKE'
        ? `A little joke from ${caf.displayName}`
        : `Surprise check-in from ${caf.displayName}`,
      body: checkin.body.slice(0, 140),
      actorHandle: caf.handle,
      link: `#/messages/${caf.handle}`,
    });
    delivered += 1;
  }
  await db.checkin.update({
    where: { id: checkin.id },
    data: { status: 'SENT', sentAt: new Date(), deliveredCount: delivered, skippedCount: skipped },
  });
  return { delivered, skipped };
}

let lastProcessAt = 0;
// Deliver every due SCHEDULED check-in. Throttled to once per 20s per
// instance unless forced (explicit endpoint / composer actions), because it
// rides on frequent polls. Claims each row (SCHEDULED -> SENDING) so two
// concurrent requests cannot double-deliver.
export async function processDueCheckins({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastProcessAt < 20000) return { processed: 0, throttled: true };
  lastProcessAt = now;
  let processed = 0;
  try {
    const due = await db.checkin.findMany({
      where: { status: 'SCHEDULED', scheduledFor: { lte: new Date() } },
      orderBy: { scheduledFor: 'asc' }, take: 20,
    });
    for (const row of due) {
      const claim = await db.checkin.updateMany({
        where: { id: row.id, status: 'SCHEDULED' }, data: { status: 'SENDING' },
      });
      if (!claim.count) continue; // another request claimed it
      try {
        await deliverCheckin(row);
        processed += 1;
      } catch (e) {
        logError('checkins.delivery', e, { detail: `checkin ${row.id}; will retry on a later poll` });
        await db.checkin.update({ where: { id: row.id }, data: { status: 'SCHEDULED' } }).catch(() => {});
      }
    }
  } catch (e) {
    logError('checkins.process-due', e);
  }
  return { processed };
}

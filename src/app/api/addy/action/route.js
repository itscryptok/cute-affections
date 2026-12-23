import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { addySession, ADDY_ADMIN } from '@/lib/addy';
import { audit } from '@/lib/audit';
import { deleteAccount } from '@/lib/account-data';
import { moderateReview } from '@/lib/reviews';
import { adminRefundPayment } from '@/lib/payments';
import { notifyCafOfRefund } from '@/lib/admin-chat';

export const dynamic = 'force-dynamic';

// /addy management actions. Every action is audit-logged as addy-admin.
// Flagged: report-resolve|report-dismiss|report-reopen|report-note
//   (kind report|randomReport), post-hide|post-remove|post-restore,
//   flag-clear (kind post|dm|random).
// Users: user-ban|user-unban|user-suspend, user-role (role CAF|CLIENT),
//   user-availability-off, user-verify-reset, user-delete (confirm handle).
// Guests: guest-ban|guest-unban (anonId).
export async function POST(req) {
  const session = await addySession(req).catch(() => null);
  if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const { action, kind, id, handle, anonId, role, note, confirm } =
    await req.json().catch(() => ({}));
  const cleanNote = note ? String(note).slice(0, 1000) : null;
  const me = ADDY_ADMIN;

  /* ---- report triage ---- */
  const REPORT_STATUS = {
    'report-resolve': 'RESOLVED', 'report-dismiss': 'DISMISSED', 'report-reopen': 'OPEN',
  };
  if (REPORT_STATUS[action] || action === 'report-note') {
    const isRandom = kind === 'randomReport';
    const model = isRandom ? db.randomReport : db.report;
    const row = await model.findUnique({
      where: { id: String(id || '') },
      ...(isRandom ? {} : { include: { reported: true } }),
    }).catch(() => null);
    if (!row) return NextResponse.json({ error: 'Report not found.' }, { status: 404 });
    const data = {};
    if (REPORT_STATUS[action]) {
      data.status = REPORT_STATUS[action];
      data.resolvedBy = action === 'report-reopen' ? null : me.handle;
      data.resolvedAt = action === 'report-reopen' ? null : new Date();
    }
    if (cleanNote !== null) data.adminNote = cleanNote;
    if (!Object.keys(data).length) {
      return NextResponse.json({ error: 'Nothing to update — add a note.' }, { status: 400 });
    }
    const updated = await model.update({ where: { id: row.id }, data });
    await audit(me, action.replace('report-', 'REPORT_').toUpperCase(),
      isRandom ? 'RANDOM_REPORT' : 'REPORT', row.id, {
        targetHandle: isRandom ? null : row.reported?.handle || null,
        detail: `Report ${row.status || 'OPEN'} -> ${updated.status}: ${String(row.reason || '').slice(0, 200)}`,
        note: cleanNote,
      });
    return NextResponse.json({ ok: true, status: updated.status, adminNote: updated.adminNote });
  }

  /* ---- post moderation / flag clear ---- */
  const POST_STATUS = { 'post-hide': 'HIDDEN', 'post-remove': 'REMOVED', 'post-restore': 'VISIBLE' };
  if (POST_STATUS[action]) {
    const post = await db.post.findUnique({
      where: { id: String(id || '') }, include: { author: true },
    }).catch(() => null);
    if (!post) return NextResponse.json({ error: 'Post not found.' }, { status: 404 });
    const updated = await db.post.update({
      where: { id: post.id },
      data: {
        moderationStatus: POST_STATUS[action], moderatedAt: new Date(), moderatedBy: me.handle,
        ...(action === 'post-restore' ? { flagged: false, flagReason: null } : {}),
      },
    });
    await audit(me, action.replace('post-', 'POST_').toUpperCase(), 'POST', post.id, {
      targetHandle: post.author.handle,
      detail: `Post ${post.moderationStatus || 'VISIBLE'} -> ${updated.moderationStatus}`,
      note: cleanNote,
    });
    return NextResponse.json({ ok: true, moderationStatus: updated.moderationStatus });
  }
  if (action === 'flag-clear') {
    const models = { post: db.post, dm: db.message, random: db.randomMessage };
    const model = models[kind];
    if (!model) return NextResponse.json({ error: 'kind must be post, dm or random.' }, { status: 400 });
    const row = await model.findUnique({ where: { id: String(id || '') } }).catch(() => null);
    if (!row) return NextResponse.json({ error: 'Flagged item not found.' }, { status: 404 });
    await model.update({ where: { id: row.id }, data: { flagged: false, flagReason: null } });
    await audit(me, 'FLAG_CLEAR', kind.toUpperCase(), row.id, {
      detail: `Cleared flag (${row.flagReason || 'flagged'})`, note: cleanNote,
    });
    return NextResponse.json({ ok: true });
  }

  /* ---- review moderation (Dec 21 2026) ---- */
  if (action === 'review-approve' || action === 'review-reject') {
    const status = action === 'review-approve' ? 'APPROVED' : 'REJECTED';
    const review = await moderateReview(id, status, me.handle, cleanNote).catch(() => null);
    if (!review) return NextResponse.json({ error: 'Review not found.' }, { status: 404 });
    await audit(me, status === 'APPROVED' ? 'REVIEW_APPROVE' : 'REVIEW_REJECT',
      'REVIEW', review.id, {
        targetHandle: review.cafHandle || null,
        detail: `${review.kind} review by ${review.authorName} (${review.rating} stars) -> ${status}`,
        note: cleanNote,
      });
    return NextResponse.json({ ok: true, status });
  }

  /* ---- payment refund/release (Dec 22 2026) ---- */
  if (action === 'payment-refund') {
    if (String(confirm || '') !== 'REFUND') {
      return NextResponse.json({ error: 'Type REFUND (in uppercase) to confirm this refund to the payer — lowercase will not go through.' }, { status: 400 });
    }
    const r = await adminRefundPayment({ ledgerId: id, tipId: kind === 'tip' ? id : null });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status || 400 });
    // Refund awareness (Dec 23 2026): message the CAF in their admin
    // thread so the changed balance is never a surprise. Deduped by
    // refund reference; a notice failure never undoes the refund.
    let cafNotified = false;
    try {
      const ledger = await db.paymentLedger.findUnique({ where: { id: String(r.ledgerId || '') } }).catch(() => null);
      if (ledger) {
        const notice = await notifyCafOfRefund(ledger);
        cafNotified = !!notice.ok;
      }
    } catch { cafNotified = false; }
    r.cafNotified = cafNotified;
    await audit(me, 'PAYMENT_REFUND', 'PAYMENT', r.ledgerId, {
      targetHandle: r.recipientHandle || null,
      detail: (r.cafNotified ? 'CAF notified in admin chat. ' : 'CAF refund notice not sent. ') + (r.duplicate ? 'Refund already recorded (duplicate request, no second refund)'
        : `Refunded $${((r.amountCents||0)/100).toFixed(2)} ${r.type} to payer via ${r.mock ? 'mock' : 'Whop'}; CAF 80% before WHOP merchant fees $${((r.netCents||0)/100).toFixed(2)} and platform cut $${((r.platformCutCents||0)/100).toFixed(2)} reversed in ledger/earnings`),
      note: cleanNote,
    });
    return NextResponse.json(r);
  }

  /* ---- guest ban/unban ---- */
  if (action === 'guest-ban' || action === 'guest-unban') {
    const targetId = String(anonId || id || '');
    const before = await db.anonSession.findUnique({ where: { id: targetId } }).catch(() => null);
    if (!before) return NextResponse.json({ error: 'Guest session not found.' }, { status: 404 });
    const a = await db.anonSession.update({
      where: { id: targetId },
      data: { status: action === 'guest-ban' ? 'BANNED' : 'ACTIVE' },
    });
    await audit(me, action === 'guest-ban' ? 'BAN' : 'UNBAN', 'ANON', a.id, {
      targetHandle: a.label, detail: `Guest session ${before.status} -> ${a.status}`, note: cleanNote,
    });
    return NextResponse.json({ ok: true, status: a.status });
  }

  /* ---- registered user management ---- */
  if (String(action || '').startsWith('user-')) {
    const target = await db.user.findUnique({
      where: { handle: String(handle || '').toLowerCase() },
    }).catch(() => null);
    if (!target) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    if (target.status === 'DELETED') {
      return NextResponse.json({ error: 'This account has been deleted.' }, { status: 409 });
    }
    if (target.placeholder && ['user-delete', 'user-ban', 'user-suspend', 'user-role'].includes(action)) {
      return NextResponse.json({ error: 'Sample CAF placeholders are protected from deletion/ban/role change.' }, { status: 409 });
    }
    if (target.role === 'ADMIN' && action !== 'user-availability-off') {
      return NextResponse.json({ error: 'Admin accounts are protected here.' }, { status: 409 });
    }

    if (action === 'user-ban' || action === 'user-unban' || action === 'user-suspend') {
      const status = action === 'user-ban' ? 'BANNED' : action === 'user-suspend' ? 'SUSPENDED' : 'ACTIVE';
      const data = { status };
      if (status === 'BANNED' && target.status !== 'BANNED') {
        data.sessionVersion = { increment: 1 };
        data.availableForRandom = false;
      }
      const t = await db.user.update({ where: { id: target.id }, data });
      await db.participant.updateMany({
        where: { userId: target.id },
        data: { available: false, wantsChat: false, state: 'OFFLINE' },
      }).catch(() => {});
      await audit(me, status === 'BANNED' ? 'BAN' : status === 'SUSPENDED' ? 'SUSPEND' : 'UNBAN',
        'USER', t.id, {
          targetHandle: t.handle,
          detail: `Account ${target.status} -> ${t.status}`, note: cleanNote,
        });
      return NextResponse.json({ ok: true, handle: t.handle, status: t.status });
    }

    if (action === 'user-role') {
      if (!['CAF', 'CLIENT'].includes(role)) {
        return NextResponse.json({ error: 'role must be CAF or CLIENT.' }, { status: 400 });
      }
      const t = await db.user.update({ where: { id: target.id }, data: { role } });
      await db.participant.updateMany({ where: { userId: target.id }, data: { role } }).catch(() => {});
      await audit(me, 'ROLE_CHANGE', 'USER', t.id, {
        targetHandle: t.handle, detail: `Role ${target.role} -> ${role}`, note: cleanNote,
      });
      return NextResponse.json({ ok: true, handle: t.handle, role: t.role });
    }

    if (action === 'user-availability-off') {
      const t = await db.user.update({
        where: { id: target.id },
        data: { availableForRandom: false, availability: 'Away' },
      });
      await db.participant.updateMany({
        where: { userId: target.id }, data: { available: false, wantsChat: false },
      }).catch(() => {});
      await audit(me, 'AVAILABILITY_OFF', 'USER', t.id, {
        targetHandle: t.handle, detail: 'Availability switched off by admin', note: cleanNote,
      });
      return NextResponse.json({ ok: true, handle: t.handle });
    }

    if (action === 'user-verify-reset') {
      // Clears verification so the user must re-verify their email.
      const t = await db.user.update({
        where: { id: target.id }, data: { emailVerifiedAt: null },
      });
      await db.authToken.deleteMany({
        where: { userId: target.id, purpose: 'VERIFY_EMAIL', usedAt: null },
      }).catch(() => {});
      await audit(me, 'VERIFY_RESET', 'USER', t.id, {
        targetHandle: t.handle, detail: 'Email verification reset by admin', note: cleanNote,
      });
      return NextResponse.json({ ok: true, handle: t.handle, emailVerified: false });
    }

    if (action === 'user-delete') {
      if (String(confirm || '').toLowerCase() !== target.handle) {
        return NextResponse.json(
          { error: `Type the handle @${target.handle} to confirm deletion.` }, { status: 400 });
      }
      const summary = await deleteAccount(target);
      await audit(me, 'ACCOUNT_DELETE', 'USER', target.id, {
        targetHandle: target.handle,
        detail: 'Account deleted by admin via /addy', note: cleanNote,
      });
      return NextResponse.json({ ok: true, deleted: target.handle, summary });
    }
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { existingAnon } from '@/lib/random';
import { isCaf } from '@/lib/payments';
import { clientIp, checkLimits, hashKey } from '@/lib/rate-limit';
import { validateReviewInput, listApprovedReviews, submitReview } from '@/lib/reviews';
export const dynamic = 'force-dynamic';

// Reviews (owner Dec 21 2026).
// GET  /api/reviews            -> approved SITE reviews (carousel/page)
// GET  /api/reviews?caf=handle -> approved reviews for that CAF profile
// POST {kind:'SITE', name, rating, body}
// POST {kind:'CAF', cafHandle, chatId?, name, rating, body}
// Submissions are PENDING until an admin approves in /addy. Contact
// details are blocked; platonic rules apply. Anti-spam: one live review
// per identity (site) and one per identity per CAF, plus rate limits.
// CAF reviews require a real connection: a random chat together
// (current or past, verified via ChatMember) or a subscription.
export async function GET(req) {
  const sp = new URL(req.url).searchParams;
  const cafHandle = String(sp.get('caf') || '').toLowerCase();
  try {
    if (cafHandle) {
      const caf = await db.user.findUnique({ where: { handle: cafHandle },
        select: { id: true, handle: true, displayName: true, role: true, placeholder: true } });
      if (!caf) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
      const reviews = await listApprovedReviews({ cafId: caf.id, limit: 50 });
      const average = reviews.length
        ? Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 10) / 10
        : null;
      return NextResponse.json({ caf: { handle: caf.handle, displayName: caf.displayName },
        reviews, count: reviews.length, average },
        { headers: { 'Cache-Control': 'no-store' } });
    }
    const reviews = await listApprovedReviews({ kind: 'SITE', limit: 50 });
    return NextResponse.json({ reviews, count: reviews.length },
      { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ reviews: [], count: 0 },
      { headers: { 'Cache-Control': 'no-store' } });
  }
}

async function myParticipant(user, anon) {
  if (user) return db.participant.findUnique({ where: { userId: user.id } }).catch(() => null);
  if (anon) return db.participant.findUnique({ where: { anonId: anon.id } }).catch(() => null);
  return null;
}

// True when this person has actually chatted with the CAF (random chat,
// current or ended) or holds/held a subscription to them.
async function connectedToCaf({ user, anon, caf, chatId }) {
  if (user) {
    const sub = await db.subscription.findUnique({
      where: { clientId_cafId: { clientId: user.id, cafId: caf.id } },
      select: { id: true } }).catch(() => null);
    if (sub) return { ok: true, chatId: chatId || null };
  }
  const me = await myParticipant(user, anon);
  if (!me) return { ok: false };
  const cafParticipant = await db.participant.findUnique({
    where: { userId: caf.id }, select: { id: true } }).catch(() => null);
  if (!cafParticipant) return { ok: false };
  if (me.currentChatId && me.currentChatId === chatId) {
    const members = await db.chatMember.findMany({
      where: { chatId }, select: { participantId: true } }).catch(() => []);
    if (members.some((m) => m.participantId === cafParticipant.id)) {
      return { ok: true, chatId };
    }
  }
  // Any past shared chat session counts (review after the chat ended).
  const myChats = await db.chatMember.findMany({
    where: { participantId: me.id }, select: { chatId: true }, take: 200 }).catch(() => []);
  if (!myChats.length) return { ok: false };
  const shared = await db.chatMember.findFirst({
    where: { participantId: cafParticipant.id, chatId: { in: myChats.map((c) => c.chatId) } },
    select: { chatId: true } }).catch(() => null);
  return shared ? { ok: true, chatId: shared.chatId } : { ok: false };
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind || 'SITE').toUpperCase();
  if (!['SITE', 'CAF'].includes(kind)) {
    return NextResponse.json({ error: 'kind must be SITE or CAF.' }, { status: 400 });
  }
  const [user, anon] = await Promise.all([
    currentUser().catch(() => null),
    existingAnon().catch(() => null),
  ]);
  if (user && user.status !== 'ACTIVE') {
    return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
  }
  if (anon?.status === 'BANNED') {
    return NextResponse.json({ error: 'This session is banned.' }, { status: 403 });
  }
  const identity = user ? `user:${user.id}`
    : anon ? `anon:${anon.id}` : `ip:${hashKey(clientIp(req))}`;
  const limited = checkLimits([
    { bucket: 'review-actor', limit: 5, windowMs: 3600000, key: identity,
      message: 'Too many review attempts — please wait a bit and try again.' },
    { bucket: 'review-ip', limit: 10, windowMs: 3600000, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;

  const input = validateReviewInput({
    name: body.name || user?.displayName || '',
    rating: body.rating, body: body.body ?? body.text,
  });
  if (!input.ok) {
    if (input.status === 422) {
      // Contact filter hit: log reason/context only, never the text.
      await db.filterAttempt.create({ data: {
        userId: user?.id || null, participantId: null,
        context: kind === 'CAF' ? 'CAF_REVIEW' : 'SITE_REVIEW',
        reason: input.reason || 'contact details', excerpt: '' } }).catch(() => {});
    }
    return NextResponse.json({ error: input.error, field: input.field },
      { status: input.status || 400 });
  }

  let caf = null, chatId = null;
  if (kind === 'CAF') {
    const handle = String(body.cafHandle || body.handle || '').toLowerCase();
    caf = await db.user.findUnique({ where: { handle } }).catch(() => null);
    if (!caf || caf.status === 'DELETED') {
      return NextResponse.json({ error: 'CAF not found.' }, { status: 404 });
    }
    if (caf.placeholder) {
      return NextResponse.json({ error: 'Sample CAF profiles cannot be reviewed.' }, { status: 403 });
    }
    if (!isCaf(caf)) {
      return NextResponse.json({ error: 'Reviews go to a registered CAF only.' }, { status: 403 });
    }
    if (user && caf.id === user.id) {
      return NextResponse.json({ error: 'You cannot review yourself.' }, { status: 400 });
    }
    const conn = await connectedToCaf({ user, anon, caf, chatId: body.chatId || null });
    if (!conn.ok) {
      return NextResponse.json({
        error: 'Chat with this CAF first — reviews are for people who have actually chatted with them.',
      }, { status: 403 });
    }
    chatId = conn.chatId;
  }

  const dedupeKey = kind === 'CAF' ? `caf:${caf.id}:${identity}` : `site:${identity}`;
  const result = await submitReview({
    kind, cafId: caf?.id || null, cafHandle: caf?.handle || null,
    authorUserId: user?.id || null, authorAnonId: anon?.id || null,
    authorName: input.name, rating: input.rating, body: input.body,
    chatId, dedupeKey, flagReason: input.flagReason,
  });
  if (result.duplicate) {
    return NextResponse.json({
      error: result.status === 'APPROVED'
        ? 'You have already reviewed — thank you. One review per person keeps it fair.'
        : 'Your review is already waiting for moderation. One review per person keeps it fair.',
      status: result.status,
    }, { status: 409 });
  }
  return NextResponse.json({
    ok: true, status: 'PENDING',
    message: 'Thank you — your review was submitted and will appear once an admin approves it.',
  }, { status: 201 });
}

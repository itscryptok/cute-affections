import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
// Mirrors src/app/u/[handle]/page.js.
export async function GET(req) {
  const handle = (new URL(req.url).searchParams.get('handle') || '').toLowerCase();
  if (!handle) return NextResponse.json({ error: 'handle required.' }, { status: 400 });
  const me = await currentUser().catch(() => null);
  const u = await db.user.findUnique({ where: { handle },
    include: { posts: { orderBy: { createdAt: 'desc' }, include: { likes: true } },
      followers: true, following: true,
      subsAsCaf: { where: { status: 'ACTIVE' }, select: { id: true } } } }).catch(() => null);
  if (!u) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
  const isFollowing = me && me.id !== u.id
    ? !!(await db.follow.findUnique({ where: { followerId_followingId: { followerId: me.id, followingId: u.id } } }))
    : false;
  const sub = me && me.id !== u.id
    ? await db.subscription.findUnique({ where: { clientId_cafId: { clientId: me.id, cafId: u.id } } })
    : null;
  return NextResponse.json({
    user: { ...publicUser(u), subscriberCount: u.subsAsCaf.length },
    posts: u.posts.map(p => ({
      id: p.id, body: p.body, createdAt: p.createdAt,
      author: publicUser(u),
      likeCount: p.likes.length,
      likedByMe: !!me && p.likes.some(l => l.userId === me.id),
    })),
    followerCount: u.followers.length,
    followingCount: u.following.length,
    isFollowing,
    subscription: sub ? {
      status: sub.status, priceCents: sub.priceCents,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd, currentPeriodEnd: sub.currentPeriodEnd,
    } : null,
    me: publicUser(me),
  });
}

// CAP optionally saves a preferred suggested tier ($10/$20/$30/$40) or none.
// Not required: CAP access is always free; CAP suggests an amount in chat.
export async function PATCH(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.role !== 'CAF') return NextResponse.json({ error: 'Only CAPs set a subscription price.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const TIERS = [1000, 2000, 3000, 4000];
  const priceCents = (b.priceCents === null || b.priceCents === '' || b.priceCents === 0) ? null : Number(b.priceCents);
  if (priceCents !== null && !TIERS.includes(priceCents)) return NextResponse.json({ error: 'Choose a suggested tier: $10, $20, $30 or $40/month, or none.' }, { status: 400 });
  const u = await db.user.update({ where: { id: me.id }, data: { priceCents } });
  return NextResponse.json({ ok: true, priceCents: u.priceCents, user: publicUser(u) });
}

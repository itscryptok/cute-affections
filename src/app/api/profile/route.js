import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser, selfUser } from '@/lib/auth';
import { checkContact, DELETED_NOTICE } from '@/lib/filter';
import { processAvatarDataUrl } from '@/lib/avatar';
import { createSubaccount } from '@/lib/whop';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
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
  if (!u || u.status === 'DELETED') return NextResponse.json({ error: 'User not found.' }, { status: 404 }); // Batch 6
  if (u.placeholder) {
    const phState = await placeholderState(db).catch(() => null);
    if (!visibleInDirectory(u, phState)) return NextResponse.json({ error: 'User not found.' }, { status: 404 });
  }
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
    // Own profile only: full self record incl. onboarding checklist.
    self: me && me.id === u.id ? selfUser(u) : null,
  });
}

// Edit own profile (Batch 3, Dec 18 2026) — CAF + Friend. Every field is
// optional; only provided fields change, so the legacy price-only PATCH
// ({priceCents}) keeps working. Text fields run the contact filter: a hit
// deletes/blocks the whole save with DELETED_NOTICE (422, field named) and
// logs a FilterAttempt with NO excerpt, same as posts/DMs.
// CAF-only: priceCents (preferred suggested tier $10/$20/$30/$40 or none),
// capacity, conductAttestation. Avatar: {avatarDataUrl} (jpg/png/webp,
// max 2MB, resized + EXIF-stripped server-side, shows immediately flagged
// PENDING_REVIEW for admin) or {avatarRemove:true}.
const TIERS = [1000, 2000, 3000, 4000];
const AVAILABILITY = ['Open', 'Limited', 'Waitlist'];
const TEXT_FIELDS = [
  // [field, maxLength, requiredNonEmpty]
  ['displayName', 60, true],
  ['bio', 500, false],
  ['languages', 120, true],
  ['styleTags', 160, false],
  ['replyWindows', 120, true],
];
function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
export async function PATCH(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.status !== 'ACTIVE') return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const data = {};
  const now = new Date();

  for (const [field, max, required] of TEXT_FIELDS) {
    if (!has(field)) continue;
    const v = String(b[field] ?? '').trim();
    if (required && !v) return NextResponse.json({ error: `${field} cannot be empty.`, field }, { status: 400 });
    if (v.length > max) return NextResponse.json({ error: `${field} is too long (max ${max} characters).`, field }, { status: 400 });
    const c = checkContact(v);
    if (c.blocked) {
      await db.filterAttempt.create({ data: { userId: me.id, context: `PROFILE_${field.toUpperCase()}`, reason: c.reason, excerpt: '' } }).catch(() => {});
      return NextResponse.json({ error: DELETED_NOTICE, deleted: true, field, reason: c.reason }, { status: 422 });
    }
    data[field] = field === 'styleTags'
      ? v.split(',').map(s => s.trim()).filter(Boolean).slice(0, 8).join(',')
      : v;
  }
  if (has('timezone')) {
    if (!validTimezone(b.timezone)) return NextResponse.json({ error: 'Choose a valid timezone.', field: 'timezone' }, { status: 400 });
    data.timezone = b.timezone;
  }
  if (has('availability')) {
    if (!AVAILABILITY.includes(b.availability)) {
      return NextResponse.json({ error: 'Availability must be Open, Limited or Waitlist.', field: 'availability' }, { status: 400 });
    }
    data.availability = b.availability;
  }
  // Dec 19 dual role: a Friend can register as CAF on the same account
  // (keeps every Friend ability — tip/subscribe other CAFs, diary DMs).
  const becomingCaf = b.becomeCaf === true && me.role !== 'CAF';
  if (becomingCaf) {
    if (me.role === 'ADMIN') return NextResponse.json({ error: 'Admin accounts cannot become CAF.' }, { status: 403 });
    data.role = 'CAF';
    const sub = await createSubaccount(me).catch(() => null);
    if (sub && !me.whopSubaccountId) { data.whopSubaccountId = sub.subaccountId; data.kycStatus = sub.kycStatus; }
  }
  if ((has('capacity') || has('priceCents')) && me.role !== 'CAF' && !becomingCaf) {
    return NextResponse.json({ error: 'Only CAFs set capacity and a subscription price.' }, { status: 403 });
  }
  if (has('capacity')) {
    const cap = Number(b.capacity);
    if (!Number.isInteger(cap) || cap < 1 || cap > 200) {
      return NextResponse.json({ error: 'Capacity must be a whole number between 1 and 200.', field: 'capacity' }, { status: 400 });
    }
    data.capacity = cap;
  }
  if (has('priceCents')) {
    const priceCents = (b.priceCents === null || b.priceCents === '' || b.priceCents === 0) ? null : Number(b.priceCents);
    if (priceCents !== null && !TIERS.includes(priceCents)) {
      return NextResponse.json({ error: 'Choose a suggested tier: $10, $20, $30 or $40/month, or none.', field: 'priceCents' }, { status: 400 });
    }
    data.priceCents = priceCents;
    data.priceChoiceMadeAt = now; // tier chosen OR explicitly none: checklist step done
  }
  if (has('checkinsOptIn')) {
    if (typeof b.checkinsOptIn !== 'boolean') {
      return NextResponse.json({ error: 'checkinsOptIn must be true or false.', field: 'checkinsOptIn' }, { status: 400 });
    }
    data.checkinsOptIn = b.checkinsOptIn; // surprise check-ins/jokes opt-in/out (default ON)
  }
  if (b.conductAttestation === true && (me.role === 'CAF' || becomingCaf)) {
    data.conductAttestedAt = me.conductAttestedAt || now; // idempotent; first timestamp kept
  }
  if (b.avatarRemove === true) {
    data.avatarData = null;
    data.avatarStatus = 'NONE';
    data.avatarUpdatedAt = now;
  } else if (has('avatarDataUrl') && b.avatarDataUrl) {
    const r = await processAvatarDataUrl(b.avatarDataUrl);
    if (!r.ok) return NextResponse.json({ error: r.error, field: 'avatar' }, { status: r.status });
    data.avatarData = r.dataUrl;
    data.avatarStatus = 'PENDING_REVIEW'; // shows immediately; admin queue can approve/remove
    data.avatarUpdatedAt = now;
  }
  // Onboarding step timestamps: set when the relevant fields were reviewed
  // and saved together (the edit form always sends them as a group).
  if (has('bio') && has('timezone') && has('languages')) data.profileSetupAt = now;
  if (has('availability') && has('replyWindows')) data.availabilitySetupAt = now;

  if (!Object.keys(data).length) return NextResponse.json({ error: 'Nothing to update.' }, { status: 400 });
  const u = await db.user.update({ where: { id: me.id }, data });
  return NextResponse.json({ ok: true, priceCents: u.priceCents, user: selfUser(u), onboarding: selfUser(u).onboarding });
}

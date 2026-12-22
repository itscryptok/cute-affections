import { cookies, headers } from 'next/headers';
import { db } from './db';
import { onboardingChecklist } from './onboarding';
import { logError } from './monitoring.js';
import {
  makeToken, verifyToken, revocationHash, SESSION_TTL_SECONDS, REFRESH_AFTER_SECONDS,
} from './session-token';

export { makeToken, verifyToken, sessionSecret, SESSION_TTL_SECONDS } from './session-token';

const cookieOpts = () => ({
  httpOnly: true, sameSite: 'lax', path: '/',
  maxAge: SESSION_TTL_SECONDS,
  secure: process.env.NODE_ENV === 'production',
});
export async function setSession(userId, sessionVersion = 0) {
  const c = await cookies();
  c.set('ca_session', makeToken(userId, sessionVersion), cookieOpts());
}
export async function clearSession() { const c = await cookies(); c.delete('ca_session'); }

// The credential presented with this request, verified for signature +
// expiry but not yet checked against the DB. An Authorization header, when
// present, is authoritative and FAILS CLOSED: a forged/expired Bearer token
// must never fall through to the ca_session cookie, or a tampered/expired
// credential silently authenticates as whoever the cookie belongs to
// (wrong-account actions, expiry/revocation bypass). The cookie is only
// consulted when no Authorization header was sent at all (same-origin
// callers that rely on the cookie alone).
export async function requestCredential() {
  try {
    const h = await headers();
    const auth = h.get('authorization') || '';
    if (auth.trim()) {
      if (!/^Bearer\s+/i.test(auth)) return null;
      return verifyToken(auth.replace(/^Bearer\s+/i, '').trim());
    }
  } catch { /* headers unavailable in this context */ }
  try {
    const c = await cookies();
    return verifyToken(c.get('ca_session')?.value);
  } catch { return null; }
}

export async function currentUser() {
  const cred = await requestCredential();
  if (!cred) return null;
  const [u, revoked] = await Promise.all([
    db.user.findUnique({ where: { id: cred.id } }),
    // Denylist check (logout). If the table is unreachable we fail OPEN on
    // this one check rather than locking everyone out; signature, expiry,
    // sessionVersion and ban checks still apply.
    db.revokedToken.findUnique({ where: { tokenHash: revocationHash(cred) } }).catch(() => null),
  ]);
  if (!u || u.status === 'BANNED' || u.status === 'DELETED') return null; // Batch 6: deleted tombstones never authenticate
  if (revoked) return null; // logged out / individually revoked
  if ((u.sessionVersion || 0) !== cred.sessionVersion) return null; // revoked (password change/reset/ban)
  return u;
}

// Refresh-on-activity: returns a fresh token when the presented one is
// legacy (no expiry) or >24h old, else null. Callers (/api/me, presence
// heartbeat) include it as `token`; the static client stores any token it
// receives. Also refreshes the cookie for same-origin callers.
export async function refreshedToken(user) {
  if (!user) return null;
  const cred = await requestCredential().catch(() => null);
  if (!cred || cred.id !== user.id) return null;
  const now = Math.floor(Date.now() / 1000);
  const due = cred.legacy || !cred.exp || cred.exp - now < SESSION_TTL_SECONDS - REFRESH_AFTER_SECONDS;
  if (!due) return null;
  try {
    const token = makeToken(user.id, user.sessionVersion || 0);
    const c = await cookies().catch(() => null);
    if (c) {
      try { c.set('ca_session', token, cookieOpts()); }
      catch { /* read-only context (GET) — Bearer refresh still returned */ }
    }
    return token;
  } catch { return null; }
}

// Logout: denylist the presented token so it cannot be replayed, then clear
// the cookie. Other sessions for the same account keep working.
export async function revokeCurrentToken() {
  const cred = await requestCredential().catch(() => null);
  if (cred) {
    const expiresAt = cred.exp
      ? new Date(cred.exp * 1000)
      : new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
    await db.revokedToken.upsert({
      where: { tokenHash: revocationHash(cred) },
      create: { tokenHash: revocationHash(cred), userId: cred.id, expiresAt },
      update: { expiresAt },
    }).catch((e) => logError('auth.token-revoke', e));
    // Opportunistic prune of expired denylist rows (cheap, indexed).
    db.revokedToken.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});
  }
  await clearSession();
}

// P0 (Dec 21 2026): a CAF's suggested amount is NEVER in a public shape
// (directory/profile/partner/feed/messages). It is revealed only to the
// CAF themselves (selfUser below) or in the authenticated subscribe
// payment-sheet quote (GET /api/subscribe?handle=) after a Subscribe tap.
export const publicUser = (u) => u && ({ id: u.id, handle: u.handle, displayName: u.displayName, bio: u.bio, role: u.role, status: u.status,
  timezone: u.timezone, languages: u.languages, styleTags: u.styleTags, availability: u.availability,
  capacity: u.capacity, replyWindows: u.replyWindows, kycStatus: u.kycStatus, createdAt: u.createdAt,
  placeholder: !!u.placeholder,
  avatarData: u.avatarData || null });
// The signed-in user's own record: publicUser + their own email,
// email-verification state, avatar moderation state and onboarding
// checklist (never used for other users).
export const selfUser = (u) => u && ({ ...publicUser(u), priceCents: u.priceCents ?? null,
  email: u.email, emailVerified: !!u.emailVerifiedAt,
  avatarStatus: u.avatarStatus || 'NONE', conductAttestedAt: u.conductAttestedAt || null,
  checkinsOptIn: u.checkinsOptIn !== false,
  onboarding: onboardingChecklist(u) });

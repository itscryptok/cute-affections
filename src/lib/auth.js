import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { db } from './db';
import { onboardingChecklist } from './onboarding';
const SECRET = process.env.SESSION_SECRET || 'dev-secret';
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');

// Bearer token for the static frontend (cross-origin). Same signed format as
// the ca_session cookie value, so either credential authenticates the user.
// Format: <userId>.<sessionVersion>.<hmac(userId.sessionVersion)>.
// Bumping User.sessionVersion (password reset) revokes every token issued
// before it. Legacy pre-Batch-2 tokens (<userId>.<hmac(userId)>) are still
// accepted, but only while sessionVersion is 0, so existing logins survive
// the deploy yet a reset still revokes them.
export function makeToken(userId, sessionVersion = 0) {
  const payload = `${userId}.${sessionVersion}`;
  return `${payload}.${sign(payload)}`;
}
function verifyToken(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('.');
  if (parts.length === 3) {
    const [id, version, sig] = parts;
    if (!id || !/^\d+$/.test(version) || !sig) return null;
    const expected = sign(`${id}.${version}`);
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return { id, sessionVersion: Number(version) };
  }
  if (parts.length === 2) {
    const [id, sig] = parts;
    if (!id || !sig) return null;
    const expected = sign(id);
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return { id, sessionVersion: 0 };
  }
  return null;
}
export async function setSession(userId, sessionVersion = 0) {
  const c = await cookies();
  c.set('ca_session', makeToken(userId, sessionVersion), { httpOnly:true, sameSite:'lax', path:'/', maxAge:60*60*24*30 });
}
export async function clearSession(){ const c = await cookies(); c.delete('ca_session'); }
export async function currentUser() {
  let cred = null;
  // 1) Authorization: Bearer <token> (static frontend on another origin)
  try {
    const h = await headers();
    const auth = h.get('authorization') || '';
    if (/^Bearer\s+/i.test(auth)) cred = verifyToken(auth.replace(/^Bearer\s+/i, '').trim());
  } catch { /* headers unavailable in this context */ }
  // 2) ca_session cookie (same-origin pages)
  if (!cred) {
    const c = await cookies();
    cred = verifyToken(c.get('ca_session')?.value);
  }
  if (!cred) return null;
  const u = await db.user.findUnique({ where:{ id: cred.id } });
  if (!u || u.status === 'BANNED') return null;
  if ((u.sessionVersion || 0) !== cred.sessionVersion) return null; // revoked (password reset)
  return u;
}
export const publicUser = (u) => u && ({ id:u.id, handle:u.handle, displayName:u.displayName, bio:u.bio, role:u.role, status:u.status,
  priceCents:u.priceCents, timezone:u.timezone, languages:u.languages, styleTags:u.styleTags, availability:u.availability,
  capacity:u.capacity, replyWindows:u.replyWindows, kycStatus:u.kycStatus, createdAt:u.createdAt,
  avatarData:u.avatarData || null });
// The signed-in user's own record: publicUser + their own email,
// email-verification state, avatar moderation state and onboarding
// checklist (never used for other users).
export const selfUser = (u) => u && ({ ...publicUser(u), email:u.email, emailVerified: !!u.emailVerifiedAt,
  avatarStatus:u.avatarStatus || 'NONE', conductAttestedAt:u.conductAttestedAt || null,
  checkinsOptIn: u.checkinsOptIn !== false,
  onboarding:onboardingChecklist(u) });

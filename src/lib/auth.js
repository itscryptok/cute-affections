import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { db } from './db';
const SECRET = process.env.SESSION_SECRET || 'dev-secret';
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');

// Bearer token for the static frontend (cross-origin). Same signed format as
// the ca_session cookie value, so either credential authenticates the user.
export function makeToken(userId) {
  return `${userId}.${sign(userId)}`;
}
function verifyToken(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const [id, sig] = raw.split('.');
  if (!id || !sig) return null;
  const expected = sign(id);
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return id;
}
export async function setSession(userId) {
  const c = await cookies();
  c.set('ca_session', makeToken(userId), { httpOnly:true, sameSite:'lax', path:'/', maxAge:60*60*24*30 });
}
export async function clearSession(){ const c = await cookies(); c.delete('ca_session'); }
export async function currentUser() {
  let id = null;
  // 1) Authorization: Bearer <token> (static frontend on another origin)
  try {
    const h = await headers();
    const auth = h.get('authorization') || '';
    if (/^Bearer\s+/i.test(auth)) id = verifyToken(auth.replace(/^Bearer\s+/i, '').trim());
  } catch { /* headers unavailable in this context */ }
  // 2) ca_session cookie (same-origin pages)
  if (!id) {
    const c = await cookies();
    id = verifyToken(c.get('ca_session')?.value);
  }
  if (!id) return null;
  const u = await db.user.findUnique({ where:{ id } });
  if (!u || u.status === 'BANNED') return null;
  return u;
}
export const publicUser = (u) => u && ({ id:u.id, handle:u.handle, displayName:u.displayName, bio:u.bio, role:u.role, status:u.status,
  priceCents:u.priceCents, timezone:u.timezone, languages:u.languages, styleTags:u.styleTags, availability:u.availability,
  capacity:u.capacity, replyWindows:u.replyWindows, kycStatus:u.kycStatus, createdAt:u.createdAt });
// The signed-in user's own record: publicUser + their own email (never used for other users).
export const selfUser = (u) => u && ({ ...publicUser(u), email:u.email });

import crypto from 'crypto';
import { cookies } from 'next/headers';
import { db } from './db';
const SECRET = process.env.SESSION_SECRET || 'dev-secret';
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
export async function setSession(userId) {
  const c = await cookies();
  c.set('ca_session', `${userId}.${sign(userId)}`, { httpOnly:true, sameSite:'lax', path:'/', maxAge:60*60*24*30 });
}
export async function clearSession(){ const c = await cookies(); c.delete('ca_session'); }
export async function currentUser() {
  const c = await cookies();
  const raw = c.get('ca_session')?.value; if (!raw) return null;
  const [id, sig] = raw.split('.'); if (!id || sign(id) !== sig) return null;
  const u = await db.user.findUnique({ where:{ id } });
  if (!u || u.status === 'BANNED') return null;
  return u;
}
export const publicUser = (u) => u && ({ id:u.id, handle:u.handle, displayName:u.displayName, bio:u.bio, role:u.role, status:u.status,
  priceCents:u.priceCents, timezone:u.timezone, languages:u.languages, styleTags:u.styleTags, availability:u.availability,
  capacity:u.capacity, replyWindows:u.replyWindows, kycStatus:u.kycStatus, createdAt:u.createdAt });

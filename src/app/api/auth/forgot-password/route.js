import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';

// POST {email} — always the same generic response, whether or not the
// account exists (no account enumeration, no cooldown leak).
const GENERIC = {
  ok: true,
  message: 'If an account exists for that email, a password reset link is on its way. Check your inbox (and spam folder).',
};

export async function POST(req) {
  const { email } = await req.json().catch(() => ({}));
  try {
    const addr = String(email || '').trim().toLowerCase();
    if (addr) {
      const u = await db.user.findUnique({ where: { email: addr } });
      if (u && u.status !== 'BANNED') {
        // Cooldown silently skips issuance; response stays generic.
        await issueAuthToken(u, PURPOSE.RESET);
      }
    }
  } catch (err) {
    console.error('[forgot-password]', err && err.message ? err.message : err);
  }
  return NextResponse.json(GENERIC);
}

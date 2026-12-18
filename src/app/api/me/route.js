import { NextResponse } from 'next/server';
import { currentUser, selfUser, refreshedToken } from '@/lib/auth';
export const dynamic = 'force-dynamic';
export async function GET() {
  const u = await currentUser().catch(() => null);
  if (!u) return NextResponse.json({ user: null });
  // Refresh-on-activity (Batch 5): a legacy or >24h-old token is swapped
  // for a fresh 30-day token; the client stores any `token` it receives.
  const token = await refreshedToken(u).catch(() => null);
  return NextResponse.json({ user: selfUser(u), ...(token ? { token } : {}) });
}

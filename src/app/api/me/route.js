import { NextResponse } from 'next/server';
import { currentUser, selfUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
export async function GET() {
  const u = await currentUser().catch(() => null);
  return NextResponse.json({ user: u ? selfUser(u) : null });
}

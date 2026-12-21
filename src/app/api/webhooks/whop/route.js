import { NextResponse } from 'next/server';
import { verifyWhopWebhook, classifyWhopEvent } from '@/lib/whop';
export const dynamic = 'force-dynamic';
// Whop webhook stub (Dec 21 2026). Accepts nothing as trusted until live
// signature verification is wired with WHOP_WEBHOOK_SECRET after owner
// payout verification. Returns classification for wiring tests only.
export async function POST(req) {
  const signature = req.headers.get('whop-signature') || req.headers.get('x-whop-signature');
  const event = await req.json().catch(() => ({}));
  const verdict = verifyWhopWebhook({ signature });
  return NextResponse.json(
    { received: true, trusted: false, kind: classifyWhopEvent(event), ...verdict },
    { status: verdict.ok ? 200 : 501 });
}

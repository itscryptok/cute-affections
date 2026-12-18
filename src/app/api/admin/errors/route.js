import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { recentErrors, errorRingSize, ERROR_RING_CAPACITY } from '@/lib/monitoring';

export const dynamic = 'force-dynamic';

// Admin-visible recent server errors (Batch 7, Dec 18 2026): the in-memory
// ring filled by src/lib/monitoring.js (structured JSON console log is the
// same data in the Render log stream). Admin-only, newest first. The ring
// is per-instance and resets on restart/deploy/free-tier sleep — an empty
// list means "no errors since this instance booted", not "never".
// Messages/stacks are scrubbed at capture time (no secrets, no query
// strings). Shown in the static app's #/admin view.
export async function GET(req) {
  const me = await currentUser().catch(() => null);
  if (!me || me.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only.' }, { status: 403 });
  const limitParam = Number(new URL(req.url).searchParams.get('limit'));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;
  return NextResponse.json({
    errors: recentErrors(limit),
    count: errorRingSize(),
    capacity: ERROR_RING_CAPACITY,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    note: 'In-memory ring on this API instance; resets on restart, deploy, or free-tier sleep. Full history is the structured JSON log stream on Render.',
  }, { headers: { 'Cache-Control': 'no-store' } });
}

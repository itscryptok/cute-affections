import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { buildAccountExport } from '@/lib/account-data';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

// GET /api/account/export — download a JSON copy of your own data
// (Batch 6). Logged-in only; the file contains only the exporter's data
// plus the shared side of threads they took part in. No password hashes,
// token values/hashes, Whop ids or admin notes. Rate-limited generously
// (exports are heavy) with the usual friendly 429.
export async function GET(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const limited = checkLimits([
    { ...LIMITS.exportAccount, key: `user:${me.id}`, message: 'You just exported your data — please wait a bit before exporting again.' },
    { ...LIMITS.exportIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const data = await buildAccountExport(me);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `cuteyea-data-${me.handle}-${stamp}.json`;
  return new NextResponse(JSON.stringify(data, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

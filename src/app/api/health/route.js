import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { logError, requestIdFrom } from '@/lib/monitoring';

export const dynamic = 'force-dynamic';

// Detailed health (Batch 7, Dec 18 2026) for the daytime warming cron and
// any external uptime check: process uptime, version/commit when the host
// provides them, and a real DB round-trip (SELECT 1, 5s cap) so "API up
// but database down" reads as degraded/503 instead of healthy. Backward
// compatible: { ok, service } are still the first fields. No secrets, no
// connection details, no counts — safe to poll publicly.
const DB_TIMEOUT_MS = 5000;

export async function GET(req) {
  const requestId = requestIdFrom(req);
  const started = Date.now();
  let dbOk = false;
  let dbLatencyMs = null;
  try {
    await Promise.race([
      db.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error('db health check timed out')), DB_TIMEOUT_MS)),
    ]);
    dbOk = true;
    dbLatencyMs = Date.now() - started;
  } catch (e) {
    dbLatencyMs = Date.now() - started;
    logError('health', e, { requestId, method: 'GET', path: '/api/health', status: 503 });
  }

  const uptimeSeconds = Math.floor(process.uptime());
  const commit = (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '').slice(0, 12) || null;
  const body = {
    ok: dbOk,
    service: 'cute-affections-api',
    status: dbOk ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    uptimeSeconds,
    startedAt: new Date(Date.now() - uptimeSeconds * 1000).toISOString(),
    version: process.env.APP_VERSION || '0.1.0',
    commit,
    db: { ok: dbOk, latencyMs: dbLatencyMs },
    requestId,
  };
  return NextResponse.json(body, {
    status: dbOk ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

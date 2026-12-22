import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, refreshedToken } from '@/lib/auth';
import { ensureParticipant, tryMatchAll, hostChatGate } from '@/lib/random';
import { badgeCounts } from '@/lib/notify';
import { processDueCheckins } from '@/lib/checkins';
import { recordActivity } from '@/lib/activity';

export async function GET() {
  const u = await currentUser();
  if (!u) return NextResponse.json({ loggedIn: false });
  await processDueCheckins();
  const p = await db.participant.findUnique({ where: { userId: u.id } });
  return NextResponse.json({ loggedIn: true, available: !!u.availableForRandom, state: p?.state || 'OFFLINE', currentChatId: p?.currentChatId || null, ...(await badgeCounts(u.id)) });
}

export async function POST(req) {
  const u = await currentUser();
  if (!u) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (u.placeholder) return NextResponse.json({ error: 'Sample CAF profiles are not available for chat.' }, { status: 403 });
  const { available, heartbeat } = await req.json().catch(() => ({}));
  const { participant } = await ensureParticipant();
  // Host cutoff at 500 total accounts: Host cannot go available again.
  if (u.handle === 'cuteyea_host' && !(await hostChatGate()).allowed) {
    await db.user.update({ where: { id: u.id }, data: { availableForRandom: false } }).catch(() => {});
    if (!participant.currentChatId) {
      await db.participant.update({ where: { id: participant.id },
        data: { state: 'OFFLINE', wantsChat: false, available: false, queueSince: null } }).catch(() => {});
    }
    return NextResponse.json({ available: false, state: participant.currentChatId ? 'CHATTING' : 'OFFLINE',
      currentChatId: participant.currentChatId, hostRetired: true });
  }
  if (heartbeat) {
    if (u.availableForRandom && participant.state === 'OFFLINE') {
      await db.participant.update({ where: { id: participant.id },
        data: { state: 'WAITING', wantsChat: true, available: true, queueSince: new Date(), lastSeenAt: new Date() } });
    } else {
      await db.participant.update({ where: { id: participant.id }, data: { lastSeenAt: new Date() } });
    }
    await tryMatchAll();
    await processDueCheckins(); // heartbeat poll delivers due check-ins (throttled, no cron at $0)
    const p = await db.participant.findUnique({ where: { id: participant.id } });
    await recordActivity(p, p.currentChatId ? 'in-chat' : (p.state === 'WAITING' ? 'waiting' : 'browsing'));
    // Refresh-on-activity (Batch 5): swap legacy/>24h-old tokens on heartbeat.
    const token = await refreshedToken(u).catch(() => null);
    return NextResponse.json({ available: !!u.availableForRandom, state: p.state, currentChatId: p.currentChatId, ...(await badgeCounts(u.id)), ...(token ? { token } : {}) });
  }
  const on = !!available;
  await db.user.update({ where: { id: u.id }, data: { availableForRandom: on } });
  if (on && !participant.currentChatId) {
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'WAITING', wantsChat: true, available: true, queueSince: new Date(), lastSeenAt: new Date() } });
  } else if (!on && !participant.currentChatId) {
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'OFFLINE', wantsChat: false, available: false, queueSince: null } });
  }
  await tryMatchAll();
  const p = await db.participant.findUnique({ where: { id: participant.id } });
  await recordActivity(p, on ? 'waiting' : 'left', on ? (p.currentChatId ? 'in-chat' : 'waiting') : 'left');
  return NextResponse.json({ available: on, state: p.state, currentChatId: p.currentChatId });
}

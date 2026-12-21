import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureParticipant } from '@/lib/random';
import { createTip } from '@/lib/whop';
import { notify } from '@/lib/notify';
import { isCaf, recordLedger, grantTipPriority } from '@/lib/payments';
import { triggerLazyOnboarding } from '@/lib/earnings';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';

// Mock Whop payment form handler. Captures recipient subaccount so the
// logged-in recipient is paid normally; platform cut applied. No real
// card data is stored — form fields are validated for shape only.
export async function POST(req) {
  const { participant, user, anon, anonToken } = await ensureParticipant();
  if (anon?.status === 'BANNED') return NextResponse.json({ error: 'This session is banned.' }, { status: 403 });
  const limited = checkLimits([
    { ...LIMITS.tipActor, key: user ? `user:${user.id}` : `participant:${participant.id}`,
      message: 'Too many tip attempts — please wait a bit and try again.' },
    { ...LIMITS.tipIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const { handle, amountCents, payerName, cardLast4, idempotencyKey, chatId } = await req.json().catch(() => ({}));
  const idem = typeof idempotencyKey === 'string' && idempotencyKey.length >= 8 && idempotencyKey.length <= 120 ? idempotencyKey : null;
  if (idem) {
    const dup = await db.tip.findUnique({ where: { idempotencyKey: idem } }).catch(() => null);
    if (dup) return NextResponse.json({ ok: true, mock: true, duplicate: true, anonToken: anonToken || null, tipId: dup.id,
      recipientHandle: dup.recipientHandle, recipientSubaccountId: dup.recipientSubaccountId,
      amountCents: dup.amountCents, platformCutCents: dup.platformCutCents, netCents: dup.netCents,
      priority: !!dup.payerUserId });
  }
  const recipient = await db.user.findUnique({ where: { handle: String(handle || '').toLowerCase() } });
  if (!recipient || recipient.status === 'DELETED') return NextResponse.json({ error: 'Recipient not found.' }, { status: 404 });
  if (recipient.placeholder) return NextResponse.json({ error: 'This is a sample CAF profile — tips open with real CAFs.' }, { status: 403 });
  if (!isCaf(recipient)) return NextResponse.json({ error: 'Tips go to a registered CAF only.' }, { status: 403 });
  if (user && recipient.id === user.id) return NextResponse.json({ error: 'You cannot tip yourself.' }, { status: 400 });
  const amt = Math.round(Number(amountCents));
  if (!amt || amt < 100 || amt > 50000) return NextResponse.json({ error: 'Tip must be between $1 and $500.' }, { status: 400 });
  if (!payerName?.trim()) return NextResponse.json({ error: 'Enter the name on the payment method.' }, { status: 400 });
  if (!/^\d{4}$/.test(String(cardLast4 || ''))) return NextResponse.json({ error: 'Enter the last 4 digits (mock checkout).' }, { status: 400 });
  const t = await createTip({ payerLabel: participant.displayName, recipient, amountCents: amt });
  const tip = await db.tip.create({ data: {
    idempotencyKey: idem, currency: 'USD', chatId: typeof chatId === 'string' ? chatId.slice(0, 64) : (participant.currentChatId || null),
    payerParticipantId: participant.id, payerUserId: user?.id || null, payerLabel: participant.displayName,
    recipientUserId: recipient.id, recipientHandle: recipient.handle,
    recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
    platformCutCents: t.platformCutCents, netCents: t.netCents, whopTipId: t.tipId, status: 'PAID',
  } });
  await triggerLazyOnboarding(recipient, 'first-tip');
  await recordLedger({ type: 'TIP', sourceId: tip.id,
    payerUserId: user?.id || null, payerHandle: user?.handle || null, payerLabel: participant.displayName,
    recipientUserId: recipient.id, recipientHandle: recipient.handle,
    recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
    platformCutCents: t.platformCutCents, netCents: t.netCents, status: 'PAID',
    whopRef: t.tipId, chatId: tip.chatId, idempotencyKey: idem ? `tip:${idem}` : null }).catch(() => {});
  // Registered payer earns priority matching to this CAF next login.
  const credit = user ? await grantTipPriority({ payer: user, caf: recipient, tipId: tip.id }).catch(() => null) : null;
  await notify(recipient.id, { type:'TIP_RECEIVED',
    title:`You received a $${(t.amountCents/100).toFixed(2)} tip`,
    body:`From ${participant.displayName} — you receive $${(t.netCents/100).toFixed(2)} after the platform cut (mock checkout).`,
    actorHandle: user?.handle || null, link:'#/subscriptions' });
  return NextResponse.json({ ok: true, mock: true, anonToken: anonToken || null, tipId: tip.id, whopTipId: t.tipId,
    recipientHandle: recipient.handle, recipientSubaccountId: t.recipientSubaccountId,
    amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
    priority: !!credit, priorityCreditId: credit?.id || null });
}

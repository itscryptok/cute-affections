import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureParticipant } from '@/lib/random';
import { createTip, MIN_TIP_CENTS, MAX_TIP_CENTS, isPayoutEmailBlock } from '@/lib/whop';
import { notify } from '@/lib/notify';
import { isCaf, recordLedger, grantTipPriority, ensurePayerAnonColumns } from '@/lib/payments';
import { triggerLazyOnboarding } from '@/lib/earnings';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';

// Tip handler. Live (WHOP_API_KEY set + Whop accepts): creates a Whop
// checkout on the recipient CAF's lazy subaccount (20% application fee)
// and returns checkoutUrl — the tip stays PENDING_PAYMENT, with no
// ledger/priority/notify, until the signed payment.succeeded webhook
// confirms it. Mock mode (no env): recorded as a clearly labelled mock,
// no real charge or payout. Whop configured but BLOCKED: FAILED + 502,
// no ledger/priority/notify — a blocked production checkout grants
// nothing. Card details are never
// collected or stored in cuteyea; payerName/cardLast4 are accepted for
// back-compat with older clients and ignored.
export async function POST(req) {
  const { participant, user, anon, anonToken } = await ensureParticipant();
  await ensurePayerAnonColumns().catch(()=>{});
  const payerAnonId = user ? null : (anon?.id || participant.anonId || null);
  if (anon?.status === 'BANNED') return NextResponse.json({ error: 'This session is banned.' }, { status: 403 });
  const limited = checkLimits([
    { ...LIMITS.tipActor, key: user ? `user:${user.id}` : `participant:${participant.id}`,
      message: 'Too many tip attempts — please wait a bit and try again.' },
    { ...LIMITS.tipIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const { handle, amountCents, idempotencyKey, chatId } = await req.json().catch(() => ({}));
  const idem = typeof idempotencyKey === 'string' && idempotencyKey.length >= 8 && idempotencyKey.length <= 120 ? idempotencyKey : null;
  if (idem) {
    const dup = await db.tip.findUnique({ where: { idempotencyKey: idem } }).catch(() => null);
    if (dup) return NextResponse.json({ ok: true, mock: dup.status !== 'PENDING_PAYMENT' && !String(dup.whopTipId || '').startsWith('ch_'),
      duplicate: true, anonToken: anonToken || null, tipId: dup.id, status: dup.status,
      checkoutUrl: dup.status === 'PENDING_PAYMENT' && String(dup.whopTipId || '').startsWith('ch_')
        ? `https://whop.com/checkout/${dup.whopTipId}/` : null,
      recipientHandle: dup.recipientHandle, recipientSubaccountId: dup.recipientSubaccountId,
      amountCents: dup.amountCents, platformCutCents: dup.platformCutCents, netCents: dup.netCents,
      priority: !!dup.payerUserId && dup.status === 'PAID' });
  }
  const recipient = await db.user.findUnique({ where: { handle: String(handle || '').toLowerCase() } });
  if (!recipient || recipient.status === 'DELETED') return NextResponse.json({ error: 'Recipient not found.' }, { status: 404 });
  if (recipient.placeholder) return NextResponse.json({ error: 'This is a sample CAF profile — tips open with real CAFs.' }, { status: 403 });
  if (!isCaf(recipient)) return NextResponse.json({ error: 'Tips go to a registered CAF only.' }, { status: 403 });
  if (user && recipient.id === user.id) return NextResponse.json({ error: 'You cannot tip yourself.' }, { status: 400 });
  const amt = Math.round(Number(amountCents));
  if (!amt || amt < MIN_TIP_CENTS || amt > MAX_TIP_CENTS) return NextResponse.json({ error: 'Tip must be between $2 and $500.' }, { status: 400 });

  const tipId = crypto.randomUUID();
  const inChat = !!(chatId || participant.currentChatId);
  const t = await createTip({
    recipient, amountCents: amt, referenceId: tipId,
    returnPath: inChat ? '#/chat?payment=tip' : `#/u/${recipient.handle}`,
    idempotencyKey: idem ? `cuteyea-tip-${idem}` : `cuteyea-tip-${tipId}`,
  });
  const live = !t.mock && !!t.checkoutUrl;
  const blocked = !!t.whopBlocked;
  const tip = await db.tip.create({ data: {
    id: tipId,
    // A blocked attempt must not burn the idempotency key: retrying
    // with the same key after Whop recovers has to be able to succeed.
    idempotencyKey: blocked ? null : idem, currency: 'USD', chatId: typeof chatId === 'string' ? chatId.slice(0, 64) : (participant.currentChatId || null),
    payerParticipantId: participant.id, payerAnonId, payerUserId: user?.id || null, payerLabel: participant.displayName,
    recipientUserId: recipient.id, recipientHandle: recipient.handle,
    recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
    platformCutCents: t.platformCutCents, netCents: t.netCents, whopTipId: t.tipId,
    status: live ? 'PENDING_PAYMENT' : blocked ? 'FAILED' : 'PAID',
  } });
  if (t.recipientSubaccountId) {
    await db.user.update({ where: { id: recipient.id }, data: { whopSubaccountId: t.recipientSubaccountId } }).catch(() => {});
  }
  if (live) {
    // Paid state, ledger, priority and the recipient notification all
    // wait for the signature-verified payment.succeeded webhook.
    return NextResponse.json({ ok: true, mock: false, status: 'PENDING_PAYMENT',
      anonToken: anonToken || null, tipId: tip.id, whopTipId: t.tipId, checkoutUrl: t.checkoutUrl,
      recipientHandle: recipient.handle, recipientSubaccountId: t.recipientSubaccountId,
      amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
      priority: false, guest: !user,
      message: (!user?'Guest checkout on Whop — no account needed, and no diary, priority or subscription is unlocked. ':'')+'Continue to Whop checkout to pay this tip. It counts once Whop confirms payment.' });
  }
  if (blocked) {
    return NextResponse.json({ ok: false,
      error: isPayoutEmailBlock(t.reason) ? 'This CAF cannot receive payments yet — their payout email cannot receive mail, so Whop cannot set up their payout account. No charge was made. They need to update their account email first.' : 'Whop checkout is unavailable right now — no charge was made and this tip did not go through. Please try again shortly.',
      mock: true, whopBlocked: true, reason: t.reason || null, status: 'FAILED',
      anonToken: anonToken || null, tipId: tip.id, checkoutUrl: null,
      recipientHandle: recipient.handle, recipientSubaccountId: t.recipientSubaccountId,
      amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
      priority: false, guest: !user }, { status: 502 });
  }
  await triggerLazyOnboarding(recipient, 'first-tip');
  await recordLedger({ type: 'TIP', sourceId: tip.id,
    payerUserId: user?.id || null, payerAnonId, payerHandle: user?.handle || null, payerLabel: participant.displayName,
    recipientUserId: recipient.id, recipientHandle: recipient.handle,
    recipientSubaccountId: t.recipientSubaccountId, amountCents: t.amountCents,
    platformCutCents: t.platformCutCents, netCents: t.netCents, status: 'PAID', mock: true,
    whopRef: t.tipId, chatId: tip.chatId, idempotencyKey: idem ? `tip:${idem}` : null }).catch(() => {});
  const credit = user ? await grantTipPriority({ payer: user, caf: recipient, tipId: tip.id }).catch(() => null) : null;
  await notify(recipient.id, { type:'TIP_RECEIVED',
    title:`You received a $${(t.amountCents/100).toFixed(2)} tip`,
    body:`Your 80% is $${(t.netCents/100).toFixed(2)} before WHOP merchant fees.`,
    actorHandle: null, link:'#/subscriptions' });
  return NextResponse.json({ ok: true, mock: true, status: 'PAID',
    whopBlocked: !!t.whopBlocked, reason: t.reason || null,
    anonToken: anonToken || null, tipId: tip.id, whopTipId: t.tipId, checkoutUrl: null,
    recipientHandle: recipient.handle, recipientSubaccountId: t.recipientSubaccountId,
    amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
    priority: !!credit, guest: !user, priorityCreditId: credit?.id || null,
    message: t.whopBlocked
      ? 'Whop checkout is unavailable right now, so no charge was made and the tip did not go through. Please try again shortly.'
      : 'Tip recorded.' });
}

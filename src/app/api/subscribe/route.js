import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { createSubscription, cancelSubscription, isPayoutEmailBlock } from '@/lib/whop';
import { notify } from '@/lib/notify';
import { isCaf, recordLedger } from '@/lib/payments';
import { triggerLazyOnboarding } from '@/lib/earnings';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

// Payment-sheet quote (P0, Dec 21 2026): the ONLY place a CAF's suggested
// amount is revealed to another user — authenticated, one CAF at a time,
// after they tap Subscribe. Public directory/profile/partner shapes carry
// no priceCents. Read-only: creates nothing, charges nothing.
export async function GET(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const limited = checkLimits([
    { bucket:'subscribe-quote-account', limit:120, windowMs:3600000, key:`user:${u.id}`, message:'Too many subscription lookups — please wait a bit and try again.' },
    { bucket:'subscribe-quote-ip', limit:240, windowMs:3600000, key:`ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const handle = String(new URL(req.url).searchParams.get('handle') || '').toLowerCase();
  if(!handle) return NextResponse.json({error:'handle required.'},{status:400});
  const caf = await db.user.findUnique({where:{handle},
    select:{id:true,handle:true,displayName:true,role:true,status:true,placeholder:true,priceCents:true,capacity:true}});
  if(!caf || caf.status==='DELETED') return NextResponse.json({error:'User not found.'},{status:404});
  if(caf.id===u.id) return NextResponse.json({error:'You cannot subscribe to yourself.'},{status:400});
  if(caf.placeholder) return NextResponse.json({error:'This is a sample CAF profile — subscriptions open with real CAFs.'},{status:403});
  if(!isCaf(caf)) return NextResponse.json({error:'Subscriptions go to a registered CAF only.'},{status:403});
  const ex = await db.subscription.findUnique({where:{clientId_cafId:{clientId:u.id,cafId:caf.id}},
    select:{status:true,priceCents:true,currentPeriodEnd:true,cancelAtPeriodEnd:true}});
  const subscribed = ex?.status==='ACTIVE' && (!ex.currentPeriodEnd || ex.currentPeriodEnd>new Date());
  return NextResponse.json({
    caf:{handle:caf.handle,displayName:caf.displayName},
    priceCents: caf.priceCents ?? null,
    hasSuggestedPrice: !!caf.priceCents,
    subscribed: !!subscribed,
    subscription: ex ? {status:ex.status,priceCents:ex.priceCents,
      currentPeriodEnd:ex.currentPeriodEnd,cancelAtPeriodEnd:ex.cancelAtPeriodEnd} : null,
  }, { headers:{ 'Cache-Control':'no-store' } });
}

// Subscribe handler. Live (WHOP_API_KEY set + Whop accepts): creates a
// Whop renewal checkout on the CAF's lazy subaccount (20% application
// fee) and returns checkoutUrl — the subscription stays
// PENDING_PAYMENT and the diary DM stays locked until the signed
// payment.succeeded webhook activates it. Mock mode (no env): activates
// immediately as a clearly labelled mock. Whop configured but BLOCKED:
// FAILED + 502, DM stays locked, no ledger — never a free subscription.
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const limited = checkLimits([
    { ...LIMITS.subscribeAccount, key: `user:${u.id}`, message: 'Too many subscription attempts — please wait a bit and try again.' },
    { ...LIMITS.subscribeIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const {handle,action,idempotencyKey} = await req.json().catch(()=>({}));
  const idem = typeof idempotencyKey==='string' && idempotencyKey.length>=8 && idempotencyKey.length<=120 ? idempotencyKey : null;
  const caf = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!caf) return NextResponse.json({error:'User not found.'},{status:404});
  if(caf.id===u.id) return NextResponse.json({error:'You cannot subscribe to yourself.'},{status:400});
  const ex = await db.subscription.findUnique({where:{clientId_cafId:{clientId:u.id,cafId:caf.id}}});
  if(action==='cancel'){
    if(!ex||ex.status!=='ACTIVE') return NextResponse.json({error:'No active subscription.'},{status:404});
    const periodEnd = ex.currentPeriodEnd && ex.currentPeriodEnd>new Date() ? ex.currentPeriodEnd : new Date(Date.now()+30*864e5);
    const whop = await cancelSubscription(ex).catch(() => ({ ok:false, whopBlocked:true }));
    await db.subscription.update({where:{id:ex.id},data:{cancelAtPeriodEnd:true,currentPeriodEnd:periodEnd,cancelledAt:new Date()}});
    return NextResponse.json({status:'ACTIVE',cancelAtPeriodEnd:true,currentPeriodEnd:periodEnd,dmUnlocked:true,
      whopBlocked: !!whop.whopBlocked, reason: whop.reason || null});
  }
  if(action==='undo-cancel'||action==='keep'){
    if(!ex||ex.status!=='ACTIVE') return NextResponse.json({error:'No active subscription.'},{status:404});
    await db.subscription.update({where:{id:ex.id},data:{cancelAtPeriodEnd:false,cancelledAt:null}});
    return NextResponse.json({status:'ACTIVE',cancelAtPeriodEnd:false,dmUnlocked:true});
  }
  if(caf.placeholder) return NextResponse.json({error:'This is a sample CAF profile — subscriptions open with real CAFs.'},{status:403});
  if(!isCaf(caf)) return NextResponse.json({error:'Subscriptions go to a registered CAF only.'},{status:403});
  const activeCount = await db.subscription.count({where:{cafId:caf.id,status:'ACTIVE'}});
  if(activeCount>=caf.capacity && ex?.status!=='ACTIVE') return NextResponse.json({error:'This CAF is at capacity.'},{status:409});
  if (!caf.priceCents) return NextResponse.json({error:`Ask ${caf.displayName} to suggest a subscription amount in chat first.`},{status:409});
  const wasActive = ex?.status==='ACTIVE' && (!ex.currentPeriodEnd || ex.currentPeriodEnd>new Date());
  if (wasActive && ex.priceCents===caf.priceCents) {
    return NextResponse.json({status:'ACTIVE',dmUnlocked:true,duplicate:true,priceCents:ex.priceCents,platformCutCents:ex.platformCutCents,mock:!String(ex.whopSubscriptionId||'').startsWith('mem_'),caf:{handle:caf.handle,displayName:caf.displayName}});
  }
  const subId = ex?.id || crypto.randomUUID();
  const s = await createSubscription({client:u,caf,referenceId:subId,
    idempotencyKey: idem ? `cuteyea-sub-${idem}` : `cuteyea-sub-${subId}-${Date.now()}`});
  const live = !s.mock && !!s.checkoutUrl;
  const blocked = !!s.whopBlocked;
  // Blocked: an existing ACTIVE subscription is left untouched; a new
  // attempt is FAILED (DM locked), never ACTIVE.
  const sub = blocked && wasActive ? ex
    : ex
    ? await db.subscription.update({where:{id:ex.id},data: live
        ? wasActive
          // Already-paid period keeps access while the new-price
          // checkout is pending; webhook extends the period on payment.
          ? {status:'ACTIVE',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,cancelledAt:null,cancelAtPeriodEnd:false}
          : {status:'PENDING_PAYMENT',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,cancelledAt:null,cancelAtPeriodEnd:false,currentPeriodEnd:null}
        : blocked
        ? {status:'FAILED',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,currentPeriodEnd:null}
        : {status:'ACTIVE',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,cancelledAt:null,cancelAtPeriodEnd:false,currentPeriodEnd:new Date(Date.now()+30*864e5)}})
    : await db.subscription.create({data:{id:subId,clientId:u.id,cafId:caf.id,
        status: live ? 'PENDING_PAYMENT' : blocked ? 'FAILED' : 'ACTIVE',priceCents:s.priceCents,platformCutCents:s.platformCutCents,
        whopSubscriptionId:s.subscriptionId,currentPeriodEnd: live || blocked ? null : new Date(Date.now()+30*864e5)}});
  if (s.recipientSubaccountId) {
    await db.user.update({ where: { id: caf.id }, data: { whopSubaccountId: s.recipientSubaccountId } }).catch(() => {});
  }
  if (blocked) {
    return NextResponse.json({error: isPayoutEmailBlock(s.reason) ? 'This CAF cannot receive payments yet — their payout email cannot receive mail, so Whop cannot set up their payout account. No charge was made. They need to update their account email first.' : 'Whop checkout is unavailable right now — no charge was made and this subscription did not start. Please try again shortly.',
      status: wasActive ? 'ACTIVE' : 'FAILED', dmUnlocked: !!wasActive,
      priceCents:sub.priceCents,platformCutCents:sub.platformCutCents,
      mock:true,whopBlocked:true,reason:s.reason||null,checkoutUrl:null,
      caf:{handle:caf.handle,displayName:caf.displayName}}, {status:502});
  }
  if (live) {
    return NextResponse.json({status:wasActive?'ACTIVE':'PENDING_PAYMENT',dmUnlocked:!!wasActive,mock:false,checkoutUrl:s.checkoutUrl,
      priceCents:sub.priceCents,platformCutCents:sub.platformCutCents,
      caf:{handle:caf.handle,displayName:caf.displayName},
      message:'Continue to Whop checkout to pay. Your diary DM unlocks once Whop confirms payment.'});
  }
  if (!wasActive) {
    await triggerLazyOnboarding(caf, 'first-subscription');
    await recordLedger({ type:'SUBSCRIPTION', sourceId:sub.id, subscriptionId:sub.id,
      payerUserId:u.id, payerHandle:u.handle, payerLabel:u.displayName,
      recipientUserId:caf.id, recipientHandle:caf.handle,
      recipientSubaccountId:s.recipientSubaccountId || ((caf.whopSubaccountId && !caf.whopSubaccountId.startsWith('mock_sub_')) ? caf.whopSubaccountId : null),
      amountCents:sub.priceCents, platformCutCents:sub.platformCutCents,
      netCents:sub.priceCents-sub.platformCutCents, status:'ACTIVE', mock:true,
      whopRef:s.subscriptionId, idempotencyKey: idem ? `sub:${idem}` : `sub:${sub.id}:${sub.currentPeriodEnd?.getTime()||''}` }).catch(()=>{});
  }
  if (!ex || ex.status !== 'ACTIVE') {
    await notify(caf.id, { type:'NEW_SUBSCRIBER', title:`${u.displayName} subscribed to you`,
      body:`$${sub.priceCents/100}/month — your diary DM with them is open. `,
      actorHandle: u.handle, link:`#/messages/${u.handle}` });
  }
  return NextResponse.json({status:'ACTIVE',dmUnlocked:true,priceCents:sub.priceCents,platformCutCents:sub.platformCutCents,
    mock:true,whopBlocked:!!s.whopBlocked,reason:s.reason||null,checkoutUrl:null,
    caf:{handle:caf.handle,displayName:caf.displayName},
    message: s.whopBlocked
      ? 'Whop checkout is unavailable right now, so no charge was made and the subscription did not start. Please try again shortly.'
      : 'Subscription recorded.'});
}

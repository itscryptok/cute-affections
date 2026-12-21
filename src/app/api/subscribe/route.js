import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { createSubscription, cancelSubscription } from '@/lib/whop';
import { notify } from '@/lib/notify';
import { isCaf, recordLedger } from '@/lib/payments';
import { triggerLazyOnboarding } from '@/lib/earnings';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';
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
    await db.subscription.update({where:{id:ex.id},data:{cancelAtPeriodEnd:true,currentPeriodEnd:periodEnd,cancelledAt:new Date()}});
    return NextResponse.json({status:'ACTIVE',cancelAtPeriodEnd:true,currentPeriodEnd:periodEnd,dmUnlocked:true});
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
    // Duplicate submit guard: already subscribed at this amount.
    return NextResponse.json({status:'ACTIVE',dmUnlocked:true,duplicate:true,priceCents:ex.priceCents,platformCutCents:ex.platformCutCents,mock:true,caf:{handle:caf.handle,displayName:caf.displayName}});
  }
  const s = await createSubscription({client:u,caf});
  const sub = ex
    ? await db.subscription.update({where:{id:ex.id},data:{status:'ACTIVE',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,cancelledAt:null,cancelAtPeriodEnd:false,currentPeriodEnd:new Date(Date.now()+30*864e5)}})
    : await db.subscription.create({data:{clientId:u.id,cafId:caf.id,status:'ACTIVE',priceCents:s.priceCents,platformCutCents:s.platformCutCents,whopSubscriptionId:s.subscriptionId,currentPeriodEnd:new Date(Date.now()+30*864e5)}});
  if (!wasActive) {
    await triggerLazyOnboarding(caf, 'first-subscription');
    await recordLedger({ type:'SUBSCRIPTION', sourceId:sub.id, subscriptionId:sub.id,
      payerUserId:u.id, payerHandle:u.handle, payerLabel:u.displayName,
      recipientUserId:caf.id, recipientHandle:caf.handle,
      recipientSubaccountId:(caf.whopSubaccountId && !caf.whopSubaccountId.startsWith('mock_sub_')) ? caf.whopSubaccountId : null,
      amountCents:sub.priceCents, platformCutCents:sub.platformCutCents,
      netCents:sub.priceCents-sub.platformCutCents, status:'ACTIVE',
      whopRef:s.subscriptionId, idempotencyKey: idem ? `sub:${idem}` : `sub:${sub.id}:${sub.currentPeriodEnd?.getTime()||''}` }).catch(()=>{});
  }
  if (!ex || ex.status !== 'ACTIVE') {
    await notify(caf.id, { type:'NEW_SUBSCRIBER', title:`${u.displayName} subscribed to you`,
      body:`$${sub.priceCents/100}/month — your diary DM with them is open.`,
      actorHandle: u.handle, link:`#/messages/${u.handle}` });
  }
  return NextResponse.json({status:'ACTIVE',dmUnlocked:true,priceCents:sub.priceCents,platformCutCents:sub.platformCutCents,mock:true,caf:{handle:caf.handle,displayName:caf.displayName}});
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { checkContact, flagCheck, crisisCheck, CRISIS_REASON, DELETED_NOTICE } from '@/lib/filter';
import { notify, markThreadRead, unreadByOther } from '@/lib/notify';
import { processDueCheckins } from '@/lib/checkins';
import { isCaf } from '@/lib/payments';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';
import { isAdminUser } from '@/lib/admin-chat';
async function dmAllowed(a,b){
  const sub = await db.subscription.findFirst({where:{status:'ACTIVE',OR:[{clientId:a,cafId:b},{clientId:b,cafId:a}]}});
  return !!sub;
}
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  if(u.status!=='ACTIVE') return NextResponse.json({error:'Account suspended.'},{status:403});
  const limited = checkLimits([
    { ...LIMITS.dmAccount, key: `user:${u.id}`, message: 'You are sending messages very fast — please wait a moment and try again.' },
    { ...LIMITS.dmIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const {handle,body} = await req.json().catch(()=>({}));
  const other = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!other) return NextResponse.json({error:'User not found.'},{status:404});
  if(other.status==='DELETED') return NextResponse.json({error:'This account has been deleted — the thread is read-only history now.'},{status:403});
  // Admin <-> CAF support thread (Dec 23 2026): no subscription needed
  // to reply to the admin account, and blocks never lock a CAF out of
  // reaching admin about e.g. a refund.
  const adminThread = isAdminUser(other) || isAdminUser(u);
  if(!adminThread && !(await dmAllowed(u.id,other.id))) return NextResponse.json({error:'DMs unlock with an active subscription to this CAF.'},{status:403});
  if(!adminThread){
    const blocked = await db.block.findFirst({where:{OR:[{blockerId:u.id,blockedId:other.id},{blockerId:other.id,blockedId:u.id}]}});
    if(blocked) return NextResponse.json({error:'Messaging blocked between these accounts.'},{status:403});
  }
  if(!body?.trim()) return NextResponse.json({error:'Write something first.'},{status:400});
  const crisis = crisisCheck(body);
  const c = checkContact(body);
  if(c.blocked){ await db.filterAttempt.create({data:{userId:u.id,context:'DM',reason:c.reason,excerpt: ''}});
    if(crisis) await db.filterAttempt.create({data:{userId:u.id,context:'DM',reason:CRISIS_REASON,excerpt: ''}});
    return NextResponse.json({error: DELETED_NOTICE, deleted: true, reason: c.reason, crisis},{status:422}); }
  const reason = flagCheck(body);
  const msg = await db.message.create({data:{senderId:u.id,receiverId:other.id,body:body.trim(),flagged:!!reason,flagReason:reason}});
  await markThreadRead(u.id, other.id); // sender is looking at the thread
  // Replies to admin surface as unread in /addy CAF chat, not as a
  // notification on the system admin account (nobody logs into it).
  if(!isAdminUser(other)) await notify(other.id, { type:'NEW_DM', title:`New diary message from ${u.displayName}`,
    body: body.trim().slice(0,140), actorHandle: u.handle, link:`#/messages/${u.handle}` });
  return NextResponse.json({message:msg, crisis});
}

// GET mirrors src/app/messages/page.js (thread list) and
// src/app/messages/[handle]/page.js (one thread, DM-gated by subscription).
export async function GET(req){
  const me = await currentUser().catch(()=>null);
  if(!me) return NextResponse.json({error:'Log in first.'},{status:401});
  await processDueCheckins(); // thread poll also delivers due check-ins (no cron at $0)
  const handle = (new URL(req.url).searchParams.get('handle')||'').toLowerCase();
  if(handle){
    const other = await db.user.findUnique({where:{handle}}).catch(()=>null);
    if(!other) return NextResponse.json({error:'User not found.'},{status:404});
    const sub = await db.subscription.findFirst({where:{OR:[{clientId:me.id,cafId:other.id},{clientId:other.id,cafId:me.id}]}});
    const adminThread = isAdminUser(other) || isAdminUser(me);
    const subscribed = sub?.status==='ACTIVE' || adminThread;
    // Batch 6: a deleted partner's thread stays readable as anonymized
    // history ("Deleted user") for the person they shared it with —
    // read-only, no composer, subscription already cancelled.
    const partnerDeleted = other.status==='DELETED';
    const history = partnerDeleted && !!sub
      ? await db.message.findMany({where:{OR:[
          {senderId:me.id,receiverId:other.id},{senderId:other.id,receiverId:me.id}]},
          orderBy:{createdAt:'asc'},take:200}).catch(()=>[])
      : [];
    const readOnly = partnerDeleted && (!!sub || history.length > 0);
    const msgs = subscribed ? await db.message.findMany({where:{OR:[
      {senderId:me.id,receiverId:other.id},{senderId:other.id,receiverId:me.id}]},
      orderBy:{createdAt:'asc'},take:200}) : history;
    if (subscribed || readOnly) await markThreadRead(me.id, other.id); // opening the thread marks it read
    const iSubscribe = sub?.clientId === me.id && subscribed;
    return NextResponse.json({
      partner: { ...publicUser(other), isCaf: isCaf(other) },
      subscribedToPartner: iSubscribe,
      subscribedToMe: sub?.cafId === me.id && subscribed,
      partnerDeleted,
      readOnly,
      isAdminPartner: isAdminUser(other),
      dmUnlocked: subscribed,
      subscribed,
      subscriptionStatus: sub?.status || null,
      messages: msgs.map(m=>({id:m.id, body:m.body, createdAt:m.createdAt, kind:m.kind || 'TEXT',
        mine:m.senderId===me.id, senderHandle:m.senderId===me.id?me.handle:other.handle})),
      unreadCount: 0,
      me: publicUser(me),
    });
  }
  const subs = await db.subscription.findMany({where:{OR:[{clientId:me.id},{cafId:me.id}]},
    include:{client:true,caf:true},orderBy:{createdAt:'desc'}});
  const seen=new Map();
  for(const s of subs){ const other=s.clientId===me.id?s.caf:s.client; if(!seen.has(other.id)) seen.set(other.id,{other,sub:s}); }
  const threads=[];
  for(const {other,sub} of seen.values()){
    const last = await db.message.findFirst({where:{OR:[
      {senderId:me.id,receiverId:other.id},{senderId:other.id,receiverId:me.id}]},
      orderBy:{createdAt:'desc'}}).catch(()=>null);
    threads.push({handle:other.handle, displayName:other.displayName, role:other.role,
      partner:publicUser(other),
      partnerDeleted: other.status==='DELETED',
      readOnly: other.status==='DELETED',
      lastBody:last?.body || null, lastAt:last?.createdAt || null,
      subscribed:sub.status==='ACTIVE', subscriptionStatus:sub.status});
  }
  // Admin support thread appears in Messages once admin has written
  // (or the CAF has replied), subscription or not.
  if(!isAdminUser(me)){
    const adminUser = await db.user.findFirst({where:{role:'ADMIN',status:'ACTIVE'},orderBy:{createdAt:'asc'}}).catch(()=>null);
    if(adminUser && adminUser.id!==me.id && !threads.some(t=>t.partner.id===adminUser.id)){
      const lastAdmin = await db.message.findFirst({where:{OR:[
        {senderId:me.id,receiverId:adminUser.id},{senderId:adminUser.id,receiverId:me.id}]},
        orderBy:{createdAt:'desc'}}).catch(()=>null);
      if(lastAdmin) threads.push({handle:adminUser.handle, displayName:adminUser.displayName, role:adminUser.role,
        partner:publicUser(adminUser), partnerDeleted:false, readOnly:false,
        isAdminPartner:true, dmUnlocked:true,
        lastBody:lastAdmin.body || null, lastAt:lastAdmin.createdAt || null,
        subscribed:true, subscriptionStatus:null});
    }
  }
  const { counts, total } = await unreadByOther(me.id);
  for (const t of threads) t.unreadCount = counts.get(t.partner.id) || 0;
  threads.sort((a,b)=>new Date(b.lastAt||0)-new Date(a.lastAt||0));
  return NextResponse.json({threads, totalUnread: total, me:publicUser(me)});
}

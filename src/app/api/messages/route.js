import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { checkContact, flagCheck } from '@/lib/filter';
async function dmAllowed(a,b){
  const sub = await db.subscription.findFirst({where:{status:'ACTIVE',OR:[{clientId:a,cafId:b},{clientId:b,cafId:a}]}});
  return !!sub;
}
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  if(u.status!=='ACTIVE') return NextResponse.json({error:'Account suspended.'},{status:403});
  const {handle,body} = await req.json().catch(()=>({}));
  const other = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!other) return NextResponse.json({error:'User not found.'},{status:404});
  if(!(await dmAllowed(u.id,other.id))) return NextResponse.json({error:'DMs unlock with an active subscription to this CAF.'},{status:403});
  const blocked = await db.block.findFirst({where:{OR:[{blockerId:u.id,blockedId:other.id},{blockerId:other.id,blockedId:u.id}]}});
  if(blocked) return NextResponse.json({error:'Messaging blocked between these accounts.'},{status:403});
  if(!body?.trim()) return NextResponse.json({error:'Write something first.'},{status:400});
  const c = checkContact(body);
  if(c.blocked){ await db.filterAttempt.create({data:{userId:u.id,context:'DM',reason:c.reason,excerpt:body.slice(0,200)}});
    return NextResponse.json({error:`Blocked: messages cannot contain ${c.reason}. Keep contact inside Cute Affections.`},{status:422}); }
  const reason = flagCheck(body);
  const msg = await db.message.create({data:{senderId:u.id,receiverId:other.id,body:body.trim(),flagged:!!reason,flagReason:reason}});
  return NextResponse.json({message:msg});
}

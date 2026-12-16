import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const {handle,reason,block} = await req.json().catch(()=>({}));
  const t = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!t) return NextResponse.json({error:'User not found.'},{status:404});
  await db.report.create({data:{reporterId:u.id,reportedId:t.id,reason:reason||'Reported from profile'}});
  if(block) await db.block.upsert({where:{blockerId_blockedId:{blockerId:u.id,blockedId:t.id}},create:{blockerId:u.id,blockedId:t.id},update:{}});
  return NextResponse.json({ok:true});
}

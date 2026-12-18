import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { checkLimits, LIMITS } from '@/lib/rate-limit';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const limited = checkLimits([{ ...LIMITS.reportAccount, key: `user:${u.id}`,
    message: 'Too many reports — please wait a bit and try again.' }]);
  if (limited) return limited;
  const {handle,reason,block} = await req.json().catch(()=>({}));
  const t = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!t||t.status==='DELETED') return NextResponse.json({error:'User not found.'},{status:404});
  await db.report.create({data:{reporterId:u.id,reportedId:t.id,reason:reason||'Reported from profile'}});
  if(block) await db.block.upsert({where:{blockerId_blockedId:{blockerId:u.id,blockedId:t.id}},create:{blockerId:u.id,blockedId:t.id},update:{}});
  return NextResponse.json({ok:true});
}

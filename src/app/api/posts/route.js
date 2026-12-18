import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { checkContact, flagCheck, crisisCheck, CRISIS_REASON, DELETED_NOTICE } from '@/lib/filter';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  if(u.status!=='ACTIVE') return NextResponse.json({error:'Account suspended.'},{status:403});
  const limited = checkLimits([
    { ...LIMITS.postAccount, key: `user:${u.id}`, message: 'You are posting very fast — please wait a bit and try again.' },
    { ...LIMITS.postIp, key: `ip:${clientIp(req)}` },
  ]);
  if (limited) return limited;
  const {body} = await req.json().catch(()=>({}));
  if(!body?.trim()) return NextResponse.json({error:'Write something first.'},{status:400});
  const crisis = crisisCheck(body);
  const c = checkContact(body);
  if(c.blocked){ await db.filterAttempt.create({data:{userId:u.id,context:'POST',reason:c.reason,excerpt: ''}});
    if(crisis) await db.filterAttempt.create({data:{userId:u.id,context:'POST',reason:CRISIS_REASON,excerpt: ''}});
    return NextResponse.json({error: DELETED_NOTICE, deleted: true, reason: c.reason, crisis},{status:422}); }
  const reason = flagCheck(body);
  const post = await db.post.create({data:{authorId:u.id,body:body.trim(),flagged:!!reason,flagReason:reason}});
  return NextResponse.json({post, crisis});
}

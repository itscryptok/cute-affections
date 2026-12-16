import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { checkContact, flagCheck } from '@/lib/filter';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  if(u.status!=='ACTIVE') return NextResponse.json({error:'Account suspended.'},{status:403});
  const {body} = await req.json().catch(()=>({}));
  if(!body?.trim()) return NextResponse.json({error:'Write something first.'},{status:400});
  const c = checkContact(body);
  if(c.blocked){ await db.filterAttempt.create({data:{userId:u.id,context:'POST',reason:c.reason,excerpt:body.slice(0,200)}});
    return NextResponse.json({error:`Blocked: posts cannot contain ${c.reason}. Keep contact inside Cute Affections.`},{status:422}); }
  const reason = flagCheck(body);
  const post = await db.post.create({data:{authorId:u.id,body:body.trim(),flagged:!!reason,flagReason:reason}});
  return NextResponse.json({post});
}

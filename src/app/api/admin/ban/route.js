import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { audit } from '@/lib/audit';

// Ban / suspend / reinstate (existing) + Batch 5: every action is written
// to the admin audit log (BAN/UNBAN/SUSPEND/REINSTATE), and banning a user
// bumps sessionVersion so their existing tokens die immediately and do
// not resurrect if the account is later reinstated.
export async function POST(req){
  const u = await currentUser(); if(!u||u.role!=='ADMIN') return NextResponse.json({error:'Admin only.'},{status:403});
  const {handle,status,note} = await req.json().catch(()=>({}));
  if(!['ACTIVE','SUSPENDED','BANNED'].includes(status)) return NextResponse.json({error:'Bad status.'},{status:400});
  if(String(handle).startsWith('anon:')){
    const id = String(handle).slice(5);
    const before = await db.anonSession.findUnique({where:{id}}).catch(()=>null);
    if(!before) return NextResponse.json({error:'Anonymous session not found.'},{status:404});
    const a = await db.anonSession.update({where:{id},data:{status:status==='ACTIVE'?'ACTIVE':'BANNED'}});
    const action = a.status==='BANNED' ? 'BAN' : 'UNBAN';
    await audit(u, action, 'ANON', a.id, { targetHandle: a.label,
      detail: `Anonymous session ${before.status} -> ${a.status}`, note });
    return NextResponse.json({handle,status:a.status});
  }
  const target = await db.user.findUnique({where:{handle:String(handle).toLowerCase()}}).catch(()=>null);
  if(!target) return NextResponse.json({error:'User not found.'},{status:404});
  // Batch 6: a deleted account is final — no reinstate/ban on the tombstone.
  if(target.status==='DELETED') return NextResponse.json({error:'This account has been deleted and cannot be changed.'},{status:409});
  const data = { status };
  if (status==='BANNED' && target.status!=='BANNED') data.sessionVersion = { increment: 1 };
  const t = await db.user.update({where:{id:target.id},data});
  const action = status==='BANNED' ? 'BAN'
    : status==='SUSPENDED' ? 'SUSPEND'
    : target.status==='BANNED' ? 'UNBAN' : 'REINSTATE';
  await audit(u, action, 'USER', t.id, { targetHandle: t.handle,
    detail: `Account ${target.status} -> ${t.status}`, note });
  return NextResponse.json({handle:t.handle,status:t.status});
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
export async function POST(req){
  const u = await currentUser(); if(!u||u.role!=='ADMIN') return NextResponse.json({error:'Admin only.'},{status:403});
  const {handle,status} = await req.json().catch(()=>({}));
  if(!['ACTIVE','SUSPENDED','BANNED'].includes(status)) return NextResponse.json({error:'Bad status.'},{status:400});
  if(String(handle).startsWith('anon:')){
    const a = await db.anonSession.update({where:{id:String(handle).slice(5)},data:{status:status==='ACTIVE'?'ACTIVE':'BANNED'}});
    return NextResponse.json({handle,status:a.status});
  }
  const t = await db.user.update({where:{handle:String(handle).toLowerCase()},data:{status}});
  return NextResponse.json({handle:t.handle,status:t.status});
}

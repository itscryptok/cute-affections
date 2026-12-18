import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const {handle} = await req.json().catch(()=>({}));
  const target = await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
  if(!target||target.id===u.id||target.status==='DELETED') return NextResponse.json({error:'User not found.'},{status:404});
  const ex = await db.follow.findUnique({where:{followerId_followingId:{followerId:u.id,followingId:target.id}}});
  if(ex){ await db.follow.delete({where:{id:ex.id}}); return NextResponse.json({following:false}); }
  await db.follow.create({data:{followerId:u.id,followingId:target.id}}); return NextResponse.json({following:true});
}

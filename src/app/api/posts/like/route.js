import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
export async function POST(req){
  const u = await currentUser(); if(!u) return NextResponse.json({error:'Log in first.'},{status:401});
  const {postId} = await req.json().catch(()=>({}));
  const ex = await db.like.findUnique({where:{userId_postId:{userId:u.id,postId}}});
  if(ex){ await db.like.delete({where:{id:ex.id}}); return NextResponse.json({liked:false}); }
  await db.like.create({data:{userId:u.id,postId}}); return NextResponse.json({liked:true});
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { ensureFavoriteTable } from '@/lib/favorites';
import { isCaf } from '@/lib/payments';
export const dynamic='force-dynamic';
const GUEST_MSG='You have to be a registered user to be able to add a friend across the world to your favorite list.';
export async function GET(){
 const u=await currentUser(); if(!u) return NextResponse.json({error:GUEST_MSG},{status:401});
 await ensureFavoriteTable();
 const rows=await db.favorite.findMany({where:{userId:u.id},orderBy:{createdAt:'desc'}});
 const cafs=rows.length?await db.user.findMany({where:{id:{in:rows.map(r=>r.cafId)},status:'ACTIVE'}}):[];
 const byId=new Map(cafs.map(c=>[c.id,c]));
 return NextResponse.json({favorites:rows.map(r=>byId.get(r.cafId)).filter(c=>c&&isCaf(c)).map(c=>({...publicUser(c),isFavorite:true}))});
}
export async function POST(req){
 const u=await currentUser(); if(!u) return NextResponse.json({error:GUEST_MSG},{status:401});
 await ensureFavoriteTable();
 const {handle}=await req.json().catch(()=>({}));
 const caf=await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
 if(!caf||caf.status==='DELETED') return NextResponse.json({error:'User not found.'},{status:404});
 if(caf.id===u.id) return NextResponse.json({error:'You cannot favorite yourself.'},{status:400});
 if(caf.placeholder) return NextResponse.json({error:'This is a sample CAF profile — favorites open with real CAFs.'},{status:403});
 if(!isCaf(caf)) return NextResponse.json({error:'Favorites are for registered CAFs only.'},{status:403});
 const ex=await db.favorite.findUnique({where:{userId_cafId:{userId:u.id,cafId:caf.id}}});
 if(ex){await db.favorite.delete({where:{id:ex.id}});return NextResponse.json({favorite:false,handle:caf.handle});}
 await db.favorite.create({data:{userId:u.id,cafId:caf.id}});
 return NextResponse.json({favorite:true,handle:caf.handle});
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { ensureFavoriteTable } from '@/lib/favorites';
import { isOnlineNow } from '@/lib/presence-online';
import { isCaf } from '@/lib/payments';
export const dynamic='force-dynamic';
const GUEST_MSG='You have to be a registered user to be able to add a friend across the world to your favorite list.';
// Favorites cover registered Friends and CAFs (owner Dec 23 2026 — a
// Friend's matching order includes favorite CAFs and favorite Friends).
// The Favorite.cafId column holds the favorited user's id either way.
// Guests cannot be favorited: they must register as a Friend or CAF
// first (only CAFs can be tipped) — the client explains that in chat.
// Dec 23 2026 (2.2): each favorite can carry a "notify me when they
// come online" toggle (notifyOnline) — in-app FAVORITE_ONLINE
// notification on their offline -> online transition.
async function targetUser(handle){
 const target=await db.user.findUnique({where:{handle:String(handle||'').toLowerCase()}});
 if(!target||target.status==='DELETED') return {error:'User not found.',status:404};
 if(target.placeholder) return {error:'This is a sample CAF profile — favorites open with real CAFs.',status:403};
 if(target.role==='ADMIN') return {error:'Favorites are for registered Friends and CAFs.',status:403};
 return {target};
}
export async function GET(){
 const u=await currentUser(); if(!u) return NextResponse.json({error:GUEST_MSG},{status:401});
 await ensureFavoriteTable();
 const rows=await db.favorite.findMany({where:{userId:u.id},orderBy:{createdAt:'desc'}});
 const users=rows.length?await db.user.findMany({where:{id:{in:rows.map(r=>r.cafId)},status:'ACTIVE'}}):[];
 const parts=rows.length?await db.participant.findMany({where:{userId:{in:rows.map(r=>r.cafId)}},select:{userId:true,lastSeenAt:true}}).catch(()=>[]):[];
 const seenById=new Map(parts.map(p=>[p.userId,p.lastSeenAt]));
 const byId=new Map(users.map(c=>[c.id,c]));
 return NextResponse.json({favorites:rows.map(r=>({row:r,user:byId.get(r.cafId)})).filter(x=>x.user&&!x.user.placeholder&&x.user.role!=='ADMIN')
  .map(({row,user:c})=>({...publicUser(c),isCaf:isCaf(c),isFavorite:true,notifyOnline:!!row.notifyOnline,
    online:isOnlineNow([seenById.get(c.id),c.lastSeenAt])}))});
}
export async function POST(req){
 const u=await currentUser(); if(!u) return NextResponse.json({error:GUEST_MSG},{status:401});
 await ensureFavoriteTable();
 const {handle,notifyOnline}=await req.json().catch(()=>({}));
 const {target,error,status}=await targetUser(handle);
 if(error) return NextResponse.json({error},{status});
 if(target.id===u.id) return NextResponse.json({error:'You cannot favorite yourself.'},{status:400});
 const ex=await db.favorite.findUnique({where:{userId_cafId:{userId:u.id,cafId:target.id}}});
 if(typeof notifyOnline==='boolean'){
  // Toggle only — never removes the favorite. Turning it on for a
  // not-yet-favorite adds the favorite with the toggle on.
  const row=ex?await db.favorite.update({where:{id:ex.id},data:{notifyOnline}})
              :await db.favorite.create({data:{userId:u.id,cafId:target.id,notifyOnline}});
  const part=await db.participant.findUnique({where:{userId:target.id},select:{lastSeenAt:true}}).catch(()=>null);
  return NextResponse.json({favorite:true,handle:target.handle,notifyOnline:!!row.notifyOnline,
   online:isOnlineNow([part?.lastSeenAt,target.lastSeenAt])});
 }
 if(ex){await db.favorite.delete({where:{id:ex.id}});return NextResponse.json({favorite:false,handle:target.handle});}
 await db.favorite.create({data:{userId:u.id,cafId:target.id}});
 return NextResponse.json({favorite:true,handle:target.handle});
}

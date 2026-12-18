import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { setSession, makeToken, selfUser } from '@/lib/auth';
import { createSubaccount } from '@/lib/whop';
export async function POST(req){
  const b = await req.json().catch(()=>({}));
  const {email,password,handle,displayName,role,adult,consent,priceCents} = b; // CAF amount at signup is OPTIONAL (skip = null); CAF access is always free
  if(!email||!password||password.length<8) return NextResponse.json({error:'Email and a password of 8+ characters required.'},{status:400});
  if(!/^[a-z0-9_]{3,20}$/i.test(handle||'')) return NextResponse.json({error:'Handle: 3-20 letters, numbers or underscores.'},{status:400});
  if(!adult) return NextResponse.json({error:'You must attest you are 18 or older.'},{status:400});
  if(!consent) return NextResponse.json({error:'You must accept the rules, including admin message visibility.'},{status:400});
  // Terminology Dec 18 2026: provider = CAF (registered Cute Affection Friend), client = friend. Internal DB role
  // values unchanged: 'CAF' = provider, 'CLIENT' = friend.
  const r = (role==='CAF') ? 'CAF' : 'CLIENT';
  const exists = await db.user.findFirst({where:{OR:[{email:email.toLowerCase()},{handle:handle.toLowerCase()}]}});
  if(exists) return NextResponse.json({error:'Email or handle already taken.'},{status:409});
  let user = await db.user.create({data:{email:email.toLowerCase(),handle:handle.toLowerCase(),
    displayName:displayName||handle,passwordHash:await bcrypt.hash(password,10),role:r,isAdult:true,
    priceCents:(r==='CAF' && [1000,2000,3000,4000].includes(Number(priceCents))) ? Number(priceCents) : null,bio:r==='CAF'?'Platonic companionship provider. Connect without cheating.':'Here for platonic connection and encouragement.'}});
  if(r==='CAF'){ const s = await createSubaccount(user);
    user = await db.user.update({where:{id:user.id},data:{whopSubaccountId:s.subaccountId,kycStatus:s.kycStatus}}); }
  await setSession(user.id);
  return NextResponse.json({user:selfUser(user), token:makeToken(user.id)});
}

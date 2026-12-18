import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { setSession, makeToken, selfUser } from '@/lib/auth';
import { createSubaccount } from '@/lib/whop';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';
export async function POST(req){
  const b = await req.json().catch(()=>({}));
  const {email,password,handle,displayName,role,adult,consent,priceCents} = b; // CAF amount at signup is OPTIONAL (skip = null); CAF access is always free
  if(!email||!password||password.length<8) return NextResponse.json({error:'Email and a password of 8+ characters required.'},{status:400});
  if(!/^[a-z0-9_]{3,20}$/i.test(handle||'')) return NextResponse.json({error:'Handle: 3-20 letters, numbers or underscores.'},{status:400});
  if(!adult) return NextResponse.json({error:'You must attest you are 18 or older.'},{status:400});
  if(!consent) return NextResponse.json({error:'You must accept the rules, including admin message visibility.'},{status:400});
  // Terminology Dec 18 2026: CAF = registered Cute Affection Friend, client = friend. Internal DB role
  // values unchanged: 'CAF' = registered friend, 'CLIENT' = friend.
  const r = (role==='CAF') ? 'CAF' : 'CLIENT';
  const exists = await db.user.findFirst({where:{OR:[{email:email.toLowerCase()},{handle:handle.toLowerCase()}]}});
  if(exists) return NextResponse.json({error:'Email or handle already taken.'},{status:409});
  let user = await db.user.create({data:{email:email.toLowerCase(),handle:handle.toLowerCase(),
    displayName:displayName||handle,passwordHash:await bcrypt.hash(password,10),role:r,isAdult:true,
    priceCents:(r==='CAF' && [1000,2000,3000,4000].includes(Number(priceCents))) ? Number(priceCents) : null,
    // Batch 3 checklist: choosing a tier at signup completes the price step;
    // skipping leaves it for the onboarding checklist to confirm (incl. none).
    priceChoiceMadeAt:(r==='CAF' && [1000,2000,3000,4000].includes(Number(priceCents))) ? new Date() : null,
    bio:r==='CAF'?'Registered Cute Affection Friend. Connect without cheating.':'Here for platonic connection and encouragement.'}});
  if(r==='CAF'){ const s = await createSubaccount(user);
    user = await db.user.update({where:{id:user.id},data:{whopSubaccountId:s.subaccountId,kycStatus:s.kycStatus}}); }
  // Email verification (Batch 2): soft gate — the account works immediately;
  // a banner asks them to verify. Mail failure never blocks signup.
  let emailVerificationSent = false;
  try {
    const r = await issueAuthToken(user, PURPOSE.VERIFY);
    emailVerificationSent = !!(r.sent && r.delivered);
  } catch (err) { console.error('[signup] verification email failed:', err && err.message ? err.message : err); }
  await setSession(user.id, user.sessionVersion || 0);
  return NextResponse.json({user:selfUser(user), token:makeToken(user.id, user.sessionVersion || 0), emailVerificationSent});
}

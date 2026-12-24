import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { setSession, makeToken, selfUser } from '@/lib/auth';
import { issueAuthToken, PURPOSE } from '@/lib/auth-tokens';
import { clientIp, dbHit, rateLimited, LIMITS } from '@/lib/rate-limit';
import { logError } from '@/lib/monitoring';
import { placeholderState } from '@/lib/placeholder';
import { isUndeliverableEmail } from '@/lib/whop';
export async function POST(req){
  // Rate limiting (Batch 5, DB-backed so it survives restarts): generous
  // per-IP and per-email signup caps — abuse-only, normal signup unaffected.
  const ip = clientIp(req);
  const ipRetry = await dbHit(LIMITS.signupIp.bucket, `ip:${ip}`, LIMITS.signupIp.limit, LIMITS.signupIp.windowMs);
  if (ipRetry) return rateLimited(ipRetry, 'Too many accounts created from this connection — please try again later.');
  const b = await req.json().catch(()=>({}));
  if (b.email) {
    const emailRetry = await dbHit(LIMITS.signupEmail.bucket, `email:${String(b.email).toLowerCase()}`, LIMITS.signupEmail.limit, LIMITS.signupEmail.windowMs);
    if (emailRetry) return rateLimited(emailRetry, 'Too many signup attempts for that email — please try again later.');
  }
  const {email,password,handle,displayName,role,adult,consent,priceCents} = b; // CAF amount at signup is OPTIONAL (skip = null); CAF access is always free
  if(!email||!password||password.length<8) return NextResponse.json({error:'Email and a password of 8+ characters required.'},{status:400});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return NextResponse.json({error:'Enter a valid email address.'},{status:400});
  // Example/reserved domains cannot receive verification or Whop
  // payout mail — a CAF on one can never be tipped (Dec 24 QA).
  if(isUndeliverableEmail(email)) return NextResponse.json({error:'That email domain cannot receive mail. Use an email address you can receive messages at.'},{status:400});
  if(!/^[a-z0-9_]{3,20}$/i.test(handle||'')) return NextResponse.json({error:'Handle: 3-20 letters, numbers or underscores.'},{status:400});
  if(!adult) return NextResponse.json({error:'You must attest you are 18 or older.'},{status:400});
  if(!consent) return NextResponse.json({error:'You must accept the rules, including admin message visibility.'},{status:400});
  // Terminology Dec 18 2026: CAF = registered Cute Affection Friend, client = friend. Internal DB role
  // values unchanged: 'CAF' = registered friend, 'CLIENT' = friend.
  const r = (role==='CAF') ? 'CAF' : 'CLIENT';
  const exists = await db.user.findFirst({where:{OR:[{email:email.toLowerCase()},{handle:handle.toLowerCase()}]}});
  if(exists) return NextResponse.json({error:'Email or handle already taken.'},{status:409});
  // Batch 6: a deleted account's handle is reserved forever (anti-impersonation).
  const reserved = await db.reservedHandle.findUnique({where:{handle:handle.toLowerCase()}}).catch(()=>null);
  if(reserved) return NextResponse.json({error:'That handle is unavailable.'},{status:409});
  let user = await db.user.create({data:{email:email.toLowerCase(),handle:handle.toLowerCase(),
    displayName:displayName||handle,passwordHash:await bcrypt.hash(password,10),role:r,isAdult:true,
    priceCents:(r==='CAF' && [1000,2000,3000,4000].includes(Number(priceCents))) ? Number(priceCents) : null,
    // Batch 3 checklist: choosing a tier at signup completes the price step;
    // skipping leaves it for the onboarding checklist to confirm (incl. none).
    priceChoiceMadeAt:(r==='CAF' && [1000,2000,3000,4000].includes(Number(priceCents))) ? new Date() : null,
    bio:r==='CAF'?'Registered Cute Affection Friend. Spontaneous chats. Platonic companions.':'Here for platonic connection and encouragement.'}});
  // Lazy Whop (Dec 21): no subaccount/payout form at signup. Onboarding
  // starts only on first tip/subscription received or Withdraw tap.
  // Email verification (Batch 2): soft gate — the account works immediately;
  // a banner asks them to verify. Mail failure never blocks signup.
  let emailVerificationSent = false;
  try {
    const r = await issueAuthToken(user, PURPOSE.VERIFY);
    emailVerificationSent = !!(r.sent && r.delivered);
  } catch (err) { logError('signup.verify-email', err, { detail: 'verification email failed' }); }
  // Sample CAFs auto-hide when total accounts reach 50.
  await placeholderState(db).catch(() => null);
  await setSession(user.id, user.sessionVersion || 0);
  return NextResponse.json({user:selfUser(user), token:makeToken(user.id, user.sessionVersion || 0), emailVerificationSent});
}

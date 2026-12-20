import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { setSession, makeToken, selfUser } from '@/lib/auth';
import {
  clientIp, checkLimits, rateLimited, LIMITS,
  loginLockoutRetryAfter, recordLoginFailure, clearLoginFailures,
} from '@/lib/rate-limit';

// Login (Batch 5 rate limiting): generous attempt cap per IP (in-memory)
// plus a DB-backed failure lockout — 5 failures/15min for the account+IP
// pair, 10/hour for the account, 20/15min from one IP — with a friendly
// 429 + retryAfter. A successful login clears the account's failures.
export async function POST(req){
  const {email,password} = await req.json().catch(()=>({}));
  const ip = clientIp(req);
  const addr = String(email||'').toLowerCase();
  const limited = checkLimits([{ ...LIMITS.loginAttemptsIp, key: `ip:${ip}`,
    message: 'Too many login attempts — please wait a few minutes and try again.' }]);
  if (limited) return limited;
  const lock = await loginLockoutRetryAfter(addr, ip);
  if (lock > 0) return rateLimited(lock,
    `Too many failed login attempts. Please wait ${Math.ceil(lock/60)} minute${lock>60?'s':''} and try again, or reset your password.`);
  const u = await db.user.findUnique({where:{email:addr}});
  if(!u || !(await bcrypt.compare(password||'',u.passwordHash))) {
    await recordLoginFailure(addr, ip);
    return NextResponse.json({error:'Wrong email or password.'},{status:401});
  }
  if(u.status==='DELETED' || u.placeholder) return NextResponse.json({error:'Wrong email or password.'},{status:401});
  if(u.status==='BANNED') return NextResponse.json({error:'This account is banned.'},{status:403});
  await clearLoginFailures(addr, ip);
  await setSession(u.id, u.sessionVersion || 0);
  return NextResponse.json({user:selfUser(u), token:makeToken(u.id, u.sessionVersion || 0)});
}

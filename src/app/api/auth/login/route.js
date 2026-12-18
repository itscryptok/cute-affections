import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { setSession, makeToken, selfUser } from '@/lib/auth';
export async function POST(req){
  const {email,password} = await req.json().catch(()=>({}));
  const u = await db.user.findUnique({where:{email:String(email||'').toLowerCase()}});
  if(!u || !(await bcrypt.compare(password||'',u.passwordHash))) return NextResponse.json({error:'Wrong email or password.'},{status:401});
  if(u.status==='BANNED') return NextResponse.json({error:'This account is banned.'},{status:403});
  await setSession(u.id, u.sessionVersion || 0);
  return NextResponse.json({user:selfUser(u), token:makeToken(u.id, u.sessionVersion || 0)});
}

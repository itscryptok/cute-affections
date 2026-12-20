import { NextResponse } from 'next/server';
import {
  getGate, setGatePassword, setupKeyOk, passwordProblem, hashPassword,
  checkPassword, makeAddyToken, addySession, addyLockedOut, addyRecordFailure,
  ADDY_SESSION_TTL,
} from '@/lib/addy';
import { audit } from '@/lib/audit';
import { ADDY_ADMIN } from '@/lib/addy';

export const dynamic = 'force-dynamic';

// /addy auth: status | setup | login | logout | change-password.
// Setup (first login) needs the one-time setup key; once a password is
// set, setup is permanently disabled and the key is dead.
export async function GET(req) {
  const gate = await getGate().catch(() => null);
  const session = await addySession(req).catch(() => null);
  return NextResponse.json({
    passwordSet: !!(gate && gate.passwordHash),
    authenticated: !!session,
    sessionExpiresAt: session ? new Date(session.exp * 1000).toISOString() : null,
  });
}

export async function POST(req) {
  const { action, password, newPassword, setupKey } = await req.json().catch(() => ({}));
  const gate = await getGate().catch(() => null);
  const passwordSet = !!(gate && gate.passwordHash);

  if (action === 'setup') {
    if (passwordSet) {
      return NextResponse.json({ error: 'Admin password is already set. Log in instead.' }, { status: 409 });
    }
    if (await addyLockedOut(req)) {
      return NextResponse.json({ error: 'Too many failed attempts. Wait 15 minutes and try again.' }, { status: 429 });
    }
    if (!setupKeyOk(setupKey)) {
      await addyRecordFailure(req);
      return NextResponse.json({ error: 'That setup key is not correct.' }, { status: 403 });
    }
    const problem = passwordProblem(password);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const updated = await setGatePassword(await hashPassword(password));
    await audit(ADDY_ADMIN, 'ADDY_SETUP', 'ADMIN_GATE', 'addy', { detail: 'Admin password set via /addy setup' });
    return NextResponse.json({
      ok: true, token: makeAddyToken(updated.sessionVersion || 0),
      expiresInSeconds: ADDY_SESSION_TTL,
    });
  }

  if (action === 'login') {
    if (!passwordSet) {
      return NextResponse.json({ error: 'No admin password yet — set one up first.', needsSetup: true }, { status: 409 });
    }
    if (await addyLockedOut(req)) {
      return NextResponse.json({ error: 'Too many failed attempts. Wait 15 minutes and try again.' }, { status: 429 });
    }
    const ok = await checkPassword(password, gate.passwordHash);
    if (!ok) {
      await addyRecordFailure(req);
      return NextResponse.json({ error: 'Wrong password.' }, { status: 401 });
    }
    return NextResponse.json({
      ok: true, token: makeAddyToken(gate.sessionVersion || 0),
      expiresInSeconds: ADDY_SESSION_TTL,
    });
  }

  if (action === 'logout') {
    // Stateless token: client discards it. (Password change revokes all.)
    return NextResponse.json({ ok: true });
  }

  if (action === 'change-password') {
    const session = await addySession(req).catch(() => null);
    if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
    const ok = await checkPassword(password, gate.passwordHash);
    if (!ok) {
      await addyRecordFailure(req);
      return NextResponse.json({ error: 'Current password is wrong.' }, { status: 401 });
    }
    const problem = passwordProblem(newPassword);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const updated = await setGatePassword(await hashPassword(newPassword));
    await audit(ADDY_ADMIN, 'ADDY_PASSWORD_CHANGE', 'ADMIN_GATE', 'addy', { detail: 'Admin password changed; all /addy sessions revoked' });
    return NextResponse.json({
      ok: true, token: makeAddyToken(updated.sessionVersion || 0),
      expiresInSeconds: ADDY_SESSION_TTL,
    });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

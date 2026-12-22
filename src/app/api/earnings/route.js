import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { earningsFor, createWithdrawal, triggerLazyOnboarding } from '@/lib/earnings';
export const dynamic = 'force-dynamic';
// CAF earnings dashboard data + lazy payout setup / withdrawal request.
// Live when WHOP_API_KEY is set and Whop accepts: setup/withdraw return
// a Whop-hosted payouts-portal onboardingUrl. Mock (no env or Whop
// blocks): balances display only, withdrawals stay pending setup.
export async function GET() {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.role !== 'CAF') return NextResponse.json({ error: 'Earnings are for registered CAFs.' }, { status: 403 });
  const data = await earningsFor(me);
  return NextResponse.json({ ...data, mock: data.state.mock });
}
export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  if (me.role !== 'CAF' || me.placeholder) return NextResponse.json({ error: 'Earnings are for registered CAFs.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.action === 'setup-payouts') {
    const state = await triggerLazyOnboarding(me, 'withdraw');
    const data = await earningsFor({ ...me, kycStatus: state?.kycStatus || me.kycStatus });
    return NextResponse.json({
      ok: true, mock: data.state.mock, payoutSetupRequired: !data.state.payoutReady,
      onboardingUrl: state?.onboardingUrl || null,
      whopBlocked: !!state?.whopBlocked, reason: state?.reason || null,
      message: state?.message || 'Payout setup opens through Whop — bank, PayPal or card details are entered on Whop, never in cuteyea.',
      ...data,
    });
  }
  if (b.action === 'withdraw') {
    const result = await createWithdrawal(me, b.amountCents);
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
    return NextResponse.json(result);
  }
  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

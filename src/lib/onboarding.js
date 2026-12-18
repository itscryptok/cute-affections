// Onboarding checklist computation (Batch 3, Dec 18 2026).
// CAF: complete profile (bio+timezone+language), set availability+reply
// windows, choose preferred amount or explicitly none, conduct attestation,
// plus a Whop KYC placeholder ("coming when payouts open" — human loop, no
// fake KYC; excluded from progress % so 100% is reachable today).
// Friend: light checklist — complete profile + verify email.
// Steps are timestamp-backed (profileSetupAt etc.) so defaults from signup
// do not silently count as "done": the user reviews/saves them once.
export function onboardingChecklist(u) {
  if (!u) return null;
  const profileDone = !!u.profileSetupAt;
  if (u.role === 'CAF') {
    const items = [
      { key: 'profile', label: 'Complete your profile (bio, timezone, language)', done: profileDone },
      { key: 'availability', label: 'Set availability and reply windows', done: !!u.availabilitySetupAt },
      { key: 'price', label: 'Choose a preferred subscription amount — or none', done: !!u.priceChoiceMadeAt,
        detail: u.priceChoiceMadeAt ? (u.priceCents ? `Suggesting $${u.priceCents / 100}/month` : 'No preferred amount — suggest in chat') : '' },
      { key: 'attestation', label: 'Agree to the CAF conduct attestation', done: !!u.conductAttestedAt,
        detail: u.conductAttestedAt ? `Attested ${new Date(u.conductAttestedAt).toISOString().slice(0, 10)}` : '' },
      { key: 'kyc', label: 'Whop identity check (KYC) — coming when payouts open', done: false, placeholder: true,
        detail: 'No action yet. We will invite you when payouts open.' },
    ];
    const actionable = items.filter((i) => !i.placeholder);
    const doneCount = actionable.filter((i) => i.done).length;
    return {
      role: 'CAF', items, doneCount, total: actionable.length,
      percent: Math.round((doneCount / actionable.length) * 100),
      complete: doneCount === actionable.length,
    };
  }
  const items = [
    { key: 'profile', label: 'Complete your profile (name, bio, timezone, language)', done: profileDone },
    { key: 'email', label: 'Verify your email', done: !!u.emailVerifiedAt },
  ];
  const doneCount = items.filter((i) => i.done).length;
  return {
    role: u.role, items, doneCount, total: items.length,
    percent: Math.round((doneCount / items.length) * 100),
    complete: doneCount === items.length,
  };
}

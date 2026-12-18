import { AuthForm } from '@/components/ui';
export const metadata={title:'Sign up',description:'Join Cute Affections as a CAF (Cute Affection Friend) or a CAF (Cute Affection Provider). Platonic diary companionship — connect without cheating.'};
export default function Page(){ return <><h1>Join Cute Affections</h1>
<p className="muted">Choose CAF or CAF. CAFs self-select, receive the ♥ CAF badge; access is free; preferred amount at signup is optional (skip/decide later) — suggest a subscription ($10/$20/$30/$40) in chat; CAFs are not screened or vetted. Admins can read all messages for safety — see Rules.</p>
<AuthForm mode="signup"/></>; }

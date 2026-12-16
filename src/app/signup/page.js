import { AuthForm } from '@/components/ui';
export const metadata={title:'Sign up',description:'Join Cute Affections as a client or a Cute Affection Friend (CAF). Platonic diary companionship — connect without cheating.'};
export default function Page(){ return <><h1>Join Cute Affections</h1>
<p className="muted">Choose Client or CAF. CAFs self-select and receive the ♥ CAF badge; CAFs are not screened or vetted. Admins can read all messages for safety — see Rules.</p>
<AuthForm mode="signup"/></>; }

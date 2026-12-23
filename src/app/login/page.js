import { AuthForm } from '@/components/ui';
export const metadata={title:'Log in',description:'Log in to Cute Affections — spontaneous platonic chats.'};
export default function Page(){ return <><h1>Log in</h1><AuthForm mode="login"/>
<p className="muted">New here? <a href="/signup">Sign up</a></p></>; }

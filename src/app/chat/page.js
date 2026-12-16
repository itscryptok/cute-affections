import { RandomChat } from '@/components/random-ui';
export const metadata={title:'Random chat',description:'Start a platonic random conversation on Cute Affections — providing platonic companionship across the globe. No signup needed.'};
export default function Page(){ return <><h1 style={{fontSize:32}}>A kind conversation, right now</h1>
<p className="muted">Providing platonic companionship across the globe. Connect without cheating.</p><RandomChat/></>; }

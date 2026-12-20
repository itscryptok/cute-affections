import { RandomChat } from '@/components/random-ui';
export const metadata={title:'Random chat',description:'Cuteyea connects you with people around the world for spontaneous chats that are intended to lead to genuine companionship — sharing humor, laughs, thoughtful life events and experiences without the pressure of turning into a romantic date. Enter as a Guest — no signup needed.'};
export default function Page(){ return <><h1 style={{fontSize:32}}>A kind conversation, right now</h1>
<p className="muted">Spontaneous chats. Platonic companionship. Enter as a Guest — connect without cheating.</p><RandomChat/></>; }

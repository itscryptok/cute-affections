import { RandomChat } from '@/components/random-ui';
export const metadata={title:'Random chat',description:'Cuteyea (Cute Affections) connects you with people around the world for spontaneous chats intended to lead to genuine but platonic companionship — free from the pressure of cheating on your partner. Enter as a Guest — no signup needed.'};
export default function Page(){ return <><h1 style={{fontSize:32}}>A kind conversation, right now</h1>
<p className="muted">Spontaneous chats. Platonic companionship. Enter as a Guest — connect without cheating.</p><RandomChat/></>; }

import { RandomChat } from '@/components/random-ui';
export const metadata={title:'Random chat',description:'Cuteyea connects you with people elsewhere around the world for spontaneous chats intended for platonic companionship — sharing humor, laughs, thoughtful life events and everyday experiences, without the expectation of a date or romantic involvement. It is not dating, therapy, or counselling. Enter as a Guest — no signup needed.'};
export default function Page(){ return <><h1 style={{fontSize:32}}>A kind conversation, right now</h1>
<p className="muted">Spontaneous chats. Platonic companions. Enter as a Guest — spontaneous platonic chats.</p><RandomChat/></>; }

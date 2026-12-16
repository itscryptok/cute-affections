import { redirect, notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge, MessageForm } from '@/components/ui';
export const dynamic='force-dynamic';
export default async function Thread({params}){
  const {handle}=await params;
  const me = await currentUser().catch(()=>null); if(!me) redirect('/login');
  const other = await db.user.findUnique({where:{handle:handle.toLowerCase()}}).catch(()=>null);
  if(!other) notFound();
  const sub = await db.subscription.findFirst({where:{OR:[{clientId:me.id,cafId:other.id},{clientId:other.id,cafId:me.id}]}});
  const active = sub?.status==='ACTIVE';
  const msgs = active ? await db.message.findMany({where:{OR:[
    {senderId:me.id,receiverId:other.id},{senderId:other.id,receiverId:me.id}]},
    orderBy:{createdAt:'asc'},take:200}) : [];
  return <><h1>{other.displayName} <Badge role={other.role}/></h1>
    <p className="muted">@{other.handle} · replies {other.replyWindows}. Admins can read this thread for safety. Phone numbers, emails, handles and links are blocked.</p>
    {!active ? <div className="card"><b>🔒 Diary DM locked.</b>
      <p>Private DMs open only with an active subscription{sub?' (yours is cancelled)':''}.</p>
      <a className="button" href={`/u/${other.handle}`}>Go to profile to subscribe</a></div>
    : <>{msgs.map(m=><div key={m.id} className={`msg ${m.senderId===me.id?'mine':''}`}>
        <div>{m.body}</div><div className="muted">{new Date(m.createdAt).toLocaleString()}</div></div>)}
      {msgs.length===0 && <p className="muted">No messages yet — write your first diary entry.</p>}
      <MessageForm handle={other.handle}/></>}
  </>;
}

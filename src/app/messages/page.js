import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge, Avatar } from '@/components/ui';
export const metadata={title:'Messages',description:'Your private diary DM threads on Cute Affections.'};
export const dynamic='force-dynamic';
export default async function Messages(){
  const me = await currentUser().catch(()=>null); if(!me) redirect('/login');
  const subs = await db.subscription.findMany({where:{OR:[{clientId:me.id},{cafId:me.id}]},
    include:{client:true,caf:true},orderBy:{createdAt:'desc'}});
  const seen=new Map();
  for(const s of subs){ const other=s.clientId===me.id?s.caf:s.client; if(!seen.has(other.id)) seen.set(other.id,{other,sub:s}); }
  return <><h1>Messages</h1>
    <p className="muted">Diary DMs unlock with an active subscription. Admins can read messages for safety (see Rules). Contact details are blocked.</p>
    {[...seen.values()].map(({other,sub})=><div className="card row" key={other.id}>
      <Avatar user={other}/><div style={{flex:1}}><a href={`/messages/${other.handle}`}><b>{other.displayName}</b></a> <Badge role={other.role}/>
      <div className="muted">@{other.handle} · subscription {sub.status}</div></div>
      <a className="button" href={`/messages/${other.handle}`}>{sub.status==='ACTIVE'?'Open':'Locked'}</a></div>)}
    {seen.size===0 && <p className="card">No threads yet. <a href="/cafs">Find a CAF</a> and subscribe to unlock a diary DM.</p>}
  </>;
}

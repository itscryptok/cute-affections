import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge } from '@/components/ui';
import { SubscriptionActions } from '@/components/random-ui';
import { money } from '@/lib/format';
export const dynamic='force-dynamic';
export const metadata={title:'My subscriptions',description:'Manage your Cute Affections subscriptions.'};
export default async function Page(){
  const me = await currentUser().catch(()=>null); if(!me) redirect('/login');
  const subs = await db.subscription.findMany({where:{clientId:me.id},include:{caf:true},orderBy:{createdAt:'desc'}});
  const tips = await db.tip.findMany({where:{payerUserId:me.id},orderBy:{createdAt:'desc'},take:20});
  return <><h1>My subscriptions</h1>
  {subs.length===0 && <p className="muted">No subscriptions yet. <a href="/chat">Start a random chat</a> or <a href="/cafs">browse CAFs</a>.</p>}
  {subs.map(s=><div className="card" key={s.id}>
    <div className="row"><b>{s.caf.displayName}</b> <Badge role={s.caf.role}/> <span className="muted">@{s.caf.handle}</span></div>
    <p>{money(s.priceCents)}/month · status {s.status}
    {s.currentPeriodEnd && <> · current period ends {new Date(s.currentPeriodEnd).toLocaleDateString()}</>}
    {s.cancelAtPeriodEnd && <span className="error"> · cancelling at period end — access and priority pairing continue until then</span>}</p>
    <p className="muted">When you come online, you are paired with this Friend first when they are available.</p>
    {s.status==='ACTIVE' && <SubscriptionActions handle={s.caf.handle} cancelAtPeriodEnd={s.cancelAtPeriodEnd}/>}
  </div>)}
  <h2>Tips you sent</h2>
  {tips.length===0 && <p className="muted">No tips yet.</p>}
  {tips.map(t=><div className="card" key={t.id}>{money(t.amountCents)} to @{t.recipientHandle} · their 80% {money(t.netCents)} before WHOP merchant fees · {new Date(t.createdAt).toLocaleString()}</div>)}
  </>;
}

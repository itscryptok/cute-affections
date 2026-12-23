import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge, AdminBan } from '@/components/ui';
import { money } from '@/lib/format';
export const metadata={title:'Admin',description:'Cute Affections admin dashboard.'};
export const dynamic='force-dynamic';
export default async function Admin(){
  const me = await currentUser().catch(()=>null);
  if(!me) redirect('/login'); if(me.role!=='ADMIN') redirect('/');
  const [users,messages,posts,attempts,reports,subs,randomMsgs,tips,anons,randomReports] = await Promise.all([
    db.user.findMany({orderBy:{createdAt:'desc'}}),
    db.message.findMany({orderBy:{createdAt:'desc'},take:100,include:{sender:true,receiver:true}}),
    db.post.findMany({where:{flagged:true},orderBy:{createdAt:'desc'},include:{author:true}}),
    db.filterAttempt.findMany({orderBy:{createdAt:'desc'},take:100,include:{user:true}}),
    db.report.findMany({orderBy:{createdAt:'desc'},include:{reporter:true,reported:true}}),
    db.subscription.findMany({include:{client:true,caf:true},orderBy:{createdAt:'desc'}}),
    db.randomMessage.findMany({orderBy:{createdAt:'desc'},take:100,include:{sender:true}}),
    db.tip.findMany({orderBy:{createdAt:'desc'},take:50}),
    db.anonSession.findMany({orderBy:{createdAt:'desc'},take:50}),
    db.randomReport.findMany({orderBy:{createdAt:'desc'},take:50}),
  ]);
  const active=subs.filter(s=>s.status==='ACTIVE');
  const gross=active.reduce((a,s)=>a+s.priceCents,0), cut=active.reduce((a,s)=>a+s.platformCutCents,0);
  return <><h1>Admin dashboard</h1>
    <div className="grid">
      <div className="card"><b>{users.length}</b><p className="muted">users ({users.filter(u=>u.role==='CAF').length} CAFs)</p></div>
      <div className="card"><b>{active.length}</b><p className="muted">active subscriptions</p></div>
      <div className="card"><b>{money(gross)}/mo</b><p className="muted">gross subscription value</p></div>
      <div className="card"><b>{money(cut)}/mo</b><p className="muted">platform cut</p></div>
    </div>
    <h2>Flagged queue</h2>
    {posts.map(p=><div className="card" key={p.id}>POST @{p.author.handle}: {p.body}<div className="error">{p.flagReason}</div></div>)}
    {messages.filter(m=>m.flagged).map(m=><div className="card" key={m.id}>DM @{m.sender.handle} → @{m.receiver.handle}: {m.body}<div className="error">{m.flagReason}</div></div>)}
    {attempts.map(a=><div className="card" key={a.id}>BLOCKED {a.context} {a.user?`@${a.user.handle}`:'Guest'} — {a.reason}: “{a.excerpt}”
      <div className="muted">{new Date(a.createdAt).toLocaleString()}</div></div>)}
    {reports.map(r=><div className="card" key={r.id}>REPORT @{r.reporter.handle} → @{r.reported.handle}: {r.reason}</div>)}
    <h2>Random-chat messages (all)</h2>
    <table><thead><tr><th>When</th><th>From</th><th>Message</th></tr></thead><tbody>
      {randomMsgs.map(m=><tr key={m.id}><td>{new Date(m.createdAt).toLocaleString()}</td>
        <td>{m.sender.displayName}{m.sender.handle?` @${m.sender.handle}`:' (random)'}</td>
        <td>{m.body}{m.flagged && <div className="error">{m.flagReason}</div>}</td></tr>)}
    </tbody></table>
    {randomReports.map(r=><div className="card" key={r.id}>RANDOM REPORT {r.reason} · chat {r.chatId} · {new Date(r.createdAt).toLocaleString()}</div>)}
    <h2>Tips</h2>
    <table><thead><tr><th>When</th><th>Payer → Recipient</th><th>Amount / cut / 80% before WHOP merchant fees</th><th>Subaccount</th></tr></thead><tbody>
      {tips.map(t=><tr key={t.id}><td>{new Date(t.createdAt).toLocaleString()}</td>
        <td>{t.payerLabel} → @{t.recipientHandle}</td>
        <td>{money(t.amountCents)} / {money(t.platformCutCents)} / {money(t.netCents)}</td>
        <td className="muted">{t.recipientSubaccountId}</td></tr>)}
    </tbody></table>
    <h2>Guest sessions</h2>
    <table><thead><tr><th>Label</th><th>Status</th><th>Last seen</th><th>Action</th></tr></thead><tbody>
      {anons.map(a=><tr key={a.id}><td>{a.label}</td><td>{a.status}</td><td>{new Date(a.lastSeenAt).toLocaleString()}</td>
        <td><AdminBan handle={`anon:${a.id}`} status={a.status}/></td></tr>)}
    </tbody></table>
    <h2>All diary messages</h2>
    <table><thead><tr><th>When</th><th>From → To</th><th>Message</th></tr></thead><tbody>
      {messages.map(m=><tr key={m.id}><td>{new Date(m.createdAt).toLocaleString()}</td>
        <td>@{m.sender.handle} → @{m.receiver.handle}</td><td>{m.body}{m.flagged && <div className="error">{m.flagReason}</div>}</td></tr>)}
    </tbody></table>
    <h2>Users</h2>
    <table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>KYC / subaccount</th><th>Action</th></tr></thead><tbody>
      {users.map(u=><tr key={u.id}><td><a href={`/u/${u.handle}`}>{u.displayName}</a> @{u.handle}<div className="muted">{u.email}</div></td>
        <td><Badge role={u.role}/> {u.role}</td><td>{u.status}</td>
        <td className="muted">{u.kycStatus}{u.whopSubaccountId?` · ${u.whopSubaccountId}`:''}</td>
        <td>{u.role!=='ADMIN' && <AdminBan handle={u.handle} status={u.status}/>}</td></tr>)}
    </tbody></table>
    <h2>Subscriptions</h2>
    <table><thead><tr><th>CAF → CAF</th><th>Status</th><th>Price</th><th>Platform cut</th><th>Whop ID</th></tr></thead><tbody>
      {subs.map(s=><tr key={s.id}><td>@{s.client.handle} → @{s.caf.handle}</td><td>{s.status}</td>
        <td>{money(s.priceCents)}</td><td>{money(s.platformCutCents)}</td><td className="muted">{s.whopSubscriptionId}</td></tr>)}
    </tbody></table>
  </>;
}

import { db } from '@/lib/db';
import { Badge, Avatar } from '@/components/ui';
import { StartChat } from '@/components/random-ui';
import { money } from '@/lib/format';
export const dynamic='force-dynamic';
export const metadata={title:'Cute Affections — Providing platonic companionship across the globe',
 description:'Cuteyea (Cute Affections) connects you with random friends for genuine companionship — free from the pressure to cheat on your partner, and free from the stress and consequences that follow.'};
export default async function Home(){
  const cafs = await db.user.findMany({where:{role:'CAF',status:'ACTIVE'},take:6,orderBy:{createdAt:'asc'}}).catch(()=>[]);
  return <>
    <section className="hero"><div>
      <p className="muted">Connect without cheating · for married &amp; committed people who intend to stay faithful</p>
      <h1>Providing platonic companionship across the globe</h1>
      <p>Start with a conversation, not a signup. We pair you with a random person for kind, platonic companionship — affectionate words that soothe and comfort, surprise check-ins and jokes, and someone who asks how you are, really.</p>
      <StartChat/>
      <p className="muted">Prefer a known Friend? <a href="/cafs">Browse CAFs</a> · <a href="/feed">See public posts</a> · <a href="/signup">Create an account</a> to get a username, profile and subscribers of your own.</p>
    </div><img src="/cover.jpg" alt="A quiet morning diary and coffee moment"/></section>
    <h2>How pairing works</h2>
    <div className="grid">
      <div className="card"><b>Subscribers first</b><p>If you subscribe to a Friend, coming online pairs you with them first when they are available.</p></div>
      <div className="card"><b>Random meets a username</b><p>Visitors are paired with an available logged-in friend first — registered Cute Affection Friends (♥ CAF) ahead of others.</p></div>
      <div className="card"><b>Everyone busy?</b><p>Two random visitors may be paired, or you wait briefly while we find a new friend for you. Tap <b>Next person</b> anytime.</p></div>
    </div>
    <h2>Meet some registered Cute Affection Friends</h2>
    <div className="grid">{cafs.map(c=><div className="card" key={c.id}>
      <div className="row"><Avatar user={c}/><div><a href={`/u/${c.handle}`}><b>{c.displayName}</b></a> <Badge role={c.role}/>
      <div className="muted">@{c.handle} · {c.timezone}</div></div></div>
      <p>{c.bio}</p><p className="muted">{c.styleTags} · {c.languages}</p>
      <p><b>{money(c.priceCents)}/month</b> · replies {c.replyWindows}</p></div>)}</div>
    <p className="muted">Platonic friendship only. No romance, flirting, dating, sexual content, meetings, or therapy. Admins can read messages for safety; contact details are blocked. CAFs are self-registered, not screened or vetted.</p>
  </>;
}

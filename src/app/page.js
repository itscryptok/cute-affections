import { db } from '@/lib/db';
import { Badge, Avatar } from '@/components/ui';
import { StartChat } from '@/components/random-ui';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
export const dynamic='force-dynamic';
export const metadata={title:'cuteyea — Spontaneous chats — Platonic companions',
 description:'Cuteyea connects you with people elsewhere around the world for spontaneous chats intended for platonic companionship — sharing humor, laughs, thoughtful life events and everyday experiences, without the expectation of a date or romantic involvement. It is not dating, therapy, or counselling.'};
export default async function Home(){
  const phState = await placeholderState(db).catch(()=>null);
  const allCafs = await db.user.findMany({where:{role:'CAF',status:'ACTIVE'},orderBy:{createdAt:'asc'}}).catch(()=>[]);
  const cafs = allCafs.filter(c=>visibleInDirectory(c, phState)).slice(0,6);
  return <>
    <section className="hero"><div>
      <p className="muted">Connect without cheating · for married &amp; committed people who intend to stay faithful</p>
      <h1 class="home-headline"><span class="headline-line headline-line--one">Chat with someone.</span><span class="headline-line headline-line--two">Chat with anyone.</span></h1>
      <p className="home-free-note">Free to use. Registration is optional.</p>
      <p>Start as a Guest, not with a signup. We pair you for a spontaneous chat for kind, platonic companionship — affectionate words that soothe and comfort, surprise check-ins and jokes, and someone who asks how you are, really.</p>
      <StartChat/>
      <p className="muted">Prefer a known Friend? <a href="/cafs">Browse CAFs</a> · <a href="/feed">See public posts</a> · <a href="/signup">Create an account</a> to get a username, profile and subscribers of your own.</p>
    </div><img src="/cover.jpg" alt="A quiet morning diary and coffee moment"/></section>
    <h2>How pairing works</h2>
    <div className="grid">
      <div className="card"><b>Priority first</b><p>An active subscription pairs you with that CAF first next login; a registered user’s tip earns priority credit for that CAF.</p></div>
      <div className="card"><b>Guest meets a username</b><p>Guests are paired with an available CAF first, then a logged-in Friend.</p></div>
      <div className="card"><b>Everyone busy?</b><p>Two Guests may be paired, or you wait in the queue. Tap <b>New chat</b> anytime.</p></div>
    </div>
    <h2>Meet some registered Cute Affection Friends</h2>
    <div className="grid">{cafs.map(c=><div className="card" key={c.id}>
      <div className="row"><Avatar user={c}/><div><a href={`/u/${c.handle}`}><b>{c.displayName}</b></a> <Badge role={c.role} placeholder={c.placeholder}/>
      <div className="muted">@{c.handle} · {c.timezone}</div></div></div>
      <p>{c.bio}</p><p className="muted">{c.styleTags} · {c.languages}</p>
      {c.placeholder ? <p className="muted">Sample profile — real CAFs are joining soon.</p> : <p><b>Free to chat</b> · replies {c.replyWindows}</p>}</div>)}</div>
    <p className="muted">Platonic friendship only. No romance, flirting, dating, sexual content, meetings, or therapy. Admins can read messages for safety; contact details are blocked. CAFs are self-registered, not screened or vetted.</p>
  </>;
}

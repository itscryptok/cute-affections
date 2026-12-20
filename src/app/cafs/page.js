import { db } from '@/lib/db';
import { Badge, Avatar } from '@/components/ui';
import { isOnlineNow } from '@/lib/presence-online';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
import { sortOnlineFirst } from '@/lib/presence-counts';
export const metadata={title:'CAF — registered Cute Affection Friends',description:'Browse and filter registered Cute Affection Friends (CAFs) by timezone, language and who is online now. Platonic diary companionship — connect without cheating.'};
export const dynamic='force-dynamic';
export default async function Cafs({searchParams}){
  const sp = await searchParams;
  const q=(sp.q||'').toLowerCase(), tz=sp.tz||'', lang=(sp.lang||'').toLowerCase(),
        onlineOnly=['1','true','yes'].includes(String(sp.online||'').toLowerCase());
  const phState = await placeholderState(db).catch(()=>null);
  let cafs = await db.user.findMany({where:{role:'CAF',status:'ACTIVE'},
    include:{subsAsCaf:{where:{status:'ACTIVE'}}},orderBy:{createdAt:'asc'}}).catch(()=>[]);
  const participants = cafs.length ? await db.participant.findMany({
    where:{userId:{in:cafs.map(c=>c.id)}}, select:{userId:true,lastSeenAt:true}}).catch(()=>[]) : [];
  const seenByUser = new Map(participants.map(p=>[p.userId,p.lastSeenAt]));
  const now = Date.now();
  for (const c of cafs) c.online = !c.placeholder && isOnlineNow([seenByUser.get(c.id), c.lastSeenAt], now);
  cafs = cafs.filter(c=>visibleInDirectory(c, phState));
  cafs = cafs.filter(c=>
    (!q || `${c.displayName} ${c.handle} ${c.bio} ${c.styleTags}`.toLowerCase().includes(q)) &&
    (!tz || c.timezone===tz) && (!lang || c.languages.toLowerCase().includes(lang)) &&
    (!onlineOnly || c.online));
  cafs = sortOnlineFirst(cafs); // online CAFs always on top by default
  const zones=[...new Set(cafs.map(c=>c.timezone))];
  return <><h1>CAF — registered Cute Affection Friends</h1>
    <p className="muted">CAFs are self-registered community members with the ♥ CAF badge. Chat is free; they are not screened or vetted by Cute Affections. Admins monitor messages and enforce the platonic rules.</p>
    <form className="filters card" method="get">
      <input name="q" placeholder="Search name, bio, style…" defaultValue={sp.q||''}/>
      <select name="tz" defaultValue={tz}><option value="">Any timezone</option>{zones.map(z=><option key={z}>{z}</option>)}</select>
      <input name="lang" placeholder="Language" defaultValue={sp.lang||''}/>
      <label className="online-toggle"><input type="checkbox" name="online" value="1" defaultChecked={onlineOnly}/>Online only</label>
      <button>Filter</button>
    </form>
    <p className="muted">{cafs.length} CAF(s) found</p>
    <div className="grid">{cafs.map(c=><div className="card" key={c.id}>
      <div className="row"><Avatar user={c}/><div><a href={`/u/${c.handle}`}><b>{c.displayName}</b></a> <Badge role={c.role} placeholder={c.placeholder}/>
      <div className="muted">@{c.handle}{c.online ? <> · <span className="online-now"><span className="online-dot" aria-hidden="true"></span>Online</span></> : null}</div></div></div>
      <p>{c.bio}</p>
      <p className="muted">{c.timezone} · {c.languages}<br/>{c.styleTags}<br/>Replies: {c.replyWindows}<br/>
      {c.availability}</p>
      {c.placeholder ? <p className="muted">Sample profile — shows what a CAF looks like. Real CAFs are joining soon.</p> : <p><b>Free to chat</b></p>}
      <a className="button" href={`/u/${c.handle}`}>View profile</a></div>)}</div>
  </>;
}

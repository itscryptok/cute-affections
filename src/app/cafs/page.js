import { db } from '@/lib/db';
import { Badge, Avatar } from '@/components/ui';
import { money } from '@/lib/format';
export const metadata={title:'CAF — registered Cute Affection Friends',description:'Browse and filter registered Cute Affection Friends (CAFs) by price, timezone, language and style. Platonic diary companionship — connect without cheating.'};
export const dynamic='force-dynamic';
export default async function Cafs({searchParams}){
  const sp = await searchParams;
  const q=(sp.q||'').toLowerCase(), tz=sp.tz||'', lang=(sp.lang||'').toLowerCase(),
        style=(sp.style||'').toLowerCase(), max=Number(sp.max||0), avail=sp.avail||'';
  let cafs = await db.user.findMany({where:{role:'CAF',status:'ACTIVE'},
    include:{subsAsCaf:{where:{status:'ACTIVE'}}},orderBy:{createdAt:'asc'}}).catch(()=>[]);
  cafs = cafs.filter(c=>
    (!q || `${c.displayName} ${c.handle} ${c.bio} ${c.styleTags}`.toLowerCase().includes(q)) &&
    (!tz || c.timezone===tz) && (!lang || c.languages.toLowerCase().includes(lang)) &&
    (!style || c.styleTags.toLowerCase().includes(style)) &&
    (!max || c.priceCents<=max*100) && (!avail || c.availability===avail));
  const zones=[...new Set(cafs.map(c=>c.timezone))];
  return <><h1>CAF — registered Cute Affection Friends</h1>
    <p className="muted">CAFs are self-registered community members with the ♥ CAF badge. Chat is free; a CAF may suggest a subscription ($10/$20/$30/$40) in chat; they are not screened or vetted by Cute Affections. Admins monitor messages and enforce the platonic rules.</p>
    <form className="filters card" method="get">
      <input name="q" placeholder="Search name, bio, style…" defaultValue={sp.q||''}/>
      <select name="tz" defaultValue={tz}><option value="">Any timezone</option>{zones.map(z=><option key={z}>{z}</option>)}</select>
      <input name="lang" placeholder="Language" defaultValue={sp.lang||''}/>
      <input name="style" placeholder="Style (warm, funny…)" defaultValue={sp.style||''}/>
      <input name="max" type="number" min="0" placeholder="Max $/month" defaultValue={sp.max||''}/>
      <select name="avail" defaultValue={avail}><option value="">Any availability</option><option>Open</option><option>Limited</option><option>Waitlist</option></select>
      <button>Filter</button>
    </form>
    <p className="muted">{cafs.length} CAF(s) found</p>
    <div className="grid">{cafs.map(c=><div className="card" key={c.id}>
      <div className="row"><Avatar user={c}/><div><a href={`/u/${c.handle}`}><b>{c.displayName}</b></a> <Badge role={c.role}/>
      <div className="muted">@{c.handle}</div></div></div>
      <p>{c.bio}</p>
      <p className="muted">{c.timezone} · {c.languages}<br/>{c.styleTags}<br/>Replies: {c.replyWindows}<br/>
      {c.availability} · {c.subsAsCaf.length}/{c.capacity} subscribers</p>
      <p><b>{money(c.priceCents)}/month</b></p>
      <a className="button" href={`/u/${c.handle}`}>View profile</a></div>)}</div>
  </>;
}

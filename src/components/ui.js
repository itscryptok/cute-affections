'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
export const Badge = ({role, placeholder}) => placeholder ? <span className="badge sample" title="Sample profile — not a real person yet">Sample CAF</span> : role==='CAF' ? <span className="badge" title="registered Cute Affection Friend">♥ CAF</span> : role==='ADMIN' ? <span className="badge admin">ADMIN</span> : null;
import { money } from '@/lib/format';
export function Avatar({user,size=44}){ const initials=(user.displayName||user.handle).slice(0,2).toUpperCase();
  if(typeof user.avatarData==='string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(user.avatarData))
    return <img className="avatar" src={user.avatarData} alt="" width={size} height={size} style={{width:size,height:size,objectFit:'cover',borderRadius:'50%'}}/>;
  return <span className="avatar" style={{width:size,height:size,fontSize:size*0.36}}>{initials}</span>; }
async function post(url,body){ const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const d=await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||'Something went wrong'); return d; }
export function AuthForm({mode}){
  const router=useRouter(); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false); const [confirming,setConfirming]=useState(false);
  async function submit(e){ e.preventDefault(); setBusy(true); setErr('');
    const f=new FormData(e.target); const body=Object.fromEntries(f.entries());
    body.adult=f.get('adult')==='on'; body.consent=f.get('consent')==='on';
    try{ await post(`/api/auth/${mode}`,body); router.push('/feed'); router.refresh(); }
    catch(x){ setErr(x.message); setBusy(false);} }
  return <form onSubmit={submit} className="card form">
    {mode==='signup' && <><label>Display name<input name="displayName" required placeholder="Your name or nickname"/></label>
    <label>Handle<input name="handle" required placeholder="nickname123"/></label>
    <fieldset><legend>I am joining as</legend>
      <label className="radio"><input type="radio" name="role" value="CLIENT" defaultChecked/> Friend — I want to subscribe to a CAF</label>
      <label className="radio"><input type="radio" name="role" value="CAF"/><span>CAF — registered Cute Affection Friend ♥. I'll be supporting guests with companionship time <a href="/#/about?section=caf">See how it works</a></span></label>
    </fieldset></>}
    <label>Email<input name="email" type="email" required/></label>
    <label>Password<input name="password" type="password" required minLength={8}/></label>
    {mode==='signup' && <><label className="radio"><input type="checkbox" name="adult"/> I attest I am 18 or older.</label>
    <label className="radio"><input type="checkbox" name="consent"/><span>I accept the <a href="/rules">Rules</a> and <a href="/terms">Terms</a>: platonic friendship only, no romance/therapy, and I understand admins can read all messages for safety.</span></label></>}
    {err && <p className="error">{err}</p>}
    <button disabled={busy}>{busy?'Working…':mode==='signup'?'Create account':'Log in'}</button>
  </form>;
}
export function Composer(){
  const router=useRouter(); const [err,setErr]=useState(''); const [body,setBody]=useState('');
  async function submit(e){ e.preventDefault(); setErr('');
    try{ await post('/api/posts',{body}); setBody(''); router.refresh(); }catch(x){ setErr(x.message);} }
  return <form onSubmit={submit} className="card form">
    <textarea value={body} onChange={e=>setBody(e.target.value)} maxLength={500} placeholder="Share encouragement, a small win, a kind word… (no contact details)"/>
    {err && <p className="error">{err}</p>}<button>Post</button></form>;
}
export function LikeButton({postId,count,liked}){
  const [state,setState]=useState({count,liked});
  return <button className="ghost" onClick={async()=>{ try{ const d=await post('/api/posts/like',{postId});
    setState(s=>({liked:d.liked,count:s.count+(d.liked?1:-1)})); }catch(e){ location.href='/login'; } }}>
    {state.liked?'♥':'♡'} {state.count}</button>;
}
export function FollowButton({handle,following}){
  const [f,setF]=useState(following);
  return <button className="ghost" onClick={async()=>{ try{ const d=await post('/api/follow',{handle}); setF(d.following);}catch(e){location.href='/login';} }}>
    {f?'Following':'Follow'}</button>;
}
export function SubscribeBox({handle,active,loggedIn}){
  const router=useRouter(); const [err,setErr]=useState(''); const [busy,setBusy]=useState(false);
  const [confirming,setConfirming]=useState(false); const [priceCents,setPriceCents]=useState(null);
  async function act(action){ setBusy(true); setErr('');
    try{ const d=await post('/api/subscribe',{handle,action}); if(d.checkoutUrl){window.location.href=d.checkoutUrl;return;} router.refresh(); }
    catch(x){ setErr(x.message);} setBusy(false); }
  // P0: amount is revealed only here, after the Subscribe tap, via the
  // authenticated payment-sheet quote — never in the profile page shape.
  async function openSheet(){ setBusy(true); setErr('');
    try{ const r=await fetch(`/api/subscribe?handle=${encodeURIComponent(handle)}`);
      const d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d.error||'Something went wrong');
      setPriceCents(d.priceCents ?? null); setConfirming(true);
    } catch(x){ setErr(x.message);} setBusy(false); }
  if(!loggedIn) return <a className="button" href="/login">Subscribe</a>;
  return <div>{err && <p className="error">{err}</p>}
    {active ? <><p className="ok">Subscription active — private diary DM unlocked.</p>
      <a className="button" href={`/messages/${handle}`}>Open diary DM</a>{' '}
      <button className="ghost" disabled={busy} onClick={()=>act('cancel')}>Cancel at period end</button>
      <span className="muted"> Access continues to period end; undo in <a href="/subscriptions">Subscriptions</a>.</span></>
    : confirming ? (priceCents ? <><p><b>{money(priceCents)}/month</b> — unlock private diary DM once Whop checkout confirms payment (if Whop checkout is unavailable, no charge is made). Cancel anytime.</p>
      <button disabled={busy} onClick={()=>act('subscribe')}>Confirm — subscribe {money(priceCents)}/month</button>{' '}
      <button className="ghost" disabled={busy} onClick={()=>setConfirming(false)}>Not now</button></>
      : <><p className="muted">This CAF has not suggested a subscription amount yet. Ask them to suggest one in chat.</p>
      <button className="ghost" disabled={busy} onClick={()=>setConfirming(false)}>Close</button></>)
    : <button disabled={busy} onClick={openSheet}>Subscribe</button>}
  </div>;
}
export function MessageForm({handle}){
  const router=useRouter(); const [err,setErr]=useState(''); const [body,setBody]=useState('');
  async function submit(e){ e.preventDefault(); setErr('');
    try{ await post('/api/messages',{handle,body}); setBody(''); router.refresh(); }catch(x){ setErr(x.message);} }
  return <form onSubmit={submit} className="card form">
    <textarea value={body} onChange={e=>setBody(e.target.value)} placeholder="Write your diary entry… contact details are blocked."/>
    {err && <p className="error">{err}</p>}<button>Send</button></form>;
}
export function ReportBlock({handle}){
  const [done,setDone]=useState('');
  return <span><button className="ghost" onClick={async()=>{ await post('/api/report',{handle,reason:'Reported from profile'}); setDone('Reported.'); }}>Report</button>{' '}
  <button className="ghost" onClick={async()=>{ await post('/api/report',{handle,reason:'Blocked from profile',block:true}); setDone('Blocked.'); }}>Block</button> {done}</span>;
}
export function AdminBan({handle,status}){
  const router=useRouter();
  async function set(s){ await post('/api/admin/ban',{handle,status:s}); router.refresh(); }
  return <span className="row">
    {status!=='ACTIVE' && <button className="ghost" onClick={()=>set('ACTIVE')}>Reinstate</button>}
    {status==='ACTIVE' && <button className="ghost" onClick={()=>set('SUSPENDED')}>Suspend</button>}
    {status!=='BANNED' && <button className="ghost danger" onClick={()=>set('BANNED')}>Ban</button>}
  </span>;
}
export function Logout(){ const router=useRouter();
  return <button className="ghost" onClick={async()=>{ await post('/api/auth/logout',{}); router.push('/'); router.refresh(); }}>Log out</button>; }

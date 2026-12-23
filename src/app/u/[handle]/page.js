import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge, Avatar, LikeButton, FollowButton, SubscribeBox, ReportBlock } from '@/components/ui';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
export const dynamic='force-dynamic';
export async function generateMetadata({params}){
  const {handle}=await params;
  return {title:`@${handle}`,description:`Profile of @${handle} on Cute Affections — spontaneous platonic chats. Spontaneous chats intended for platonic companionship.`};
}
export default async function Profile({params}){
  const {handle}=await params;
  const me = await currentUser().catch(()=>null);
  const u = await db.user.findUnique({where:{handle:handle.toLowerCase()},
    include:{posts:{orderBy:{createdAt:'desc'},include:{likes:true}},followers:true,following:true,
      subsAsCaf:{where:{status:'ACTIVE'}}}}).catch(()=>null);
  if(!u) notFound();
  if(u.placeholder && !visibleInDirectory(u, await placeholderState(db).catch(()=>null))) notFound();
  const following = me ? !!(await db.follow.findUnique({where:{followerId_followingId:{followerId:me.id,followingId:u.id}}})) : false;
  const sub = me ? await db.subscription.findUnique({where:{clientId_cafId:{clientId:me.id,cafId:u.id}}}) : null;
  return <>
    <div className="card"><div className="row"><Avatar user={u} size={72}/><div>
      <h1 style={{fontSize:30,margin:0}}>{u.displayName} <Badge role={u.role} placeholder={u.placeholder}/></h1>
      <div className="muted">@{u.handle} · {u.followers.length} followers · {u.following.length} following</div></div></div>
      <p>{u.bio}</p>
      {u.role==='CAF' && <p className="muted">{u.timezone} · {u.languages} · {u.styleTags}<br/>
        Reply windows: {u.replyWindows} · {u.availability}</p>}
      <div className="row">{me && me.id!==u.id && <FollowButton handle={u.handle} following={following}/>}
      {me && me.id!==u.id && <ReportBlock handle={u.handle}/>}</div>
      {u.placeholder
        ? <p className="muted"><b>Sample CAF profile.</b> This is an example of what a CAF profile looks like — not a real person, so chat, tips and subscriptions are not available here. Real CAFs are joining soon.</p>
        : u.role==='CAF' && (!me || me.id!==u.id) &&
        <div style={{marginTop:14}}><SubscribeBox handle={u.handle}
          active={sub?.status==='ACTIVE'} loggedIn={!!me}/></div>}
    </div>
    <h2>Posts</h2>
    {u.posts.length===0 && <p className="muted">No posts yet.</p>}
    {u.posts.map(p=><article className="card" key={p.id}><p>{p.body}</p>
      <div className="muted">{new Date(p.createdAt).toLocaleString()}</div>
      <LikeButton postId={p.id} count={p.likes.length} liked={!!me && p.likes.some(l=>l.userId===me.id)}/></article>)}
  </>;
}

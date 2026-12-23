import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { Badge, Avatar, Composer, LikeButton } from '@/components/ui';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
export const metadata={title:'Feed',description:'Public posts from CAFs and friends — encouragement, small wins and kind words. Spontaneous chats. Platonic companions.'};
export const dynamic='force-dynamic';
export default async function Feed(){
  const u = await currentUser().catch(()=>null);
  const phState = await placeholderState(db).catch(()=>null);
  const allPosts = await db.post.findMany({where:{moderationStatus:'VISIBLE'},orderBy:{createdAt:'desc'},take:50,
    include:{author:true,likes:true}}).catch(()=>[]);
  const posts = allPosts.filter(p=>visibleInDirectory(p.author, phState));
  return <><h1>Feed</h1>
    {u ? <Composer/> : <p className="card"><a href="/signup">Sign up</a> to post and follow CAFs.</p>}
    {posts.map(p=><article className="card" key={p.id}>
      <div className="row"><Avatar user={p.author}/><div>
        <a href={`/u/${p.author.handle}`}><b>{p.author.displayName}</b></a> <Badge role={p.author.role} placeholder={p.author.placeholder}/>
        <div className="muted">@{p.author.handle} · {new Date(p.createdAt).toLocaleString()}</div></div></div>
      <p>{p.body}</p>
      <LikeButton postId={p.id} count={p.likes.length} liked={!!u && p.likes.some(l=>l.userId===u.id)}/>
    </article>)}
  </>;
}

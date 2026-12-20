import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
import { placeholderState, visibleInDirectory } from '@/lib/placeholder';
export const dynamic = 'force-dynamic';
// Mirrors src/app/feed/page.js: latest 50 posts with author + like state.
export async function GET() {
  const u = await currentUser().catch(() => null);
  // Moderation (Batch 5): hidden/removed posts never reach the feed.
  const phState = await placeholderState(db).catch(() => null);
  const allPosts = await db.post.findMany({ where: { moderationStatus: 'VISIBLE' }, orderBy: { createdAt: 'desc' }, take: 50,
    include: { author: true, likes: true } }).catch(() => []);
  const posts = allPosts.filter(p => visibleInDirectory(p.author, phState));
  return NextResponse.json({
    posts: posts.map(p => ({
      id: p.id, body: p.body, createdAt: p.createdAt,
      author: publicUser(p.author),
      likeCount: p.likes.length,
      likedByMe: !!u && p.likes.some(l => l.userId === u.id),
    })),
    me: publicUser(u),
  });
}

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser, publicUser } from '@/lib/auth';
export const dynamic = 'force-dynamic';
// Mirrors src/app/feed/page.js: latest 50 posts with author + like state.
export async function GET() {
  const u = await currentUser().catch(() => null);
  const posts = await db.post.findMany({ orderBy: { createdAt: 'desc' }, take: 50,
    include: { author: true, likes: true } }).catch(() => []);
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

import { NextResponse } from 'next/server';
import { addySession, ADDY_ADMIN } from '@/lib/addy';
import { audit } from '@/lib/audit';
import {
  listAdminChatThreads, getAdminChatThread, sendAdminMessage,
} from '@/lib/admin-chat';

export const dynamic = 'force-dynamic';

// /addy admin <-> CAF one-on-one chat (Dec 23 2026). Admin session
// required for every method. GET (no handle) = CAF thread list with
// unread reply counts. GET ?handle=@caf = that thread (marks replies
// read). POST { handle, body } = send an admin message; the CAF gets
// an in-app notification and can reply in their Messages thread with
// the admin account. Sample placeholders / non-CAFs are rejected.
export async function GET(req) {
  const session = await addySession(req).catch(() => null);
  if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const handle = (new URL(req.url).searchParams.get('handle') || '').replace(/^@/, '');
  if (handle) {
    const thread = await getAdminChatThread(handle);
    if (!thread.ok) return NextResponse.json({ error: thread.error }, { status: thread.status || 400 });
    return NextResponse.json(thread);
  }
  const list = await listAdminChatThreads();
  return NextResponse.json(list);
}

export async function POST(req) {
  const session = await addySession(req).catch(() => null);
  if (!session) return NextResponse.json({ error: 'Log in first.' }, { status: 401 });
  const { handle, body } = await req.json().catch(() => ({}));
  const r = await sendAdminMessage({
    cafHandle: String(handle || '').replace(/^@/, ''),
    body,
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status || 400 });
  await audit(ADDY_ADMIN, 'ADMIN_MESSAGE', 'USER', r.caf.id, {
    targetHandle: r.caf.handle,
    detail: `Admin message sent to CAF @${r.caf.handle} (${String(body || '').trim().length} chars)`,
  });
  return NextResponse.json({
    ok: true,
    message: {
      id: r.message.id, body: r.message.body, kind: r.message.kind,
      createdAt: r.message.createdAt, mine: true, senderHandle: r.admin.handle,
    },
    caf: { handle: r.caf.handle, displayName: r.caf.displayName },
  });
}

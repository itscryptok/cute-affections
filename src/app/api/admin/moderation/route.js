import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { audit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

// Moderation queue actions (Batch 5). Admin only; every action is written
// to the audit log with the admin's optional note.
//   { action:'report-resolve'|'report-dismiss'|'report-reopen'|'report-note',
//     kind:'report'|'randomReport', id, note? }
//   { action:'post-hide'|'post-remove'|'post-restore', id, note? }
//   { action:'flag-clear', kind:'post'|'dm'|'random', id, note? }
// Post hide/remove are soft: the row stays for admin review and restore;
// the feed serves VISIBLE posts only.
const REPORT_STATUS = {
  'report-resolve': 'RESOLVED',
  'report-dismiss': 'DISMISSED',
  'report-reopen': 'OPEN',
};
const REPORT_AUDIT = {
  'report-resolve': 'REPORT_RESOLVE',
  'report-dismiss': 'REPORT_DISMISS',
  'report-reopen': 'REPORT_REOPEN',
  'report-note': 'REPORT_NOTE',
};
const POST_STATUS = {
  'post-hide': 'HIDDEN',
  'post-remove': 'REMOVED',
  'post-restore': 'VISIBLE',
};
const POST_AUDIT = {
  'post-hide': 'POST_HIDE',
  'post-remove': 'POST_REMOVE',
  'post-restore': 'POST_RESTORE',
};

export async function POST(req) {
  const me = await currentUser().catch(() => null);
  if (!me || me.role !== 'ADMIN') return NextResponse.json({ error: 'Admin only.' }, { status: 403 });
  const { action, kind, id, note } = await req.json().catch(() => ({}));
  if (!action || !id) return NextResponse.json({ error: 'action and id required.' }, { status: 400 });
  const cleanNote = note ? String(note).slice(0, 1000) : null;

  if (REPORT_STATUS[action] || action === 'report-note') {
    const isRandom = kind === 'randomReport';
    const model = isRandom ? db.randomReport : db.report;
    const row = await model.findUnique({
      where: { id: String(id) },
      ...(isRandom ? {} : { include: { reported: true } }),
    }).catch(() => null);
    if (!row) return NextResponse.json({ error: 'Report not found.' }, { status: 404 });
    const data = {};
    if (REPORT_STATUS[action]) {
      data.status = REPORT_STATUS[action];
      data.resolvedBy = action === 'report-reopen' ? null : me.handle;
      data.resolvedAt = action === 'report-reopen' ? null : new Date();
    }
    if (cleanNote !== null) data.adminNote = cleanNote;
    if (!Object.keys(data).length) return NextResponse.json({ error: 'Nothing to update — add a note.' }, { status: 400 });
    const updated = await model.update({ where: { id: row.id }, data });
    await audit(me, REPORT_AUDIT[action], isRandom ? 'RANDOM_REPORT' : 'REPORT', row.id, {
      targetHandle: isRandom ? null : row.reported?.handle || null,
      detail: `Report ${row.status || 'OPEN'} -> ${updated.status}: ${String(row.reason || '').slice(0, 200)}`,
      note: cleanNote,
    });
    return NextResponse.json({ ok: true, id: updated.id, status: updated.status, adminNote: updated.adminNote });
  }

  if (POST_STATUS[action]) {
    const post = await db.post.findUnique({ where: { id: String(id) }, include: { author: true } }).catch(() => null);
    if (!post) return NextResponse.json({ error: 'Post not found.' }, { status: 404 });
    const updated = await db.post.update({
      where: { id: post.id },
      data: {
        moderationStatus: POST_STATUS[action],
        moderatedAt: new Date(),
        moderatedBy: me.handle,
        // Restoring also clears the flag so it leaves the queue clean;
        // hide/remove keep the flag for the record.
        ...(action === 'post-restore' ? { flagged: false, flagReason: null } : {}),
      },
    });
    await audit(me, POST_AUDIT[action], 'POST', post.id, {
      targetHandle: post.author.handle,
      detail: `Post ${post.moderationStatus || 'VISIBLE'} -> ${updated.moderationStatus}: ${post.body.slice(0, 200)}`,
      note: cleanNote,
    });
    return NextResponse.json({ ok: true, id: updated.id, moderationStatus: updated.moderationStatus });
  }

  if (action === 'flag-clear') {
    const models = { post: db.post, dm: db.message, random: db.randomMessage };
    const model = models[kind];
    if (!model) return NextResponse.json({ error: 'kind must be post, dm or random.' }, { status: 400 });
    const row = await model.findUnique({ where: { id: String(id) } }).catch(() => null);
    if (!row) return NextResponse.json({ error: 'Flagged item not found.' }, { status: 404 });
    await model.update({ where: { id: row.id }, data: { flagged: false, flagReason: null } });
    await audit(me, 'FLAG_CLEAR', kind === 'post' ? 'POST' : kind === 'dm' ? 'MESSAGE' : 'RANDOM_MESSAGE', row.id, {
      detail: `Cleared flag (${row.flagReason || 'flagged'}): ${String(row.body || '').slice(0, 200)}`,
      note: cleanNote,
    });
    return NextResponse.json({ ok: true, id: row.id, flagged: false });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

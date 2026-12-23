// Admin <-> CAF one-on-one chat (Dec 23 2026).
//
// The owner asked for a way, inside the /addy admin panel, to reach any
// CAF directly — above all so a CAF is told when a refund is requested/
// processed and is not confused by a changed balance.
//
// Design: reuse the diary-DM Message table. Admin messages are sent from
// the seeded system admin account (role ADMIN, handle 'admin') with
// kind 'ADMIN', so they land in the CAF's existing Conversations/Messages
// thread with that account and the CAF can reply there. No subscription
// is required for the admin thread (enforced in /api/messages), and the
// CAF gets an in-app notification (ADMIN_MESSAGE / REFUND_NOTICE) plus
// the normal unread-message badge.
//
// Refund awareness: when a refund is processed (in /addy, or reconciled
// from a Whop-dashboard refund via webhook), notifyCafOfRefund() sends
// the CAF an admin message explaining the amount returned to the payer
// and that their 80% share was reversed. It never names the payer
// (tipper privacy, Dec 22). Deduped by refund reference so the /addy
// path + webhook path cannot double-message.
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { db } from './db.js';
import { notify, markThreadRead } from './notify.js';
import { logError } from './monitoring.js';

export const ADMIN_MESSAGE_KIND = 'ADMIN';
export const ADMIN_HANDLE = 'admin';
export const ADMIN_DISPLAY_NAME = 'Cute Affections Admin';
export const MAX_ADMIN_MESSAGE_CHARS = 2000;

export const isAdminUser = (u) => !!u && u.role === 'ADMIN';

// A CAF the admin may message: a real registered CAF (Host included).
// Sample placeholders are not people and deleted accounts are gone.
export function adminChatTargetProblem(u) {
  if (!u) return 'CAF not found.';
  if (u.placeholder) return 'Sample CAF placeholders are not real people — they cannot receive messages.';
  if (u.status === 'DELETED') return 'This account has been deleted.';
  if (u.role !== 'CAF') return 'Admin chat is for CAFs — this account is not a CAF.';
  return null;
}

export function adminMessageProblem(body) {
  const text = String(body || '').trim();
  if (!text) return 'Write a message first.';
  if (text.length > MAX_ADMIN_MESSAGE_CHARS) {
    return `Keep it under ${MAX_ADMIN_MESSAGE_CHARS} characters.`;
  }
  return null;
}

const money = (cents) => `$${((Number(cents) || 0) / 100).toFixed(2)}`;

// Short support reference shown to the CAF; also the dedupe marker.
export const refundReference = (ledgerId) =>
  `RF-${String(ledgerId || '').slice(-8).toUpperCase()}`;

// Pure wording (unit-tested). No payer identity, ever.
export function refundNoticeBody({ amountCents, netCents, type, ledgerId } = {}) {
  const what = type === 'SUBSCRIPTION' ? 'subscription payment' : 'tip';
  return [
    `Hello, this is the Cuteyea admin team with a refund update so you are not caught by surprise.`,
    `A refund was requested for a ${money(amountCents)} ${what} paid to you, and the full ${money(amountCents)} has been returned to the payer through Whop.`,
    `Your 80% share of that payment (${money(netCents)}, before Whop processing fees) has been reversed, so your earnings balance will show less than before. The platform 20% cut was reversed too — you are not being charged anything extra.`,
    `For privacy we do not share who paid or who asked for the refund. Refund reference: ${refundReference(ledgerId)}.`,
    `If anything looks wrong, reply to this message and we will look into it with you.`,
  ].join('\n\n');
}

// The system admin account admin messages are sent from. Seeded in
// production; created here (unusable random password) only if missing,
// so the feature never depends on a seed run.
let adminUserPromise = null;
export function getAdminUser() {
  if (!adminUserPromise) {
    adminUserPromise = (async () => {
      const existing = await db.user.findFirst({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
      }).catch(() => null);
      if (existing) return existing;
      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
      return db.user.create({
        data: {
          email: 'admin@cuteaffections.local',
          passwordHash,
          handle: ADMIN_HANDLE,
          displayName: ADMIN_DISPLAY_NAME,
          role: 'ADMIN',
          isAdult: true,
          emailVerifiedAt: new Date(),
          bio: 'Platform admin. We monitor messages for safety.',
        },
      });
    })().catch((e) => { adminUserPromise = null; throw e; });
  }
  return adminUserPromise;
}

// Send one admin message to a CAF + notification. Returns
// { ok, message, caf, admin } or { ok:false, status, error }.
export async function sendAdminMessage({ cafHandle, cafId, body, notificationType = 'ADMIN_MESSAGE', notificationTitle = null } = {}) {
  const problem = adminMessageProblem(body);
  if (problem) return { ok: false, status: 400, error: problem };
  const caf = cafId
    ? await db.user.findUnique({ where: { id: String(cafId) } }).catch(() => null)
    : await db.user.findUnique({ where: { handle: String(cafHandle || '').toLowerCase() } }).catch(() => null);
  const targetProblem = adminChatTargetProblem(caf);
  if (targetProblem) return { ok: false, status: caf ? 409 : 404, error: targetProblem };
  const admin = await getAdminUser();
  if (admin.id === caf.id) return { ok: false, status: 409, error: 'Admin cannot message itself.' };
  const text = String(body).trim();
  const message = await db.message.create({
    data: { senderId: admin.id, receiverId: caf.id, kind: ADMIN_MESSAGE_KIND, body: text },
  });
  await markThreadRead(admin.id, caf.id);
  await notify(caf.id, {
    type: notificationType,
    title: notificationTitle || 'Message from Cuteyea Admin',
    body: text.slice(0, 140),
    actorHandle: admin.handle,
    link: `#/messages/${admin.handle}`,
  }).catch(() => null);
  return { ok: true, message, caf, admin };
}

// Tell the CAF a refund happened. Idempotent per ledger row: if an
// admin message with this refund reference already went to this CAF,
// do nothing. Never throws — a notice failure must not undo a refund.
export async function notifyCafOfRefund(ledger) {
  try {
    if (!ledger || !ledger.id || !ledger.recipientUserId) return { ok: false, skipped: 'no-ledger' };
    const admin = await getAdminUser();
    const ref = refundReference(ledger.id);
    const already = await db.message.findFirst({
      where: {
        senderId: admin.id, receiverId: ledger.recipientUserId,
        kind: ADMIN_MESSAGE_KIND, body: { contains: ref },
      },
      select: { id: true },
    }).catch(() => null);
    if (already) return { ok: true, duplicate: true, messageId: already.id };
    const r = await sendAdminMessage({
      cafId: ledger.recipientUserId,
      body: refundNoticeBody({
        amountCents: ledger.amountCents, netCents: ledger.netCents,
        type: ledger.type, ledgerId: ledger.id,
      }),
      notificationType: 'REFUND_NOTICE',
      notificationTitle: 'Refund update from Cuteyea Admin',
    });
    return r.ok ? { ok: true, messageId: r.message.id } : { ok: false, error: r.error };
  } catch (e) {
    logError('admin-chat.refund-notice', e);
    return { ok: false, error: 'Refund notice could not be sent.' };
  }
}

// CAF thread list for /addy: every real CAF, most recent admin-thread
// activity first, with unread reply counts (CAF -> admin after the
// admin last opened that thread).
export async function listAdminChatThreads() {
  const admin = await getAdminUser();
  const [cafs, messages, reads] = await Promise.all([
    db.user.findMany({
      where: { role: 'CAF', placeholder: false, status: { not: 'DELETED' } },
      orderBy: { createdAt: 'desc' }, take: 1000,
      select: {
        id: true, handle: true, displayName: true, status: true,
        lastSeenAt: true, availableForRandom: true, createdAt: true,
      },
    }).catch(() => []),
    db.message.findMany({
      where: { OR: [{ senderId: admin.id }, { receiverId: admin.id }] },
      orderBy: { createdAt: 'desc' }, take: 5000,
      select: { id: true, senderId: true, receiverId: true, kind: true, body: true, createdAt: true },
    }).catch(() => []),
    db.threadRead.findMany({ where: { userId: admin.id } }).catch(() => []),
  ]);
  const lastRead = new Map(reads.map((r) => [r.otherId, new Date(r.lastReadAt).getTime()]));
  const byCaf = new Map();
  for (const m of messages) {
    const cafId = m.senderId === admin.id ? m.receiverId : m.senderId;
    if (cafId === admin.id) continue;
    if (!byCaf.has(cafId)) byCaf.set(cafId, { lastBody: null, lastAt: null, lastMine: false, unread: 0, count: 0 });
    const e = byCaf.get(cafId);
    e.count += 1;
    if (!e.lastAt) { // messages are newest-first
      e.lastBody = String(m.body || '').slice(0, 160);
      e.lastAt = m.createdAt;
      e.lastMine = m.senderId === admin.id;
    }
    if (m.senderId === cafId) {
      const since = lastRead.get(cafId);
      if (since == null || new Date(m.createdAt).getTime() > since) e.unread += 1;
    }
  }
  const threads = cafs.map((c) => {
    const e = byCaf.get(c.id) || { lastBody: null, lastAt: null, lastMine: false, unread: 0, count: 0 };
    return {
      handle: c.handle, displayName: c.displayName, status: c.status,
      lastSeenAt: c.lastSeenAt, availableForRandom: !!c.availableForRandom,
      lastBody: e.lastBody, lastAt: e.lastAt, lastMine: e.lastMine,
      unreadCount: e.unread, messageCount: e.count,
    };
  });
  threads.sort((a, b) => new Date(b.lastAt || 0) - new Date(a.lastAt || 0));
  return {
    adminHandle: admin.handle,
    threads,
    unreadTotal: threads.reduce((n, t) => n + t.unreadCount, 0),
  };
}

// One admin <-> CAF thread for /addy. Opening it marks CAF replies read.
export async function getAdminChatThread(cafHandle) {
  const caf = await db.user.findUnique({
    where: { handle: String(cafHandle || '').toLowerCase() },
  }).catch(() => null);
  const problem = adminChatTargetProblem(caf);
  if (problem) return { ok: false, status: caf ? 409 : 404, error: problem };
  const admin = await getAdminUser();
  const rows = await db.message.findMany({
    where: {
      OR: [
        { senderId: admin.id, receiverId: caf.id },
        { senderId: caf.id, receiverId: admin.id },
      ],
    },
    orderBy: { createdAt: 'asc' }, take: 500,
  }).catch(() => []);
  await markThreadRead(admin.id, caf.id);
  return {
    ok: true,
    caf: {
      handle: caf.handle, displayName: caf.displayName, status: caf.status,
      lastSeenAt: caf.lastSeenAt, availableForRandom: !!caf.availableForRandom,
    },
    adminHandle: admin.handle,
    messages: rows.map((m) => ({
      id: m.id, body: m.body, kind: m.kind || 'TEXT', createdAt: m.createdAt,
      mine: m.senderId === admin.id,
      senderHandle: m.senderId === admin.id ? admin.handle : caf.handle,
    })),
  };
}

export async function adminChatUnreadTotal() {
  try {
    const { unreadTotal } = await listAdminChatThreads();
    return unreadTotal;
  } catch {
    return 0;
  }
}

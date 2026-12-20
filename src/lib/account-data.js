// Account data export + self-service account deletion (Batch 6, Dec 18 2026).
//
// EXPORT: a logged-in user downloads a JSON copy of their own data —
// profile, posts, diary DMs sent/received, random-chat messages from chats
// they took part in, subscriptions (both directions), tips (sent/received),
// notifications, reports they filed, check-ins (sent/received), follows,
// blocks they made, filter attempts, and auth-token metadata. Partner data
// is limited to what was shared with the exporter (handle/display name and
// the shared thread itself). Password hashes, token hashes, session tokens,
// Whop ids, admin notes and reports *about* the exporter are never included.
//
// DELETION: immediate and irreversible (no grace period), confirmed by
// typing the handle + re-entering the password. The User row becomes an
// anonymized tombstone ("Deleted user", handle deleted_<hash>, email
// replaced, password replaced with a random hash, status DELETED,
// sessionVersion bumped) so shared threads keep their integrity and the
// partner still sees their thread history labelled "Deleted user".
// Deleted outright: profile fields/avatar, posts (+likes), follows, blocks,
// notifications, auth tokens, revoked-token rows, own thread-read rows,
// check-in composer rows, scheduled check-ins (cancelled, never sent).
// Anonymized and kept: diary/random messages in shared threads,
// subscription + tip records, reports, filter attempts, admin audit entry.
// Active subscriptions in both directions are cancelled first (mock Whop
// adapter today; when Whop goes live, cancelSubscription must cancel the
// real Whop subscription before the account is deleted — a Whop failure
// aborts the deletion). The original handle is RESERVED (ReservedHandle)
// so nobody can re-register it and impersonate the deleted account; the
// email address is freed. Admin accounts cannot be deleted via the app.
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { db } from './db';
import { cancelSubscription, whopMode } from './whop';

const CAP = 10000; // per-section export cap; truncation is reported, never silent

export function tombstoneHandle(userId) {
  return 'deleted_' + crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 12);
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
const partnerRef = (u) => (u
  ? { handle: u.handle, displayName: u.displayName, role: u.role }
  : { handle: 'deleted_user', displayName: 'Deleted user', role: 'CLIENT' });

export async function buildAccountExport(user) {
  const me = user.id;
  const participant = await db.participant.findUnique({ where: { userId: me } }).catch(() => null);

  const [
    posts, likesGiven, following, followers,
    dms, subsAsClient, subsAsCaf, tipsSent, tipsReceived,
    notifications, reportsFiled, checkinsSent, blocksMade,
    filterAttempts, authTokens, threadReads,
  ] = await Promise.all([
    db.post.findMany({
      where: { authorId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      include: { _count: { select: { likes: true } } },
    }),
    db.like.findMany({
      where: { userId: me }, take: CAP,
      include: { post: { select: { id: true, author: { select: { handle: true, displayName: true } } } } },
    }).catch(() => []),
    db.follow.findMany({
      where: { followerId: me }, take: CAP,
      include: { following: { select: { handle: true, displayName: true, role: true } } },
    }).catch(() => []),
    db.follow.findMany({
      where: { followingId: me }, take: CAP,
      include: { follower: { select: { handle: true, displayName: true, role: true } } },
    }).catch(() => []),
    db.message.findMany({
      where: { OR: [{ senderId: me }, { receiverId: me }] },
      orderBy: { createdAt: 'asc' }, take: CAP,
      include: {
        sender: { select: { handle: true, displayName: true, role: true } },
        receiver: { select: { handle: true, displayName: true, role: true } },
      },
    }),
    db.subscription.findMany({
      where: { clientId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      include: { caf: { select: { handle: true, displayName: true, role: true } } },
    }),
    db.subscription.findMany({
      where: { cafId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      include: { client: { select: { handle: true, displayName: true, role: true } } },
    }),
    db.tip.findMany({ where: { payerUserId: me }, orderBy: { createdAt: 'asc' }, take: CAP }),
    db.tip.findMany({ where: { recipientUserId: me }, orderBy: { createdAt: 'asc' }, take: CAP }),
    db.notification.findMany({ where: { userId: me }, orderBy: { createdAt: 'asc' }, take: CAP }),
    db.report.findMany({
      where: { reporterId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      include: { reported: { select: { handle: true, displayName: true, role: true } } },
    }),
    db.checkin.findMany({ where: { cafId: me }, orderBy: { createdAt: 'asc' }, take: CAP }).catch(() => []),
    db.block.findMany({
      where: { blockerId: me }, take: CAP,
      include: { blocked: { select: { handle: true, displayName: true, role: true } } },
    }).catch(() => []),
    db.filterAttempt.findMany({
      where: { userId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      select: { context: true, reason: true, createdAt: true },
    }).catch(() => []),
    // Metadata only — token hashes are never exported.
    db.authToken.findMany({
      where: { userId: me }, orderBy: { createdAt: 'asc' }, take: CAP,
      select: { purpose: true, createdAt: true, expiresAt: true, usedAt: true },
    }).catch(() => []),
    db.threadRead.findMany({
      where: { userId: me }, take: CAP,
      include: { other: { select: { handle: true, displayName: true, role: true } } },
    }).catch(() => []),
  ]);

  // Random chats the exporter took part in: every message in those chats
  // (the shared conversation), labelled mine/partner. Partner identity is
  // only what the chat showed (display name / handle / Guest label).
  let randomChats = [];
  let randomReportsFiled = [];
  if (participant) {
    const memberships = await db.chatMember.findMany({
      where: { participantId: participant.id }, select: { chatId: true }, take: CAP,
    }).catch(() => []);
    const chatIds = memberships.map((m) => m.chatId);
    if (chatIds.length) {
      const [chats, members, msgs] = await Promise.all([
        db.chatSession.findMany({ where: { id: { in: chatIds } }, orderBy: { createdAt: 'asc' } }),
        db.chatMember.findMany({
          where: { chatId: { in: chatIds } },
          include: { participant: { select: { id: true, displayName: true, handle: true, role: true, kind: true } } },
        }),
        db.randomMessage.findMany({
          where: { chatId: { in: chatIds } }, orderBy: { createdAt: 'asc' }, take: CAP,
        }),
      ]);
      const membersByChat = new Map();
      for (const m of members) {
        if (!membersByChat.has(m.chatId)) membersByChat.set(m.chatId, []);
        membersByChat.get(m.chatId).push(m.participant);
      }
      const msgsByChat = new Map();
      for (const m of msgs) {
        if (!msgsByChat.has(m.chatId)) msgsByChat.set(m.chatId, []);
        msgsByChat.get(m.chatId).push(m);
      }
      randomChats = chats.map((chat) => {
        const people = membersByChat.get(chat.id) || [];
        const partner = people.find((p) => p.id !== participant.id) || null;
        return {
          chatId: chat.id,
          status: chat.status,
          createdAt: iso(chat.createdAt),
          endedAt: iso(chat.endedAt),
          partner: partner
            ? { displayName: String(partner.displayName || '').replace(/^Stranger\b/, 'Guest'), handle: partner.handle, role: partner.role, kind: partner.kind }
            : null,
          messages: (msgsByChat.get(chat.id) || []).map((m) => ({
            id: m.id,
            direction: m.senderId === participant.id ? 'sent' : 'received',
            kind: m.kind || 'TEXT',
            offerPriceCents: m.offerPriceCents ?? null,
            offerStatus: m.offerStatus ?? null,
            body: m.body,
            createdAt: iso(m.createdAt),
          })),
        };
      });
    }
    randomReportsFiled = await db.randomReport.findMany({
      where: { reporterParticipantId: participant.id },
      orderBy: { createdAt: 'asc' }, take: CAP,
      select: { id: true, chatId: true, reason: true, status: true, createdAt: true },
    }).catch(() => []);
  }

  // Selected-audience check-ins: resolve recipient ids to handles (the
  // exporter's own subscribers — a relationship they already know).
  const selectedIds = [...new Set(checkinsSent
    .filter((c) => c.audience === 'SELECTED')
    .flatMap((c) => c.recipientIds.split(',').map((s) => s.trim()).filter(Boolean)))];
  const recipientById = new Map();
  if (selectedIds.length) {
    const rows = await db.user.findMany({
      where: { id: { in: selectedIds } }, select: { id: true, handle: true },
    }).catch(() => []);
    for (const r of rows) recipientById.set(r.id, r.handle);
  }

  const subShape = (s, otherKey) => ({
    id: s.id,
    [otherKey]: partnerRef(s[otherKey === 'caf' ? 'caf' : 'client']),
    status: s.status,
    priceCents: s.priceCents,
    platformCutCents: s.platformCutCents,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    currentPeriodEnd: iso(s.currentPeriodEnd),
    cancelledAt: iso(s.cancelledAt),
    createdAt: iso(s.createdAt),
    paymentMode: whopMode() === 'mock' ? 'mock — no real charge' : whopMode(),
  });
  const tipShape = (t, extra) => ({
    id: t.id, ...extra,
    amountCents: t.amountCents, platformCutCents: t.platformCutCents, netCents: t.netCents,
    status: t.status, createdAt: iso(t.createdAt),
    paymentMode: whopMode() === 'mock' ? 'mock — no real charge' : whopMode(),
  });

  const sections = {
    posts: posts.map((p) => ({
      id: p.id, body: p.body, createdAt: iso(p.createdAt),
      moderationStatus: p.moderationStatus || 'VISIBLE',
      likeCount: p._count?.likes ?? 0,
    })),
    directMessages: dms.map((m) => ({
      id: m.id,
      direction: m.senderId === me ? 'sent' : 'received',
      partner: partnerRef(m.senderId === me ? m.receiver : m.sender),
      kind: m.kind || 'TEXT',
      body: m.body,
      createdAt: iso(m.createdAt),
    })),
    randomChats,
    subscriptionsAsFriend: subsAsClient.map((s) => subShape(s, 'caf')),
    subscriptionsAsCaf: subsAsCaf.map((s) => subShape(s, 'client')),
    tipsSent: tipsSent.map((t) => tipShape(t, { recipientHandle: t.recipientHandle })),
    tipsReceived: tipsReceived.map((t) => tipShape(t, { payerLabel: String(t.payerLabel || '').replace(/^Stranger\b/, 'Guest') })),
    notifications: notifications.map((n) => ({
      id: n.id, type: n.type, title: n.title, body: n.body,
      actorHandle: n.actorHandle, link: n.link,
      readAt: iso(n.readAt), createdAt: iso(n.createdAt),
    })),
    reportsFiled: reportsFiled.map((r) => ({
      id: r.id, reported: partnerRef(r.reported), reason: r.reason,
      status: r.status || 'OPEN', createdAt: iso(r.createdAt),
    })),
    randomReportsFiled: randomReportsFiled.map((r) => ({
      id: r.id, chatId: r.chatId, reason: r.reason,
      status: r.status || 'OPEN', createdAt: iso(r.createdAt),
    })),
    checkinsSent: checkinsSent.map((c) => ({
      id: c.id, kind: c.kind, body: c.body, templateId: c.templateId,
      audience: c.audience,
      recipientHandles: c.audience === 'SELECTED'
        ? c.recipientIds.split(',').map((s) => recipientById.get(s.trim())).filter(Boolean)
        : null,
      status: c.status, scheduledFor: iso(c.scheduledFor), timezone: c.timezone,
      sentAt: iso(c.sentAt), deliveredCount: c.deliveredCount, skippedCount: c.skippedCount,
      createdAt: iso(c.createdAt),
    })),
    // Check-ins/jokes received arrive as diary DMs; surfaced separately too.
    checkinsReceived: dms
      .filter((m) => m.receiverId === me && (m.kind === 'CHECKIN' || m.kind === 'JOKE'))
      .map((m) => ({
        id: m.id, from: partnerRef(m.sender), kind: m.kind,
        body: m.body, createdAt: iso(m.createdAt),
      })),
    likesGiven: likesGiven.map((l) => ({
      postId: l.postId,
      postAuthor: l.post?.author ? { handle: l.post.author.handle, displayName: l.post.author.displayName } : null,
    })),
    following: following.map((f) => partnerRef(f.following)),
    followers: followers.map((f) => partnerRef(f.follower)),
    blocksMade: blocksMade.map((b) => partnerRef(b.blocked)),
    filterAttempts: filterAttempts.map((a) => ({
      context: a.context, reason: a.reason, createdAt: iso(a.createdAt),
      note: 'Blocked text itself is deleted and never stored; only context/reason/time are logged.',
    })),
    authTokenMetadata: authTokens.map((t) => ({
      purpose: t.purpose, createdAt: iso(t.createdAt),
      expiresAt: iso(t.expiresAt), usedAt: iso(t.usedAt),
    })),
    threadReads: threadReads.map((t) => ({
      partner: partnerRef(t.other), lastReadAt: iso(t.lastReadAt),
    })),
  };

  const counts = {};
  const truncated = [];
  for (const [key, rows] of Object.entries(sections)) {
    counts[key] = Array.isArray(rows) ? rows.length : 0;
    if (Array.isArray(rows) && rows.length >= CAP) truncated.push(key);
  }

  return {
    export: {
      format: 'cuteyea-account-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      accountHandle: user.handle,
      notes: [
        'This file contains your own cuteyea data. Messages include the other side of threads you took part in, labelled with the handle/display name shown to you.',
        'Never included: password hashes, session/auth token values or hashes, Whop ids, admin notes, or reports filed about you.',
        whopMode() === 'mock'
          ? 'Payments are currently MOCK: subscription/tip records below involved no real charge or payout.'
          : 'Subscription/tip amounts are in cents.',
        'Admins can read all messages for safety; messages are not end-to-end encrypted.',
      ],
      counts,
      truncatedSections: truncated,
    },
    profile: {
      id: user.id,
      handle: user.handle,
      displayName: user.displayName,
      email: user.email,
      emailVerifiedAt: iso(user.emailVerifiedAt),
      bio: user.bio,
      role: user.role,
      status: user.status,
      isAdultAttested: !!user.isAdult,
      priceCents: user.priceCents,
      timezone: user.timezone,
      languages: user.languages,
      styleTags: user.styleTags,
      availability: user.availability,
      capacity: user.capacity,
      replyWindows: user.replyWindows,
      avatarData: user.avatarData || null,
      avatarStatus: user.avatarStatus || 'NONE',
      avatarUpdatedAt: iso(user.avatarUpdatedAt),
      profileSetupAt: iso(user.profileSetupAt),
      availabilitySetupAt: iso(user.availabilitySetupAt),
      priceChoiceMadeAt: iso(user.priceChoiceMadeAt),
      conductAttestedAt: iso(user.conductAttestedAt),
      checkinsOptIn: user.checkinsOptIn !== false,
      availableForRandom: !!user.availableForRandom,
      kycStatus: user.kycStatus,
      createdAt: iso(user.createdAt),
      lastSeenAt: iso(user.lastSeenAt),
    },
    randomChatIdentity: participant
      ? {
          displayName: String(participant.displayName || '').replace(/^Stranger\b/, 'Guest'), handle: participant.handle,
          role: participant.role, state: participant.state,
          createdAt: iso(participant.createdAt),
        }
      : null,
    ...sections,
  };
}

// Delete (anonymize) the account. Caller has already verified identity
// (handle typed + password) and that the account is not an admin.
// Throws { code: 'WHOP_CANCEL_FAILED' } if a subscription cannot be
// cancelled — in that case nothing is deleted.
export async function deleteAccount(user) {
  // Placeholder Sample CAFs are protected: demo/QA cleanup must never
  // delete them (owner order Dec 20 2026).
  if (user.placeholder) {
    const err = new Error('Sample CAF placeholder accounts are protected and cannot be deleted.');
    err.code = 'PLACEHOLDER_PROTECTED';
    throw err;
  }
  const me = user.id;
  const now = new Date();
  const tombstone = tombstoneHandle(me);

  const activeSubs = await db.subscription.findMany({
    where: { status: 'ACTIVE', OR: [{ clientId: me }, { cafId: me }] },
  });
  // Cancel billing first. Mock adapter always succeeds today; a live Whop
  // failure must stop the deletion rather than orphan a paid subscription.
  for (const sub of activeSubs) {
    try {
      await cancelSubscription(sub);
    } catch (e) {
      const err = new Error('A subscription could not be cancelled, so the account was not deleted. Please try again later.');
      err.code = 'WHOP_CANCEL_FAILED';
      err.cause = e;
      throw err;
    }
  }

  const participant = await db.participant.findUnique({ where: { userId: me } }).catch(() => null);
  const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

  const summary = await db.$transaction(async (tx) => {
    const counts = {};

    // Reserve the original handle against impersonation re-registration.
    await tx.reservedHandle.upsert({
      where: { handle: user.handle },
      create: { handle: user.handle, reason: 'account-deleted' },
      update: {},
    });

    // Subscriptions: cancelled immediately (access ends with the account).
    // Rows stay, pointing at the tombstone, as the partner's record.
    counts.subscriptionsCancelled = (await tx.subscription.updateMany({
      where: { status: 'ACTIVE', OR: [{ clientId: me }, { cafId: me }] },
      data: { status: 'CANCELLED', cancelAtPeriodEnd: false, cancelledAt: now, currentPeriodEnd: now },
    })).count;

    // Posts + likes, follows, blocks: deleted outright.
    const ownPosts = await tx.post.findMany({ where: { authorId: me }, select: { id: true } });
    if (ownPosts.length) {
      await tx.like.deleteMany({ where: { postId: { in: ownPosts.map((p) => p.id) } } });
    }
    counts.postsDeleted = (await tx.post.deleteMany({ where: { authorId: me } })).count;
    await tx.like.deleteMany({ where: { userId: me } });
    await tx.follow.deleteMany({ where: { OR: [{ followerId: me }, { followingId: me }] } });
    await tx.block.deleteMany({ where: { OR: [{ blockerId: me }, { blockedId: me }] } });

    // Notifications: own deleted; partners' notifications that named this
    // account are anonymized (actor + link + display name in the title).
    counts.notificationsDeleted = (await tx.notification.deleteMany({ where: { userId: me } })).count;
    const partnerNotifs = await tx.notification.findMany({
      where: { actorHandle: user.handle },
      select: { id: true, title: true, link: true },
    });
    for (const n of partnerNotifs) {
      await tx.notification.update({
        where: { id: n.id },
        data: {
          actorHandle: tombstone,
          title: user.displayName
            ? n.title.split(user.displayName).join('Deleted user')
            : n.title,
          link: n.link ? n.link.split(user.handle).join(tombstone) : n.link,
        },
      });
    }

    // Tokens + sessions: auth tokens and denylist rows deleted;
    // sessionVersion bump below revokes every live session token.
    counts.authTokensDeleted = (await tx.authToken.deleteMany({ where: { userId: me } })).count;
    await tx.revokedToken.deleteMany({ where: { userId: me } }).catch(() => {});
    await tx.threadRead.deleteMany({ where: { userId: me } }).catch(() => {});

    // Check-ins: composer rows deleted (scheduled ones therefore never
    // send; delivered ones live on as diary DMs in the partner thread).
    // Remove this user from other CAFs' selected-audience lists.
    counts.checkinsDeleted = (await tx.checkin.deleteMany({ where: { cafId: me } })).count;
    const selected = await tx.checkin.findMany({
      where: { audience: 'SELECTED', recipientIds: { contains: me } },
      select: { id: true, recipientIds: true },
    }).catch(() => []);
    for (const c of selected) {
      const ids = c.recipientIds.split(',').map((s) => s.trim()).filter((s) => s && s !== me);
      await tx.checkin.update({ where: { id: c.id }, data: { recipientIds: ids.join(',') } });
    }

    // Tips: anonymize snapshots; amounts/status stay as financial records.
    await tx.tip.updateMany({
      where: { payerUserId: me },
      data: { payerLabel: 'Deleted user', payerUserId: null, payerParticipantId: null },
    });
    await tx.tip.updateMany({
      where: { recipientUserId: me },
      data: { recipientHandle: 'deleted_user', recipientSubaccountId: null },
    });

    // Filter attempts: detach from the account (excerpt was never stored).
    await tx.filterAttempt.updateMany({ where: { userId: me }, data: { userId: null } }).catch(() => {});

    // Random chat: end any live chat, anonymize the participant so past
    // random messages read as "Deleted user", scrub offer-card bodies that
    // embedded the display name.
    if (participant) {
      if (participant.currentChatId) {
        const chat = await tx.chatSession.findUnique({
          where: { id: participant.currentChatId }, include: { members: true },
        }).catch(() => null);
        if (chat && chat.status === 'ACTIVE') {
          await tx.chatSession.update({
            where: { id: chat.id },
            data: { status: 'ENDED', endReason: 'account-deleted', endedAt: now },
          });
          for (const m of chat.members) {
            if (m.participantId === participant.id) continue;
            await tx.participant.update({
              where: { id: m.participantId },
              data: { currentChatId: null, state: 'WAITING', wantsChat: true, queueSince: now },
            }).catch(() => {});
          }
        }
      }
      const offers = await tx.randomMessage.findMany({
        where: { senderId: participant.id, kind: 'OFFER' },
        select: { id: true, offerPriceCents: true },
      }).catch(() => []);
      for (const o of offers) {
        await tx.randomMessage.update({
          where: { id: o.id },
          data: {
            body: o.offerPriceCents
              ? `Deleted user suggests subscribing for $${o.offerPriceCents / 100}/month`
              : 'Deleted user suggested a subscription',
          },
        });
      }
      await tx.participant.update({
        where: { id: participant.id },
        data: {
          displayName: 'Deleted user', handle: tombstone, role: 'CLIENT',
          state: 'OFFLINE', available: false, wantsChat: false,
          currentChatId: null, queueSince: null, avoidId: null, avoidUntil: null,
        },
      });
    }

    // The tombstone itself: every identifying/profile field cleared,
    // email freed, handle reserved above, sessions revoked.
    await tx.user.update({
      where: { id: me },
      data: {
        email: `deleted+${me}@deleted.cuteyea.invalid`,
        handle: tombstone,
        displayName: 'Deleted user',
        bio: '',
        role: 'CLIENT',
        status: 'DELETED',
        isAdult: false,
        priceCents: null,
        timezone: 'UTC',
        languages: '',
        styleTags: '',
        availability: 'Waitlist',
        capacity: 20,
        replyWindows: '',
        whopSubaccountId: null,
        emailVerifiedAt: null,
        sessionVersion: { increment: 1 },
        passwordHash: randomPasswordHash,
        avatarData: null,
        avatarStatus: 'NONE',
        avatarUpdatedAt: null,
        profileSetupAt: null,
        availabilitySetupAt: null,
        priceChoiceMadeAt: null,
        conductAttestedAt: null,
        checkinsOptIn: false,
        availableForRandom: false,
        lastSeenAt: null,
        kycStatus: 'NOT_STARTED',
        deletedAt: now,
      },
    });

    // Admin audit entry — no original handle/email/name recorded.
    await tx.adminAuditLog.create({
      data: {
        adminId: me,
        adminHandle: 'account-owner',
        action: 'ACCOUNT_DELETE',
        targetType: 'USER',
        targetId: me,
        targetHandle: tombstone,
        detail: `Self-service account deletion (immediate). Subscriptions cancelled: ${counts.subscriptionsCancelled} (${whopMode()} payments). Posts deleted: ${counts.postsDeleted}. Handle reserved; email freed; shared threads anonymized as Deleted user.`,
      },
    });

    return counts;
  }, { timeout: 30000 });

  return { ...summary, tombstoneHandle: tombstone, deletedAt: now.toISOString() };
}

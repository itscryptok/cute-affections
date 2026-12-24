import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureParticipant, participantState, endChat, tryMatchAll, claimChatSession, chatSessionOwner, releaseChatSession, consumePartnerLeftNotice, expireIdleChats, hostChatGate } from '@/lib/random';
import { checkContact, flagCheck, crisisCheck, CRISIS_REASON, DELETED_NOTICE } from '@/lib/filter';
import { createSubscription, isPayoutEmailBlock } from '@/lib/whop';
import { notify } from '@/lib/notify';
import { isCaf, recordLedger } from '@/lib/payments';
import { clientIp, checkLimits, LIMITS } from '@/lib/rate-limit';
import { recordActivity } from '@/lib/activity';
import { triggerLazyOnboarding } from '@/lib/earnings';

function shape(st, user, anonToken = null) {
  return {
    status: st.status,
    me: { id: st.me.id, displayName: st.me.displayName, handle: st.me.handle, role: st.me.role, kind: st.me.kind, available: st.me.available },
    loggedIn: !!user,
    anonToken: anonToken || null,
    partner: st.partner ? {
      id: st.partner.id, displayName: st.partner.displayName, handle: st.partner.handle,
      role: st.partner.role, kind: st.partner.kind,
      // Dec 19: tip/subscribe icons ONLY for a registered CAF partner.
      isCaf: isCaf(st.partnerUser),
      // P0: no priceCents here — amount only via authenticated
      // GET /api/subscribe?handle= after a Subscribe tap (offer cards
      // in-chat keep their own offerPriceCents).
      subscribed: !!st.subscribed,
      subscribedToMe: !!st.subscribedToMe,
      // App-switch grace: partner temporarily unseen = reconnecting, chat
      // stays alive for graceMs instead of ending.
      reconnecting: !!st.partnerReconnecting,
    } : null,
    partnerLeft: !!st.partnerLeft,
    partnerLeftReason: st.partnerLeftReason || null,
    endReason: st.partnerLeftReason || null,
    idleEndsAt: st.idleEndsAt || null,
    idleTimeoutMs: st.idleTimeoutMs || null,
    graceMs: st.graceMs || null,
    priority: st.priority || null,
    chatId: st.chat?.id || null,
    messages: st.messages,
  };
}

function chatClientId(req, body) {
  const raw = req?.headers?.get?.('x-chat-client') || body?.chatClientId || '';
  const id = String(raw).trim().slice(0, 80);
  return /^[A-Za-z0-9._-]+$/.test(id) ? id : null;
}
function replacedResponse(anonToken) {
  return NextResponse.json({ status: 'replaced', replaced: true,
    error: 'This chat was replaced by a new chat on another session.',
    partner: null, chatId: null, messages: [], anonToken: anonToken || null }, { status: 409 });
}

function attachNotice(st, participantId) {
  const n = consumePartnerLeftNotice(participantId);
  st.partnerLeft = !!n;
  st.partnerLeftReason = n?.reason || null;
  return st;
}
export async function GET(req) {
  const { participant, user, anon, anonToken } = await ensureParticipant();
  if (anon?.status === 'BANNED') return NextResponse.json({ error: 'This session is banned.', anonToken }, { status: 403 });
  // Replaced session: never show/act on the new session's chat.
  if (!chatSessionOwner(participant.id, chatClientId(req))) return replacedResponse(anonToken);
  const st = attachNotice(await participantState(participant), participant.id);
  return NextResponse.json(shape(st, user, anonToken));
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  let payment = null; // live Whop checkout hand-off (accept-offer)
  const { participant, user, anon, anonToken } = await ensureParticipant();
  if (anon?.status === 'BANNED') return NextResponse.json({ error: 'This session is banned.', anonToken }, { status: 403 });
  if (user && user.status !== 'ACTIVE') return NextResponse.json({ error: 'Account suspended.' }, { status: 403 });
  const action = body.action;
  const clientId = chatClientId(req, body);
  // Single active session: only start/next may claim (latest wins, replacing
  // any other session); every other action from a replaced client is refused
  // so the old session cannot message/leave/block the new one.
  if (action !== 'start' && action !== 'next' && !chatSessionOwner(participant.id, clientId)) {
    return replacedResponse(anonToken);
  }
  // Idle timeout first: a message after 2 silent minutes must not revive
  // an ended chat. Refresh participant if their chat just expired.
  const hadChatId = participant.currentChatId;
  await expireIdleChats();
  if (hadChatId) {
    const freshP = await db.participant.findUnique({ where: { id: participant.id } }).catch(() => null);
    if (freshP && !freshP.currentChatId && ['message','suggest','accept-offer','decline-offer'].includes(action)) {
      const st = attachNotice(await participantState(freshP), participant.id);
      return NextResponse.json({ ...shape(st, user, anonToken), error: 'This chat ended after 2 minutes with no messages.' }, { status: 409 });
    }
    if (freshP) Object.assign(participant, freshP);
  }
  let crisis = false; // sender-only crisis card signal (Batch 1); never in GET/poll shape

  // Rate limiting (Batch 5, in-memory): anonymous start/next cycling and
  // message bursts. Generous — normal chatting (incl. tapping Next) is
  // unaffected; scripted churn/flooding gets a friendly 429 + retryAfter.
  const ip = clientIp(req);
  const actorKey = user ? `user:${user.id}` : `participant:${participant.id}`;
  if (action === 'start' || action === 'next') {
    const limited = checkLimits([
      { ...LIMITS.randomStartActor, key: actorKey, message: 'You are cycling through chats very fast — please wait a bit and try again.' },
      { ...LIMITS.randomStartIp, key: `ip:${ip}` },
    ]);
    if (limited) return limited;
  } else if (action === 'message') {
    const limited = checkLimits([
      { ...LIMITS.randomMsgActor, key: actorKey, message: 'You are sending messages very fast — please wait a moment and try again.' },
      { ...LIMITS.randomMsgIp, key: `ip:${ip}` },
    ]);
    if (limited) return limited;
  }

  if ((action === 'start' || action === 'next' || action === 'skip-priority')
      && user?.handle === 'cuteyea_host' && !(await hostChatGate()).allowed) {
    // Host cutoff at 500 total accounts: no new Host chat involvement.
    if (participant.currentChatId && action !== 'start') {
      await endChat(participant.currentChatId, 'left', participant.id);
    }
    await db.participant.update({ where: { id: participant.id },
      data: { state: participant.currentChatId && action === 'start' ? 'CHATTING' : 'OFFLINE',
        wantsChat: false, available: false, queueSince: null,
        currentChatId: action === 'start' ? participant.currentChatId : null } }).catch(() => {});
    await db.user.update({ where: { id: user.id }, data: { availableForRandom: false } }).catch(() => {});
    const st = attachNotice(await participantState(
      await db.participant.findUnique({ where: { id: participant.id } }) || participant), participant.id);
    return NextResponse.json({ ...shape(st, user, anonToken), hostRetired: true });
  }
  if (action === 'start') {
    const claim = claimChatSession(participant.id, clientId);
    if (claim.replacedClientId && participant.currentChatId) {
      // New chat replaces the other active session: end its chat (partner
      // gets a left notice + returns to waiting), then queue fresh here.
      const oldChatId = participant.currentChatId;
      const members = await db.chatMember.findMany({ where: { chatId: oldChatId } }).catch(() => []);
      const oldPartnerId = members.find(m => m.participantId !== participant.id)?.participantId || null;
      await endChat(oldChatId, 'replaced', participant.id);
      await db.participant.update({ where: { id: participant.id },
        data: { state: 'WAITING', wantsChat: true, available: true, currentChatId: null, priorityBypassUntil: new Date(Date.now() + 30 * 60000), queueSince: new Date(), lastSeenAt: new Date(),
          avoidId: oldPartnerId || undefined, avoidUntil: oldPartnerId ? new Date(Date.now() + 120000) : undefined } });
      if (user) await db.user.update({ where: { id: user.id }, data: { availableForRandom: true } }).catch(() => {});
    } else if (!participant.currentChatId) {
      await db.participant.update({ where: { id: participant.id },
        data: { state: 'WAITING', wantsChat: true, available: true, priorityBypassUntil: null, queueSince: claim.replacedClientId ? new Date() : (participant.queueSince || new Date()), lastSeenAt: new Date() } });
      if (user) await db.user.update({ where: { id: user.id }, data: { availableForRandom: true } }).catch(() => {});
    }
    // Same client + active chat = resume (app-switch grace), unchanged.
  } else if (action === 'next') {
    claimChatSession(participant.id, clientId);
    if (participant.currentChatId) await endChat(participant.currentChatId, 'next', participant.id);
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'WAITING', wantsChat: true, available: true, priorityBypassUntil: new Date(Date.now() + 30 * 60000), queueSince: new Date(), lastSeenAt: new Date() } });
  } else if (action === 'skip-priority') {
    // Dec 19: priority CAF offline/busy — release the hold and match
    // generally. Tip credit is retained (consumed only on a real match).
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'WAITING', wantsChat: true, available: true, priorityBypassUntil: new Date(Date.now() + 30 * 60000), queueSince: new Date(), lastSeenAt: new Date() } });
  } else if (action === 'leave') {
    if (participant.currentChatId) await endChat(participant.currentChatId, 'left', participant.id);
    await db.participant.update({ where: { id: participant.id },
      data: { state: 'OFFLINE', wantsChat: false, available: false, currentChatId: null, queueSince: null } });
    if (user) await db.user.update({ where: { id: user.id }, data: { availableForRandom: false } }).catch(() => {});
    releaseChatSession(participant.id, clientId);
    await recordActivity(participant, 'left', 'left');
    return NextResponse.json({ status: 'idle', anonToken: anonToken || null });
  } else if (action === 'message') {
    const text = String(body.body || '').trim();
    if (!participant.currentChatId) return NextResponse.json({ error: 'You are not in a chat yet.' }, { status: 409 });
    if (!text) return NextResponse.json({ error: 'Write something first.' }, { status: 400 });
    crisis = crisisCheck(text);
    const c = checkContact(text);
    if (c.blocked) {
      await db.filterAttempt.create({ data: { userId: user?.id || null, participantId: participant.id, context: 'RANDOM_CHAT', reason: c.reason, excerpt: '' } });
      // Crisis card still shows to the sender even when the contact filter
      // deletes the message; record the crisis flag for admin too.
      if (crisis) await db.filterAttempt.create({ data: { userId: user?.id || null, participantId: participant.id, context: 'RANDOM_CHAT', reason: CRISIS_REASON, excerpt: '' } });
      return NextResponse.json({ error: DELETED_NOTICE, deleted: true, reason: c.reason, crisis }, { status: 422 });
    }
    const reason = flagCheck(text);
    await db.randomMessage.create({ data: { chatId: participant.currentChatId, senderId: participant.id, body: text.slice(0, 2000), flagged: !!reason, flagReason: reason } });

  } else if (action === 'suggest' || action === 'accept-offer' || action === 'decline-offer') {
    // CAF suggests a subscription tier inside the chat; friend accepts/declines.
    if (!participant.currentChatId) return NextResponse.json({ error: 'You are not in a chat yet.' }, { status: 409 });
    const st0 = await participantState(participant);
    if (!st0.partner) return NextResponse.json({ error: 'No partner in this chat yet.' }, { status: 409 });
    if (action === 'suggest') {
      if (!user || user.role !== 'CAF') return NextResponse.json({ error: 'Only CAFs can suggest a subscription.' }, { status: 403 });
      const TIERS = [1000, 2000, 3000, 4000];
      const priceCents = Number(body.priceCents);
      if (!TIERS.includes(priceCents)) return NextResponse.json({ error: 'Suggest $10, $20, $30 or $40/month.' }, { status: 400 });
      const pending = await db.randomMessage.findFirst({ where: { chatId: participant.currentChatId, kind: 'OFFER', offerStatus: 'PENDING' } });
      if (pending) return NextResponse.json({ error: 'An offer is already pending in this conversation.' }, { status: 409 });
      await db.randomMessage.create({ data: { chatId: participant.currentChatId, senderId: participant.id,
        kind: 'OFFER', offerPriceCents: priceCents, offerStatus: 'PENDING',
        body: `${user.displayName} suggests subscribing for $${priceCents / 100}/month` } });
      await db.user.update({ where: { id: user.id }, data: { priceCents } }).catch(() => {}); // remember preferred tier
      if (st0.partner.userId) await notify(st0.partner.userId, { type:'OFFER_SUGGESTED',
        title:`${user.displayName} suggested a subscription`,
        body:`$${priceCents/100}/month — open the chat to accept or decline.`,
        actorHandle: user.handle, link:'#/chat' });
    } else {
      const offer = await db.randomMessage.findUnique({ where: { id: String(body.offerId || '') } });
      if (!offer || offer.chatId !== participant.currentChatId || offer.kind !== 'OFFER' || offer.offerStatus !== 'PENDING' || offer.senderId === participant.id)
        return NextResponse.json({ error: 'That offer is no longer pending.' }, { status: 409 });
      if (action === 'decline-offer') {
        await db.randomMessage.update({ where: { id: offer.id }, data: { offerStatus: 'DECLINED' } });
        if (st0.partner.userId) await notify(st0.partner.userId, { type:'OFFER_DECLINED',
          title:`${user ? user.displayName : 'Your chat partner'} declined the $${offer.offerPriceCents/100}/month suggestion`,
          body:'Chat stays free — you can suggest again another time.',
          actorHandle: user?.handle || null, link:'#/chat' });
      } else {
        if (!user) return NextResponse.json({ error: 'Sign up or log in to accept this subscription.' }, { status: 401 });
        const cafUser = await db.user.findUnique({ where: { id: st0.partner.userId || '' } });
        if (!cafUser || !isCaf(cafUser)) return NextResponse.json({ error: 'Subscriptions go to a registered CAF only.' }, { status: 403 });
        if (cafUser.id === user.id) return NextResponse.json({ error: 'You cannot subscribe to yourself.' }, { status: 400 });
        const ex = await db.subscription.findUnique({ where: { clientId_cafId: { clientId: user.id, cafId: cafUser.id } } });
        const subId = ex?.id || crypto.randomUUID();
        const s = await createSubscription({ client: user, caf: cafUser, priceCents: offer.offerPriceCents,
          referenceId: subId, returnPath: '#/chat?payment=subscription', idempotencyKey: `cuteyea-offer-${offer.id}-${Date.now()}` });
        const live = !s.mock && !!s.checkoutUrl;
        const blocked = !!s.whopBlocked;
        const wasActive = ex?.status === 'ACTIVE' && (!ex.currentPeriodEnd || ex.currentPeriodEnd > new Date());
        // Blocked production checkout grants nothing: FAILED (or the
        // existing ACTIVE period untouched), offer stays PENDING so it
        // can be accepted again once Whop recovers.
        const data = live
          ? { status: wasActive ? 'ACTIVE' : 'PENDING_PAYMENT', priceCents: s.priceCents, platformCutCents: s.platformCutCents,
              whopSubscriptionId: s.subscriptionId, cancelledAt: null, cancelAtPeriodEnd: false,
              ...(wasActive ? {} : { currentPeriodEnd: null }) }
          : blocked
          ? { status: 'FAILED', priceCents: s.priceCents, platformCutCents: s.platformCutCents,
              whopSubscriptionId: s.subscriptionId, currentPeriodEnd: null }
          : { status: 'ACTIVE', priceCents: s.priceCents, platformCutCents: s.platformCutCents,
              whopSubscriptionId: s.subscriptionId, cancelledAt: null, cancelAtPeriodEnd: false,
              currentPeriodEnd: new Date(Date.now() + 30 * 864e5) };
        const subRow = blocked && wasActive ? ex
          : ex
          ? await db.subscription.update({ where: { id: ex.id }, data })
          : await db.subscription.create({ data: { id: subId, clientId: user.id, cafId: cafUser.id, ...data } });
        if (s.recipientSubaccountId) {
          await db.user.update({ where: { id: cafUser.id }, data: { whopSubaccountId: s.recipientSubaccountId } }).catch(() => {});
        }
        payment = { mock: !live, whopBlocked: blocked, reason: s.reason || null,
          checkoutUrl: live ? s.checkoutUrl : null, subscriptionStatus: subRow.status,
          ...(blocked ? { error: isPayoutEmailBlock(s.reason) ? 'This CAF cannot receive payments yet — their payout email cannot receive mail, so Whop cannot set up their payout account. No charge was made. The suggestion stays pending so you can accept again after they update their account email.' : 'Whop checkout is unavailable right now — no charge was made and this subscription did not start. Please try again shortly.' } : {}) };
        if (!live && !blocked && !wasActive) {
          await triggerLazyOnboarding(cafUser, 'first-subscription');
          await recordLedger({ type: 'SUBSCRIPTION', sourceId: subRow.id, subscriptionId: subRow.id,
            payerUserId: user.id, payerHandle: user.handle, payerLabel: user.displayName,
            recipientUserId: cafUser.id, recipientHandle: cafUser.handle,
            recipientSubaccountId: s.recipientSubaccountId || ((cafUser.whopSubaccountId && !cafUser.whopSubaccountId.startsWith('mock_sub_')) ? cafUser.whopSubaccountId : null),
            amountCents: s.priceCents, platformCutCents: s.platformCutCents,
            netCents: s.priceCents - s.platformCutCents, status: 'ACTIVE', mock: true,
            whopRef: s.subscriptionId, chatId: participant.currentChatId,
            idempotencyKey: `sub:${subRow.id}:${subRow.currentPeriodEnd?.getTime() || ''}` }).catch(() => {});
        }
        if (!blocked) await db.randomMessage.update({ where: { id: offer.id }, data: { offerStatus: 'ACCEPTED' } });
        if (!live && !blocked) await notify(cafUser.id, { type:'OFFER_ACCEPTED',
          title:`${user.displayName} accepted your $${offer.offerPriceCents/100}/month suggestion`,
          body:'They are now your subscriber — your diary DM with them is open. ',
          actorHandle: user.handle, link:`#/messages/${user.handle}` });
      }
    }
  } else if (action === 'report' || action === 'block') {
    const st = await participantState(participant);
    if (st.partner) {
      await db.randomReport.create({ data: { reporterParticipantId: participant.id, reportedParticipantId: st.partner.id, chatId: st.chat?.id || null, reason: action === 'block' ? 'Blocked from random chat' : 'Reported from random chat' } });
      if (action === 'block') {
        // Registered pair: also write a permanent Block row so the matcher
        // never re-matches them after the 24h avoid expires (Batch 1).
        if (user && st.partner.userId && st.partner.userId !== user.id) {
          await db.block.upsert({ where: { blockerId_blockedId: { blockerId: user.id, blockedId: st.partner.userId } },
            create: { blockerId: user.id, blockedId: st.partner.userId }, update: {} }).catch(() => {});
        }
        await db.participant.update({ where: { id: participant.id }, data: { avoidId: st.partner.id, avoidUntil: new Date(Date.now() + 86400000) } });
        if (participant.currentChatId) await endChat(participant.currentChatId, 'blocked', participant.id);
        await db.participant.update({ where: { id: participant.id }, data: { state: 'WAITING', wantsChat: true, queueSince: new Date() } });
      }
    }
  } else {
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  }
  if (action === 'start' || action === 'next' || action === 'skip-priority') {
    const fresh = await db.participant.findUnique({ where: { id: participant.id } }).catch(() => null);
    if (fresh && !fresh.currentChatId) await recordActivity(fresh, 'waiting', 'waiting');
  }
  await tryMatchAll();
  if (!chatSessionOwner(participant.id, clientId)) return replacedResponse(anonToken);
  const st = attachNotice(await participantState(participant), participant.id);
  return NextResponse.json({ ...shape(st, user, anonToken), crisis, ...(payment ? { payment } : {}) });
}

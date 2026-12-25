/* Cute Affections — static SPA (vanilla JS, hash routing, no build step).
   The page shell + landing render instantly from index.html; every dynamic
   thing talks to the separate API service (window.CA_API_BASE, see config.js;
   override per-load with ?api=http://localhost:3000 for local testing).
   Auth: Authorization: Bearer <localStorage ca_token>.
   Terminology (Dec 18 2026): CAFs are registered Cute Affection Friends,
   registered clients are Friends; unregistered users are Guests. Internal DB role values are
   unchanged: role 'CAF' = registered Cute Affection Friend, role 'CLIENT' = registered Friend, anonymous = Guest.
   CAF access is always free; amount at signup is optional (skip/decide later). In chat a CAF suggests
   a $10/$20/$30/$40 tier as an offer card; friend accepts/declines.
   Anonymous random chat: x-anon-token <localStorage ca_anon>, persisted from
   the anonToken field (or x-anon-token header) returned by /api/random. */
(function () {
  'use strict';

  /* ---------- config / storage ---------- */
  var qs = new URLSearchParams(location.search);
  var API_BASE = (qs.get('api') || window.CA_API_BASE || 'https://cute-affections-api.onrender.com').replace(/\/+$/, '');
  var storeMem = {};
  var store = {
    get: function (k) { try { return localStorage.getItem(k) || storeMem[k] || null; } catch (e) { return storeMem[k] || null; } },
    set: function (k, v) {
      if (v == null) delete storeMem[k]; else storeMem[k] = v;
      try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {}
    }
  };
  // Mint the Guest identity BEFORE any API call (Dec 22 self-count bug):
  // previously the first presence heartbeat and other first requests
  // raced without a token, each creating a separate Guest participant;
  // the orphan then counted as "1 online" to its own owner. One stable
  // client token, adopted by the server, means one identity per browser.
  if (!store.get('ca_anon')) {
    var anonBytes = new Uint8Array(24);
    try { crypto.getRandomValues(anonBytes); } catch (e) {
      for (var ai = 0; ai < anonBytes.length; ai++) anonBytes[ai] = Math.floor(Math.random() * 256);
    }
    store.set('ca_anon', Array.prototype.map.call(anonBytes, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join(''));
  }
  // Single active random-chat session per identity: this per-tab id claims
  // the chat; starting a New chat in another tab/device replaces this one.
  var PAYMENT_RETURN = /[#?&]payment=(tip|subscription)\b/.test(location.hash || '');
  var CHAT_CLIENT = (function () {
    try {
      var v = sessionStorage.getItem('ca_chat_client');
      if (PAYMENT_RETURN) {
        // Whop may return in a new tab: adopt the pre-checkout chat
        // client so returning does not replace/end the active chat.
        try {
          var saved = JSON.parse(localStorage.getItem('ca_checkout_return') || 'null');
          if (saved && saved.client && Date.now() - saved.at < 30 * 60000) {
            v = saved.client; sessionStorage.setItem('ca_chat_client', v);
            localStorage.setItem('ca_adult', '1');
          }
        } catch (e2) {}
      }
      if (!v) { v = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 14); sessionStorage.setItem('ca_chat_client', v); }
      return v;
    } catch (e) { return 'c' + Math.random().toString(36).slice(2, 14); }
  })();
  function goCheckout(url) {
    try { localStorage.setItem('ca_checkout_return', JSON.stringify({
      client: CHAT_CLIENT, chatId: store.get('ca_chat_id'), at: Date.now() })); } catch (e) {}
    window.location.href = url;
  }
  var app = document.getElementById('app');
  var HOME_HTML = app.innerHTML; // static landing, cached before first route render

  var me = null;            // public user object or null
  var meLoaded = false;
  var presence = null;      // {available,state,currentChatId} when logged in
  var unread = { messages: 0, notifications: 0 }; // Batch 4 badge totals (presence poll)
  var presenceTimer = null;
  var cleanups = [];        // per-route teardown (intervals, modals)
  var routeSeq = 0;
  var reloadView = null;    // current view's reload fn (subscribe/ban actions)

  try { me = JSON.parse(store.get('ca_user') || 'null'); } catch (e) { me = null; }
  if (!store.get('ca_token')) me = null;

  /* ---------- small helpers ---------- */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(c) { return '$' + ((Number(c) || 0) / 100).toFixed(2); }
  function fmtDate(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleString(); }
  function fmtDay(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleDateString(); }
  function fmtTime(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleTimeString(); }
  function badge(role, user) {
    if (user && user.placeholder) return ' <span class="badge sample" title="Sample profile — not a real person yet">Sample CAF</span>';
    if (role === 'CAF') return ' <span class="badge" title="registered Cute Affection Friend">♥ CAF</span>';
    if (role === 'ADMIN') return ' <span class="badge admin">ADMIN</span>';
    return '';
  }

  /* ---------- CAF money icons (Dec 19 2026) ----------
     Tip + Subscribe small icons BELOW a partner username, ONLY when the
     partner is a registered CAF (never Guest/ordinary Friend/self). First tap
     shows an underlined tooltip link ("Tip my time" / "Subscribe" /
     "Subscribed"); tapping that tooltip link, or tapping the icon a
     second time, opens payment/manage. */
  function idemKey() {
    try { return crypto.randomUUID(); } catch (e) {
      return 'k' + Date.now() + Math.random().toString(36).slice(2, 12);
    }
  }
  var TIP_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7v10M15 9.2c-.6-.8-1.7-1.2-3-1.2-1.7 0-3 .9-3 2.1 0 2.9 6.1 1.6 6.1 4 0 1.2-1.3 2.1-3.1 2.1-1.4 0-2.6-.5-3.2-1.4"/></svg>';
  var REVIEW_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>';
  var SUB_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M11 20s-7-4.3-9-9c-1.2-2.9.6-6 3.7-6C8 5 9.7 6.4 11 8c1.3-1.6 3-3 5.3-3 3.1 0 4.9 3.1 3.7 6-.5 1.2-1.3 2.4-2.3 3.5"/><path d="M18.5 15v6M15.5 18h6"/></svg>';
  var moneyTipSeq = 0;
  function cafMoneyIcons(partner, subscribed) {
    if (!partner || !partner.handle) return '';
    if (partner.placeholder) return '';
    if (!(partner.isCaf === true || partner.role === 'CAF')) return '';
    if (me && me.handle === partner.handle) return '';
    var subLabel = subscribed ? 'Subscribed' : 'Subscribe';
    var tipId = 'money-tip-' + (++moneyTipSeq);
    var subId = 'money-tip-' + (++moneyTipSeq);
    var reviewId = 'money-tip-' + (++moneyTipSeq);
    return '<span class="money-icons" data-money-icons>' + favBtn(partner.handle, partner.isFavorite) +
      '<span class="money-icon-wrap" data-money-wrap="tip">' +
      '<button type="button" class="money-icon" data-money-icon="tip" aria-label="Tip my time @' + esc(partner.handle) + '" aria-expanded="false" aria-controls="' + tipId + '">' +
      TIP_SVG + '</button>' +
      '<button type="button" class="money-tip" id="' + tipId + '" data-money-tip="tip" aria-label="Open tip payment for @' + esc(partner.handle) + '">Tip my time</button></span>' +
      '<span class="money-icon-wrap" data-money-wrap="subscribe">' +
      '<button type="button" class="money-icon' + (subscribed ? ' is-subscribed' : '') + '" data-money-icon="subscribe" aria-label="' + subLabel + ' @' + esc(partner.handle) + '" aria-expanded="false" aria-controls="' + subId + '">' +
      SUB_SVG + '</button>' +
      '<button type="button" class="money-tip" id="' + subId + '" data-money-tip="subscribe" aria-label="' +
      (subscribed ? 'Manage subscription to @' : 'Open subscribe payment for @') + esc(partner.handle) + '">' + subLabel + '</button></span>' +
      '<span class="money-icon-wrap" data-money-wrap="review">' +
      '<button type="button" class="money-icon" data-money-icon="review" aria-label="Review @' + esc(partner.handle) + '" aria-expanded="false" aria-controls="' + reviewId + '">' +
      REVIEW_SVG + '</button>' +
      '<button type="button" class="money-tip" id="' + reviewId + '" data-money-tip="review" aria-label="Leave a review for @' + esc(partner.handle) + '">Review CAF</button></span></span>';
  }

  var FAV_MSG = 'You have to be a registered user to be able to add a friend across the world to your favorite list.';
  var favHandles = {};
  function favBtn(handle, isFav) {
    if (!handle || (me && me.handle === handle)) return '';
    var on = isFav === true || favHandles[handle] === true;
    return '<button type="button" class="money-icon fav-icon' + (on ? ' is-fav' : '') + '" data-action="favorite" data-handle="' + esc(handle) + '" aria-pressed="' + on + '" aria-label="' + (on ? 'Remove @' : 'Add @') + esc(handle) + (on ? ' from favorites' : ' to favorites') + '" title="Favorite">' + (on ? '★' : '☆') + '</button>';
  }
  // Guest tapping ☆ on a registered Friend/CAF (owner Dec 23 2026):
  // sign up first; warn signing up may lose the current chat session,
  // but favoriting makes reconnecting easier. After signup they are
  // returned to the chat window with this person added to favorites.
  function showFavGuestMsg(handle) {
    var inChat = (location.hash || '').indexOf('#/chat') === 0;
    var bd = document.createElement('div'); bd.className = 'modal-backdrop';
    bd.innerHTML = '<div class="modal card" role="dialog" aria-modal="true"><h3 style="margin-top:0">Add to favorites</h3><p>' + FAV_MSG + '</p>' +
      (inChat
        ? '<p>Before you sign up: you might lose this current chat session. Adding ' + (handle ? '@' + esc(handle) : 'this person') + ' to your favorites will make it easier to reconnect with them in the future. After signing up, you will be returned to the chat window.</p>'
        : '<p>After signing up, ' + (handle ? '@' + esc(handle) : 'this person') + ' will be added to your favorites, so it is easier to reconnect with them in the future.</p>') +
      '<div class="row"><a class="button" href="#/signup" data-fav-signup>Sign up free</a><button type="button" class="ghost" data-fav-close>' + (inChat ? 'Stay in chat' : 'Close') + '</button></div></div>';
    document.body.appendChild(bd);
    bd.addEventListener('click', function (e) {
      if (e.target.closest('[data-fav-signup]')) {
        store.set('ca_pending_favorite', JSON.stringify({ handle: handle || null, returnChat: inChat, at: Date.now() }));
        bd.remove(); return;
      }
      if (e.target === bd || e.target.closest('[data-fav-close]')) bd.remove();
    });
  }
  // Tapping ☆ on a Guest partner: a Guest cannot be favorited or
  // tipped — they need to register as a Friend or CAF first, and only
  // CAFs can be tipped (owner Dec 23 2026).
  function favBtnGuest() {
    return '<button type="button" class="money-icon fav-icon" data-action="favorite-guest" aria-label="Add this Guest to favorites" title="Favorite">☆</button>';
  }
  function showFavGuestPartnerMsg() {
    var bd = document.createElement('div'); bd.className = 'modal-backdrop';
    bd.innerHTML = '<div class="modal card" role="dialog" aria-modal="true"><h3 style="margin-top:0">Add to favorites</h3>' +
      '<p>This person is chatting as a Guest, so they cannot be added to your favorite list yet. Tell them to register as a Friend or a CAF so they can be added as a favorite — and only CAFs can be tipped.</p>' +
      '<div class="row"><button type="button" data-fav-close>Back to chat</button></div></div>';
    document.body.appendChild(bd);
    bd.addEventListener('click', function (e) { if (e.target === bd || e.target.closest('[data-fav-close]')) bd.remove(); });
  }
  function loadFavHandles() {
    if (!me) { favHandles = {}; return; }
    api('/api/favorites').then(function (d) {
      favHandles = {}; (d.favorites || []).forEach(function (c) { favHandles[c.handle] = true; });
      document.querySelectorAll('[data-action="favorite"]').forEach(function (b) {
        var on = !!favHandles[b.getAttribute('data-handle')];
        b.textContent = on ? '★' : '☆'; b.classList.toggle('is-fav', on); b.setAttribute('aria-pressed', on);
      });
    }).catch(function () {});
  }
  /* ---------- compact chat header action icons (Dec 20 2026) ----------
     Report / Block & next / View profile as small circular icons in the
     same row below the username as the CAF tip/subscribe icons, instead
     of text buttons + safety paragraph eating vertical space. Safety
     disclosures live on consent / waiting / How it works / Rules / Terms. */
  var REPORT_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/></svg>';
  var BLOCK_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="12" r="6.5"/><path d="M5.4 7.4l9.2 9.2"/><path d="M18.5 9l3 3-3 3"/></svg>';
  var PROFILE_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M4.8 20c1.4-3.4 4-5 7.2-5s5.8 1.6 7.2 5"/></svg>';
  var SUGGEST_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12.5v-9h9L21 12l-8.5 8.5z"/><circle cx="8" cy="8" r="1.6"/></svg>';
  var LIST_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><circle cx="4" cy="6" r="1.1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.1" fill="currentColor" stroke="none"/></svg>';
  function chatActionIcons(p) {
    return '<button type="button" class="chat-icon-btn" data-chat-action="report" data-tooltip="Report" title="Report" aria-label="Report this chat">' + REPORT_SVG + '</button>' +
      '<button type="button" class="chat-icon-btn" data-chat-action="block" data-tooltip="Block &amp; next" title="Block &amp; next" aria-label="Block this person and find next">' + BLOCK_SVG + '</button>' +
      (p && p.handle
        ? '<a class="chat-icon-btn" href="' + profileHref(p.handle) + '" data-tooltip="View profile" title="View profile" aria-label="View profile of @' + esc(p.handle) + '">' + PROFILE_SVG + '</a>'
        : '');
  }
  function closeMoneyTooltips(except) {
    document.querySelectorAll('.money-icon-wrap.armed').forEach(function (wrap) {
      if (wrap !== except) {
        wrap.classList.remove('armed');
        var icon = wrap.querySelector('[data-money-icon]');
        if (icon) icon.setAttribute('aria-expanded', 'false');
      }
    });
  }
  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-money-icons]')) closeMoneyTooltips(null);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMoneyTooltips(null);
  });
  function wireMoneyIcons(root, partner, opts) {
    opts = opts || {};
    if (!root || root.dataset.moneyWired) return;
    root.dataset.moneyWired = '1';
    function openMoneyPayment(kind) {
      closeMoneyTooltips(null);
      if (kind === 'tip') { openTipModal(partner, opts.chatId || null); return; }
      if (kind === 'review') { openCafReviewModal(partner, opts.chatId || null); return; }
      if (opts.subscribed) { openManageSubModal(partner, opts.onDone, opts.onError); return; }
      if (!me) { location.hash = '#/signup'; return; }
      // P0: partner shapes carry no amount; the payment sheet fetches it
      // from the authenticated quote endpoint after this Subscribe tap.
      openSubscribeModal(partner, opts.onDone, opts.onError, opts.onAsk);
    }
    root.addEventListener('click', function (e) {
      var tipLink = e.target.closest('[data-money-tip]');
      if (tipLink) {
        e.preventDefault(); e.stopPropagation();
        openMoneyPayment(tipLink.getAttribute('data-money-tip'));
        return;
      }
      var btn = e.target.closest('[data-money-icon]');
      if (!btn) return;
      e.preventDefault(); e.stopPropagation();
      var wrap = btn.closest('[data-money-wrap]');
      if (!wrap.classList.contains('armed')) {
        closeMoneyTooltips(wrap);
        wrap.classList.add('armed'); btn.setAttribute('aria-expanded', 'true');
        return; // first tap: underlined tooltip link only, no payment
      }
      openMoneyPayment(btn.getAttribute('data-money-icon'));
    });
  }

  function avatar(user, size) {
    size = size || 44;
    var data = user && user.avatarData;
    if (typeof data === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) {
      return '<img class="avatar avatar-img" src="' + data + '" alt="" width="' + size + '" height="' + size +
        '" style="width:' + size + 'px;height:' + size + 'px">';
    }
    var initials = String((user && (user.displayName || user.handle)) || '?').slice(0, 2).toUpperCase();
    return '<span class="avatar" style="width:' + size + 'px;height:' + size + 'px;font-size:' + Math.round(size * 0.36) + 'px" aria-hidden="true">' + esc(initials) + '</span>';
  }
  function profileHref(handle) { return '#/u/' + encodeURIComponent(handle || ''); }
  function asArray(data, keys) {
    if (Array.isArray(data)) return data;
    if (!data) return [];
    for (var i = 0; i < keys.length; i++) if (Array.isArray(data[keys[i]])) return data[keys[i]];
    return [];
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /* Contact filter mirror (server is authoritative; context audit Dec 22
     2026): email, phone (digits/spaced/spelled/mixed), link, @handle and
     distinctive platform names are clear and deleted immediately.
     Ambiguous everyday words (snap, signal, zoom, threads, messenger,
     discord, ig/fb/insta, beacons) need contact/platform context —
     "traffic signal" / "messenger bag" / "zoom in" pass, "snap me" /
     "on signal" / "zoom call" are deleted. Spaced spellings are evasion. */
  var DELETED_NOTICE = "Message deleted: contact details and other platforms aren't allowed here.";
  function checkContactClient(text) {
    var t = String(text || ''), lower = t.toLowerCase();
    if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t)) return true;
    var linkText = t.replace(/https?:\/\/(?:www\.)?cuteyea\.com\S*/gi, ' ')
      .replace(/\b(?:www\.)?cuteyea\.com\b/gi, ' ');
    if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|app|link|gg)\b)/i.test(linkText)) return true;
    if (/\bx\.com\b/i.test(lower)) return true;
    if (/\b(whatsapp|telegram|snapchat|instagram|facebook|tiktok|kik|wechat|viber|imessage|facetime|skype|twitter|youtube|twitch|reddit|pinterest|linkedin|cashapp|venmo|zelle|paypal|onlyfans|fansly|patreon|linktree)\b/i.test(lower)) return true;
    var AMB = 'snap|insta|ig|fb|signal|threads|zoom|messenger|discord|beacons';
    var ambRe = new RegExp('\\b(?:on|via|through|add me on|message me on|msg me on|dm me on|find me on|join(?: me| us)? on|my|join my)\\s+(?:the\\s+)?(?:' + AMB + ')\\b' +
      '|\\b(?:snap|signal|zoom)\\s+me\\b' +
      '|\\b(?:' + AMB + ')\\s+(?:handle|username|account|link|page|server|profile)\\b' +
      '|\\bzoom\\s+(?:call|meeting|link)\\b|\\bjoin\\s+(?:my\\s+)?discord\\b', 'i');
    if (ambRe.test(lower)) return true;
    var spaced = ['whatsapp','telegram','snapchat','instagram','facebook','tiktok','kik','wechat','viber','imessage','facetime','skype','twitter','youtube','twitch','reddit','pinterest','linkedin','cashapp','venmo','zelle','paypal','onlyfans','fansly','patreon','linktree','snap','signal','threads','zoom','messenger','discord','beacons'];
    for (var i = 0; i < spaced.length; i++) {
      if (new RegExp('\\b' + spaced[i].split('').join('[\\s._-]+') + '\\b', 'i').test(lower)) return true;
    }
    var compact = lower.replace(/[^a-z]/g, '');
    var names = ['whatsapp','telegram','instagram','snapchat','facebook','tiktok','linktree','onlyfans','cashapp','facetime','imessage'];
    for (var k = 0; k < names.length; k++) if (compact.indexOf(names[k]) >= 0) return true;
    var handle = t.match(/(?:^|\s)@([a-z0-9_.]{3,})/i);
    if (handle && !/^(home|work|school|church|office|noon|night|once|last|first|all|the|you|me)$/i.test(handle[1])) return true;
    var runs = t.match(/\+?[\d][\d\s().-]{5,}\d/g) || [];
    for (var j = 0; j < runs.length; j++) if ((runs[j].match(/\d/g) || []).length >= 7) return true;
    var WORDS = {zero:1,oh:1,o:1,one:1,two:1,three:1,four:1,five:1,six:1,seven:1,eight:1,nine:1,ten:1};
    var tokens = lower.replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean), run = 0, maxRun = 0;
    tokens.forEach(function (tok) { if (WORDS[tok]) { run++; if (run > maxRun) maxRun = run; } else run = 0; });
    if (maxRun >= 7) return true;
    var mixed = lower.match(/(\b\d\b|\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)[\s,-]*/g) || [];
    if (mixed.join(' ').split(/\s+/).filter(Boolean).length >= 10) return true;
    return false;
  }
  /* Crisis card (Batch 1, Dec 18 2026; context audit Dec 22): sender-only,
     gentle, dismissible. Client patterns mirror src/lib/filter.js
     crisisCheck for instant display; the server also returns crisis:true
     on send so the card shows even if the lists ever differ. Message is
     still delivered; no diagnosis or counselling — just 988 / local
     emergency. Everyday phrases stay silent: "suicide prevention walk",
     "can't go on vacation", "hurt myself at the gym". */
  var CRISIS_PATTERNS = [
    /\bkill(ing)? myself\b/, /\bend(ing)? my (own )?life\b/,
    /\btak(e|ing) my own life\b/,
    /\bsuicid(e|al)\b(?!\s+(prevention|awareness|education|walk|news|article|book|movie|song)\b)/,
    /\b(want|wishing|wish) (to die|i (was|were) dead)\b/,
    /\bwant(ed)? to die\b/, /\bwanna die\b/,
    /\bdon'?t want to (live|be alive)\b/, /\bdo not want to (live|be alive)\b/,
    /\bhurt(ing)? myself\b(?!\s+(at|in the|on the|on a|while|playing|lifting|running|working|by accident|accidentally)\b)/,
    /\bharm(ing)? myself\b/,
    /\bself[-\s]?harm(ing)?\b(?!\s+(prevention|awareness|education)\b)/,
    /\bno reason to live\b/, /\bnothing to live for\b/,
    /\bbetter off dead\b/, /\bbetter off without me\b/,
    /\bend(ing)? it all(?![-\w])/, /\bwant to end it\b/,
    /\bcan'?t go on(?!\s+(stage|vacation|holiday|tour|the trip|a trip|the tour|the ride|the show|the programme|the program)\b)/,
    /\bcan ?not go on(?!\s+(stage|vacation|holiday|tour|the trip|a trip|the tour|the ride|the show|the programme|the program)\b)/
  ];
  function checkCrisisClient(text) {
    var t = String(text || '').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ');
    return CRISIS_PATTERNS.some(function (re) { return re.test(t); });
  }
  function showCrisisCard() {
    if (document.getElementById('crisis-card')) return;
    var card = document.createElement('div');
    card.id = 'crisis-card';
    card.className = 'crisis-card';
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-label', 'Support resources');
    card.innerHTML =
      '<p class="crisis-text">You matter. If you\'re thinking of harming yourself, please call or text 988 (US) now, or your local emergency number. You\'re not alone.</p>' +
      '<div class="crisis-actions">' +
      '<a class="button crisis-call" href="tel:988">Call or text 988</a>' +
      '<button type="button" class="ghost crisis-dismiss">Dismiss</button></div>';
    document.body.appendChild(card);
    card.querySelector('.crisis-dismiss').addEventListener('click', function () { card.remove(); });
    var call = card.querySelector('.crisis-call');
    if (call) call.focus({ preventScroll: true });
  }
  function onCleanup(fn) { cleanups.push(fn); }
  function runCleanups() { cleanups.forEach(function (fn) { try { fn(); } catch (e) {} }); cleanups = []; }

  /* ---------- API ---------- */
  // Cold-start resilience (owner order Dec 20 2026): the free API sleeps
  // after ~15 min idle and after every deploy restart, and a cold wake can
  // take ~a minute. Users must never see a waking/server error for that:
  //  1. Page load (and app-return) immediately pings /api/health so the
  //     wake starts before the user taps anything.
  //  2. Every API call first waits for health (shared promise) if the API
  //     has not answered recently, then sends — so non-idempotent POSTs
  //     (signup, message, tip) are never fired into a sleeping server.
  //  3. Transient failures (network, timeout, 502/503/504 from the host
  //     proxy while it restarts) auto-retry with backoff for up to ~90s.
  //     Network retries only for safe/idempotent calls; 502/503/504 means
  //     the request never reached the app, so those retry for any call.
  //  4. Only after the full window does a gentle connection message show.
  var WAKE_WINDOW_MS = 90000;
  var apiAwakeAt = 0;      // last time the API answered anything
  var wakePromise = null;  // shared in-flight health wait
  function gentleConnError(cause, status) {
    var err = new Error('Connection is taking longer than usual. Please check your connection, then try again.');
    err.network = true; err.cause = cause || null; if (status) err.status = status;
    return err;
  }
  // Bounded fetch even where AbortController is missing/broken (older
  // Firefox): race the request against a timer so Connecting can never
  // hang forever waiting on a fetch that never settles.
  function fetchWithTimeout(url, opts, timeoutMs) {
    opts = opts || {};
    var ctrl = null;
    try { if ('AbortController' in window) ctrl = new AbortController(); } catch (e) {}
    if (ctrl) opts.signal = ctrl.signal;
    var timer = null;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        var err = new Error('Request timed out'); err.timeout = true; reject(err);
      }, timeoutMs);
    });
    return Promise.race([fetch(url, opts), timeout]).then(function (r) {
      clearTimeout(timer); return r;
    }, function (e) { clearTimeout(timer); throw e; });
  }
  function pingHealth(timeoutMs) {
    return fetchWithTimeout(API_BASE + '/api/health', { method: 'GET', cache: 'no-store' }, timeoutMs)
      .then(function (r) {
        if (r.ok) { apiAwakeAt = Date.now(); return true; }
        return false;
      }, function () { return false; });
  }
  // Wait until the API answers health, up to deadline. Resolves true/false.
  function ensureAwake(deadline, onRetry, started) {
    if (Date.now() - apiAwakeAt < 45000) return Promise.resolve(true);
    if (!wakePromise) {
      var n = 0, loopDeadline = deadline;
      wakePromise = (function loop() {
        var remaining = loopDeadline - Date.now();
        if (remaining <= 0) { wakePromise = null; return Promise.resolve(false); }
        return pingHealth(Math.min(8000, remaining)).then(function (ok) {
          if (ok) { wakePromise = null; return true; }
          if (Date.now() >= loopDeadline) { wakePromise = null; return false; }
          n++;
          return sleep(Math.min(1500 + n * 500, 3000)).then(loop);
        });
      })();
    }
    // Each caller keeps its OWN deadline + status updates even when it
    // joins a shared wake started earlier (e.g. the 90s page-load wake):
    // a slide-to-start with a 20s budget must not hang for 90s.
    var ticks = 0, ticker = null;
    if (onRetry) ticker = setInterval(function () {
      ticks++; onRetry(ticks, Math.round((Date.now() - (started || Date.now())) / 1000));
    }, 1000);
    return Promise.race([
      wakePromise,
      sleep(Math.max(0, deadline - Date.now())).then(function () { return false; })
    ]).then(function (ok) {
      if (ticker) clearInterval(ticker);
      return ok || (Date.now() - apiAwakeAt < 45000);
    });
  }
  // Fire-and-forget wake on load / app return.
  function wakeApi() {
    if (Date.now() - apiAwakeAt < 45000) return;
    ensureAwake(Date.now() + WAKE_WINDOW_MS).catch(function () {});
  }
  function safeToRetryNetwork(path, method, opts) {
    if (opts.idempotent || method === 'GET') return true;
    if (path === '/api/presence') return true;
    if (path === '/api/random') {
      var a = opts.body && opts.body.action;
      return a !== 'message' && a !== 'suggest';
    }
    return path === '/api/auth/login' || path === '/api/auth/forgot-password' ||
      path === '/api/auth/resend-verification' || path === '/api/notifications';
  }
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var started = Date.now();
    var deadline = started + (opts.wakeMs || WAKE_WINDOW_MS);
    var maxRetries = opts.retries != null ? opts.retries : Infinity;
    var slowTimer = null;
    if (opts.onSlow) slowTimer = setTimeout(function () { opts.onSlow(); }, 2500);
    function done(d) { if (slowTimer) clearTimeout(slowTimer); return d; }
    function fail(e) { if (slowTimer) clearTimeout(slowTimer); throw e; }

    function attempt(n, retried401) {
      var headers = { 'x-chat-client': CHAT_CLIENT };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      var token = store.get('ca_token');
      if (token) headers['Authorization'] = 'Bearer ' + token;
      var anon = store.get('ca_anon');
      if (anon) headers['x-anon-token'] = anon;
      var remaining = Math.max(1000, deadline - Date.now());
      var timeout = Math.min(opts.timeout || 25000, remaining);
      return fetchWithTimeout(API_BASE + path, {
        method: method, headers: headers, cache: 'no-store',
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      }, timeout).then(function (r) {
        var anonHeader = r.headers.get('x-anon-token');
        // Never overwrite an existing Guest identity with a different
        // token from a racing response — the orphaned participant would
        // count as another person online to this same browser.
        if (anonHeader && !store.get('ca_anon')) store.set('ca_anon', anonHeader);
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (data && (data.anonToken || data.anon_token) && !store.get('ca_anon')) {
            store.set('ca_anon', data.anonToken || data.anon_token);
          }
          if (data && (data.token || data.sessionToken || data.accessToken)) {
            store.set('ca_token', data.token || data.sessionToken || data.accessToken);
          }
          if (r.ok) { apiAwakeAt = Date.now(); return data; }
          if (r.status === 502 || r.status === 503 || r.status === 504) {
            apiAwakeAt = 0; // host proxy: app restarting/asleep, request not processed
            if (n < maxRetries && Date.now() < deadline) return backoff(n);
            throw gentleConnError(null, r.status);
          }
          apiAwakeAt = Date.now(); // any real app answer means it is up
          var err = new Error((data && data.error) || ('Request failed (' + r.status + ')'));
          err.status = r.status;
          err.data = data;
          if (r.status === 401 && token && !retried401 && path.indexOf('/api/auth/') !== 0) {
            clearAuth();
            return attempt(n, true);
          }
          throw err;
        });
      }, function (netErr) {
        apiAwakeAt = 0;
        if (safeToRetryNetwork(path, method, opts) && n < maxRetries && Date.now() < deadline) return backoff(n);
        throw gentleConnError(netErr);
      });
      function backoff(n2) {
        if (opts.onRetry) opts.onRetry(n2 + 1, Math.round((Date.now() - started) / 1000));
        // Re-wait for health before the next attempt (shared promise).
        return sleep(Math.min(1200 + n2 * 600, 3000))
          .then(function () { return ensureAwake(deadline, opts.onRetry, started); })
          .then(function () {
            if (Date.now() >= deadline) throw gentleConnError(null);
            return attempt(n2 + 1, retried401);
          });
      }
    }
    var work = opts.noWake ? attempt(0, false)
      : ensureAwake(deadline, opts.onRetry, started).then(function (awake) {
          if (!awake && !safeToRetryNetwork(path, method, opts)) throw gentleConnError(null);
          return attempt(0, false);
        });
    // Hard cap: retries/body-reads can never outlive the caller's budget
    // by more than a grace second — the UI always gets an answer or a
    // gentle error it can reset from (Firefox hang, owner Dec 22).
    return Promise.race([
      work,
      sleep(Math.max(1000, deadline - Date.now()) + 1000).then(function () { throw gentleConnError(null); })
    ]).then(done, fail);
  }
  function loadApi(path, opts) {
    opts = opts || {};
    return api(path, { timeout: opts.timeout || 25000, retries: opts.retries, wakeMs: opts.wakeMs, onRetry: opts.onRetry });
  }
  function post(path, body, opts) {
    opts = opts || {};
    return api(path, { method: 'POST', body: body || {}, timeout: opts.timeout, retries: opts.retries,
      wakeMs: opts.wakeMs, noWake: opts.noWake, idempotent: opts.idempotent,
      onRetry: opts.onRetry, onSlow: opts.onSlow });
  }

  /* ---------- auth state / nav / presence ---------- */
  function setMe(user) {
    me = user || null; meLoaded = true;
    if (me) {
      store.set('ca_user', JSON.stringify({
        id: me.id, handle: me.handle, displayName: me.displayName, role: me.role, status: me.status,
        emailVerified: me.emailVerified
      }));
    } else store.set('ca_user', null);
    renderNav(); loadFavHandles();
  }
  function clearAuth() {
    store.set('ca_token', null); store.set('ca_user', null);
    me = null; presence = null; unread = { messages: 0, notifications: 0 };
    stopPresence(); renderNav();
  }
  /* ---------- unread badges (Batch 4) ----------
     Subs tab badge = unread diary/random messages; Profile tab badge +
     topbar bell = unread notifications; envelope = unread messages.
     Counts ride the presence heartbeat poll — no push/email yet. */
  function badgeText(n) { return n > 99 ? '99+' : String(n); }
  function setBadge(id, n) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = !(n > 0);
    el.textContent = n > 0 ? badgeText(n) : '';
  }
  function renderBadges() {
    setBadge('badge-subs', me ? unread.messages : 0);
    setBadge('badge-profile', me ? unread.notifications : 0);
    setBadge('badge-bell', me ? unread.notifications : 0);
    setBadge('badge-envelope', me ? unread.messages : 0);
    document.querySelectorAll('[data-notif-badge]').forEach(function (el) {
      var n = me ? unread.notifications : 0;
      el.hidden = !(n > 0);
      el.textContent = n > 0 ? badgeText(n) + ' unread' : '';
    });
    document.querySelectorAll('[data-conv-badge]').forEach(function (el) {
      var n = me ? unread.messages : 0;
      el.hidden = !(n > 0);
      el.textContent = n > 0 ? badgeText(n) + ' unread' : '';
    });
  }
  function applyBadgeCounts(d) {
    if (!d) return;
    var changed = false;
    if (typeof d.unreadMessages === 'number' && d.unreadMessages !== unread.messages) {
      unread.messages = d.unreadMessages; changed = true;
    }
    if (typeof d.unreadNotifications === 'number' && d.unreadNotifications !== unread.notifications) {
      unread.notifications = d.unreadNotifications; changed = true;
    }
    if (typeof d.totalUnread === 'number' && d.totalUnread !== unread.messages) {
      unread.messages = d.totalUnread; changed = true;
    }
    if (changed) renderBadges();
  }
  function fetchMe() {
    if (!store.get('ca_token')) { me = null; meLoaded = true; renderNav(); return Promise.resolve(null); }
    return loadApi('/api/me').then(function (data) {
      var user = data && (data.user || (data.handle ? data : null));
      if (user) { setMe(user); startPresence(); }
      else { clearAuth(); meLoaded = true; }
      return me;
    }).catch(function (e) {
      meLoaded = true;
      if (e.status === 401) clearAuth(); // keep cached nav on network failure
      return me;
    });
  }
  /* Verify-email banner (Batch 2): soft gate — shown to signed-in users
     whose email is unverified (emailVerified === false; older cached
     sessions without the field wait for fetchMe). Never blocks the app. */
  function renderVerifyBanner() {
    var existing = document.getElementById('verify-banner');
    if (!me || me.emailVerified !== false) { if (existing) existing.remove(); return; }
    if (existing) {
      var t = existing.querySelector('.verify-banner-text');
      if (t && me.email && t.textContent.indexOf(me.email) < 0) {
        t.innerHTML = 'Please verify your email (<b>' + esc(me.email) + '</b>) — tap Resend and open the link we send you. You can keep using cuteyea meanwhile.';
      }
      return;
    }
    var bar = document.createElement('div');
    bar.id = 'verify-banner';
    bar.className = 'verify-banner';
    bar.setAttribute('role', 'status');
    bar.innerHTML =
      '<span class="verify-banner-text">Please verify your email' +
      (me.email ? ' (<b>' + esc(me.email) + '</b>)' : '') +
      ' — tap Resend and open the link we send you. You can keep using cuteyea meanwhile.</span>' +
      '<button type="button" class="ghost verify-resend">Resend</button>' +
      '<span class="verify-banner-status" aria-live="polite"></span>';
    var shell = document.querySelector('.app-shell');
    var topbar = document.querySelector('.topbar');
    if (shell && topbar && topbar.parentNode === shell) shell.insertBefore(bar, topbar.nextSibling);
    else document.body.insertBefore(bar, document.body.firstChild);
    var btn = bar.querySelector('.verify-resend');
    var status = bar.querySelector('.verify-banner-status');
    btn.addEventListener('click', function () {
      btn.disabled = true; status.textContent = 'Sending…';
      post('/api/auth/resend-verification', {}, { timeout: 75000 }).then(function (d) {
        status.textContent = d && d.alreadyVerified
          ? 'Already verified — thank you!'
          : 'Sent — check your inbox (and spam folder).';
        if (d && d.alreadyVerified && me) { me.emailVerified = true; setMe(me); }
        btn.disabled = false;
      }).catch(function (err) {
        status.textContent = err.message;
        btn.disabled = false;
      });
    });
  }
  function renderNav() {
    if (typeof syncBackCurrent === 'function') syncBackCurrent();
    renderVerifyBanner();
    var el = document.getElementById('nav-auth');
    var tab = document.getElementById('tab-profile');
    var tabLabel = document.getElementById('tab-profile-label');
    if (tab) {
      tab.setAttribute('href', me ? profileHref(me.handle) : '#/login');
      if (tabLabel) tabLabel.textContent = me ? '@' + me.handle : 'Profile';
    }
    if (!el) return;
    if (me) {
      el.innerHTML =
        '<span id="nav-presence"></span>' +
        '<a class="nav-icon" href="#/notifications" aria-label="Notifications">🔔<span class="nav-badge" id="badge-bell" hidden></span></a>' +
        '<a class="nav-icon" href="#/messages" aria-label="Messages">✉<span class="nav-badge" id="badge-envelope" hidden></span></a>' +
        (me.role === 'ADMIN' ? '<a href="#/admin">Admin</a>' : '') +
        '<button class="ghost" data-action="logout">Log out</button>';
      renderPresence();
      renderBadges();
    } else {
      el.innerHTML = '<a class="button nav-login" href="#/login">Log in</a><a class="button" href="#/signup">Sign up</a>';
    }
  }
  function renderPresence() {
    var el = document.getElementById('nav-presence');
    if (!el || !me) return;
    if (!presence) { el.innerHTML = ''; return; }
    el.innerHTML =
      '<button class="ghost presence-btn" data-action="presence-toggle" title="Available for random chats — tap to toggle" aria-pressed="' + !!presence.available + '">' +
      (presence.available ? '● Available' : '○ Go available') + '</button>' +
      (presence.currentChatId ? ' <a class="button" href="#/chat">Open chat</a>' : '');
  }
  function startPresence() {
    if (!me || presenceTimer) return;
    api('/api/presence', { timeout: 15000, wakeMs: 30000 }).then(function (d) {
      if (d && d.loggedIn) { presence = d; renderPresence(); applyBadgeCounts(d); }
    }).catch(function () {});
    presenceTimer = setInterval(function () {
      if (!me) return;
      post('/api/presence', { heartbeat: true }, { timeout: 10000, wakeMs: 20000 }).then(function (d) {
        if (d && presence) { presence = Object.assign({}, presence, d); renderPresence(); }
        applyBadgeCounts(d); // badge poll rides the existing heartbeat
      }).catch(function () {});
    }, 8000);
  }
  function stopPresence() { if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; } }
  // Returning from another app: heartbeat immediately (timers were suspended).
  function resumePresence() {
    if (!me || (document.visibilityState && document.visibilityState !== 'visible')) return;
    post('/api/presence', { heartbeat: true }, { timeout: 10000, wakeMs: 20000 }).then(function (d) {
      if (d && presence) { presence = Object.assign({}, presence, d); renderPresence(); }
      applyBadgeCounts(d);
    }).catch(function () {});
  }
  document.addEventListener('visibilitychange', resumePresence);
  window.addEventListener('focus', resumePresence);
  window.addEventListener('online', resumePresence);
  window.addEventListener('pageshow', resumePresence);

  /* ---------- shared fragments ---------- */
  function connectingCard(what) {
    return '<div class="card waking"><div class="spinner" aria-hidden="true"></div>' +
      '<p><b>Connecting…</b></p>' +
      '<p class="muted">Loading ' + esc(what) + '.</p>' +
      '<p class="muted status-line" data-connect-status></p></div>';
  }
  function errorCard(message) {
    return '<div class="card"><p class="error">' + esc(message) + '</p>' +
      '<button data-action="retry-view">Try again</button></div>';
  }
  function cafSubCount(c) {
    if (c.subscriberCount != null) return c.subscriberCount;
    if (c.activeSubscribers != null) return c.activeSubscribers;
    if (Array.isArray(c.subsAsCaf)) return c.subsAsCaf.length;
    return null;
  }
  function cafCard(c, directory) {
    var subs = cafSubCount(c);
    return '<div class="card"><div class="row">' + avatar(c) + '<div>' +
       '<a href="' + profileHref(c.handle) + '"><b>' + esc(c.displayName) + '</b></a>' + badge(c.role || 'CAF', c) + (c.placeholder ? '' : favBtn(c.handle, c.isFavorite)) +
      '<div class="muted">@' + esc(c.handle) + ((c.online && !c.placeholder) ? ' · <span class="online-now"><span class="online-dot" aria-hidden="true"></span>Online</span>' : (directory ? '' : ' · ' + esc(c.timezone || ''))) + '</div></div></div>' +
      '<p>' + esc(c.bio || '') + '</p>' +
      (directory
        ? '<p class="muted">' + esc(c.timezone || '') + ' · ' + esc(c.languages || '') + '<br>' + esc(c.styleTags || '') +
          '<br>Replies: ' + esc(c.replyWindows || '') + '<br>' + esc(c.availability || '') + '</p>' +
          (c.placeholder
            ? '<p class="muted">Sample profile — shows what a CAF looks like. Real CAFs are joining soon.</p>'
            : '<p><b>Free to chat</b></p>') +
          '<a class="button" href="' + profileHref(c.handle) + '">View profile</a>'
        : '<p class="muted">' + esc(c.styleTags || '') + ' · ' + esc(c.languages || '') + '</p>' +
          (c.placeholder
            ? '<p class="muted">Sample profile — real CAFs are joining soon.</p>'
            : '<p><b>Free to chat</b> · replies ' + esc(c.replyWindows || '') + '</p>')) +
      '</div>';
  }
  function likeCount(p) {
    if (p.likeCount != null) return p.likeCount;
    if (p.likesCount != null) return p.likesCount;
    if (Array.isArray(p.likes)) return p.likes.length;
    return 0;
  }
  function postLiked(p) {
    if (typeof p.likedByMe === 'boolean') return p.likedByMe;
    if (typeof p.liked === 'boolean') return p.liked;
    if (me && Array.isArray(p.likes)) return p.likes.some(function (l) { return l.userId === me.id; });
    return false;
  }
  function followBtn(handle, following) {
    return '<button class="ghost" data-action="follow" data-handle="' + esc(handle) + '">' +
      (following ? 'Following' : 'Follow') + '</button>';
  }
  function postCard(p, withAuthor) {
    var author = p.author || {};
    var head = withAuthor
      ? '<div class="row">' + avatar(author) + '<div>' +
        '<a href="' + profileHref(author.handle) + '"><b>' + esc(author.displayName) + '</b></a>' + badge(author.role, author) +
        '<div class="muted">@' + esc(author.handle) + ' · ' + esc(fmtDate(p.createdAt)) + '</div></div>' +
        '<span class="spacer"></span>' +
        (me && author.handle && author.handle !== me.handle
          ? followBtn(author.handle, !!(p.following != null ? p.following : author.following)) : '') +
        '</div>'
      : '<div class="muted">' + esc(fmtDate(p.createdAt)) + '</div>';
    var liked = postLiked(p), count = likeCount(p);
    return '<article class="card">' + head + '<p>' + esc(p.body) + '</p>' +
      '<button class="ghost" data-action="like" data-post-id="' + esc(p.id) + '" data-liked="' + (liked ? '1' : '') +
      '" data-count="' + count + '">' + (liked ? '♥' : '♡') + ' ' + count + '</button></article>';
  }
  function reportBlock(handle) {
    return '<button class="ghost" data-action="report-user" data-handle="' + esc(handle) + '">Report</button> ' +
      '<button class="ghost" data-action="block-user" data-handle="' + esc(handle) + '">Block</button> ' +
      '<span data-report-result></span>';
  }

  /* ---------- home ---------- */
  function loadHomeCafs(seq) {
    var grid = document.getElementById('caf-grid');
    if (!grid) return;
    loadApi('/api/cafs', { onRetry: function (n, secs) {
      var s = grid.querySelector('[data-connect-status]');
      if (s) s.textContent = 'Connecting… (' + secs + 's)';
    } }).then(function (data) {
      if (seq !== routeSeq) return;
      var cafs = asArray(data, ['cafs', 'users', 'items']).slice(0, 6);
      grid.innerHTML = cafs.length
        ? cafs.map(function (c) { return cafCard(c, false); }).join('')
        : '<div class="card" style="grid-column:1/-1">No registered Cute Affection Friends yet — be the first: <a href="#/signup">sign up as a CAF</a>.</div>';
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      grid.innerHTML = '<div class="card waking" style="grid-column:1/-1"><p class="error">' + esc(e.message) + '</p>' +
        '<button data-action="retry-cafs">Try again</button></div>';
    });
  }
  /* Homepage intro (owner Dec 22 correction): chat-buddy description
     + one-life line fully hidden on landing — only "read more" shows.
     Tap expands full text in smaller fancy border box; "read less" hides. */
  function wireHomeDesc() {
    document.querySelectorAll('[data-home-more]').forEach(function (btn) {
      if (btn.dataset.wired) return;
      btn.dataset.wired = '1';
      var intro = document.getElementById(btn.getAttribute('aria-controls'));
      if (!intro) return;
      btn.addEventListener('click', function () {
        intro.hidden = !intro.hidden;
        var collapsed = intro.hidden;
        btn.textContent = collapsed ? 'read more' : 'read less';
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      });
    });
  }
  /* Live online count (owner Dec 20 2026): know people are online
     BEFORE tapping Start chatting. Counts only, no identities; Host
     counted separately from people. Heartbeat+refresh every 5s so a
     second visitor sees the first person online (Dec 22 bug).
     Homepage/gate only — never waiting/chat (owner Dec 22). */
  function wireOnlineCount(el) {
    if (!el) return;
    // Nothing displays until someone else is online (owner Dec 22).
    el.className = 'online-count';
    el.hidden = true;
    el.innerHTML = '';
    var stopped = false;
    function render(d) {
      var on = (d && d.online) || {};
      var total = Number(on.total) || 0;
      if (!total) {
        el.hidden = true;
        el.innerHTML = '';
        return;
      }
      var inChat = Number(d && d.inChat);
      if (!isFinite(inChat)) {
        // Older API fallback: people in chats ≈ 2 per active chat,
        // capped at the self-excluded online total.
        inChat = Math.min(total, (Number(d && d.activeChats) || 0) * 2);
      }
      inChat = Math.max(0, Math.min(total, inChat));
      el.className = 'online-count';
      el.hidden = false;
      el.innerHTML = '<span class="online-dot" aria-hidden="true"></span><span>' +
        total + ' online, ' + inChat + ' in a chat</span>';
    }
    function tick() {
      if (stopped) return;
      if (!document.body.contains(el)) { stopped = true; clearInterval(timer); return; }
      // POST = browsing heartbeat + counts: a Guest on the homepage is
      // online (visible to the next visitor) before tapping Start, and
      // self-exclusion means they never count themselves.
      post('/api/presence/online', {}, { timeout: 15000, wakeMs: 60000 }).then(render).catch(function () {});
    }
    tick();
    var timer = setInterval(tick, 5000);
    onCleanup(function () { stopped = true; clearInterval(timer); });
  }
  /* Sample reviews carousel (owner Dec 21 2026): slow auto-scroll
     marquee until the visitor swipes, scrolls or clicks a dot — then
     manual control only (snap + dots). Sample reviews, not real users. */
  function starsHtml(rating) {
    var r = Math.max(0, Math.min(5, Number(rating) || 0));
    return '<span class="review-stars" aria-label="' + r + ' out of 5 stars">' +
      '★★★★★'.slice(0, r) + '<span class="review-stars-off">' + '★★★★★'.slice(r) + '</span></span>';
  }
  function realReviewCard(r) {
    var initial = String(r.name || '?').trim().slice(0, 1).toUpperCase() || '?';
    return '<article class="review-card">' +
      '<p class="review-quote">&ldquo;' + esc(r.body) + '&rdquo;</p>' +
      starsHtml(r.rating) +
      '<p class="review-who"><span class="review-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
      '<span><b>' + esc(r.name) + '</b><span class="badge user-review">User review</span></span></p></article>';
  }
  function wireReviews() {
    var track = document.getElementById('reviews-track');
    var dotsWrap = document.getElementById('reviews-dots');
    if (!track || !dotsWrap || track.dataset.wired) return;
    track.dataset.wired = '1';
    var sampleHtml = Array.prototype.slice.call(track.querySelectorAll('.review-card'))
      .map(function (c) { return c.outerHTML; });
    var cards = [], dots = [];
    var manual = false, raf = 0, dir = 1, last = 0, visible = true, pos = 0;
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    function buildDots() {
      dotsWrap.innerHTML = '';
      dots = cards.map(function (card, i) {
        var d = document.createElement('button');
        d.type = 'button'; d.className = 'reviews-dot' + (i === 0 ? ' is-active' : '');
        d.setAttribute('aria-label', 'Show review ' + (i + 1) + ' of ' + cards.length);
        d.addEventListener('click', function () {
          goManual();
          track.scrollTo({ left: card.offsetLeft - (track.clientWidth - card.clientWidth) / 2, behavior: 'smooth' });
        });
        dotsWrap.appendChild(d);
        return d;
      });
    }
    function refreshCards() {
      cards = Array.prototype.slice.call(track.querySelectorAll('.review-card'));
      buildDots();
    }
    function activeIndex() {
      var center = track.scrollLeft + track.clientWidth / 2, best = 0, bestDist = Infinity;
      cards.forEach(function (card, i) {
        var dist = Math.abs(card.offsetLeft + card.clientWidth / 2 - center);
        if (dist < bestDist) { bestDist = dist; best = i; }
      });
      return best;
    }
    var scrollTick = false;
    track.addEventListener('scroll', function () {
      if (scrollTick) return; scrollTick = true;
      requestAnimationFrame(function () {
        scrollTick = false;
        var i = activeIndex();
        dots.forEach(function (d, j) { d.classList.toggle('is-active', j === i); });
      });
    }, { passive: true });
    function goManual() {
      if (manual) return;
      manual = true;
      track.classList.add('is-manual');
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    ['pointerdown', 'touchstart', 'wheel'].forEach(function (ev) {
      track.addEventListener(ev, goManual, { passive: true });
    });
    track.addEventListener('keydown', goManual);
    var observer = null;
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(function (entries) {
        visible = entries[0] && entries[0].isIntersecting;
      }, { threshold: 0.15 });
      observer.observe(track);
    }
    function step(ts) {
      if (manual || !document.body.contains(track)) return;
      raf = requestAnimationFrame(step);
      if (!visible || document.hidden) { last = ts; return; }
      if (!last) last = ts;
      var dt = Math.min(64, ts - last); last = ts;
      var max = track.scrollWidth - track.clientWidth;
      if (max <= 0) return;
      // Keep a float position: sub-pixel scrollLeft increments round
      // back to the same integer and the drift would never move.
      pos += dir * 0.028 * dt; // ~28px/s slow drift
      if (pos >= max) { pos = max; dir = -1; }
      else if (pos <= 0) { pos = 0; dir = 1; }
      track.scrollLeft = pos;
    }
    refreshCards();
    if (!reduced) raf = requestAnimationFrame(step);
    // Approved real reviews first; labelled samples fill up to 7, then
    // samples are gone once 7 real reviews exist (owner Dec 21 2026).
    api('/api/reviews', { timeout: 20000, retries: 2 }).then(function (d) {
      if (!document.body.contains(track)) return;
      var real = asArray(d, ['reviews']).slice(0, 7);
      if (!real.length) return;
      var samples = sampleHtml.slice(0, Math.max(0, 7 - real.length));
      track.innerHTML = real.map(realReviewCard).join('') + samples.join('');
      var note = document.getElementById('reviews-note');
      if (note) note.textContent = real.length >= 7
        ? 'Real reviews from cuteyea users, approved by an admin before publishing.'
        : 'Approved user reviews first; clearly labelled sample reviews fill the remaining spots until more real reviews arrive.';
      pos = 0; dir = 1; track.scrollLeft = 0;
      refreshCards();
    }).catch(function () { /* samples stay if API is asleep */ });
    onCleanup(function () {
      manual = true;
      if (raf) cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
    });
  }
  /* Share this app (owner Dec 22 2026): below the Reviews box.
     Native share sheet where available; otherwise copy the link
     (clipboard API, then a prompt fallback) and say so. */
  function shareApp(status) {
    var url = 'https://cuteyea.com/';
    var data = { title: 'cuteyea', text: 'Spontaneous chats. Platonic companions. Join me on cuteyea:', url: url };
    if (navigator.share) {
      navigator.share(data).catch(function () { /* user closed the sheet */ });
      return;
    }
    function copied() { if (status) status.textContent = 'Link copied — paste it anywhere to share.'; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(copied).catch(function () { window.prompt('Copy this link to share cuteyea:', url); });
    } else {
      window.prompt('Copy this link to share cuteyea:', url);
    }
  }
  function wireShareApp() {
    var btn = document.getElementById('share-app');
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', function () {
      shareApp(document.getElementById('share-app-status'));
    });
  }
  /* Site reviews page (owner Dec 21 2026): submit a review of cuteyea;
     it publishes only after admin approval. Approved reviews list below
     and feed the homepage carousel (real first, samples fill to 7). */
  function ratingPicker(name) {
    return '<div class="rating-picker" role="radiogroup" aria-label="Your rating">' +
      [5, 4, 3, 2, 1].map(function (r) {
        return '<label class="rating-star"><input type="radio" name="' + name + '" value="' + r + '"' +
          (r === 5 ? ' checked' : '') + '><span aria-hidden="true">★</span>' +
          '<span class="sr-only">' + r + ' star' + (r === 1 ? '' : 's') + '</span></label>';
      }).join('') + '</div>';
  }
  function viewReviews(seq) {
    reloadView = function () { viewReviews(seq); };
    app.innerHTML =
      '<div class="screen-head"><h1>Reviews</h1>' +
      '<p>Share how cuteyea has been for you. Reviews are checked by an admin before they appear — platonic only, no contact details or other platforms.</p></div>' +
      '<form class="card form" id="site-review-form">' +
      '<label>Your name<input name="name" maxlength="40" required autocomplete="name" value="' +
        esc(me ? me.displayName : '') + '" placeholder="e.g. Tola"></label>' +
      '<div><span class="field-label">Your rating</span>' + ratingPicker('rating') + '</div>' +
      '<label>Your review<textarea name="body" rows="4" maxlength="600" required ' +
        'placeholder="What has chatting here been like for you?"></textarea></label>' +
      '<p class="muted">One review per person. It will show on the homepage once an admin approves it.</p>' +
      '<p class="error status-line" data-review-error role="alert"></p>' +
      '<p class="ok status-line" data-review-ok aria-live="polite"></p>' +
      '<button type="submit">Submit review</button></form>' +
      '<h2>Approved reviews</h2><div id="approved-reviews">' + connectingCard('reviews') + '</div>';
    var form = document.getElementById('site-review-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var errEl = form.querySelector('[data-review-error]');
      var okEl = form.querySelector('[data-review-ok]');
      var btn = form.querySelector('button[type=submit]');
      var f = new FormData(form);
      var payload = { kind: 'SITE', name: f.get('name'),
        rating: Number(f.get('rating')), body: f.get('body') };
      if (checkContactClient(payload.name) || checkContactClient(payload.body)) {
        errEl.textContent = DELETED_NOTICE; return;
      }
      errEl.textContent = ''; okEl.textContent = '';
      btn.disabled = true; btn.textContent = 'Submitting…';
      post('/api/reviews', payload).then(function (d) {
        btn.disabled = false; btn.textContent = 'Submit review';
        okEl.textContent = d.message || 'Thank you — your review is waiting for admin approval.';
        form.querySelector('textarea').value = '';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Submit review';
        errEl.textContent = err.message;
      });
    });
    loadApi('/api/reviews').then(function (d) {
      if (seq !== routeSeq) return;
      var el = document.getElementById('approved-reviews');
      if (!el) return;
      var reviews = asArray(d, ['reviews']);
      el.innerHTML = reviews.length
        ? reviews.map(function (r) {
            return '<article class="card review-list-card">' + starsHtml(r.rating) +
              '<p>&ldquo;' + esc(r.body) + '&rdquo;</p>' +
              '<p class="muted"><b>' + esc(r.name) + '</b> · ' + esc(fmtDate(r.createdAt)) + '</p></article>';
          }).join('')
        : '<p class="card muted">No approved user reviews yet — yours could be the first. Sample reviews on the homepage fill in until real ones arrive.</p>';
    }).catch(function (e) {
      var el = document.getElementById('approved-reviews');
      if (el && seq === routeSeq) el.innerHTML = errorCard(e.message);
    });
  }
  /* ---------- contact form (#/contact, Dec 22 2026) ---------- */
  var CONTACT_TOPICS = ['General question', 'Account help', 'Safety concern',
    'Payments & subscriptions', 'CAF question', 'Technical problem', 'Report an issue', 'Other'];
  function viewContact(seq, issueMode) {
    reloadView = function () { viewContact(seq, issueMode); };
    app.innerHTML =
      '<div class="screen-head"><h1>' + (issueMode ? 'Report an issue' : 'Contact us') + '</h1>' +
      '<p>' + (issueMode
        ? 'Tell the cuteyea team what went wrong. Your report goes to the admin, and we will reply to your email address if we need more detail.'
        : 'Questions, account help or a safety concern? Write to the cuteyea team here and we will reply to your email address.') + '</p></div>' +
      '<form class="card form" id="contact-form" novalidate>' +
      '<label>Your name<input name="name" maxlength="80" required autocomplete="name" value="' +
        esc(me ? me.displayName : '') + '" placeholder="Your name"></label>' +
      '<label>Your email<input name="email" type="email" maxlength="254" required autocomplete="email" value="' +
        esc(me && me.email ? me.email : '') + '" placeholder="you@example.com"></label>' +
      '<label>Topic<select name="topic" required><option value="">Choose a topic</option>' +
        CONTACT_TOPICS.map(function (t) { return '<option value="' + esc(t) + '"' + (issueMode && t === 'Report an issue' ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') +
      '</select></label>' +
      '<label>Message<textarea name="message" rows="6" maxlength="2000" required ' +
        'placeholder="' + (issueMode ? 'What happened? Tell us the page and what you tapped, if you can.' : 'How can we help?') + '"></textarea></label>' +
      '<p class="muted">Please keep phone numbers, links and other platforms out of your message — your email above is how we reply. In crisis call/text <b>988</b> (US) or your local emergency number; this form is not monitored for emergencies.</p>' +
      '<label class="contact-honeypot" aria-hidden="true">Company<input name="company" tabindex="-1" autocomplete="off"></label>' +
      '<p class="error status-line" data-contact-error role="alert"></p>' +
      '<p class="ok status-line" data-contact-ok aria-live="polite"></p>' +
      '<button type="submit">' + (issueMode ? 'Send report' : 'Send message') + '</button></form>';
    var form = document.getElementById('contact-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var errEl = form.querySelector('[data-contact-error]');
      var okEl = form.querySelector('[data-contact-ok]');
      var btn = form.querySelector('button[type=submit]');
      var f = new FormData(form);
      var payload = { name: String(f.get('name') || '').trim(),
        email: String(f.get('email') || '').trim(),
        topic: String(f.get('topic') || ''),
        message: String(f.get('message') || '').trim(),
        company: String(f.get('company') || '') };
      function fail(msg, field) {
        errEl.textContent = msg; okEl.textContent = '';
        var el = field && form.querySelector('[name="' + field + '"]');
        if (el) el.focus();
      }
      if (payload.name.length < 2) return fail('Please add your name (2–80 characters).', 'name');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(payload.email)) return fail('Please add a valid email address so we can reply to you.', 'email');
      if (!payload.topic) return fail('Please choose a topic.', 'topic');
      if (payload.message.length < 10) return fail('Please write a little more (at least 10 characters).', 'message');
      if (checkContactClient(payload.name) || checkContactClient(payload.message)) {
        return fail('Please remove phone numbers, links, email addresses, handles and mentions of other platforms — your email belongs only in the email field above, so we can reply to you there.',
          checkContactClient(payload.name) ? 'name' : 'message');
      }
      errEl.textContent = ''; okEl.textContent = '';
      btn.disabled = true; btn.textContent = 'Sending…';
      post('/api/contact', payload).then(function (d) {
        app.innerHTML = '<div class="card contact-success"><h1>' + (issueMode ? 'Issue reported' : 'Message sent') + '</h1>' +
          '<p class="ok">' + esc(d.message || 'Thank you — your message has been sent. We will reply to the email address you gave.') + '</p>' +
          '<p><a href="#/">Back home</a> · <a href="' + (issueMode ? '#/report-issue' : '#/contact') + '" data-contact-again>' + (issueMode ? 'Report another issue' : 'Send another message') + '</a></p></div>';
        var again = app.querySelector('[data-contact-again]');
        if (again) again.addEventListener('click', function (ev) { ev.preventDefault(); viewContact(seq, issueMode); });
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = issueMode ? 'Send report' : 'Send message';
        fail(err.message, err.data && err.data.field);
      });
    });
  }

  /* Slide-to-start (owner Dec 22): small purple arrow handle at far
     left; drag it to the end to enter chat. No 18+ checkbox — the
     certification text stays above the slider and sliding to the
     end is the deliberate attestation. Release early = snap back.
     Keyboard: focus handle, ArrowRight/Left move, End/Enter finish. */
  function wireSlideStart(root, onDone) {
    if (!root) return function () {};
    var handle = root.querySelector('.slide-handle');
    var fill = root.querySelector('.slide-fill');
    var label = root.querySelector('.slide-label');
    var x = 0, dragging = false, startX = 0, startPos = 0, done = false, activeId = null;
    function maxX() { return Math.max(0, root.clientWidth - handle.offsetWidth - 8); }
    function render() {
      var m = maxX(), p = m ? x / m : 0;
      handle.style.transform = 'translateX(' + x + 'px)';
      fill.style.width = (x + handle.offsetWidth + 8) + 'px';
      if (label && !done) label.style.opacity = String(Math.max(0.25, 1 - p * 0.9));
    }
    function reset() {
      done = false; x = 0; dragging = false; activeId = null;
      root.classList.remove('is-done'); root.classList.add('is-snapping');
      if (label) { label.textContent = 'Slide to start chatting'; label.style.opacity = ''; }
      handle.disabled = false; render();
      setTimeout(function () { root.classList.remove('is-snapping'); }, 280);
    }
    function complete() {
      if (done) return; done = true; x = maxX(); render();
      root.classList.add('is-done');
      if (label) { label.textContent = 'Connecting\u2026'; label.style.opacity = ''; }
      handle.disabled = true;
      onDone(reset);
    }
    function dragStart(clientX, id) {
      if (done || dragging) return;
      dragging = true; activeId = id; startX = clientX; startPos = x;
      root.classList.remove('is-snapping');
    }
    function dragMove(clientX, id) {
      if (!dragging || done || (activeId !== null && id !== activeId)) return;
      x = Math.min(maxX(), Math.max(0, startPos + clientX - startX));
      render();
      if (x >= maxX() - 2) { dragging = false; activeId = null; complete(); }
    }
    function release(id) {
      if (!dragging || done || (activeId !== null && id !== undefined && id !== activeId)) return;
      dragging = false; activeId = null;
      if (x >= maxX() * 0.92) complete(); else reset();
    }
    if (window.PointerEvent) {
      handle.addEventListener('pointerdown', function (ev) {
        dragStart(ev.clientX, ev.pointerId);
        try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
        ev.preventDefault();
      });
      handle.addEventListener('pointermove', function (ev) { dragMove(ev.clientX, ev.pointerId); });
      handle.addEventListener('pointerup', function (ev) { release(ev.pointerId); });
      handle.addEventListener('pointercancel', function (ev) { release(ev.pointerId); });
      handle.addEventListener('lostpointercapture', function (ev) { release(ev.pointerId); });
    } else {
      // Older Firefox / no Pointer Events: raw touch + mouse drag.
      handle.addEventListener('touchstart', function (ev) {
        var t = ev.changedTouches && ev.changedTouches[0]; if (!t) return;
        dragStart(t.clientX, t.identifier); ev.preventDefault();
      }, { passive: false });
      handle.addEventListener('touchmove', function (ev) {
        var t = ev.changedTouches && ev.changedTouches[0]; if (!t) return;
        dragMove(t.clientX, t.identifier); ev.preventDefault();
      }, { passive: false });
      handle.addEventListener('touchend', function (ev) {
        var t = ev.changedTouches && ev.changedTouches[0]; release(t ? t.identifier : undefined);
      });
      handle.addEventListener('touchcancel', function (ev) {
        var t = ev.changedTouches && ev.changedTouches[0]; release(t ? t.identifier : undefined);
      });
      handle.addEventListener('mousedown', function (ev) { dragStart(ev.clientX, 'mouse'); ev.preventDefault(); });
      window.addEventListener('mousemove', function (ev) { dragMove(ev.clientX, 'mouse'); });
      window.addEventListener('mouseup', function () { release('mouse'); });
    }
    window.addEventListener('blur', function () { release(); });
    handle.addEventListener('keydown', function (ev) {
      if (done) return;
      var step = Math.max(24, maxX() / 5);
      if (ev.key === 'ArrowRight') { x = Math.min(maxX(), x + step); render(); if (x >= maxX() - 2) complete(); ev.preventDefault(); }
      else if (ev.key === 'ArrowLeft') { x = Math.max(0, x - step); render(); ev.preventDefault(); }
      else if (ev.key === 'End' || ev.key === 'Enter' || ev.key === ' ') { complete(); ev.preventDefault(); }
      else if (ev.key === 'Home') { reset(); ev.preventDefault(); }
    });
    render();
    return reset;
  }
  function viewHome(seq) {
    app.innerHTML = HOME_HTML;
    reloadView = function () { viewHome(seq); };
    wireHomeDesc();
    wireOnlineCount(document.getElementById('online-count'));
    wireReviews();
    wireShareApp();
    var err = document.getElementById('start-error');
    var status = document.getElementById('start-status');
    wireSlideStart(document.getElementById('start-chat'), function (resetSlide) {
      err.textContent = '';
      status.textContent = 'Connecting…';
      store.set('ca_adult', '1'); try { sessionStorage.setItem('ca_adult', '1'); } catch (e) {}
      post('/api/random', { action: 'start' }, {
        timeout: 12000, wakeMs: 20000,
        onRetry: function (n, secs) {
          status.textContent = secs >= 10
            ? 'Still connecting… (' + secs + 's) Check your connection if this continues.'
            : 'Connecting… (' + secs + 's) You are in line.';
        }
      }).then(function () {
        location.hash = '#/chat';
      }).catch(function (e) {
        resetSlide();
        err.textContent = e.message;
        status.textContent = '';
      });
    });
  }

  /* ---------- CAF directory (route #/cafs kept; internal role 'CAF' = registered friend) ---------- */
  function viewCafs(seq, query) {
    app.innerHTML = '<div class="screen-head"><h1>CAF ♥</h1>' +
      '<p>Build chat-buddy companionship, share warm encouraging thoughts, and hear what everyday life is like elsewhere around the world — in conversations intended to stay platonic, without the expectation of a date or romantic involvement.</p><p>CAFs (registered Cute Affection Friends) are self-registered with the ♥ CAF badge — not screened or vetted. Chat is free. Admins monitor messages and enforce the platonic rules.</p></div>' +
      '<div class="card" id="caf-details"><h3 style="margin-top:0">Being a CAF</h3>' +
      '<p><b>CAF — registered Cute Affection Friend ♥, supporting guests with companionship time:</b></p>' +
      '<ul>' +
      '<li><b>Free access</b> — CAF access to cuteyea is always free; there is no CAF paywall.</li>' +
      '<li><b>♥ CAF badge</b> — your profile and chat name show the registered Cute Affection Friend badge.</li>' +
      '<li><b>Receive tips and subscriptions</b> — Guests and Friends can tip you, and Friends can subscribe to you for diary DMs and priority matching; you may suggest a subscription amount while chatting.</li>' +
      '<li><b>Dual role</b> — you can also be a Friend on the same account and tip or subscribe to other CAFs who inspire you.</li>' +
      '</ul></div>' +
      '<img class="cover-small" src="cover.jpg" alt="A quiet morning diary and coffee moment">' +
       '<p><a class="button ghost" href="#/favorites">★ My favorites</a></p><div id="cafs-body">' + connectingCard('registered Cute Affection Friends') + '</div>';
    reloadView = function () { viewCafs(seq, query); };
    loadApi('/api/cafs').then(function (data) {
      if (seq !== routeSeq) return;
      var all = asArray(data, ['cafs', 'users', 'items']);
      var zones = [];
      all.forEach(function (c) { if (c.timezone && zones.indexOf(c.timezone) < 0) zones.push(c.timezone); });
      var body = document.getElementById('cafs-body');
      body.innerHTML =
        '<form class="filters card" id="caf-filters">' +
        '<input name="q" placeholder="Search name, bio, style…" value="' + esc(query.get('q') || '') + '">' +
        '<select name="tz"><option value="">Any timezone</option>' +
        zones.map(function (z) { return '<option' + (query.get('tz') === z ? ' selected' : '') + '>' + esc(z) + '</option>'; }).join('') + '</select>' +
        '<input name="lang" placeholder="Language" value="' + esc(query.get('lang') || '') + '">' +
        '<label class="online-toggle"><input type="checkbox" name="online" value="1"' +
        (['1','true','yes'].indexOf(String(query.get('online') || '').toLowerCase()) >= 0 ? ' checked' : '') +
        '><span class="online-dot" aria-hidden="true"></span>Online only</label>' +
        '<button>Filter</button></form>' +
        '<p class="muted" id="caf-count"></p><div class="grid" id="caf-results"></div>';
      var form = document.getElementById('caf-filters');
      function apply() {
        var f = new FormData(form);
        var q = String(f.get('q') || '').toLowerCase(), tz = f.get('tz') || '',
          lang = String(f.get('lang') || '').toLowerCase(),
          onlineOnly = !!f.get('online');
        var list = all.filter(function (c) {
          return (!q || (c.displayName + ' ' + c.handle + ' ' + (c.bio || '') + ' ' + (c.styleTags || '')).toLowerCase().indexOf(q) >= 0) &&
            (!tz || c.timezone === tz) &&
            (!lang || String(c.languages || '').toLowerCase().indexOf(lang) >= 0) &&
            (!onlineOnly || c.online);
        });
        list = list.map(function (c, i) { return [c, i]; })
          .sort(function (a, b) { return ((b[0].online ? 1 : 0) - (a[0].online ? 1 : 0)) || (a[1] - b[1]); })
          .map(function (x) { return x[0]; }); // online CAFs always on top
        document.getElementById('caf-count').textContent = list.length + ' CAF(s) found';
        document.getElementById('caf-results').innerHTML = list.length
          ? list.map(function (c) { return cafCard(c, true); }).join('')
          : '<div class="card">No CAFs match those filters yet.</div>';
      }
      form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
      form.addEventListener('input', apply);
      form.addEventListener('change', apply);
      apply();
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      document.getElementById('cafs-body').innerHTML = errorCard(e.message);
    });
  }

  function viewFavorites(seq) {
    if (!me) {
      app.innerHTML = '<div class="card"><h1>★ Favorites</h1><p>' + FAV_MSG + '</p><a class="button" href="#/signup">Sign up free</a></div>';
      return;
    }
    app.innerHTML = '<div class="screen-head"><h1>★ Favorites</h1><p>Your favorite friends across the world.</p></div><div id="fav-body">' + connectingCard('your favorites') + '</div>';
    reloadView = function () { viewFavorites(seq); };
    loadApi('/api/favorites').then(function (data) {
      if (seq !== routeSeq) return;
      var list = data.favorites || [];
      favHandles = {}; list.forEach(function (c) { favHandles[c.handle] = true; });
      document.getElementById('fav-body').innerHTML = list.length
        ? '<div class="grid">' + list.map(function (c) {
            return '<div>' + cafCard(c, true) +
              '<p><button type="button" class="' + (c.notifyOnline ? '' : 'ghost') + '" data-action="favorite-notify" data-handle="' + esc(c.handle) + '" aria-pressed="' + !!c.notifyOnline + '">' +
              (c.notifyOnline ? '🔔 On — we will notify you when @' + esc(c.handle) + ' comes online' : '🔕 Notify me when @' + esc(c.handle) + ' comes online') +
              '</button></p></div>';
          }).join('') + '</div>'
        : '<p class="card">No favorites yet. Tap ☆ beside a Friend or CAF username in chat or on their profile, or beside a CAF in the <a href="#/cafs">CAF directory</a>. When you join chat, favorite CAFs are matched to you first. You can also turn on “Notify me when they come online” for any favorite.</p>';
    }).catch(function (e) { if (seq === routeSeq) document.getElementById('fav-body').innerHTML = errorCard(e.message); });
  }
  /* ---------- feed ---------- */
  function viewFeed(seq) {
    app.innerHTML = '<div class="screen-head"><h1>Feed</h1><p>Kind posts from CAFs and friends.</p></div><div id="feed-body">' + connectingCard('the feed') + '</div>';
    reloadView = function () { viewFeed(seq); };
    loadApi('/api/feed').then(function (data) {
      if (seq !== routeSeq) return;
      var posts = asArray(data, ['posts', 'items']);
      var body = document.getElementById('feed-body');
      body.innerHTML =
        (me
          ? '<form class="card form" id="composer"><textarea name="body" maxlength="500" placeholder="Share encouragement, a small win, a kind word… (no contact details)"></textarea>' +
            '<p class="error status-line" data-form-error></p><button>Post</button></form>'
          : '<p class="card"><a href="#/signup">Sign up</a> to post and follow CAFs.</p>') +
        (posts.length ? posts.map(function (p) { return postCard(p, true); }).join('')
          : '<p class="card">No posts yet.</p>');
      var form = document.getElementById('composer');
      if (form) form.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = new FormData(form).get('body');
        var errEl = form.querySelector('[data-form-error]');
        if (checkCrisisClient(text)) showCrisisCard();
        if (checkContactClient(text)) { form.querySelector('textarea').value = ''; errEl.textContent = DELETED_NOTICE; return; }
        post('/api/posts', { body: text }).then(function (data) {
          if (data && data.crisis) showCrisisCard();
          viewFeed(seq);
        }).catch(function (err) {
          if (err.data && err.data.crisis) showCrisisCard();
          if (err.status === 422) form.querySelector('textarea').value = ''; errEl.textContent = err.message;
        });
      });
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      document.getElementById('feed-body').innerHTML = errorCard(e.message);
    });
  }

  /* ---------- auth ---------- */
  function viewAuth(seq, mode) {
    if (me) { location.hash = (me.role === 'CAF' && me.handle) ? profileHref(me.handle) : '#/conversations'; return; }
    var signup = mode === 'signup';
    app.innerHTML = '<div style="text-align:center;margin:10px 0 16px"><img src="logo.png" alt="cuteyea logo" width="84" height="84" style="border-radius:22px"><p class="brand-wordmark">cuteyea</p></div>' + (signup
      ? '<div class="screen-head" style="text-align:center"><h1>Join Cute Affections</h1><p>You can be both: a CAF who receives tips and subscriptions, and a Friend inspired by another CAF you tip or subscribe to. CAFs are registered Cute Affection Friends who self-select and receive the ♥ CAF badge. CAF access is always free. A CAF may optionally pick a preferred suggested amount at signup, or skip and suggest one later, while chatting. CAFs are not screened or vetted. Admins can read all messages for safety — see <a href="#/rules">Rules</a> and <a href="#/terms">Terms of Service</a>.</p></div>'
      : '<div class="screen-head" style="text-align:center"><h1>Welcome back</h1><p>Log in to your CAFs, diary DMs and subscriptions.</p></div>') +
      '<form class="card form" id="auth-form">' +
      (signup
        ? '<label>Display name<input name="displayName" required placeholder="Your name or nickname"></label>' +
          '<label>Handle<input name="handle" required placeholder="nickname123"></label>' +
          '<fieldset><legend>I am joining as</legend>' +
          '<label class="radio"><input type="radio" name="role" value="CLIENT" checked> Friend — I\'m here for companionship (I can also become a CAF later, same account)</label>' +
          '<label class="radio"><input type="radio" name="role" value="CAF"><span>CAF — registered Cute Affection Friend ♥. I\'ll be supporting guests with companionship time <a href="#/how-it-works">See how it works</a></span></label><fieldset><legend>Preferred suggested subscription (optional, CAFs only)</legend><div class="price-options"><label class="price-option"><input type="radio" name="priceCents" value="1000"><span>$10<small>/month</small></span></label><label class="price-option"><input type="radio" name="priceCents" value="2000"><span>$20<small>/month</small></span></label><label class="price-option"><input type="radio" name="priceCents" value="3000"><span>$30<small>/month</small></span></label><label class="price-option"><input type="radio" name="priceCents" value="4000"><span>$40<small>/month</small></span></label><label class="price-option"><input type="radio" name="priceCents" value="" checked><span>Skip<small>decide later</small></span></label></div><p class="muted">Optional — signup completes either way. This only sets the amount you prefer to suggest; you can change it later or suggest a different amount in chat.</p></fieldset></fieldset>'
        : '') +
      '<label>Email<input name="email" type="email" required autocomplete="email"></label>' +
      '<label>Password<input name="password" type="password" required minlength="8" autocomplete="' + (signup ? 'new-password' : 'current-password') + '"></label>' +
      (signup
        ? '<label class="radio"><input type="checkbox" name="adult"> I attest I am 18 or older.</label>' +
          '<label class="radio"><input type="checkbox" name="consent"><span>I accept the <a href="#/rules">Rules</a> and <a href="#/terms">Terms of Service</a>: platonic friendship only, no romance/therapy, and I understand admins can read all messages for safety.</span></label>'
        : '') +
      '<p class="error status-line" data-form-error role="alert"></p>' +
      '<p class="muted status-line" data-form-status></p>' +
      '<button>' + (signup ? 'Create account' : 'Log in') + '</button></form>' +
      (signup
        ? '<p class="muted">Already have an account? <a href="#/login">Log in</a></p>'
        : '<p class="muted"><a href="#/forgot-password">Forgot your password?</a></p>' +
          '<p class="muted">New here? <a href="#/signup">Sign up</a></p>');
    reloadView = function () { viewAuth(seq, mode); };
    var form = document.getElementById('auth-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(form);
      var body = {};
      f.forEach(function (v, k) { body[k] = v; });
      if (signup) { body.adult = f.get('adult') === 'on'; body.consent = f.get('consent') === 'on'; }
      var btn = form.querySelector('button');
      var errEl = form.querySelector('[data-form-error]');
      var statusEl = form.querySelector('[data-form-status]');
      errEl.textContent = ''; btn.disabled = true; btn.textContent = 'Working…';
      post('/api/auth/' + mode, body, {
        timeout: 75000,
        onSlow: function () { statusEl.textContent = 'Connecting…'; }
      }).then(function (data) {
        var user = data && (data.user || (data.handle ? data : null));
        function landingHash() {
          // CAF lands on own profile/dashboard; Friend on Conversations.
          if (me && me.role === 'CAF' && me.handle) return profileHref(me.handle);
          return '#/conversations';
        }
        function afterAuth() {
          // Guest who tapped ☆ in chat (Dec 23): add the pending
          // favorite now and return them to the chat window.
          var pending = null;
          try { pending = JSON.parse(store.get('ca_pending_favorite') || 'null'); } catch (e) {}
          store.set('ca_pending_favorite', null);
          if (pending && pending.handle && Date.now() - (pending.at || 0) < 60 * 60000) {
            return post('/api/favorites', { handle: pending.handle }).catch(function () {})
              .then(function () { loadFavHandles(); location.hash = pending.returnChat ? '#/chat' : '#/favorites'; });
          }
          location.hash = landingHash();
        }
        if (user) { setMe(user); startPresence(); return afterAuth(); }
        return fetchMe().then(afterAuth);
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = signup ? 'Create account' : 'Log in';
        statusEl.textContent = ''; errEl.textContent = err.message;
      });
    });
  }

  /* ---------- email verification / password reset (Batch 2) ---------- */
  function authShell(title, sub) {
    return '<div style="text-align:center;margin:10px 0 16px"><img src="logo.png" alt="cuteyea logo" width="84" height="84" style="border-radius:22px"><p class="brand-wordmark">cuteyea</p></div>' +
      '<div class="screen-head" style="text-align:center"><h1>' + title + '</h1><p>' + sub + '</p></div>';
  }
  function viewForgotPassword(seq) {
    app.innerHTML = authShell('Forgot your password?', 'Enter the email you signed up with and we will send you a reset link (valid for 1 hour).') +
      '<form class="card form" id="forgot-form">' +
      '<label>Email<input name="email" type="email" required autocomplete="email"></label>' +
      '<p class="error status-line" data-form-error role="alert"></p>' +
      '<p class="ok status-line" data-form-status aria-live="polite"></p>' +
      '<button>Send reset link</button></form>' +
      '<p class="muted">Remembered it? <a href="#/login">Log in</a></p>';
    reloadView = function () { viewForgotPassword(seq); };
    var form = document.getElementById('forgot-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = new FormData(form).get('email');
      var btn = form.querySelector('button');
      var statusEl = form.querySelector('[data-form-status]');
      var errEl = form.querySelector('[data-form-error]');
      errEl.textContent = ''; statusEl.textContent = ''; btn.disabled = true; btn.textContent = 'Sending…';
      post('/api/auth/forgot-password', { email: email }, { timeout: 75000 }).then(function (d) {
        // Generic by design: same message whether or not the account exists.
        statusEl.textContent = (d && d.message) || 'If an account exists for that email, a password reset link is on its way.';
        btn.disabled = false; btn.textContent = 'Send reset link';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Send reset link';
        errEl.textContent = err.message;
      });
    });
  }
  function viewResetPassword(seq, query) {
    var token = query.get('token') || '';
    app.innerHTML = authShell('Choose a new password', 'At least 8 characters. Resetting signs you out everywhere else.') +
      (token
        ? '<form class="card form" id="reset-form">' +
          '<label>New password<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>' +
          '<label>Repeat new password<input name="confirm" type="password" required minlength="8" autocomplete="new-password"></label>' +
          '<p class="error status-line" data-form-error role="alert"></p>' +
          '<p class="ok status-line" data-form-status aria-live="polite"></p>' +
          '<button>Reset password</button></form>'
        : '<div class="card"><p>This reset link is missing its token. Request a fresh one:</p><p><a class="button" href="#/forgot-password">Forgot your password?</a></p></div>') +
      '<p class="muted"><a href="#/login">Back to log in</a></p>';
    reloadView = function () { viewResetPassword(seq, query); };
    var form = document.getElementById('reset-form');
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(form);
      var btn = form.querySelector('button');
      var statusEl = form.querySelector('[data-form-status]');
      var errEl = form.querySelector('[data-form-error]');
      errEl.textContent = ''; statusEl.textContent = '';
      if (f.get('password') !== f.get('confirm')) { errEl.textContent = 'The two passwords do not match.'; return; }
      btn.disabled = true; btn.textContent = 'Resetting…';
      post('/api/auth/reset-password', { token: token, password: f.get('password') }, { timeout: 75000 }).then(function () {
        clearAuth(); // server revoked all sessions, including this one
        try { history.replaceState(null, '', location.pathname + location.search + '#/reset-password'); } catch (e2) {}
        app.innerHTML = authShell('Password reset', 'Your new password is set and other sessions were signed out.') +
          '<div class="card" style="text-align:center"><p><a class="button" href="#/login">Log in with your new password</a></p></div>';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Reset password';
        errEl.textContent = err.message;
      });
    });
  }
  function viewVerify(seq, query) {
    var token = query.get('token') || '';
    app.innerHTML = authShell('Verify your email', token ? 'One moment while we verify…' : 'This verification link is missing its token.') +
      '<div class="card" id="verify-body" style="text-align:center"><p class="muted">' +
      (token ? 'Verifying…' : 'Log in and tap <b>Resend</b> on the verify banner to get a fresh link.') +
      '</p></div>';
    reloadView = function () { viewVerify(seq, query); };
    if (!token) return;
    post('/api/auth/verify-email', { token: token }, { timeout: 75000 }).then(function () {
      if (seq !== routeSeq) return;
      try { history.replaceState(null, '', location.pathname + location.search + '#/verify'); } catch (e2) {}
      if (me) { me.emailVerified = true; setMe(me); }
      document.getElementById('verify-body').innerHTML =
        '<p class="ok" style="font-size:17px"><b>Email verified — thank you!</b></p>' +
        '<p><a class="button" href="#/feed">Continue to cuteyea</a></p>';
    }).catch(function (err) {
      if (seq !== routeSeq) return;
      document.getElementById('verify-body').innerHTML =
        '<p class="error">' + esc(err.message) + '</p>' +
        '<p><a class="button" href="#/login">Log in</a></p>';
    });
  }

  /* ---------- profile ---------- */
  function countOf(v) {
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'number') return v;
    return null;
  }
  /* ---------- onboarding checklist + edit profile (Batch 3) ---------- */
  function timezoneOptions(current) {
    var zones = null;
    try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { zones = null; }
    if (!zones || !zones.length) {
      zones = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
        'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Mexico_City', 'America/Sao_Paulo',
        'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Africa/Lagos', 'Africa/Nairobi', 'Africa/Johannesburg',
        'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Singapore', 'Asia/Manila',
        'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland', 'UTC'];
    }
    if (current && zones.indexOf(current) < 0) zones = [current].concat(zones);
    return zones.map(function (z) {
      return '<option value="' + esc(z) + '"' + (z === current ? ' selected' : '') + '>' + esc(z.replace(/_/g, ' ')) + '</option>';
    }).join('');
  }
  function checklistCard(self) {
    var ob = self && self.onboarding;
    if (!ob) return '';
    var isCaf = ob.role === 'CAF';
    var title = isCaf ? 'CAF onboarding' : 'Getting started';
    var items = ob.items.map(function (it) {
      var mark = it.done ? '✓' : (it.placeholder ? '◷' : '○');
      var extra = '';
      if (it.key === 'attestation' && !it.done) {
        extra = '<div class="attest-box">' +
          '<label class="radio"><input type="checkbox" id="attest-check"><span>I attest: my companionship here is <b>platonic only</b>; I will never share contact details or move chats off cuteyea; I understand <b>admins can read all messages</b> for safety; and if someone is in crisis I will point them to <b>988 / local emergency</b> help, not counsel them myself.</span></label>' +
          '<p class="error status-line" data-attest-error></p>' +
          '<button type="button" id="attest-btn">I attest</button></div>';
      } else if (!it.done && !it.placeholder && it.key !== 'email') {
        extra = ' <button type="button" class="ghost small-btn" data-action="scroll-to-edit">Edit profile ↓</button>';
      }
      return '<li class="check-item' + (it.done ? ' done' : '') + (it.placeholder ? ' placeholder' : '') + '">' +
        '<span class="check-mark" aria-hidden="true">' + mark + '</span><span>' + esc(it.label) +
        (it.detail ? '<span class="muted check-detail">' + esc(it.detail) + '</span>' : '') + extra + '</span></li>';
    }).join('');
    var footer = '';
    if (isCaf && ob.complete) {
      var avail = presence && presence.available;
      footer = '<div class="checklist-ready"><p class="ok"><b>You are ready.</b> Go available so friends can be paired with you in random chat.</p>' +
        '<button type="button" id="go-available-btn"' + (avail ? ' disabled' : '') + '>' +
        (avail ? '● You are available' : 'Go available') + '</button>' +
        '<p class="error status-line" data-available-error></p></div>';
    } else if (!isCaf && ob.complete) {
      footer = '<p class="ok"><b>All set ✓</b> — your profile is complete and your email is verified.</p>';
    }
    return '<section class="card checklist" id="onboarding-checklist" aria-label="' + title + ' checklist">' +
      '<div class="row"><h3 style="margin:0">' + title + '</h3><span class="spacer"></span>' +
      '<b class="checklist-pct">' + ob.percent + '%</b></div>' +
      '<div class="progress-track" role="progressbar" aria-valuenow="' + ob.percent + '" aria-valuemin="0" aria-valuemax="100">' +
      '<div class="progress-fill" style="width:' + ob.percent + '%"></div></div>' +
      '<p class="muted">' + ob.doneCount + ' of ' + ob.total + ' steps done' +
      (isCaf ? ' (Whop KYC comes later and does not count yet)' : '') + '</p>' +
      '<ul class="check-list">' + items + '</ul>' + footer + '</section>';
  }

  function becomeCafCard(u) {
    if (!u || u.role === 'CAF' || u.role === 'ADMIN') return '';
    return '<section class="card" id="become-caf"><h3 style="margin-top:0">Become a CAF — same account</h3>' +
      '<p class="muted">Register as a Cute Affection Friend to receive tips and subscriptions and wear the ♥ CAF badge. ' +
      'You stay a Friend too: you can still tip and subscribe to other CAFs who inspire you. CAF access is always free; ' +
      'a preferred suggested amount is optional — or suggest in chat later. CAFs are self-registered, not screened or vetted.</p>' +
      '<div class="price-options">' +
      [1000, 2000, 3000, 4000].map(function (t) {
        return '<label class="price-option"><input type="radio" name="becomePrice" value="' + t + '"><span>' + money(t) + '<small>/month</small></span></label>';
      }).join('') +
      '<label class="price-option"><input type="radio" name="becomePrice" value="" checked><span>Skip<small>decide later</small></span></label></div>' +
      '<p class="error status-line" data-become-error></p>' +
      '<button type="button" id="become-caf-btn">Register me as CAF ♥</button></section>';
  }
  function editProfileForm(u, self) {
    var isCaf = u.role === 'CAF';
    // Own suggested amount lives only on the self record (public user
    // shapes carry no priceCents since the P0 strip).
    var ownPriceCents = self ? self.priceCents : null;
    var avatarStatus = (self && self.avatarStatus) || 'NONE';
    var avatarNote = avatarStatus === 'PENDING_REVIEW'
      ? '<p class="muted field-note">Your current photo is visible and awaiting admin review.</p>'
      : avatarStatus === 'APPROVED'
        ? '<p class="muted field-note">Your current photo was approved by an admin.</p>'
        : avatarStatus === 'REMOVED'
          ? '<p class="muted field-note">A previous photo was removed by an admin. You may upload a different one.</p>' : '';
    return '<form class="card form" id="edit-profile-form"><h3 style="margin-top:0">Edit profile</h3>' +
      '<div class="edit-avatar-row"><span id="avatar-preview">' + avatar(u, 72) + '</span><div>' +
      '<label>Profile photo<input type="file" id="avatar-file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"></label>' +
      '<p class="muted field-note">JPG, PNG or WebP, max 2MB. We resize it and strip photo metadata (EXIF). ' +
      'Your photo shows right away and is flagged for admin review — an admin can remove it.</p>' + avatarNote +
      (u.avatarData ? '<button type="button" class="ghost" id="avatar-remove-btn">Remove photo</button>' : '') +
      '<p class="error status-line" data-avatar-error></p></div></div>' +
      '<label>Display name<input name="displayName" maxlength="60" required value="' + esc(u.displayName || '') + '"></label>' +
      '<label>Bio<textarea name="bio" maxlength="500" rows="3" placeholder="Warm, platonic companionship… (no contact details)">' + esc(u.bio || '') + '</textarea></label>' +
      '<label>Timezone<select name="timezone">' + timezoneOptions(u.timezone || 'America/Chicago') + '</select></label>' +
      '<label>Language(s)<input name="languages" maxlength="120" required value="' + esc(u.languages || '') + '" placeholder="English, Spanish"></label>' +
      '<label>Style tags<input name="styleTags" maxlength="160" value="' + esc(u.styleTags || '') + '" placeholder="warm, encouraging, funny"></label>' +
      '<label>Availability<select name="availability">' +
      ['Open', 'Limited', 'Waitlist'].map(function (a) {
        return '<option' + (u.availability === a ? ' selected' : '') + '>' + a + '</option>';
      }).join('') + '</select></label>' +
      '<label>Reply windows<input name="replyWindows" maxlength="120" required value="' + esc(u.replyWindows || '') + '" placeholder="12:00 PM &amp; 8:00 PM Central"></label>' +
      (isCaf
        ? '<label>Capacity (max subscribers)<input name="capacity" type="number" min="1" max="200" step="1" value="' + esc(u.capacity || 20) + '"></label>' +
          '<fieldset><legend>Preferred suggested subscription (optional — your access is always free)</legend>' +
          '<p class="muted field-note">Pick a preferred tier to suggest to friends while chatting, or none — you can always suggest a different tier in chat.</p>' +
          '<div class="price-options">' +
          [1000, 2000, 3000, 4000].map(function (t) {
            return '<label class="price-option"><input type="radio" name="priceCents" value="' + t + '"' + (ownPriceCents === t ? ' checked' : '') + '><span>' + money(t) + '<small>/month</small></span></label>';
          }).join('') +
          '<label class="price-option"><input type="radio" name="priceCents" value=""' + (!ownPriceCents ? ' checked' : '') + '><span>None<small>suggest in chat</small></span></label>' +
          '</div></fieldset>'
        : '') +
      '<p class="error status-line" data-edit-error role="alert"></p>' +
      '<p class="ok status-line" data-edit-ok aria-live="polite"></p>' +
      '<button id="edit-save-btn">Save profile</button></form>' +
      '<form class="card form" id="change-password-form"><h3 style="margin-top:0">Change password</h3>' +
      '<p class="muted field-note">Changing your password signs out every other session.</p>' +
      '<label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>' +
      '<label>New password (8+ characters)<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required></label>' +
      '<p class="error status-line" data-pw-error role="alert"></p>' +
      '<p class="ok status-line" data-pw-ok aria-live="polite"></p>' +
      '<button id="change-password-btn">Change password</button></form>' +
      accountDataCard(u);
  }
  /* Your data (Batch 6): export a JSON copy, or delete the account.
     Deletion is immediate and irreversible — no grace period. */
  function accountDataCard(u) {
    var isAdmin = u.role === 'ADMIN';
    return '<section class="card account-data" id="account-data" aria-label="Your data">' +
      '<h3 style="margin-top:0">Your data</h3>' +
      '<p class="muted field-note">Download a JSON copy of your data: profile, posts, diary messages sent and received, ' +
      'random-chat messages, subscriptions, tips, notifications, reports you filed and check-ins. ' +
      'It never includes password or token secrets.</p>' +
      '<button type="button" id="export-data-btn">Download my data (JSON)</button>' +
      '<p class="error status-line" data-export-error role="alert"></p>' +
      '<p class="ok status-line" data-export-ok aria-live="polite"></p>' +
      '<div class="danger-zone"><h4>Delete account</h4>' +
      (isAdmin
        ? '<p class="muted field-note">Admin accounts cannot be deleted from the app. Transfer admin access first, then ask the platform owner to remove this account.</p>'
        : '<p class="muted field-note"><b>This is immediate and cannot be undone.</b> Your profile, posts, photo, notifications and sign-in tokens are deleted; ' +
          'subscriptions are cancelled right away; every session is signed out. Messages in shared threads stay visible to the other person as <b>Deleted user</b> so their thread history is not broken. ' +
          'Your handle @' + esc(u.handle) + ' is reserved so nobody can re-register it and impersonate you; your email address is freed. ' +
          'Want a copy first? Download your data above.</p>' +
          '<form class="form" id="delete-account-form">' +
          '<label>Type your handle to confirm (@' + esc(u.handle) + ')<input name="confirmHandle" autocomplete="off" required placeholder="' + esc(u.handle) + '"></label>' +
          '<label>Your password<input name="password" type="password" autocomplete="current-password" required></label>' +
          '<p class="error status-line" data-delete-error role="alert"></p>' +
          '<button class="danger" id="delete-account-btn">Delete my account permanently</button></form>') +
      '</div></section>';
  }
  // Client-side avatar resize/compress: max 512px JPEG (strips EXIF too).
  // Server re-validates type/size and re-encodes — this is UX, not trust.
  function processAvatarFile(file) {
    return new Promise(function (resolve, reject) {
      var okTypes = ['image/jpeg', 'image/png', 'image/webp'];
      var okExt = /\.(jpe?g|png|webp)$/i.test(file.name || '');
      if (okTypes.indexOf(file.type) < 0 && !okExt) {
        reject(new Error('Avatar must be a JPG, PNG or WebP image.')); return;
      }
      if (file.size > 2 * 1024 * 1024) {
        reject(new Error('Avatar image is too large — max 2MB. Please choose a smaller image.')); return;
      }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var scale = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
          var w = Math.max(1, Math.round(img.naturalWidth * scale));
          var h = Math.max(1, Math.round(img.naturalHeight * scale));
          var canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        } catch (e) { URL.revokeObjectURL(url); reject(new Error('That image could not be read. Please try another JPG, PNG or WebP.')); }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('That image could not be read. Please try another JPG, PNG or WebP.'));
      };
      img.src = url;
    });
  }
  function wireProfileSelf(seq, handle) {
    var becomeBtn = document.getElementById('become-caf-btn');
    if (becomeBtn) becomeBtn.addEventListener('click', function () {
      var picked = document.querySelector('input[name=becomePrice]:checked');
      var errEl = document.querySelector('[data-become-error]');
      becomeBtn.disabled = true; becomeBtn.textContent = 'Registering…';
      api('/api/profile', { method: 'PATCH', timeout: 75000, body: {
        becomeCaf: true,
        priceCents: picked && picked.value ? Number(picked.value) : null
      } }).then(function (d) {
        if (d && d.user) setMe(d.user);
        viewProfile(seq, handle);
      }).catch(function (err) {
        becomeBtn.disabled = false; becomeBtn.textContent = 'Register me as CAF ♥';
        if (errEl) errEl.textContent = err.message;
      });
    });
    var attestBtn = document.getElementById('attest-btn');
    if (attestBtn) attestBtn.addEventListener('click', function () {
      var check = document.getElementById('attest-check');
      var errEl = document.querySelector('[data-attest-error]');
      if (!check || !check.checked) { if (errEl) errEl.textContent = 'Please tick the attestation box first.'; return; }
      attestBtn.disabled = true;
      api('/api/profile', { method: 'PATCH', body: { conductAttestation: true }, timeout: 75000 }).then(function (d) {
        if (d && d.user) setMe(d.user);
        viewProfile(seq, handle);
      }).catch(function (err) {
        attestBtn.disabled = false;
        if (errEl) errEl.textContent = err.message;
      });
    });
    var cafGoBtn = document.getElementById('caf-go-available-btn');
    if (cafGoBtn) cafGoBtn.addEventListener('click', function () {
      if (presence && presence.available) { location.hash = '#/chat'; return; }
      cafGoBtn.disabled = true; cafGoBtn.textContent = 'Going available…';
      post('/api/presence', { available: true }, { timeout: 75000 }).then(function (d) {
        presence = Object.assign({}, presence || {}, d, { available: true });
        renderPresence(); cafGoBtn.disabled = false; cafGoBtn.textContent = '● You are available';
      }).catch(function (err) {
        cafGoBtn.disabled = false; cafGoBtn.textContent = 'Go available';
        var e3 = document.querySelector('[data-caf-available-error]'); if (e3) e3.textContent = err.message;
      });
    });
    var goBtn = document.getElementById('go-available-btn');
    if (goBtn) goBtn.addEventListener('click', function () {
      goBtn.disabled = true; goBtn.textContent = 'Going available…';
      post('/api/presence', { available: true }, { timeout: 75000 }).then(function (d) {
        presence = Object.assign({}, presence || {}, d, { available: true });
        renderPresence();
        goBtn.textContent = '● You are available';
      }).catch(function (err) {
        goBtn.disabled = false; goBtn.textContent = 'Go available';
        var e2 = document.querySelector('[data-available-error]');
        if (e2) e2.textContent = err.message;
      });
    });
    var pwForm = document.getElementById('change-password-form');
    if (pwForm) pwForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(pwForm);
      var errEl = pwForm.querySelector('[data-pw-error]');
      var okEl = pwForm.querySelector('[data-pw-ok]');
      var btn = document.getElementById('change-password-btn');
      errEl.textContent = ''; okEl.textContent = '';
      btn.disabled = true; btn.textContent = 'Changing…';
      post('/api/auth/change-password', {
        currentPassword: String(f.get('currentPassword') || ''),
        newPassword: String(f.get('newPassword') || '')
      }, { timeout: 75000 }).then(function () {
        pwForm.reset();
        okEl.textContent = 'Password changed ✓ — other sessions were signed out.';
        btn.disabled = false; btn.textContent = 'Change password';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Change password';
        errEl.textContent = err.message;
      });
    });
    var exportBtn = document.getElementById('export-data-btn');
    if (exportBtn) exportBtn.addEventListener('click', function () {
      var errEl = document.querySelector('[data-export-error]');
      var okEl = document.querySelector('[data-export-ok]');
      errEl.textContent = ''; okEl.textContent = '';
      exportBtn.disabled = true; exportBtn.textContent = 'Preparing your download…';
      var headers = {};
      var token = store.get('ca_token');
      if (token) headers['Authorization'] = 'Bearer ' + token;
      fetch(API_BASE + '/api/account/export', { headers: headers }).then(function (r) {
        if (!r.ok) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            throw new Error(d.error || ('Export failed (' + r.status + ')'));
          });
        }
        var disp = r.headers.get('content-disposition') || '';
        var m = /filename="([^"]+)"/.exec(disp);
        var filename = m ? m[1] : 'cuteyea-data-' + handle + '.json';
        return r.blob().then(function (blob) { return { blob: blob, filename: filename }; });
      }).then(function (out) {
        var url = URL.createObjectURL(out.blob);
        var a = document.createElement('a');
        a.href = url; a.download = out.filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        okEl.textContent = 'Downloaded ' + out.filename + ' ✓ Keep it somewhere private — it contains your messages.';
        exportBtn.disabled = false; exportBtn.textContent = 'Download my data (JSON)';
      }).catch(function (err) {
        errEl.textContent = err.message;
        exportBtn.disabled = false; exportBtn.textContent = 'Download my data (JSON)';
      });
    });
    var deleteForm = document.getElementById('delete-account-form');
    if (deleteForm) deleteForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(deleteForm);
      var errEl = deleteForm.querySelector('[data-delete-error]');
      var btn = document.getElementById('delete-account-btn');
      errEl.textContent = '';
      btn.disabled = true; btn.textContent = 'Deleting…';
      post('/api/account/delete', {
        confirmHandle: String(f.get('confirmHandle') || '').trim(),
        password: String(f.get('password') || '')
      }, { timeout: 75000 }).then(function (d) {
        clearAuth();
        reloadView = null;
        app.innerHTML = '<div class="card"><h1>Account deleted</h1>' +
          '<p>' + esc((d && d.message) || 'Your account has been deleted.') + '</p>' +
          '<p class="muted">Thank you for the kind words you shared here. You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p>' +
          '<a class="button" href="#/">Go home</a></div>';
        document.title = 'Account deleted | cuteyea';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Delete my account permanently';
        errEl.textContent = err.message;
      });
    });
    var form = document.getElementById('edit-profile-form');
    if (!form) return;
    var pendingAvatar = null;
    var removeAvatar = false;
    var fileInput = document.getElementById('avatar-file');
    var avatarErr = form.querySelector('[data-avatar-error]');
    if (fileInput) fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      avatarErr.textContent = '';
      processAvatarFile(file).then(function (dataUrl) {
        pendingAvatar = dataUrl; removeAvatar = false;
        document.getElementById('avatar-preview').innerHTML =
          '<img class="avatar avatar-img" src="' + dataUrl + '" alt="" width="72" height="72" style="width:72px;height:72px">';
      }).catch(function (err) {
        pendingAvatar = null; fileInput.value = '';
        avatarErr.textContent = err.message;
      });
    });
    form.addEventListener('input', function () {
      var e1 = form.querySelector('[data-edit-error]');
      if (e1 && e1.textContent) e1.textContent = '';
    });
    var removeBtn = document.getElementById('avatar-remove-btn');
    if (removeBtn) removeBtn.addEventListener('click', function () {
      removeAvatar = true; pendingAvatar = null;
      if (fileInput) fileInput.value = '';
      document.getElementById('avatar-preview').innerHTML = avatar({ displayName: me && me.displayName, handle: handle }, 72);
      avatarErr.textContent = '';
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(form);
      var errEl = form.querySelector('[data-edit-error]');
      var okEl = form.querySelector('[data-edit-ok]');
      var btn = document.getElementById('edit-save-btn');
      errEl.textContent = ''; okEl.textContent = '';
      var body = {
        displayName: String(f.get('displayName') || '').trim(),
        bio: String(f.get('bio') || '').trim(),
        timezone: String(f.get('timezone') || ''),
        languages: String(f.get('languages') || '').trim(),
        styleTags: String(f.get('styleTags') || '').trim(),
        availability: String(f.get('availability') || 'Open'),
        replyWindows: String(f.get('replyWindows') || '').trim()
      };
      if (f.get('capacity') != null) body.capacity = Number(f.get('capacity'));
      if (f.get('priceCents') != null) body.priceCents = f.get('priceCents') === '' ? null : Number(f.get('priceCents'));
      // Contact filter mirror: offending field is deleted, save blocked.
      var textFields = ['displayName', 'bio', 'languages', 'styleTags', 'replyWindows'];
      for (var i = 0; i < textFields.length; i++) {
        if (checkContactClient(body[textFields[i]])) {
          var input = form.querySelector('[name="' + textFields[i] + '"]');
          if (input) input.value = '';
          errEl.textContent = DELETED_NOTICE;
          return;
        }
      }
      if (pendingAvatar) body.avatarDataUrl = pendingAvatar;
      else if (removeAvatar) body.avatarRemove = true;
      btn.disabled = true; btn.textContent = 'Saving…';
      api('/api/profile', { method: 'PATCH', body: body, timeout: 75000 }).then(function (d) {
        if (d && d.user) setMe(d.user);
        okEl.textContent = 'Saved ✓ — your profile and the directory now show these details.';
        btn.textContent = 'Saved ✓';
        setTimeout(function () { if (seq === routeSeq) viewProfile(seq, handle); }, 800);
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Save profile';
        if (err.status === 422 && err.data && err.data.field) {
          var bad = form.querySelector('[name="' + err.data.field + '"]');
          if (bad) bad.value = '';
        }
        errEl.textContent = err.message;
      });
    });
  }
  function viewProfile(seq, handle) {
    app.innerHTML = '<div id="profile-body">' + connectingCard('@' + handle) + '</div>';
    reloadView = function () { viewProfile(seq, handle); };
    loadApi('/api/profile?handle=' + encodeURIComponent(handle)).then(function (data) {
      if (seq !== routeSeq) return;
      var u = (data && (data.user || data.profile)) || data || {};
      var posts = asArray(data, ['posts']) .length ? asArray(data, ['posts']) : (Array.isArray(u.posts) ? u.posts : []);
      var following = typeof data.isFollowing === 'boolean' ? data.isFollowing
        : typeof data.following === 'boolean' ? data.following
        : (typeof u.following === 'boolean' ? u.following : false);
      var followers = countOf(data.followerCount != null ? data.followerCount : data.followersCount != null ? data.followersCount : u.followersCount != null ? u.followersCount : u.followers);
      var followingCount = countOf(data.followingCount != null ? data.followingCount : u.followingCount != null ? u.followingCount : u.following);
      var sub = data.subscription || data.sub || null;
      var subActive = data.subscribed === true || (sub && sub.status === 'ACTIVE');
      var subs = cafSubCount(u);
      var isSelf = me && me.handle === u.handle;
      var self = (data && data.self) || (isSelf ? me : null);
      var subBox = '';
      if (u.placeholder) subBox = '<div style="margin-top:14px"><p class="muted"><b>Sample CAF profile.</b> This is an example of what a CAF profile looks like — not a real person, so chat, tips and subscriptions are not available here. Real CAFs are joining soon.</p></div>';
      else if (u.role === 'CAF' && !isSelf) {
        if (!me) subBox = '<div style="margin-top:14px"><a class="button" href="#/signup">Subscribe — sign up first</a><p class="muted">Guests can tip below without an account; subscriptions need a free account.</p></div>';
        else if (subActive) subBox = '<div style="margin-top:14px"><p class="ok">Subscription active — private diary DM unlocked.</p>' +
          '<a class="button" href="#/messages/' + encodeURIComponent(u.handle) + '">Open diary DM</a> ' +
          '<button class="ghost" data-action="sub-action" data-sub="cancel" data-handle="' + esc(u.handle) + '">Cancel at period end</button>' +
          '<span class="muted"> Access continues to period end; undo in <a href="#/subscriptions">Subscriptions</a>.</span>' +
          '<p class="error status-line" data-sub-error></p></div>';
        else subBox = '<div style="margin-top:14px"><button data-action="subscribe-open" data-handle="' + esc(u.handle) + '" data-name="' + esc(u.displayName) + '">' +
          'Subscribe</button>' +
          '<p class="error status-line" data-sub-error></p></div>';
      }
      if (u.role === 'CAF' && !isSelf && !u.placeholder) {
        subBox += '<div style="margin-top:10px"><button class="ghost" data-action="tip-open" data-handle="' + esc(u.handle) +
          '" data-name="' + esc(u.displayName) + '">Tip @' + esc(u.handle) + '</button>' + '</div>';
      }
      document.getElementById('profile-body').innerHTML =
        '<div class="card"><div class="row">' + avatar(u, 72) + '<div>' +
         '<h1 style="font-size:30px;margin:0">' + esc(u.displayName) + badge(u.role, u) + ((u.role === 'CAF' || u.role === 'CLIENT') && !u.placeholder && !isSelf ? favBtn(u.handle, data.isFavorite) : '') + '</h1>' +
        '<div class="muted">@' + esc(u.handle) +
        (followers != null ? ' · ' + followers + ' followers' : '') +
        (followingCount != null ? ' · ' + followingCount + ' following' : '') + '</div></div></div>' +
        '<p>' + esc(u.bio || '') + '</p>' +
        '<p class="muted">' + esc(u.timezone || '') + ' · ' + esc(u.languages || '') +
        (u.styleTags ? ' · ' + esc(u.styleTags) : '') +
        (u.role === 'CAF'
          ? '<br>Reply windows: ' + esc(u.replyWindows || '') + ' · ' + esc(u.availability || '')
          : '') + '</p>' +
        (me && !isSelf && !u.placeholder ? '<div class="row">' + followBtn(u.handle, following) + reportBlock(u.handle) + '</div>' : '') +
        subBox + '</div>' +
        (isSelf && u.role === 'CAF'
          ? '<section class="card caf-dashboard" aria-label="CAF dashboard"><h2 style="margin-top:0">CAF dashboard</h2>' +
            '<p class="muted">Go available, start chatting, check messages, or view your earnings.</p>' +
            '<div class="row caf-dashboard-actions">' +
            '<button type="button" id="caf-go-available-btn">' + ((presence && presence.available) ? '● You are available' : 'Go available') + '</button>' +
            '<a class="button" href="#/chat">Start chatting</a>' +
            '<a class="button ghost-link" href="#/messages">Messages</a>' +
            '<a class="button ghost-link" href="#/subscriptions">Earnings</a></div>' +
            '<p class="error status-line" data-caf-available-error></p></section>'
          : '') +
        (isSelf
          ? '<a class="card conv-entry" href="#/notifications"><b>🔔 Notifications</b>' +
            '<span class="muted">New messages, subscribers, offers, tips and surprise check-ins.</span>' +
            '<span class="pill-badge" data-notif-badge hidden></span><span aria-hidden="true">›</span></a>' +
            '<a class="card conv-entry" href="#/conversations"><b>Conversations</b>' +
            '<span class="muted">Usernames you have chatted with in the past, stacked most recent first.</span>' +
            '<span class="pill-badge" data-conv-badge hidden></span><span aria-hidden="true">›</span></a>' +
            '<a class="card conv-entry" href="#/checkins"><b>☀ Surprise check-ins &amp; jokes</b>' +
            '<span class="muted">' + (u.role === 'CAF'
              ? 'Compose a kind surprise for your subscribers — now or scheduled.'
              : 'Choose whether your CAF may send you surprise check-ins.') + '</span>' +
            '<span aria-hidden="true">›</span></a>' +
            optInCard(!self || self.checkinsOptIn !== false)
          : '') +
        (isSelf ? becomeCafCard(u) + checklistCard(self) + editProfileForm(u, self) : '') +
        (u.role === 'CAF' && !u.placeholder
          ? '<h2>Reviews</h2><div id="caf-reviews"><p class="muted">Loading reviews…</p></div>' +
            (!isSelf
              ? '<p><button class="ghost" data-review-open>★ Leave a review for @' + esc(u.handle) + '</button></p>' +
                '<p class="muted">Reviews are for Guests and Friends who have chatted with this CAF, and appear after admin approval.</p>'
              : '')
          : '') +
        '<h2>Posts</h2>' +
        (posts.length ? posts.map(function (p) { return postCard(Object.assign({ author: u }, p), false); }).join('')
          : '<p class="muted">No posts yet.</p>');
      if (isSelf) { wireProfileSelf(seq, handle); wireOptInToggles(document.getElementById('profile-body')); renderBadges(); }
      var reviewBtn = document.querySelector('[data-review-open]');
      if (reviewBtn) reviewBtn.addEventListener('click', function () {
        openCafReviewModal({ handle: u.handle, displayName: u.displayName }, null);
      });
      if (u.role === 'CAF' && !u.placeholder) {
        loadApi('/api/reviews?caf=' + encodeURIComponent(u.handle)).then(function (d) {
          if (seq !== routeSeq) return;
          var el = document.getElementById('caf-reviews');
          if (!el) return;
          var reviews = asArray(d, ['reviews']);
          el.innerHTML = reviews.length
            ? '<p class="muted">' + starsHtml(Math.round(d.average || 0)) + ' <b>' + esc(d.average) +
              '</b> average · ' + reviews.length + ' approved review' + (reviews.length === 1 ? '' : 's') + '</p>' +
              reviews.map(function (r) {
                return '<article class="card review-list-card">' + starsHtml(r.rating) +
                  '<p>&ldquo;' + esc(r.body) + '&rdquo;</p>' +
                  '<p class="muted"><b>' + esc(r.name) + '</b> · ' + esc(fmtDate(r.createdAt)) + '</p></article>';
              }).join('')
            : '<p class="muted">No approved reviews yet. Chat with @' + esc(u.handle) +
              ' and leave the first one with the ★ review icon in chat.</p>';
        }).catch(function () {
          var el = document.getElementById('caf-reviews');
          if (el && seq === routeSeq) el.innerHTML = '<p class="muted">Reviews could not load right now.</p>';
        });
      }
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      if (u.role === 'CAF' && !isSelf) {
        subBox += '<div style="margin-top:10px"><button class="ghost" data-action="tip-open" data-handle="' + esc(u.handle) +
          '" data-name="' + esc(u.displayName) + '">Tip @' + esc(u.handle) + '</button>' + '</div>';
      }
      document.getElementById('profile-body').innerHTML = e.status === 404
        ? '<div class="card"><h1>Not found</h1><p>No one here by that handle. <a href="#/cafs">Browse CAFs</a></p></div>'
        : errorCard(e.message);
    });
  }

  /* ---------- messages ---------- */
  function requireLogin() {
    if (store.get('ca_token')) return true;
    location.hash = '#/login';
    return false;
  }
  function viewMessages(seq) {
    if (!requireLogin()) return;
    app.innerHTML = '<div class="screen-head"><h1>Messages</h1>' +
      '<p>Diary DMs unlock with an active subscription. Messages from Cuteyea Admin (including refund updates) open here too — no subscription needed to reply. Admins can read messages for safety. Contact details are blocked.</p>' +
      '<p style="margin-top:10px"><a class="button ghost-link" href="#/conversations">Conversations by username</a></p></div>' +
      '<div id="threads-body">' + connectingCard('your messages') + '</div>';
    reloadView = function () { viewMessages(seq); };
    loadApi('/api/messages').then(function (data) {
      if (seq !== routeSeq) return;
      applyBadgeCounts(data);
      var threads = asArray(data, ['threads', 'conversations', 'items']);
      if (!threads.length && Array.isArray(data && data.messages)) threads = data.messages;
      var el = document.getElementById('threads-body');
      if (!threads.length) {
        el.innerHTML = '<p class="card">No threads yet. <a href="#/cafs">CAF</a> — subscribe to unlock a diary DM.</p>';
        return;
      }
      el.innerHTML = threads.map(function (t) {
        var other = t.other || t.user || t.partner || t.caf || t.client || {};
        var sub = t.subscription || t.sub || {};
        var status = sub.status || t.subscriptionStatus || t.status || '';
        var active = status === 'ACTIVE' || t.subscribed === true || t.active === true || t.dmUnlocked === true || t.isAdminPartner === true;
        return '<div class="card row">' + avatar(other) + '<div style="flex:1">' +
          '<a href="#/messages/' + encodeURIComponent(other.handle || '') + '"><b>' + esc(other.displayName) + '</b></a>' + badge(other.role) +
          '<div class="muted">@' + esc(other.handle) + (status ? ' · subscription ' + esc(status) : '') + '</div>' +
          (t.unreadCount ? '<span class="pill-badge">' + t.unreadCount + ' unread</span>' : '') + '</div>' +
          '<a class="button" href="#/messages/' + encodeURIComponent(other.handle || '') + '">' + (active ? 'Open' : (t.partnerDeleted || other.status === 'DELETED') ? 'View history' : 'Locked') + '</a></div>';
      }).join('');
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      if (e.status === 401) { location.hash = '#/login'; return; }
      document.getElementById('threads-body').innerHTML = errorCard(e.message);
    });
  }
  function dmMine(m) {
    if (typeof m.mine === 'boolean') return m.mine;
    if (!me) return false;
    return m.senderId === me.id || m.senderHandle === me.handle ||
      (m.sender && (m.sender.id === me.id || m.sender.handle === me.handle));
  }
  function dmHtml(messages) {
    if (!messages.length) return '<div class="chat-empty"><img src="logo.png" alt=""><p>No messages yet — write your first diary entry.</p></div>';
    return messages.map(function (m) {
      var chip = m.kind === 'CHECKIN' ? '<div class="msg-kind">☀ Surprise check-in</div>'
        : m.kind === 'JOKE' ? '<div class="msg-kind">😊 A little joke for you</div>'
        : m.kind === 'ADMIN' ? '<div class="msg-kind">Cuteyea Admin</div>' : '';
      return '<div class="msg ' + (dmMine(m) ? 'mine' : '') + '">' + chip + '<div>' + esc(m.body) + '</div>' +
        '<div class="msg-time">' + esc(fmtDate(m.createdAt || m.at)) + '</div></div>';
    }).join('');
  }
  function viewThread(seq, handle) {
    if (!requireLogin()) return;
    app.innerHTML = '<div id="thread-body" class="chat-screen"><div class="gate-screen">' + connectingCard('your diary thread') + '</div></div>';
    reloadView = function () { viewThread(seq, handle); };
    var lastSig = null;
    function load(first) {
      return loadApi('/api/messages?handle=' + encodeURIComponent(handle), { wakeMs: first ? undefined : 20000 }).then(function (data) {
        if (seq !== routeSeq) return;
        var other = (data && (data.other || data.user || data.partner)) || { handle: handle, displayName: handle };
        var sub = data.subscription || data.sub || null;
        var active = data.subscribed === true || data.active === true || data.dmUnlocked === true ||
          data.unlocked === true || (sub && sub.status === 'ACTIVE');
        if (data.locked === true) active = false;
        var partnerDeleted = data.partnerDeleted === true || other.status === 'DELETED';
        var readOnly = data.readOnly === true && partnerDeleted;
        var messages = asArray(data, ['messages', 'items']);
        var sig = messages.length + ':' + (messages.length ? messages[messages.length - 1].id : '');
        if (!first && sig === lastSig) return;
        lastSig = sig;
        var el = document.getElementById('thread-body');
        if (!el) return;
        var existingForm = document.getElementById('dm-form');
        var draft = existingForm ? existingForm.querySelector('textarea').value : '';
        el.innerHTML =
          '<div class="thread-head"><div class="chat-partner-top">' + avatar(other, 40) +
          '<div class="chat-partner-name"><b>' + esc(other.displayName) + badge(other.role) + '</b>' +
          '<span class="muted">@' + esc(other.handle) + (other.replyWindows ? ' · replies ' + esc(other.replyWindows) : '') + '</span>' +
          '<div class="chat-icon-row">' + cafMoneyIcons(other, data.subscribedToPartner === true) +
          (other.handle ? '<a class="chat-icon-btn" href="' + profileHref(other.handle) + '" data-tooltip="View profile" title="View profile" aria-label="View profile of @' + esc(other.handle) + '">' + PROFILE_SVG + '</a>' : '') +
          '<a class="chat-icon-btn" href="#/messages" data-tooltip="All conversations" title="All conversations" aria-label="All conversations">' + LIST_SVG + '</a>' +
          '</div></div></div></div>' +
          (readOnly
            ? '<p class="chat-safety">This account has been deleted. Your shared thread history is kept here as <b>Deleted user</b> — it is read-only now.</p>' +
              '<div class="chat-messages" id="dm-list">' + dmHtml(messages) + '</div>'
            : !active
            ? '<div class="gate-screen"><div class="card"><b>🔒 Diary DM locked.</b><p>Private DMs open only with an active subscription' +
              ((sub || data.subscriptionStatus) ? ' (yours is cancelled)' : '') + '.</p>' +
              '<a class="button" href="' + profileHref(other.handle) + '">Go to profile to subscribe</a></div></div>'
            : (data.isAdminPartner === true
              ? '<p class="chat-safety">This is your official one-on-one thread with <b>Cuteyea Admin</b>. We use it for account and payment updates — including telling you when a refund is requested — and you can reply here anytime. No subscription is needed.</p>'
              : '') +
              '<div class="chat-messages" id="dm-list">' + dmHtml(messages) + '</div>' +
              '<form class="composer" id="dm-form"><p class="error status-line" data-form-error></p>' +
              '<div class="composer-row"><textarea name="body" rows="1" placeholder="' + (data.isAdminPartner === true ? 'Reply to Cuteyea Admin…' : 'Write your diary entry…') + '" aria-label="Diary message"></textarea>' +
              '<button class="send-btn" aria-label="Send diary entry">➤</button></div></form>');
        wireMoneyIcons(el.querySelector('[data-money-icons]'), other, {
          subscribed: data.subscribedToPartner === true,
          onDone: function () { lastSig = null; load(false); },
          onError: function () {}
        });
        var dmList = document.getElementById('dm-list');
        if (dmList) dmList.scrollTop = dmList.scrollHeight;
        var form = document.getElementById('dm-form');
        if (form) {
          if (draft) form.querySelector('textarea').value = draft;
          form.addEventListener('submit', function (e) {
            e.preventDefault();
            var text = new FormData(form).get('body');
            var errEl = form.querySelector('[data-form-error]');
            if (checkCrisisClient(text)) showCrisisCard();
            if (checkContactClient(text)) { form.querySelector('textarea').value = ''; errEl.textContent = DELETED_NOTICE; return; }
            post('/api/messages', { handle: other.handle, body: text }).then(function (data) {
              if (data && data.crisis) showCrisisCard();
              form.querySelector('textarea').value = '';
              lastSig = null; load(false);
            }).catch(function (err) {
              if (err.data && err.data.crisis) showCrisisCard();
              if (err.status === 422) form.querySelector('textarea').value = ''; errEl.textContent = err.message;
            });
          });
        }
      }).catch(function (e) {
        if (seq !== routeSeq || !first) return;
        if (e.status === 401) { location.hash = '#/login'; return; }
        document.getElementById('thread-body').innerHTML = '<div class="gate-screen">' + (e.status === 404
          ? '<div class="card"><h1>Not found</h1><p>No one here by that handle.</p></div>'
          : errorCard(e.message)) + '</div>';
      });
    }
    load(true);
    var timer = setInterval(function () { load(false); }, 6000);
    onCleanup(function () { clearInterval(timer); });
  }

  /* ---------- conversations (registered CAF/Friends only) ---------- */
  function relTime(v) {
    var d = new Date(v); if (isNaN(d)) return '';
    var mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    if (mins < 1440) return Math.round(mins / 60) + 'h ago';
    if (mins < 10080) return Math.round(mins / 1440) + 'd ago';
    return d.toLocaleDateString();
  }
  function conversationsPrompt() {
    return '<div class="screen-head"><h1>Conversations</h1>' +
      '<p>Your conversation history, stacked by username, is for registered CAF and Friends only.</p></div>' +
      '<div class="card conv-prompt"><p><b>Log in or sign up</b> to see the usernames you have chatted with in the past.</p>' +
      '<p class="muted">Guest chats have no username, so they never appear here.</p>' +
      '<div class="row"><a class="button" href="#/login">Log in</a>' +
      '<a class="button ghost-link" href="#/signup">Sign up</a></div></div>';
  }
  function viewConversations(seq) {
    reloadView = function () { viewConversations(seq); };
    if (!store.get('ca_token')) { app.innerHTML = conversationsPrompt(); return; }
    app.innerHTML = '<div class="screen-head"><h1>Conversations</h1>' +
      '<p>Everyone you have chatted with, stacked by username — most recent first. ' +
      'Admins can read messages for safety. Guests have no username and are not listed.</p></div>' +
      '<div id="conv-body">' + connectingCard('your conversations') + '</div>';
    loadApi('/api/conversations').then(function (data) {
      if (seq !== routeSeq) return;
      applyBadgeCounts(data);
      var list = asArray(data, ['conversations', 'threads', 'items']);
      var el = document.getElementById('conv-body');
      if (!el) return;
      if (!list.length) {
        el.innerHTML = '<p class="card">No conversations yet. <a href="#/chat">Start a chat</a> or ' +
          '<a href="#/cafs">browse CAFs</a> — usernames you chat with will stack up here.</p>';
        return;
      }
      el.innerHTML = '<div class="conv-stack">' + list.map(function (c) {
        var other = c.partner || c.other || c.user || {};
        var handle = c.handle || other.handle || '';
        var subscribed = c.subscribed === true;
        var partnerDeleted = c.partnerDeleted === true || other.status === 'DELETED';
        var href = (subscribed || partnerDeleted || c.isAdminPartner === true || c.dmUnlocked === true) ? '#/messages/' + encodeURIComponent(handle) : profileHref(handle);
        var preview = c.lastBody
          ? (c.lastMine ? 'You: ' : '') + c.lastBody
          : 'Say hello again…';
        var source = (c.sources || []).map(function (s) {
          return s === 'dm' ? 'Diary DM' : s === 'random' ? 'Random chat' : s === 'admin' ? 'Admin chat' : s;
        }).join(' · ');
        return '<a class="card conv-card' + (c.unreadCount ? ' has-unread' : '') + '" href="' + href + '">' + avatar(other, 52) +
          '<span class="conv-main">' +
          '<span class="conv-top"><b>' + esc(other.displayName || c.displayName || handle) + '</b>' + badge(other.role || c.role) +
          (c.unreadCount ? '<span class="pill-badge">' + c.unreadCount + ' unread</span>' : '') +
          '<span class="conv-time">' + esc(relTime(c.lastAt)) + '</span></span>' +
          '<span class="muted conv-handle">@' + esc(handle) + (source ? ' · ' + esc(source) : '') + '</span>' +
          '<span class="conv-preview">' + esc(preview) + '</span>' +
          '<span class="conv-status ' + (subscribed ? 'is-sub' : '') + '">' +
          (partnerDeleted ? 'Deleted user — tap to view thread history'
            : c.isAdminPartner === true ? 'Cuteyea Admin — tap to open your admin chat'
            : subscribed ? 'Subscribed — priority matching next login · tap to open diary DM'
            : c.priority === 'TIP' ? 'Tip priority pending — matched to this CAF first next login'
            : 'Tap to view profile') +
          '</span></span></a>';
      }).join('') + '</div>';
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      if (e.status === 401) { app.innerHTML = conversationsPrompt(); return; }
      var el = document.getElementById('conv-body');
      if (el) el.innerHTML = errorCard(e.message);
    });
  }

  /* ---------- subscriptions ---------- */
  function viewSubscriptions(seq) {
    if (!requireLogin()) return;
    app.innerHTML = '<div class="screen-head"><h1>My subscriptions</h1><p>Cancel anytime — access and priority pairing continue to period end, and you can undo.</p>' +
      '<p style="margin-top:10px"><a class="button ghost-link" href="#/conversations">Conversations <span class="pill-badge" data-conv-badge hidden></span></a> ' +
      '<a class="button ghost-link" href="#/notifications">🔔 Notifications</a></p></div><div id="subs-body">' + connectingCard('your subscriptions') + '</div>';
    reloadView = function () { viewSubscriptions(seq); };
    loadApi('/api/subscriptions').then(function (data) {
      if (seq !== routeSeq) return;
      var subs = asArray(data, ['subscriptions', 'subs', 'items']);
      var tips = asArray(data, ['tips']);
      var subscribers = asArray(data, ['subscribers']);
      var tipsReceived = asArray(data, ['tipsReceived']);
      var html = optInCard(data.checkinsOptIn !== false);
      var priority = data.priority || { subscriptions: [], tipCredits: [] };
      var ledgerSent = asArray(data, ['ledgerSent']);
      var ledgerReceived = asArray(data, ['ledgerReceived']);
      html += '<h2>Priority matching</h2>';
      if (priority.subscriptions.length || priority.tipCredits.length) {
        html += priority.subscriptions.map(function (x) {
          return '<div class="card"><b>Priority: subscribed CAF</b> — @' + esc(x.handle) +
            '<span class="muted"> Matched to them first next time you log on, when they are available.</span></div>';
        }).join('');
        html += priority.tipCredits.map(function (x) {
          return '<div class="card"><b>Tip priority pending</b> — @' + esc(x.handle) +
            '<span class="muted"> Matched to them first next login; the credit is used only after that match happens.</span></div>';
        }).join('');
      } else {
        html += '<p class="muted">Tip or subscribe to a CAF and you will be matched to them first next time you log on.</p>';
      }
      if (me && me.role === 'CAF') {
        var earn = data.earnings || {};
        var es = earn.summary || {};
        var estate = earn.state || {};
        var wb = es.whopBalance || null;
        html += '<h2>CAF earnings</h2><div class="card earnings-card">' +
          '<div class="stat-grid">' +
          '<div class="card"><b>' + money(es.grossCents) + '</b><div class="muted">Gross tips + subscriptions</div></div>' +
          '<div class="card"><b>' + money(es.platformCutCents) + '</b><div class="muted">Platform cut (20%)</div></div>' +
          '<div class="card"><b>' + money(es.beforeWhopFeesCents != null ? es.beforeWhopFeesCents : es.netCents) + '</b><div class="muted">Your 80% before WHOP merchant fees</div></div>' +
          '<div class="card"><b>' + (wb ? money(wb.afterFeesCents) : '—') + '</b><div class="muted">Whop balance after WHOP merchant fees' + (wb ? '' : ' (shown by Whop once available)') + '</div></div>' +
          '<div class="card"><b>' + (wb ? money(wb.availableCents) : money(es.availableCents)) + '</b><div class="muted">Available now' + (wb ? ' (after WHOP merchant fees)' : '') + '</div></div>' +
          '<div class="card"><b>' + (wb ? money((wb.pendingCents || 0) + (wb.reserveCents || 0)) : money(es.pendingCents)) + '</b><div class="muted">' + (wb ? 'Pending settlement (after WHOP merchant fees)' : 'Pending payout setup (before WHOP merchant fees)') + '</div></div>' +
          '<div class="card"><b>' + money(es.grossTipsCents) + ' / ' + money(es.grossSubscriptionsCents) + '</b><div class="muted">Tips / subscriptions gross</div></div>' +
          '</div>' +
          '<p class="muted">No payout form at signup. Your Whop subaccount setup starts only when you first earn or tap Withdraw — identity and bank/PayPal/card details are entered on Whop, never in cuteyea. ' +
          (estate.mock ? '<b>Payments are not configured in this environment:</b> balances are display-only here, so available now is $0.00.' : '') + '</p>' +
          '<p>Payout status: <b>' + esc(estate.payoutReady ? 'Ready' : (estate.onboardingStarted ? 'Setup pending' : 'Not started')) + '</b></p>' +
          '<span class="row"><button data-action="earnings-withdraw"' +
          ((es.netWithdrawableCents || 0) > 0 ? '' : ' disabled aria-disabled="true" title="Nothing to withdraw yet"') +
          '>Withdraw</button>' +
          '<button class="ghost" data-action="earnings-setup">Set up payouts</button></span>' +
          ((es.netWithdrawableCents || 0) > 0 ? ''
            : '<p class="muted">Withdraw is unavailable at $0.00 — ' +
              ((es.pendingPaymentCents || 0) > 0
                ? money(es.pendingPaymentCents) + ' (80% before WHOP merchant fees) is pending Whop settlement.'
                : 'earnings appear here after a tip or subscription settles.') + '</p>') +
          '<p class="status-line" data-earnings-status aria-live="polite"></p>' +
          ((earn.withdrawals || []).length ? '<h3>Withdrawal requests</h3>' + earn.withdrawals.map(function (w) {
            return '<div>' + money(w.amountCents) + ' · ' + esc(w.status) + (w.mock ? ' · mock' : '') + ' · ' + esc(fmtDate(w.createdAt)) + '</div>';
          }).join('') : '') +
          '</div>';
        html += '<a class="card conv-entry" href="#/checkins"><b>☀ Surprise check-ins &amp; jokes</b>' +
          '<span class="muted">Compose for your ' + subscribers.length + ' active subscriber' +
          (subscribers.length === 1 ? '' : 's') + ' — send now or schedule.</span>' +
          '<span aria-hidden="true">›</span></a>';
        html += '<h2>Your subscribers</h2>' + (subscribers.length
          ? subscribers.map(function (s) {
              var f = s.friend || {};
              return '<div class="card row">' + avatar(f) + '<div style="flex:1"><b>' + esc(f.displayName) + '</b> ' +
                '<span class="muted">@' + esc(f.handle) + ' · ' + money(s.priceCents) + '/month' +
                (s.checkinsOptIn === false ? ' · check-ins off' : '') + '</span></div>' +
                '<a class="button ghost-link" href="#/messages/' + encodeURIComponent(f.handle || '') + '">Diary DM</a></div>';
            }).join('')
          : '<p class="muted">No subscribers yet. Friends subscribe from your profile or by accepting a suggestion in chat.</p>');
        html += '<h2>Tips you received</h2>' + (tipsReceived.length
          ? tipsReceived.map(function (t) {
              // Status always shown (Dec 24 QA #32): a FAILED tip was
              // never received and must not read as earnings.
              var st = t.status === 'PAID' ? 'Paid'
                : t.status === 'PENDING_PAYMENT' ? 'Pending Whop payment — not received yet'
                : t.status === 'FAILED' ? 'Failed — not received, no charge was made'
                : esc(t.status || 'Unknown');
              return '<div class="card">Tip ' + money(t.amountCents) +
                ' · your 80% ' + money(t.netCents) + ' before WHOP merchant fees · <b>' + st + '</b> · ' + esc(fmtDate(t.createdAt)) + '</div>';
            }).join('')
          : '<p class="muted">No tips received yet.</p>');
      }
      if (!subs.length) html += '<p class="muted">No subscriptions yet. <a href="#/chat">Start a random chat</a> or <a href="#/cafs">browse CAFs</a>.</p>';
      html += subs.map(function (s) {
        var caf = s.caf || s.user || s.other || {};
        return '<div class="card"><div class="row"><b>' + esc(caf.displayName) + '</b>' + badge(caf.role) +
          ' <span class="muted">@' + esc(caf.handle) + '</span></div>' +
          '<p>' + money(s.priceCents) + '/month · status ' + esc(s.status) +
          (s.currentPeriodEnd ? ' · current period ends ' + esc(fmtDay(s.currentPeriodEnd)) : '') +
          (s.cancelAtPeriodEnd ? '<span class="error"> · cancelling at period end — access and priority pairing continue until then</span>' : '') + '</p>' +
          '<p class="muted">When you come online, you are paired with this CAF first when they are available.</p>' +
          (s.status === 'ACTIVE'
            ? '<span class="row">' + (s.cancelAtPeriodEnd
                ? '<button data-action="sub-action" data-sub="undo-cancel" data-handle="' + esc(caf.handle) + '">Keep subscription (undo cancel)</button>'
                : '<button class="ghost danger" data-action="sub-action" data-sub="cancel" data-handle="' + esc(caf.handle) + '">Cancel subscription</button>') +
              '<a class="button ghost-link" href="#/messages/' + encodeURIComponent(caf.handle || '') + '">Open diary DM</a></span>' +
              '<p class="error status-line" data-sub-error></p>'
            : '') + '</div>';
      }).join('');
      if (ledgerReceived.length) {
        html += '<h2>Payments you received (recipient ledger)</h2>' + ledgerReceived.map(function (l) {
          return '<div class="card">' + esc(l.type === 'TIP' ? 'Tip' : 'Subscription') + ' ' + money(l.amountCents) +
            ' · your 80% ' + money(l.netCents) + ' before WHOP merchant fees' +
            ' · ' + esc(l.status) + (l.mock ? ' · mock' : '') + ' · ' + esc(fmtDate(l.createdAt)) + '</div>';
        }).join('');
      }
      if (ledgerSent.length) {
        html += '<h2>Payments you sent</h2>' + ledgerSent.map(function (l) {
          return '<div class="card">' + esc(l.type === 'TIP' ? 'Tip' : 'Subscription') + ' ' + money(l.amountCents) +
            ' to @' + esc(l.recipientHandle) + ' · their 80% ' + money(l.netCents) + ' before WHOP merchant fees' +
            ' · ' + esc(l.status) + (l.mock ? ' · mock' : '') + ' · ' + esc(fmtDate(l.createdAt)) + '</div>';
        }).join('');
      }
      html += '<h2>Tips you sent</h2>';
      html += tips.length
        ? tips.map(function (t) {
            var st2 = t.status === 'PAID' ? 'Paid'
              : t.status === 'PENDING_PAYMENT' ? 'Pending Whop payment'
              : t.status === 'FAILED' ? 'Failed — no charge was made'
              : esc(t.status || 'Unknown');
            return '<div class="card">' + money(t.amountCents) + ' to @' + esc(t.recipientHandle) +
              ' · their 80% ' + money(t.netCents) + ' before WHOP merchant fees · <b>' + st2 + '</b> · ' + esc(fmtDate(t.createdAt)) + '</div>';
          }).join('')
        : '<p class="muted">No tips yet.</p>';
      document.getElementById('subs-body').innerHTML = html;
      wireOptInToggles(document.getElementById('subs-body'));
      renderBadges();
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      if (e.status === 401) { location.hash = '#/login'; return; }
      document.getElementById('subs-body').innerHTML = errorCard(e.message);
    });
  }

  /* ---------- notifications + surprise check-ins (Batch 4) ---------- */
  // Opt-in default ON (server default); clear opt-out here, in Subs and on
  // own Profile. Opting out stops future check-ins incl. already-scheduled.
  function optInCard(optIn) {
    return '<section class="card optin-card"><div class="row"><div style="flex:1">' +
      '<b>Surprise check-ins &amp; jokes</b>' +
      '<p class="muted" style="margin:4px 0 0">Your CAF may send an occasional kind check-in or gentle joke to your diary DM. ' +
      'This is <b>on by default</b> — turn it off anytime and no new ones will be sent to you.</p></div>' +
      '<label class="switch"><input type="checkbox" data-optin-toggle' + (optIn ? ' checked' : '') +
      ' aria-label="Receive surprise check-ins and jokes"><span></span></label></div>' +
      '<p class="status-line" data-optin-status aria-live="polite"></p></section>';
  }
  function wireOptInToggles(root) {
    (root || document).querySelectorAll('[data-optin-toggle]').forEach(function (box) {
      if (box.dataset.wired) return;
      box.dataset.wired = '1';
      box.addEventListener('change', function () {
        var card = box.closest('.optin-card');
        var status = card && card.querySelector('[data-optin-status]');
        box.disabled = true;
        api('/api/profile', { method: 'PATCH', body: { checkinsOptIn: box.checked }, timeout: 75000 })
          .then(function (d) {
            box.disabled = false;
            if (d && d.user) setMe(d.user);
            if (status) status.innerHTML = box.checked
              ? '<span class="ok">On — surprise check-ins welcome ✓</span>'
              : '<span class="ok">Off — you will not receive new surprise check-ins or jokes.</span>';
          }).catch(function (err) {
            box.disabled = false; box.checked = !box.checked;
            if (status) status.innerHTML = '<span class="error">' + esc(err.message) + '</span>';
          });
      });
    });
  }
  var NOTIF_ICONS = {
    NEW_DM: '✉', NEW_SUBSCRIBER: '★', OFFER_SUGGESTED: '♥',
    OFFER_ACCEPTED: '✓', OFFER_DECLINED: '○', TIP_RECEIVED: '💜', CHECKIN_RECEIVED: '☀',
    ADMIN_MESSAGE: '🛡', REFUND_NOTICE: '↩'
  };
  function viewNotifications(seq) {
    if (!requireLogin()) return;
    app.innerHTML = '<div class="screen-head"><h1>Notifications</h1>' +
      '<p>New diary messages, subscribers, offers, tips, surprise check-ins and messages from Cuteyea Admin (including refund updates). ' +
      'In-app only for now — no push or email yet.</p></div>' +
      '<div class="row" style="margin-bottom:10px"><button type="button" class="ghost" id="notif-read-all">Mark all read</button>' +
      '<span class="muted" id="notif-count" aria-live="polite"></span></div>' +
      '<div id="notif-body">' + connectingCard('your notifications') + '</div>';
    reloadView = function () { viewNotifications(seq); };
    function load(first) {
      return loadApi('/api/notifications', { wakeMs: first ? undefined : 20000 }).then(function (data) {
        if (seq !== routeSeq) return;
        applyBadgeCounts(data);
        var list = asArray(data, ['notifications', 'items']);
        var countEl = document.getElementById('notif-count');
        if (countEl) countEl.textContent = data.unreadNotifications
          ? data.unreadNotifications + ' unread' : 'All caught up ✓';
        var el = document.getElementById('notif-body');
        if (!el) return;
        if (!list.length) {
          el.innerHTML = '<p class="card">Nothing yet. When a friend writes, subscribes, tips or sends a surprise check-in, it will appear here.</p>';
          return;
        }
        el.innerHTML = '<div class="notif-stack">' + list.map(function (n) {
          return '<button type="button" class="card notif-card' + (n.read ? '' : ' is-unread') +
            '" data-notif-id="' + esc(n.id) + '" data-notif-link="' + esc(n.link || '') + '">' +
            '<span class="notif-ico" aria-hidden="true">' + (NOTIF_ICONS[n.type] || '♥') + '</span>' +
            '<span class="notif-main"><b>' + esc(n.title) + '</b>' +
            (n.body ? '<span class="notif-body">' + esc(n.body) + '</span>' : '') +
            '<span class="muted notif-time">' + esc(relTime(n.createdAt)) +
            (n.actorHandle ? ' · @' + esc(n.actorHandle) : '') + '</span></span>' +
            (n.read ? '' : '<span class="unread-dot" aria-label="unread"></span>') + '</button>';
        }).join('') + '</div>';
        el.querySelectorAll('[data-notif-id]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var link = btn.getAttribute('data-notif-link');
            post('/api/notifications', { action: 'read', id: btn.getAttribute('data-notif-id') })
              .then(applyBadgeCounts).catch(function () {});
            if (link) location.hash = link;
            else load(false);
          });
        });
      }).catch(function (e) {
        if (seq !== routeSeq || !first) return;
        if (e.status === 401) { location.hash = '#/login'; return; }
        var el = document.getElementById('notif-body');
        if (el) el.innerHTML = errorCard(e.message);
      });
    }
    document.getElementById('notif-read-all').addEventListener('click', function () {
      post('/api/notifications', { action: 'read-all' }).then(function (d) {
        applyBadgeCounts(d); load(false);
      }).catch(function () {});
    });
    load(true);
    var timer = setInterval(function () { load(false); }, 10000);
    onCleanup(function () { clearInterval(timer); });
  }

  // Wall-clock time in a timezone -> UTC Date (composer schedule picker).
  function zonedTimeToUtc(localValue, timeZone) {
    // localValue: "YYYY-MM-DDTHH:mm" from <input type=datetime-local>
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(localValue || '');
    if (!m) return null;
    var guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hour12: false, year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
      }).formatToParts(new Date(guess));
      var got = {};
      parts.forEach(function (p) { got[p.type] = +p.value; });
      var asUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour % 24, got.minute, got.second);
      return new Date(guess - (asUtc - guess));
    } catch (e) {
      return new Date(localValue); // browser-local fallback
    }
  }
  function defaultScheduleValue() {
    var d = new Date(Date.now() + 3600e3);
    d.setMinutes(0, 0, 0);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function checkinStatusLine(c) {
    if (c.status === 'SCHEDULED') {
      return 'Scheduled for ' + fmtDate(c.scheduledFor) + (c.timezone ? ' (' + esc(c.timezone) + ')' : '') +
        ' — sends when due while the app is in use.';
    }
    if (c.status === 'CANCELLED') return 'Cancelled — not sent.';
    if (c.status === 'SENT') {
      return 'Sent ' + fmtDate(c.sentAt || c.createdAt) + ' · delivered to ' + c.deliveredCount +
        (c.skippedCount ? ' · skipped ' + c.skippedCount + ' (opted out / no longer subscribed)' : '');
    }
    return esc(c.status);
  }
  function viewCheckins(seq) {
    if (!requireLogin()) return;
    app.innerHTML = '<div class="screen-head"><h1>Surprise check-ins &amp; jokes</h1>' +
      '<p>Send a kind, platonic check-in or a gentle joke to your subscribers\' diary DMs — now, or scheduled. ' +
      'Friends who opted out never receive them.</p></div>' +
      '<div id="checkins-body">' + connectingCard('your check-ins') + '</div>';
    reloadView = function () { viewCheckins(seq); };
    loadApi('/api/checkins').then(function (data) {
      if (seq !== routeSeq) return;
      var el = document.getElementById('checkins-body');
      if (!el) return;
      var optIn = data.checkinsOptIn !== false;
      if (!me || me.role !== 'CAF') {
        el.innerHTML = '<p class="card">Surprise check-ins are sent by your CAF to their subscribers. ' +
          'You choose whether to receive them:</p>' + optInCard(optIn);
        wireOptInToggles(el);
        return;
      }
      var templates = asArray(data, ['templates']);
      var subscribers = asArray(data, ['subscribers']);
      var mine = asArray(data, ['checkins']);
      var browserTz = '';
      try { browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
      var myTz = (me && me.timezone) || browserTz || 'America/Chicago';
      var tplOptions = '<option value="">Write my own…</option>' + templates.map(function (t) {
        return '<option value="' + esc(t.id) + '">' + (t.kind === 'JOKE' ? '😊 Joke — ' : '☀ Check-in — ') +
          esc(t.label) + '</option>';
      }).join('');
      var subChecks = subscribers.length ? subscribers.map(function (s) {
        var optedOut = s.checkinsOptIn === false;
        return '<label class="radio sub-check"><input type="checkbox" name="recipient" value="' + esc(s.handle) + '"' +
          (optedOut ? ' disabled' : '') + '><span><b>' + esc(s.displayName) + '</b> @' + esc(s.handle) +
          (optedOut ? ' <span class="muted">(opted out — will not receive)</span>' : '') + '</span></label>';
      }).join('') : '<p class="muted">No active subscribers yet — check-ins unlock when a friend subscribes.</p>';
      el.innerHTML =
        '<form class="card form" id="checkin-form"><h3 style="margin-top:0">Compose</h3>' +
        '<fieldset><legend>Kind</legend><div class="row">' +
        '<label class="radio"><input type="radio" name="kind" value="CHECKIN" checked><span>☀ Check-in</span></label>' +
        '<label class="radio"><input type="radio" name="kind" value="JOKE"><span>😊 Joke</span></label></div></fieldset>' +
        '<label>Template<select id="checkin-template">' + tplOptions + '</select></label>' +
        '<label>Message<textarea id="checkin-body" rows="4" maxlength="1000" ' +
        'placeholder="How are you, really? Platonic and kind — no contact details."></textarea></label>' +
        '<fieldset><legend>Send to</legend>' +
        '<label class="radio"><input type="radio" name="audience" value="ALL" checked><span>All active subscribers (' +
        subscribers.length + ')</span></label>' +
        '<label class="radio"><input type="radio" name="audience" value="SELECTED"><span>Selected subscribers</span></label>' +
        '<div id="checkin-recipients" hidden>' + subChecks + '</div></fieldset>' +
        '<fieldset><legend>When</legend>' +
        '<label class="radio"><input type="radio" name="when" value="now" checked><span>Send now</span></label>' +
        '<label class="radio"><input type="radio" name="when" value="schedule"><span>Schedule</span></label>' +
        '<div id="checkin-schedule" hidden>' +
        '<label>Date &amp; time<input type="datetime-local" id="checkin-at" value="' + defaultScheduleValue() + '"></label>' +
        '<label>Timezone<select id="checkin-tz">' + timezoneOptions(myTz) + '</select></label>' +
        '<p class="muted field-note">Stored in UTC and delivered when due while the app is in use ' +
        '(no background sender yet, so it may land a little late if nobody is around).</p></div></fieldset>' +
        '<p class="error status-line" data-checkin-error role="alert"></p>' +
        '<p class="ok status-line" data-checkin-ok aria-live="polite"></p>' +
        '<button id="checkin-send">Send surprise</button></form>' +
        optInCard(optIn) +
        '<h2>Sent &amp; scheduled</h2><div id="checkin-list">' +
        (mine.length ? mine.map(function (c) {
          return '<div class="card checkin-row"><div class="row"><b>' +
            (c.kind === 'JOKE' ? '😊 Joke' : '☀ Check-in') + '</b>' +
            '<span class="muted">' + (c.audience === 'SELECTED'
              ? 'to ' + (c.recipientCount || 0) + ' selected' : 'to all subscribers') + '</span>' +
            '<span class="spacer"></span>' +
            (c.status === 'SCHEDULED'
              ? '<button type="button" class="ghost danger" data-cancel-checkin="' + esc(c.id) + '">Cancel</button>' : '') +
            '</div><p style="margin:8px 0">' + esc(c.body) + '</p>' +
            '<p class="muted" style="margin:0">' + checkinStatusLine(c) + '</p></div>';
        }).join('') : '<p class="muted">Nothing sent yet — your first surprise will appear here.</p>') +
        '</div>';
      wireOptInToggles(el);
      var form = document.getElementById('checkin-form');
      var bodyEl = document.getElementById('checkin-body');
      var tplEl = document.getElementById('checkin-template');
      tplEl.addEventListener('change', function () {
        var t = templates.filter(function (x) { return x.id === tplEl.value; })[0];
        if (t) {
          bodyEl.value = t.body;
          form.querySelectorAll('input[name=kind]').forEach(function (r) { r.checked = r.value === t.kind; });
        }
      });
      form.addEventListener('change', function (e) {
        if (e.target.name === 'audience') {
          document.getElementById('checkin-recipients').hidden = e.target.value !== 'SELECTED';
        }
        if (e.target.name === 'when') {
          document.getElementById('checkin-schedule').hidden = e.target.value !== 'schedule';
          document.getElementById('checkin-send').textContent =
            e.target.value === 'schedule' ? 'Schedule surprise' : 'Send surprise';
        }
      });
      el.querySelectorAll('[data-cancel-checkin]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          btn.disabled = true;
          post('/api/checkins', { action: 'cancel', id: btn.getAttribute('data-cancel-checkin') })
            .then(function () { viewCheckins(seq); })
            .catch(function (err) { btn.disabled = false; alert(err.message); });
        });
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var errEl = form.querySelector('[data-checkin-error]');
        var okEl = form.querySelector('[data-checkin-ok]');
        var btn = document.getElementById('checkin-send');
        errEl.textContent = ''; okEl.textContent = '';
        var text = bodyEl.value.trim();
        if (!text) { errEl.textContent = 'Pick a template or write your check-in first.'; return; }
        if (checkCrisisClient(text)) {
          showCrisisCard();
          errEl.textContent = 'That wording sounds like crisis language, so it was not sent. Call or text 988 (US) if you need help.';
          return;
        }
        if (checkContactClient(text)) { bodyEl.value = ''; errEl.textContent = DELETED_NOTICE; return; }
        var f = new FormData(form);
        var payload = { kind: f.get('kind'), body: text, audience: f.get('audience') };
        if (tplEl.value) payload.templateId = tplEl.value;
        if (payload.audience === 'SELECTED') {
          payload.recipientHandles = Array.prototype.map.call(
            form.querySelectorAll('input[name=recipient]:checked'), function (c) { return c.value; });
          if (!payload.recipientHandles.length) { errEl.textContent = 'Pick at least one subscriber, or send to all.'; return; }
        }
        if (f.get('when') === 'schedule') {
          var tz = document.getElementById('checkin-tz').value;
          var at = zonedTimeToUtc(document.getElementById('checkin-at').value, tz);
          if (!at || isNaN(at)) { errEl.textContent = 'Pick a valid date and time.'; return; }
          if (at.getTime() < Date.now() - 60e3) { errEl.textContent = 'That time is already past — pick a future time, or send now.'; return; }
          payload.scheduledFor = at.toISOString(); // UTC; timezone kept for display
          payload.timezone = tz;
        }
        btn.disabled = true; btn.textContent = 'Sending…';
        post('/api/checkins', payload, { timeout: 75000 }).then(function (d) {
          okEl.textContent = d.scheduled
            ? 'Scheduled ✓ — it will land in their diary DM when due.'
            : 'Sent ✓ — delivered to ' + d.delivered + ' subscriber' + (d.delivered === 1 ? '' : 's') +
              (d.skipped ? ' (' + d.skipped + ' skipped: opted out or no longer subscribed)' : '') + '.';
          setTimeout(function () { if (seq === routeSeq) viewCheckins(seq); }, 1200);
        }).catch(function (err) {
          btn.disabled = false;
          btn.textContent = f.get('when') === 'schedule' ? 'Schedule surprise' : 'Send surprise';
          if (err.data && err.data.crisis) showCrisisCard();
          if (err.status === 422) bodyEl.value = '';
          errEl.textContent = err.message;
        });
      });
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      if (e.status === 401) { location.hash = '#/login'; return; }
      var el = document.getElementById('checkins-body');
      if (el) el.innerHTML = errorCard(e.message);
    });
  }

  /* ---------- random chat ---------- */
  function viewChat(seq, query) {
    app.innerHTML = '<div id="chat-root" class="chat-screen"></div>';
    reloadView = function () { viewChat(seq, query); };
    var paymentReturn = !!(query && query.get && query.get('payment'));
    var root = document.getElementById('chat-root');
    var attested = false;
    attested = store.get('ca_adult') === '1'; try { attested = attested || sessionStorage.getItem('ca_adult') === '1'; } catch (e) {}
    if (!me && !attested) {
      root.innerHTML = '<div class="gate-screen home-screen">' +
        '<img class="home-logo" src="logo-wide.png" alt="cuteyea logo"><p class="home-brand">cuteyea</p>' +
        '<h1 class="home-headline"><span class="headline-line headline-line--one">Chat with one.</span><span class="headline-line headline-line--two">Chat with all.</span></h1>' +
        '<p class="home-free-note">Free to use. Registration is optional. <button type="button" class="home-more-less" data-home-more aria-expanded="false" aria-controls="chat-home-intro">read more</button></p>' +
        '<div class="home-intro-wrap"><p class="home-intro home-desc-box" id="chat-home-intro" hidden><span class="home-desc-head"><span class="headline-line headline-line--one">Spontaneous chats</span> • <span class="headline-line headline-line--two">Platonic companions</span></span><span class="home-desc-text">Some of the people you\'ll meet here have a real gift for sharing kind words that others can relate to, uplifting the soul with good laughs, and helping others see life from a fresh angle.</span><span class="home-desc-text">Here, you can build genuine chat-buddy companionship and discover what everyday life is like in other parts of the world, through healthy, platonic conversations \u2014 with no expectation of a date or romance.</span><span class="home-motto-text">You have one life. Live it fully, through friendly conversation with people across the globe.</span></p>' +
        '</div>' +
        '<div class="start-card"><p class="consent"><span>I am 18+. I am entering as a Guest. Platonic only; admins can read messages for safety. I accept the <a href="#/terms">Terms of Service</a>.</span></p>' +
        '<p class="error status-line" id="chat-gate-error"></p>' +
        '<div class="slide-start" id="chat-gate-start"><span class="slide-fill" aria-hidden="true"></span><span class="slide-label" aria-hidden="true">Slide to start chatting</span><button type="button" class="slide-handle" aria-label="Slide to start chatting. By sliding to the end you confirm the statement above."><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h15M13 5l7 7-7 7"/></svg></button></div>' +
        '<p class="online-count" id="chat-online-count" aria-live="polite"></p></div>' +
        '<p class="home-links"><a href="#/login">Log in</a> \u00b7 <a href="#/signup">Sign up</a> \u00b7 <a href="#/about">About</a> \u00b7 <a href="#/how-it-works">How it works</a> · <a href="/articles/">Articles</a></p></div>';
      wireHomeDesc();
      wireOnlineCount(document.getElementById('chat-online-count'));
      wireSlideStart(document.getElementById('chat-gate-start'), function () {
        store.set('ca_adult', '1'); try { sessionStorage.setItem('ca_adult', '1'); } catch (e) {}
        startRandomChat(seq, root, paymentReturn);
      });
      return;
    }
    startRandomChat(seq, root, paymentReturn);
  }

  function startRandomChat(seq, root, paymentReturn) {
    var st = null, renderedKey = '', lastMsgSig = '', failures = 0, stopped = false, returnEnded = false;
    var lastPartnerHandle = null, endedPartnerHandle = null; // Guest chat-end signup prompt (Dec 23)
    try { var lp = JSON.parse(store.get('ca_last_partner') || 'null');
      if (lp && lp.handle && Date.now() - (lp.at || 0) < 60 * 60000) lastPartnerHandle = lp.handle; } catch (e) {}
    root.innerHTML = '<div class="waiting-screen">' +
      '<h2>Connecting...</h2><p>Finding someone to connect you to</p>' +
      '<div class="waiting-heart" aria-hidden="true">💜</div>' +
      '<p>Platonic friendship only. Admins can read messages for safety. Contact details are blocked.</p>' +
      '<p class="status-line" id="chat-connect-status"></p>' +
      '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>';

    function setNotice(text, isError) {
      var el = document.getElementById('chat-notice');
      if (el) { el.textContent = text || ''; el.className = isError ? 'error' : 'ok'; }
    }
    function setError(text) {
      var el = document.getElementById('chat-error');
      if (el) el.textContent = text || '';
      else if (text) setNotice(text, true);
    }

    // Guest chat-end prompt (owner Dec 23 2026): a Guest who just had
    // a chat with a registered Friend/CAF is offered signup to
    // favorite that partner and reconnect; the pending favorite is
    // added on signup (same store as the in-chat ☆ flow).
    function guestEndedPrompt() {
      if (me || !endedPartnerHandle) return '';
      return '<div class="card"><p><b>Enjoyed that chat?</b> Sign up free to add @' + esc(endedPartnerHandle) +
        ' to your favorites, so you can reconnect with them in the future — favorites are matched to you first when you join chat.</p>' +
        '<a class="button" href="#/signup" data-ended-signup="' + esc(endedPartnerHandle) + '">Sign up free to favorite @' + esc(endedPartnerHandle) + '</a></div>';
    }
    function renderWaiting(priority) {
      renderedKey = 'waiting:' + (priority ? priority.type : '') + ':' + (endedPartnerHandle || ''); lastMsgSig = '';
      root.innerHTML = '<div class="waiting-screen">' +
        '<h2>Connecting...</h2>' +
        '<p>' + (priority
          ? 'Looking for your priority CAF first — subscribers and tippers are matched to their CAF before general matching.'
          : 'Finding someone to connect you to') + '</p>' +
        '<div class="waiting-heart" aria-hidden="true">💜</div>' +
        '<p>Platonic friendship only. Admins can read messages for safety. Contact details are blocked.</p>' +
        '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<p class="error status-line" id="chat-error"></p><p class="ok" id="chat-notice"></p>' +
        (priority ? '<button data-chat-action="skip-priority" style="min-width:220px">Skip priority — match me generally</button>' +
          '<p class="muted">Your tip priority is kept if you skip; it is used only when you are actually matched to that CAF.</p>' : '') +
        '<button class="ghost" data-chat-action="leave" style="min-width:180px">Stop waiting</button>' + guestEndedPrompt() + '</div>';
    }
    function renderIdleEnded(reason) {
      if (!me && lastPartnerHandle) endedPartnerHandle = lastPartnerHandle;
      renderedKey = 'idle-ended:' + (reason || '') + ':' + (endedPartnerHandle || ''); lastMsgSig = '';
      root.innerHTML = '<div class="waiting-screen">' +
        '<h2>Chat ended</h2>' +
        '<p>' + (paymentReturn
          ? 'Welcome back — thanks for your support. That chat has ended; join another chat whenever you are ready.'
          : reason === 'idle-timeout'
          ? 'This chat ended after 2 minutes with no messages from either side.'
          : 'Your partner left.') + '</p>' +
        '<div class="waiting-heart" aria-hidden="true">💜</div>' +
        '<p class="error status-line" id="chat-error"></p><p class="ok" id="chat-notice"></p>' +
        '<button data-chat-action="requeue" style="min-width:220px">Find someone new</button>' +
        '<button class="ghost" data-chat-action="leave" style="min-width:180px">Leave</button>' + guestEndedPrompt() + '</div>';
    }
    function partnerActions(p, myRole) {
      // Suggest is the CAF's own action; tip/subscribe icons for the
      // partner live below their username (cafMoneyIcons).
      if ((myRole === 'CAF' || (me && me.role === 'CAF')) && p.handle && !(me && me.handle === p.handle) && !p.subscribedToMe) {
        return '<button type="button" class="chat-icon-btn is-accent" data-chat-action="suggest" data-tooltip="Suggest subscription" title="Suggest subscription" aria-label="Suggest a subscription amount">' + SUGGEST_SVG + '</button>';
      }
      return '';
    }
    function renderChat(p) {
      renderedKey = 'chat:' + (st.chatId || '') + ':' + (p.handle || p.displayName);
      lastMsgSig = '';
      root.innerHTML =
        '<div class="chat-partner"><div class="chat-partner-top">' + avatar(p, 40) +
        '<div class="chat-partner-name"><b>' + esc(p.displayName) + badge(p.role) + '</b>' +
        '<span class="muted">' + (p.handle ? '@' + esc(p.handle) : 'Guest') + ' · you are <span id="chat-me-name"></span></span>' +
        '<div class="chat-icon-row">' + cafMoneyIcons(p, p.subscribed) +
        ((p.isCaf === true || p.role === 'CAF') ? '' : (p.handle ? favBtn(p.handle, p.isFavorite) : favBtnGuest())) + chatActionIcons(p) +
        '<span class="chat-partner-actions" id="chat-partner-actions">' + partnerActions(p, st && st.me && st.me.role) + '</span></div></div></div>' +
        '<span class="ok chat-notice" id="chat-notice" role="status"></span>' +
        '<p class="muted chat-reconnecting" id="chat-reconnecting" role="status" hidden></p>' +
        '<p class="muted chat-idle-warning" id="chat-idle-warning" role="status" hidden></p></div>' +
        '<div class="chat-messages" id="chat-box"></div>' +
        '<form class="composer" id="chat-form">' +
        '<p class="error status-line" id="chat-error"></p>' +
        '<div class="composer-row"><textarea name="body" maxlength="2000" rows="1" placeholder="Write a kind message…" aria-label="Message"></textarea>' +
        '<button type="submit" class="send-btn" aria-label="Send message">➤</button></div>' +
        '<div class="chat-bottom-actions">' +
        '<button type="button" class="next-btn" data-chat-action="next">New chat</button>' +
        '<button type="button" class="ghost leave-btn" data-chat-action="leave">Leave</button></div></form>';
      wireMoneyIcons(root.querySelector('[data-money-icons]'), p, {
        subscribed: p.subscribed, chatId: st && st.chatId,
        onDone: function (d) {
          setNotice(d && d.cancelled ? 'Subscription will end at period end — undo anytime in Subscriptions.'
            : 'Subscribed to @' + p.handle + ' — priority matching to this CAF next time you log on. Manage or cancel anytime in Subscriptions.');
          poll();
        },
        onError: setError,
        onAsk: function () {
          post('/api/random', { action: 'message', body: 'Hi! I would like to subscribe — please suggest an amount for me?' })
            .then(function (d) { setNotice('Asked — they can suggest an amount right here in chat.'); if (d && d.status) applyState(d); })
            .catch(function (err) { setError(err.message); });
        }
      });
      document.getElementById('chat-form').addEventListener('submit', function (e) {
        e.preventDefault();
        var ta = e.target.querySelector('textarea');
        var text = ta.value;
        if (!text.trim()) return;
        ta.value = '';
        if (checkCrisisClient(text)) showCrisisCard();
        if (checkContactClient(text)) { setError(DELETED_NOTICE); return; }
        setError('');
        post('/api/random', { action: 'message', body: text }).then(function (d) {
          if (d && d.crisis) showCrisisCard();
          applyState(d);
        }).catch(function (err) {
          if (err.data && err.data.crisis) showCrisisCard();
          if (err.data && err.data.status === 'idle') { applyState(err.data); return; }
          setError(err.message); if (err.status !== 422) ta.value = text;
        });
      });
    }
    function applyState(d) {
      if (seq !== routeSeq || stopped || !d || !d.status) return;
      st = d; failures = 0;
      if (d.chatId) store.set('ca_chat_id', d.chatId); else if (d.status === 'idle') store.set('ca_chat_id', null);
      if (d.status === 'idle') {
        var ikey = 'idle-ended:' + (d.endReason || d.partnerLeftReason || '') + ':' + (lastPartnerHandle || '');
        if (renderedKey !== ikey) renderIdleEnded(d.endReason || d.partnerLeftReason);
      } else if (d.status === 'waiting') {
        if (d.partnerLeft && !me && lastPartnerHandle) endedPartnerHandle = lastPartnerHandle;
        var wkey = 'waiting:' + (d.priority ? d.priority.type : '') + ':' + (endedPartnerHandle || '');
        if (renderedKey !== wkey) renderWaiting(d.priority);
      } else if (d.status === 'chatting' && d.partner) {
        // Remember a registered partner (never the Host) for the
        // Guest chat-end favorite prompt.
        if (d.partner.handle && d.partner.handle !== 'cuteyea_host') {
          lastPartnerHandle = d.partner.handle;
          store.set('ca_last_partner', JSON.stringify({ handle: lastPartnerHandle, at: Date.now() }));
        } else if (!d.partner.handle) { lastPartnerHandle = null; store.set('ca_last_partner', null); }
        var key = 'chat:' + (d.chatId || '') + ':' + (d.partner.handle || d.partner.displayName);
        if (key !== renderedKey) renderChat(d.partner);
        var idleEl = document.getElementById('chat-idle-warning');
        if (idleEl) {
          var idleLeft = d.idleEndsAt ? Math.ceil((new Date(d.idleEndsAt).getTime() - Date.now()) / 1000) : 999;
          idleEl.hidden = !(idleLeft <= 30 && idleLeft > 0);
          idleEl.textContent = idleEl.hidden ? '' : 'Chat ends in ' + idleLeft + 's if no message is sent.';
        }
        var rec = document.getElementById('chat-reconnecting');
        if (rec) { rec.hidden = !d.partner.reconnecting; rec.textContent = d.partner.reconnecting ? 'Partner reconnecting… they may have switched apps — this chat stays open for a few minutes.' : ''; }
        var actions = document.getElementById('chat-partner-actions');
        if (actions) {
          var aHtml = partnerActions(d.partner, d.me && d.me.role);
          if (actions.innerHTML !== aHtml) actions.innerHTML = aHtml;
        }
        var msgs = d.messages || [];
        var sig = msgs.length + ':' + (msgs.length ? msgs[msgs.length - 1].id : '');
        if (sig !== lastMsgSig) {
          lastMsgSig = sig;
          var box = document.getElementById('chat-box');
          if (box) {
            var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
            box.innerHTML = msgs.length
              ? msgs.map(function (m) {
                  if (m.kind === 'OFFER') {
                    return '<div class="offer-card"><b>' + esc(m.body) + '</b>' +
                      '<p class="muted">Accepting subscribes you at ' + money(m.offerPriceCents) + '/month via Whop checkout, unlocks the private diary DM and priority pairing once payment confirms. Cancel anytime.</p>' +
                      (m.offerStatus === 'PENDING' && !m.mine
                        ? '<div class="row"><button data-chat-action="accept-offer" data-offer="' + esc(m.id) + '">Accept — ' + money(m.offerPriceCents) + '/month</button>' +
                          '<button class="ghost" data-chat-action="decline-offer" data-offer="' + esc(m.id) + '">Not now</button></div>'
                        : '<p class="muted">' + (m.offerStatus === 'ACCEPTED' ? 'Accepted ✓ Subscription active.' : m.offerStatus === 'DECLINED' ? 'Declined — chat stays free.' : 'Offer sent — waiting for their reply.') + '</p>') +
                      '<div class="msg-time">' + esc(fmtTime(m.at || m.createdAt)) + '</div></div>';
                  }
                  return '<div class="msg ' + (m.mine ? 'mine' : '') + '">' + esc(m.body) +
                    '<div class="msg-time">' + esc(fmtTime(m.at || m.createdAt)) + '</div></div>';
                }).join('')
              : '<div class="chat-empty"><img src="logo.png" alt=""><p><b>You are connected.</b><br>Say hello — ask how they are, really. Kind words soothe and comfort.</p></div>';
            box.scrollTop = box.scrollHeight;
          }
        }
      }
      var meEl = document.getElementById('chat-me-name');
      if (meEl && d.me) meEl.textContent = d.me.displayName + (d.me.handle ? ' (@' + d.me.handle + ')' : '');
      if (d.partnerLeft && d.status !== 'idle') setNotice(d.status === 'chatting' ? 'Your previous partner left.' : 'Your partner left. Finding someone new…');
    }
    function act(action, extra) {
      setError('');
      var body = Object.assign({ action: action }, extra || {});
      return post('/api/random', body).then(function (d) { if (d && d.status) applyState(d); return d; })
        .catch(function (e) {
          if (e.data && e.data.status === 'replaced') { poll(); return; }
          setError(e.message);
        });
    }
    var pollInFlight = 0, pollGen = 0;
    function poll() {
      // A poll stuck in wake-retry (API deploy restart) must not block
      // fresh polls: after 8s a new poll supersedes it (generation guard
      // ignores the stale response), so a matched chat renders in seconds.
      if (stopped || seq !== routeSeq || returnEnded) return;
      if (pollInFlight && Date.now() - pollInFlight < 8000) return;
      pollInFlight = Date.now();
      var gen = ++pollGen;
      api('/api/random', { timeout: 8000, wakeMs: 12000 }).then(function (d) {
        if (gen !== pollGen) return;
        pollInFlight = 0; failures = 0; setError(''); applyState(d);
      }).catch(function (e) {
        if (gen !== pollGen) return;
        pollInFlight = 0;
        if (seq !== routeSeq || stopped) return;
        if (e.data && e.data.status === 'replaced') {
          stopped = true; clearInterval(timer);
          root.innerHTML = '<div class="gate-screen"><div class="card"><h3 style="margin-top:0">Chat replaced</h3>' +
            '<p class="muted">A new chat was started in another session, so this one ended. Only one active chat per person.</p>' +
            '<button data-action="retry-view">Start new chat here</button></div></div>';
          return;
        }
        if (e.status === 403) {
          stopped = true;
          root.innerHTML = '<div class="gate-screen"><div class="card"><p class="error">' + esc(e.message) + '</p><a class="button" href="#/">Back home</a></div></div>';
          return;
        }
        failures++;
        if (failures >= 2) setError('Reconnecting…');
      });
    }

    function confirmBlock() {
      var backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Block and next">' +
        '<h3 style="margin-top:0">Block &amp; next?</h3>' +
        '<p class="muted">You will not be matched with this person again, and we will find someone new.</p>' +
        '<div class="row"><button type="button" data-block-confirm>Block &amp; next</button>' +
        '<button type="button" class="ghost" data-block-cancel>Cancel</button></div></div>';
      document.body.appendChild(backdrop);
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop || e.target.closest('[data-block-cancel]')) { backdrop.remove(); return; }
        if (!e.target.closest('[data-block-confirm]')) return;
        backdrop.remove();
        act('block').then(function () { setNotice('Blocked. Finding someone new…'); });
      });
    }
    root.addEventListener('click', function (e) {
      var signupLink = e.target.closest('[data-ended-signup]');
      if (signupLink) {
        store.set('ca_pending_favorite', JSON.stringify({
          handle: signupLink.getAttribute('data-ended-signup'), returnChat: false, at: Date.now() }));
        return;
      }
      var btn = e.target.closest('[data-chat-action]');
      if (!btn || !st) return;
      var action = btn.getAttribute('data-chat-action');
      if (action === 'leave') {
        stopped = true; store.set('ca_chat_id', null);
        post('/api/random', { action: 'leave' }, { timeout: 8000, noWake: true }).catch(function () {})
          .then(function () { location.hash = '#/'; });
      } else if (action === 'requeue') {
        returnEnded = false; endedPartnerHandle = null; setNotice(''); act('start');
      } else if (action === 'next') {
        setNotice(''); act('next');
      } else if (action === 'skip-priority') {
        setNotice(''); act('skip-priority');
      } else if (action === 'report') {
        act('report').then(function () { setNotice('Reported. Admins will review this chat.'); });
      } else if (action === 'block') {
        confirmBlock();
      } else if (action === 'suggest') {
        openSuggestModal(function (cents) {
          post('/api/random', { action: 'suggest', priceCents: cents }).then(function (d) {
            setNotice('Suggestion sent — ' + money(cents) + '/month. They can accept or decline; chat stays free either way.');
            if (d && d.status) applyState(d);
          }).catch(function (err) { setError(err.message); });
        });
      } else if (action === 'accept-offer' || action === 'decline-offer') {
        var offerId = btn.getAttribute('data-offer');
        post('/api/random', { action: action, offerId: offerId }).then(function (d) {
          if (d && d.payment && d.payment.checkoutUrl) { goCheckout(d.payment.checkoutUrl); return; }
          setNotice(action === 'accept-offer' ? (d && d.payment && d.payment.whopBlocked ? (d.payment.error || 'Whop checkout is unavailable right now — no charge was made. Please try again shortly.') : 'Subscribed ✓ Diary DM unlocked — manage or cancel anytime in Subscriptions.') : 'No problem — chat stays free.');
          if (d && d.status) applyState(d);
        }).catch(function (err) {
          if (err.status === 401) { setError('Sign up or log in to accept.'); }
          else setError(err.message);
        });
      }
    });

    if (paymentReturn) {
      // Back from Whop checkout: resume the same chat if still active;
      // if it ended while paying, show Chat ended + Find someone new
      // instead of silently queueing (or landing on login).
      api('/api/random', { timeout: 8000, wakeMs: 12000 }).then(function (d) {
        if (seq !== routeSeq || stopped) return;
        if (d && d.status === 'chatting') {
          applyState(d);
          setNotice('Welcome back — thanks for your support.');
        } else {
          returnEnded = true;
          renderIdleEnded(d && (d.endReason || d.partnerLeftReason));
        }
      }).catch(function () { if (seq === routeSeq && !stopped) { returnEnded = true; renderIdleEnded(null); } });
    } else post('/api/random', { action: 'start' }, {
      timeout: 12000, wakeMs: 20000,
      onRetry: function (n, secs) {
        var s = document.getElementById('chat-connect-status');
        if (s) s.textContent = secs >= 10
          ? 'Still connecting… (' + secs + 's) Check your connection if this continues.'
          : 'Connecting… (' + secs + 's) You are in line.';
      }
    }).then(applyState).catch(function (e) {
      if (seq !== routeSeq) return;
      root.innerHTML = '<div class="gate-screen"><div class="card"><p class="error">' + esc(e.message) + '</p>' +
        '<button data-action="retry-view">Try again</button></div></div>';
    });
    var timer = setInterval(poll, 1500);
    // App-switch resume: phones suspend timers in background; on return
    // immediately re-poll (same anon/auth token + stored chat id) so the
    // same chat/messages restore instead of starting over.
    function resumePoll() {
      if (stopped || seq !== routeSeq) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      clearInterval(timer); timer = setInterval(poll, 1500); poll();
    }
    document.addEventListener('visibilitychange', resumePoll);
    window.addEventListener('focus', resumePoll);
    window.addEventListener('online', resumePoll);
    window.addEventListener('pageshow', resumePoll);
    onCleanup(function () {
      stopped = true; clearInterval(timer); closeTipModal();
      document.removeEventListener('visibilitychange', resumePoll);
      window.removeEventListener('focus', resumePoll);
      window.removeEventListener('online', resumePoll);
      window.removeEventListener('pageshow', resumePoll);
    });
  }

  /* ---------- CAF suggest-subscription modal (in chat) ---------- */
  var suggestBackdrop = null;
  function closeSuggestModal() { if (suggestBackdrop) { suggestBackdrop.remove(); suggestBackdrop = null; } }
  function openSuggestModal(onPick) {
    closeSuggestModal();
    suggestBackdrop = document.createElement('div');
    suggestBackdrop.className = 'modal-backdrop';
    suggestBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Suggest subscription">' +
      '<h3 style="margin-top:0">Suggest a subscription</h3>' +
      '<p class="muted">Your access is always free. Pick an amount to suggest to this friend — they will see an offer card in this chat and can accept or decline.</p>' +
      '<div class="price-options">' +
      [1000,2000,3000,4000].map(function (t) {
        return '<label class="price-option"><input type="radio" name="suggestTier" value="' + t + '"' + (me && me.priceCents === t ? ' checked' : '') + '><span>' + money(t) + '<small>/month</small></span></label>';
      }).join('') + '</div>' +
      '<p class="error status-line" data-suggest-error></p>' +
      '<div class="row"><button data-suggest-send>Send suggestion</button>' +
      '<button type="button" class="ghost" data-suggest-cancel>Cancel</button></div></div>';
    document.body.appendChild(suggestBackdrop);
    suggestBackdrop.addEventListener('click', function (e) {
      if (e.target === suggestBackdrop || e.target.closest('[data-suggest-cancel]')) { closeSuggestModal(); return; }
      if (!e.target.closest('[data-suggest-send]')) return;
      var picked = suggestBackdrop.querySelector('input[name=suggestTier]:checked');
      if (!picked) { suggestBackdrop.querySelector('[data-suggest-error]').textContent = 'Pick $10, $20, $30 or $40 first.'; return; }
      var cents = Number(picked.value);
      closeSuggestModal();
      if (me) me.priceCents = cents;
      onPick(cents);
    });
  }

  /* ---------- subscribe confirmation modal ----------
     CAF sets the price (tier $10/$20/$30/$40); the CAF sees that exact
     price and confirms before any subscribe POST is sent. */
  var subBackdrop = null;
  function closeSubscribeModal() { if (subBackdrop) { subBackdrop.remove(); subBackdrop = null; } }
  function openSubscribeModal(partner, onDone, onError, onAsk) {
    closeSubscribeModal();
    var subKey = idemKey();
    var name = partner.displayName || partner.handle;
    var priceCents = null; // revealed only by the authenticated quote below
    subBackdrop = document.createElement('div');
    subBackdrop.className = 'modal-backdrop';
    subBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Confirm subscription">' +
       '<h3 style="margin-top:0">Subscribe to ' + esc(name) + ' <span class="muted">@' + esc(partner.handle) + '</span></h3><div data-sub-body>' +
      '<p class="muted">Loading subscription details…</p>' +
      '<p class="error status-line" data-sub-modal-error></p>' +
      '<div class="row"><button type="button" class="ghost" data-sub-cancel>Not now</button></div></div></div>';
    document.body.appendChild(subBackdrop);
    var backdrop = subBackdrop;
    function bodyEl() { return backdrop.querySelector('[data-sub-body]'); }
    function showError(msg) {
      var el = backdrop.querySelector('[data-sub-modal-error]');
      if (el) el.textContent = msg;
    }
    // Payment-sheet quote: authenticated, after the Subscribe tap — the
    // first moment this CAF's amount is shown to this user.
    api('/api/subscribe?handle=' + encodeURIComponent(partner.handle)).then(function (q) {
      if (!backdrop.isConnected) return;
      if (q && q.caf && q.caf.displayName) name = q.caf.displayName;
      priceCents = q && q.priceCents ? Number(q.priceCents) : null;
      if (!priceCents) {
        bodyEl().innerHTML =
          '<p class="muted">This CAF has not suggested a subscription amount yet. ' +
          'Ask them to suggest one in chat — accepting gives you priority matching to them next time you log on. ' +
          'Payment is completed on Whop checkout; if Whop checkout is unavailable, no charge is made and nothing unlocks — please try again shortly.</p>' +
          '<p class="error status-line" data-sub-modal-error></p>' +
          '<div class="row">' + (onAsk ? '<button data-ask-send>Ask @' + esc(partner.handle) + ' to suggest</button>' : '<a class="button" href="#/chat">Chat free — ask them to suggest</a>') +
          '<button type="button" class="ghost" data-sub-cancel>Not now</button></div>';
        return;
      }
      bodyEl().innerHTML =
        '<p style="font-size:22px"><b>' + money(priceCents) + '/month</b></p>' +
        '<p class="muted">Suggested by ' + esc(name) + ' (CAF). Recipient: <b>@' + esc(partner.handle) + '</b> (registered CAF). Unlocks their private diary DM and <b>priority matching to this CAF next time you log on</b>. Cancel anytime — access continues to the end of the paid period. Payment is completed securely on Whop checkout (20% platform cut); if Whop checkout is unavailable, no charge is made and the subscription does not start — please try again shortly.</p>' +
        '<p class="error status-line" data-sub-modal-error></p>' +
        '<div class="row"><button data-sub-confirm>Confirm — subscribe ' + money(priceCents) + '/month</button>' +
        '<button type="button" class="ghost" data-sub-cancel>Not now</button></div>';
    }).catch(function (err) {
      if (!backdrop.isConnected) return;
      if (err && err.status === 401) { closeSubscribeModal(); location.hash = '#/login'; return; }
      bodyEl().innerHTML =
        '<p class="error status-line" data-sub-modal-error></p>' +
        '<div class="row"><button type="button" class="ghost" data-sub-cancel>Close</button></div>';
      showError(err.message || 'Could not load subscription details.');
      if (onError) onError(err.message);
    });
    subBackdrop.addEventListener('click', function (e) {
      if (e.target === subBackdrop || e.target.closest('[data-sub-cancel]')) { closeSubscribeModal(); return; }
      if (e.target.closest('[data-ask-send]')) { closeSubscribeModal(); if (onAsk) onAsk(); return; }
      if (!e.target.closest('[data-sub-confirm]') || !priceCents) return;
      var btn = subBackdrop.querySelector('[data-sub-confirm]');
      var errEl = subBackdrop.querySelector('[data-sub-modal-error]');
      btn.disabled = true; btn.textContent = 'Subscribing…'; errEl.textContent = '';
      post('/api/subscribe', { handle: partner.handle, action: 'subscribe', idempotencyKey: subKey }).then(function (d) {
        if (d && d.checkoutUrl) { goCheckout(d.checkoutUrl); return; }
        closeSubscribeModal();
        if (onDone) onDone(d);
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Confirm — subscribe ' + money(priceCents) + '/month';
        errEl.textContent = err.message;
        if (onError) onError(err.message);
      });
    });
  }

  /* Manage subscription sheet (second tap on Subscribed icon): cancel at
     period end / undo — existing paths preserved. */
  function openManageSubModal(partner, onDone, onError) {
    closeSubscribeModal();
    subBackdrop = document.createElement('div');
    subBackdrop.className = 'modal-backdrop';
    subBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Manage subscription">' +
      '<h3 style="margin-top:0">Subscribed to @' + esc(partner.handle) + '</h3>' +
      '<p class="muted">Your subscription gives you priority matching to this CAF when you log on, plus the diary DM. ' +
      'Cancelling keeps access and priority until the end of the paid period, and can be undone.</p>' +
      '<p class="error status-line" data-sub-modal-error></p>' +
      '<div class="row"><a class="button" href="#/subscriptions">Manage in Subscriptions</a>' +
      '<button type="button" class="ghost danger" data-manage-cancel>Cancel at period end</button>' +
      '<button type="button" class="ghost" data-sub-cancel>Close</button></div></div>';
    document.body.appendChild(subBackdrop);
    subBackdrop.addEventListener('click', function (e) {
      if (e.target === subBackdrop || e.target.closest('[data-sub-cancel]')) { closeSubscribeModal(); return; }
      if (!e.target.closest('[data-manage-cancel]')) return;
      post('/api/subscribe', { handle: partner.handle, action: 'cancel' }).then(function (d) {
        closeSubscribeModal();
        if (onDone) onDone(Object.assign({ cancelled: true }, d));
      }).catch(function (err) {
        subBackdrop.querySelector('[data-sub-modal-error]').textContent = err.message;
        if (onError) onError(err.message);
      });
    });
  }
  /* Subscribe sheet when CAF has no suggested amount yet. */
  function openAskSubscribeModal(partner, onAsk) {
    closeSubscribeModal();
    subBackdrop = document.createElement('div');
    subBackdrop.className = 'modal-backdrop';
    subBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Subscribe">' +
      '<h3 style="margin-top:0">Subscribe to @' + esc(partner.handle) + '</h3>' +
      '<p class="muted">This CAF has not suggested a subscription amount yet. ' +
      'Ask them to suggest one in chat — accepting gives you priority matching to them next time you log on. ' +
      'Payment is completed on Whop checkout; if Whop checkout is unavailable, no charge is made and nothing unlocks — please try again shortly.</p>' +
      '<div class="row">' + (onAsk ? '<button data-ask-send>Ask @' + esc(partner.handle) + ' to suggest</button>' : '<a class="button" href="#/chat">Chat free — ask them to suggest</a>') +
      '<button type="button" class="ghost" data-sub-cancel>Not now</button></div></div>';
    document.body.appendChild(subBackdrop);
    subBackdrop.addEventListener('click', function (e) {
      if (e.target === subBackdrop || e.target.closest('[data-sub-cancel]')) { closeSubscribeModal(); return; }
      if (e.target.closest('[data-ask-send]')) { closeSubscribeModal(); if (onAsk) onAsk(); }
    });
  }

  /* ---------- CAF review modal (owner Dec 21 2026) ----------
     Guest/Friend reviews a CAF they have chatted with; publishes on the
     CAF profile only after admin approval. One per person per CAF. */
  var reviewBackdrop = null;
  function closeCafReviewModal() { if (reviewBackdrop) { reviewBackdrop.remove(); reviewBackdrop = null; } }
  function openCafReviewModal(partner, chatId) {
    closeCafReviewModal();
    var name = partner.displayName || partner.handle;
    reviewBackdrop = document.createElement('div');
    reviewBackdrop.className = 'modal-backdrop';
    reviewBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Review CAF">' +
      '<h3 style="margin-top:0">Review ' + esc(name) + ' <span class="muted">@' + esc(partner.handle) + '</span></h3>' +
      '<form class="form" data-caf-review-form>' +
      '<label>Your name<input name="name" maxlength="40" required autocomplete="name" value="' +
        esc(me ? me.displayName : '') + '" placeholder="Your name"></label>' +
      '<div><span class="field-label">Your rating</span>' + ratingPicker('cafRating') + '</div>' +
      '<label>Your review<textarea name="body" rows="4" maxlength="600" required ' +
        'placeholder="How was chatting with ' + esc(name) + '? Warm, platonic companionship only."></textarea></label>' +
      '<p class="muted">Platonic rules apply — no contact details or other platforms. Your review shows on @' +
        esc(partner.handle) + '&rsquo;s profile once an admin approves it. One review per person.</p>' +
      '<p class="error status-line" data-review-modal-error role="alert"></p>' +
      '<div class="row"><button type="submit">Submit review</button>' +
      '<button type="button" class="ghost" data-review-cancel>Not now</button></div></form></div>';
    document.body.appendChild(reviewBackdrop);
    var backdrop = reviewBackdrop;
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop || e.target.closest('[data-review-cancel]')) closeCafReviewModal();
    });
    backdrop.querySelector('[data-caf-review-form]').addEventListener('submit', function (e) {
      e.preventDefault();
      var form = e.target;
      var errEl = form.querySelector('[data-review-modal-error]');
      var btn = form.querySelector('button[type=submit]');
      var f = new FormData(form);
      var payload = { kind: 'CAF', cafHandle: partner.handle, chatId: chatId || undefined,
        name: f.get('name'), rating: Number(f.get('cafRating')), body: f.get('body') };
      if (checkContactClient(payload.name) || checkContactClient(payload.body)) {
        errEl.textContent = DELETED_NOTICE; return;
      }
      errEl.textContent = ''; btn.disabled = true; btn.textContent = 'Submitting…';
      post('/api/reviews', payload).then(function (d) {
        backdrop.querySelector('.modal').innerHTML =
          '<h3 style="margin-top:0">Thank you</h3><p>' +
          esc(d.message || 'Your review is waiting for admin approval.') + '</p>' +
          '<div class="row"><button type="button" data-review-cancel>Close</button></div>';
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = 'Submit review';
        errEl.textContent = err.message;
      });
    });
  }

  /* ---------- tip modal ---------- */
  var tipBackdrop = null;
  function closeTipModal() { if (tipBackdrop) { tipBackdrop.remove(); tipBackdrop = null; } }
  function openTipModal(partner, chatId) {
    closeTipModal();
    var tipKey = idemKey();
    var amount = 500;
    tipBackdrop = document.createElement('div');
    tipBackdrop.className = 'modal-backdrop';
    tipBackdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="Tip my time">' +
       '<h3 style="margin-top:0">Tip @' + esc(partner.handle) + '</h3><div data-tip-body>' +
      '<p class="muted">Recipient: <b>@' + esc(partner.handle) + '</b> (registered CAF). ' +
      (me ? 'This tip gives you <b>priority matching to this CAF next time you log on</b>.' : '<b>Guest checkout:</b> no account needed to tip. A Guest tip does not unlock diary DM, priority matching or a subscription — sign up for those.') + '</p>' +
      '<form class="form" data-tip-form><div class="row tip-amounts">' +
      [200, 500, 1000, 2000].map(function (a) {
        return '<button type="button" class="' + (a === amount ? '' : 'ghost') + '" data-tip-amount="' + a + '" aria-pressed="' + (a === amount) + '">' + money(a) + '</button>';
      }).join('') + '</div>' +
      '<label>Custom amount (USD, minimum $2)<input type="number" name="custom" min="2" max="500" step="1" value="5"></label>' +
      '' +
      '<p class="error status-line" data-tip-error></p>' +
      '<div class="row"><button data-tip-pay>Pay tip ' + money(amount) + '</button>' +
      '<button type="button" class="ghost" data-tip-cancel>Cancel</button></div>' +
      '<p class="muted">You will continue to Whop checkout to pay — card details are entered on Whop, never in cuteyea. The platform keeps 20%; @' + esc(partner.handle) + ' keeps 80% before WHOP merchant fees. Minimum tip $2. If Whop checkout is unavailable, no charge is made and the tip does not go through — please try again shortly.</p></form></div></div>';
    document.body.appendChild(tipBackdrop);
    var form = tipBackdrop.querySelector('[data-tip-form]');
    var payBtn = tipBackdrop.querySelector('[data-tip-pay]');
    var custom = form.querySelector('[name=custom]');
    function sync() {
      payBtn.textContent = 'Pay tip ' + money(amount);
      custom.value = amount / 100;
      tipBackdrop.querySelectorAll('[data-tip-amount]').forEach(function (b) {
        var on = Number(b.getAttribute('data-tip-amount')) === amount;
        b.className = on ? '' : 'ghost'; b.setAttribute('aria-pressed', on);
      });
    }
    tipBackdrop.addEventListener('click', function (e) {
      if (e.target === tipBackdrop || e.target.closest('[data-tip-cancel]')) { closeTipModal(); return; }
      var amtBtn = e.target.closest('[data-tip-amount]');
      if (amtBtn) { amount = Number(amtBtn.getAttribute('data-tip-amount')); sync(); }
    });
    custom.addEventListener('input', function () {
      amount = Math.round(Number(custom.value) * 100) || 0;
      payBtn.textContent = 'Pay tip ' + money(amount);
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(form);
      var errEl = form.querySelector('[data-tip-error]');
      if (amount < 200 || amount > 50000) { errEl.textContent = 'Tip must be between $2 and $500.'; return; }
      errEl.textContent = ''; payBtn.disabled = true;
      post('/api/tip', {
        handle: partner.handle, amountCents: amount, chatId: chatId || null,
        idempotencyKey: tipKey
      }).then(function (d) {
        if (d && d.checkoutUrl) { goCheckout(d.checkoutUrl); return; }
        tipBackdrop.querySelector('[data-tip-body]').innerHTML =
          '<p class="ok">' + esc(d.message || 'Tip recorded.') + ' ' + money(d.amountCents) + ' to @' + esc(d.recipientHandle) +
          '; platform cut ' + money(d.platformCutCents) +
          ', their 80% is ' + money(d.netCents) + ' before WHOP merchant fees.' + (d.priority ? ' Priority matching to @' + esc(d.recipientHandle) + ' is saved for your next login.' : '') + '</p><button data-tip-cancel>Done</button>';
      }).catch(function (err) { payBtn.disabled = false; errEl.textContent = err.message; });
    });
  }

  /* ---------- admin ---------- */
  function banButtons(handle, status) {
    if (status === 'DELETED') return '<span class="muted">Deleted account — final</span>';
    return '<span class="row">' +
      (status !== 'ACTIVE' ? '<button class="ghost" data-action="admin-ban" data-handle="' + esc(handle) + '" data-status="ACTIVE">Reinstate</button>' : '') +
      (status === 'ACTIVE' ? '<button class="ghost" data-action="admin-ban" data-handle="' + esc(handle) + '" data-status="SUSPENDED">Suspend</button>' : '') +
      (status !== 'BANNED' ? '<button class="ghost danger" data-action="admin-ban" data-handle="' + esc(handle) + '" data-status="BANNED">Ban</button>' : '') +
      '</span>';
  }
  function table(headers, rows) {
    if (!rows.length) return '<p class="muted">None.</p>';
    return '<div class="table-wrap"><table><thead><tr>' +
      headers.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function senderLabel(m) {
    var s = m.sender || {};
    var name = s.displayName || m.fromLabel || m.senderName || m.senderLabel || '';
    var handle = s.handle || m.fromHandle || m.senderHandle;
    return esc(name) + (handle ? ' @' + esc(handle) : ' (random)');
  }
  /* Moderation queue (Batch 5): reports/flags with status filters, admin
     notes, repeat-offender counts, flagged-post hide/remove/restore and
     the audit log. Filter state lives in module vars so actions that
     reload the view keep the admin's place. */
  var adminQueueFilter = { status: 'OPEN', type: 'all', q: '' };
  function statusPill(status) {
    var cls = status === 'OPEN' ? 'pill-open' : status === 'RESOLVED' ? 'pill-resolved'
      : status === 'DISMISSED' ? 'pill-dismissed' : status === 'HIDDEN' ? 'pill-hidden'
      : status === 'REMOVED' ? 'pill-removed' : 'pill-visible';
    return '<span class="pill ' + cls + '">' + esc(status) + '</span>';
  }
  function offenderLine(o) {
    if (!o) return '';
    return '<div class="muted">Repeat-offender counts: ' + o.reports + ' report' + (o.reports === 1 ? '' : 's') +
      ' · ' + o.filterAttempts + ' filter attempt' + (o.filterAttempts === 1 ? '' : 's') +
      ' · ' + o.flags + ' flag' + (o.flags === 1 ? '' : 's') + ' (total ' + o.total + ')</div>';
  }
  function reportCard(r, kind) {
    var status = r.status || 'OPEN';
    var who = kind === 'randomReport'
      ? esc(r.reporterLabel || 'Guest') + ' → ' + esc(r.reportedLabel || 'Guest') + ' (random chat)'
      : '@' + esc(r.reporterHandle) + ' → @' + esc(r.reportedHandle);
    var ban = kind === 'randomReport'
      ? (r.reportedHandle ? banButtons(r.reportedHandle, 'ACTIVE')
        : r.reportedAnonId ? banButtons('anon:' + r.reportedAnonId, 'ACTIVE') : '')
      : (r.reportedStatus ? banButtons(r.reportedHandle, r.reportedStatus) : '');
    return '<div class="card mod-card" data-mod-status="' + esc(status) + '" data-mod-type="report">' +
      '<div class="row"><b>REPORT</b> ' + statusPill(status) + '<span>' + who + '</span></div>' +
      '<div>' + esc(r.reason) + '</div>' +
      '<div class="muted">' + esc(fmtDate(r.createdAt)) +
      (r.resolvedBy ? ' · ' + esc(status.toLowerCase()) + ' by @' + esc(r.resolvedBy) + ' ' + esc(fmtDate(r.resolvedAt)) : '') + '</div>' +
      offenderLine(r.offender) +
      '<label class="mod-note-label">Admin note<input class="mod-note" data-note-for="' + esc(r.id) +
      '" maxlength="1000" placeholder="Add a note…" value="' + esc(r.adminNote || '') + '"></label>' +
      '<div class="row">' +
      (status !== 'RESOLVED' ? '<button class="ghost" data-action="admin-mod" data-mod-action="report-resolve" data-mod-kind="' + kind + '" data-mod-id="' + esc(r.id) + '">Resolve</button>' : '') +
      (status !== 'DISMISSED' ? '<button class="ghost" data-action="admin-mod" data-mod-action="report-dismiss" data-mod-kind="' + kind + '" data-mod-id="' + esc(r.id) + '">Dismiss</button>' : '') +
      (status !== 'OPEN' ? '<button class="ghost" data-action="admin-mod" data-mod-action="report-reopen" data-mod-kind="' + kind + '" data-mod-id="' + esc(r.id) + '">Reopen</button>' : '') +
      '<button class="ghost" data-action="admin-mod" data-mod-action="report-note" data-mod-kind="' + kind + '" data-mod-id="' + esc(r.id) + '">Save note</button>' +
      ban + '</div></div>';
  }
  function queuePostCard(p) {
    var ms = p.moderationStatus || 'VISIBLE';
    return '<div class="card mod-card" data-mod-status="' + (p.flagged ? 'OPEN' : 'RESOLVED') + '" data-mod-type="post">' +
      '<div class="row"><b>POST</b> ' + statusPill(ms) + (p.flagged ? statusPill('OPEN') : '') +
      '<span>@' + esc(p.authorHandle || (p.author && p.author.handle)) + '</span></div>' +
      '<div>' + esc(p.body) + '</div>' +
      (p.flagReason ? '<div class="error">' + esc(p.flagReason) + '</div>' : '') +
      '<div class="muted">' + esc(fmtDate(p.createdAt)) +
      (p.moderatedBy ? ' · moderated by @' + esc(p.moderatedBy) + ' ' + esc(fmtDate(p.moderatedAt)) : '') + '</div>' +
      '<div class="row">' +
      (ms === 'VISIBLE' ? '<button class="ghost" data-action="admin-mod" data-mod-action="post-hide" data-mod-id="' + esc(p.id) + '">Hide post</button>' : '') +
      (ms !== 'REMOVED' ? '<button class="ghost danger" data-action="admin-mod" data-mod-action="post-remove" data-mod-id="' + esc(p.id) + '">Remove post</button>' : '') +
      (ms !== 'VISIBLE' ? '<button class="ghost" data-action="admin-mod" data-mod-action="post-restore" data-mod-id="' + esc(p.id) + '">Restore post</button>' : '') +
      (p.flagged ? '<button class="ghost" data-action="admin-mod" data-mod-action="flag-clear" data-mod-kind="post" data-mod-id="' + esc(p.id) + '">Clear flag</button>' : '') +
      '</div></div>';
  }
  function flaggedMsgCard(m, kind) {
    var who = kind === 'dm'
      ? '@' + esc(m.fromHandle) + ' → @' + esc(m.toHandle)
      : esc(m.fromHandle ? '@' + m.fromHandle : (m.fromLabel || 'Guest')) + ' (random chat)';
    return '<div class="card mod-card" data-mod-status="OPEN" data-mod-type="flag">' +
      '<div class="row"><b>' + (kind === 'dm' ? 'FLAGGED DM' : 'FLAGGED RANDOM') + '</b> ' + statusPill('OPEN') +
      '<span>' + who + '</span></div>' +
      '<div>' + esc(m.body) + '</div>' +
      '<div class="error">' + esc(m.flagReason || '') + '</div>' +
      '<div class="muted">' + esc(fmtDate(m.createdAt)) + '</div>' +
      '<div class="row"><button class="ghost" data-action="admin-mod" data-mod-action="flag-clear" data-mod-kind="' +
      kind + '" data-mod-id="' + esc(m.id) + '">Clear flag</button></div></div>';
  }
  function viewAdmin(seq) {
    if (!requireLogin()) return;
    app.innerHTML = '<div class="screen-head"><h1>Admin</h1><p>Moderation queue, all messages, flags, users and subscriptions.</p></div><div id="admin-body">' + connectingCard('the admin dashboard') + '</div>';
    reloadView = function () { viewAdmin(seq); };
    var gate = meLoaded ? Promise.resolve(me) : fetchMe();
    gate.then(function () {
      if (seq !== routeSeq) return;
      if (!me) { location.hash = '#/login'; return; }
      if (me.role !== 'ADMIN') { location.hash = '#/'; return; }
      return loadApi('/api/admin/data').then(function (data) {
        if (seq !== routeSeq) return;
        var users = asArray(data, ['users']);
        var messages = asArray(data, ['dmMessages', 'diaryMessages']).length ? asArray(data, ['dmMessages', 'diaryMessages']) : asArray(data, ['messages']);
        var attempts = asArray(data, ['attempts', 'filterAttempts']);
        var reports = asArray(data, ['reports']);
        var subs = asArray(data, ['subs', 'subscriptions']);
        var randomMsgs = asArray(data, ['randomMsgs', 'randomMessages']);
        var tips = asArray(data, ['tips']);
        var ledger = asArray(data, ['paymentLedger']);
        var anons = asArray(data, ['anons', 'anonSessions']);
        var randomReports = asArray(data, ['randomReports']);
        var avatarQueue = asArray(data, ['avatarQueue']);
        var queue = data.moderationQueue || {};
        var queuePosts = asArray(queue, ['posts']);
        var flaggedDms = asArray(queue, ['flaggedDms']);
        var flaggedRandom = asArray(queue, ['flaggedRandom']);
        var offenders = asArray(data, ['repeatOffenders']);
        var auditLog = asArray(data, ['auditLog']);
        var active = subs.filter(function (s) { return s.status === 'ACTIVE'; });
        var gross = active.reduce(function (a, s) { return a + (s.priceCents || 0); }, 0);
        var cut = active.reduce(function (a, s) { return a + (s.platformCutCents || 0); }, 0);
        var openCount = reports.concat(randomReports).filter(function (r) { return (r.status || 'OPEN') === 'OPEN'; }).length;
        var html = '<div class="stat-grid">' +
          '<div class="card"><b>' + users.length + '</b><p class="muted">users (' + users.filter(function (u) { return u.role === 'CAF'; }).length + ' CAFs)</p></div>' +
          '<div class="card"><b>' + openCount + '</b><p class="muted">open reports</p></div>' +
          '<div class="card"><b>' + active.length + '</b><p class="muted">active subscriptions</p></div>' +
          '<div class="card"><b>' + money(gross) + '/mo</b><p class="muted">gross subscription value</p></div>' +
          '<div class="card"><b>' + money(cut) + '/mo</b><p class="muted">platform cut</p></div></div>';

        /* ---- moderation queue with filters ---- */
        var f = adminQueueFilter;
        html += '<h2>Moderation queue</h2>' +
          '<div class="card mod-filters">' +
          '<label>Status<select id="mod-filter-status">' +
          [['OPEN', 'Open'], ['RESOLVED', 'Resolved'], ['DISMISSED', 'Dismissed'], ['ALL', 'All statuses']].map(function (o) {
            return '<option value="' + o[0] + '"' + (f.status === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select></label>' +
          '<label>Type<select id="mod-filter-type">' +
          [['all', 'All types'], ['report', 'Reports'], ['post', 'Posts'], ['flag', 'Flagged messages'], ['attempt', 'Filter attempts']].map(function (o) {
            return '<option value="' + o[0] + '"' + (f.type === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select></label>' +
          '<label>Search<input id="mod-filter-q" type="search" placeholder="Handle or text…" value="' + esc(f.q) + '"></label>' +
          '<p class="muted" id="mod-filter-count" aria-live="polite"></p></div>';
        html += '<div id="mod-queue">';
        html += reports.map(function (r) { return reportCard(r, 'report'); }).join('');
        html += randomReports.map(function (r) { return reportCard(r, 'randomReport'); }).join('');
        html += queuePosts.map(queuePostCard).join('');
        html += flaggedDms.map(function (m) { return flaggedMsgCard(m, 'dm'); }).join('');
        html += flaggedRandom.map(function (m) { return flaggedMsgCard(m, 'random'); }).join('');
        html += attempts.map(function (a) {
          return '<div class="card mod-card" data-mod-status="OPEN" data-mod-type="attempt">' +
            '<div class="row"><b>BLOCKED</b> ' + statusPill('OPEN') + '<span>' + esc(a.context) + ' ' +
            ((a.user || a.handle) ? '@' + esc(a.handle || a.user.handle) : 'Guest') + '</span></div>' +
            '<div>' + esc(a.reason) + (a.excerpt ? ': “' + esc(a.excerpt) + '”' : ' (message deleted, content not stored)') + '</div>' +
            '<div class="muted">' + esc(fmtDate(a.createdAt)) + '</div></div>';
        }).join('');
        html += '<p class="muted" id="mod-queue-empty" hidden>Nothing in the queue matches these filters.</p></div>';

        /* ---- repeat offenders ---- */
        html += '<h2>Repeat offenders</h2>';
        html += offenders.length ? offenders.map(function (o) {
          var who = o.handle ? '<a href="' + profileHref(o.handle) + '"><b>' + esc(o.displayName) + '</b></a> @' + esc(o.handle)
            : '<b>' + esc(o.displayName || 'Guest') + '</b> (Guest)';
          var ban = o.handle ? banButtons(o.handle, o.status || 'ACTIVE')
            : o.anonId ? banButtons('anon:' + o.anonId, 'ACTIVE') : '';
          return '<div class="card"><div class="row">' + who + badge(o.role) +
            (o.status ? '<span class="muted">' + esc(o.status) + '</span>' : '') + '</div>' +
            offenderLine(o) + '<div class="row">' + ban + '</div></div>';
        }).join('') : '<p class="muted">No reports, filter attempts or flags yet.</p>';

        html += '<h2>Avatar review queue</h2>';
        html += avatarQueue.length ? avatarQueue.map(function (q) {
          return '<div class="card row">' + avatar(q, 64) + '<div style="flex:1"><b>' + esc(q.displayName) + '</b> @' + esc(q.handle) + badge(q.role) +
            '<div class="muted">Uploaded ' + esc(fmtDate(q.avatarUpdatedAt)) + ' · visible now, pending review</div></div>' +
            '<button class="ghost" data-action="admin-avatar" data-avatar-action="approve" data-handle="' + esc(q.handle) + '">Approve</button>' +
            '<button class="ghost danger" data-action="admin-avatar" data-avatar-action="remove" data-handle="' + esc(q.handle) + '">Remove</button></div>';
        }).join('') : '<p class="muted">No avatars awaiting review.</p>';

        /* ---- audit log ---- */
        html += '<h2>Audit log</h2>' + table(['When', 'Admin', 'Action', 'Target', 'Detail / note'], auditLog.map(function (a) {
          return '<tr><td>' + esc(fmtDate(a.createdAt)) + '</td><td>@' + esc(a.adminHandle) + '</td><td>' +
            esc(a.action) + '</td><td>' + esc(a.targetType) + (a.targetHandle ? ' @' + esc(a.targetHandle) : '') +
            '</td><td>' + esc(a.detail || '') + (a.note ? '<div class="muted">Note: ' + esc(a.note) + '</div>' : '') + '</td></tr>';
        }));

        /* ---- recent server errors (Batch 7 monitoring) ----
           Filled asynchronously from /api/admin/errors (in-memory ring on
           the API instance; resets on restart/deploy/sleep) so a failure
           there never blocks the rest of the admin view. */
        html += '<h2>Recent server errors</h2><div id="admin-errors"><p class="muted">Loading recent server errors…</p></div>';

        html += '<h2>Random-chat messages (all)</h2>' + table(['When', 'From', 'Message'], randomMsgs.map(function (m) {
          return '<tr><td>' + esc(fmtDate(m.createdAt)) + '</td><td>' + senderLabel(m) + '</td><td>' + esc(m.body) +
            (m.flagged ? '<div class="error">' + esc(m.flagReason || '') + '</div>' : '') + '</td></tr>';
        }));

        html += '<h2>Payment recipient ledger</h2>' + table(['When', 'Type', 'Payer → Recipient CAF', 'Amount / cut / 80% before WHOP merchant fees', 'Status'], ledger.map(function (l) {
          return '<tr><td>' + esc(fmtDate(l.createdAt)) + '</td><td>' + esc(l.type) + '</td><td>' +
            esc(l.payerHandle ? '@' + l.payerHandle : (l.payerLabel || 'Guest')) + ' → @' + esc(l.recipientHandle) +
            '</td><td>' + money(l.amountCents) + ' / ' + money(l.platformCutCents) + ' / ' + money(l.netCents) +
            '</td><td>' + esc(l.status) + (l.mock ? ' · mock' : '') + '</td></tr>';
        }));
        html += '<h2>Tips</h2>' + table(['When', 'Payer → Recipient', 'Amount / cut / 80% before WHOP merchant fees', 'Subaccount'], tips.map(function (t) {
          return '<tr><td>' + esc(fmtDate(t.createdAt)) + '</td><td>' + esc(t.payerLabel || '') + ' → @' + esc(t.recipientHandle) +
            '</td><td>' + money(t.amountCents) + ' / ' + money(t.platformCutCents) + ' / ' + money(t.netCents) +
            '</td><td class="muted">' + esc(t.recipientSubaccountId || '') + '</td></tr>';
        }));

        html += '<h2>Guest sessions</h2>' + table(['Label', 'Status', 'Last seen', 'Action'], anons.map(function (a) {
          return '<tr><td>' + esc(a.label) + '</td><td>' + esc(a.status) + '</td><td>' + esc(fmtDate(a.lastSeenAt)) +
            '</td><td>' + banButtons('anon:' + a.id, a.status) + '</td></tr>';
        }));

        html += '<h2>All diary messages</h2>' + table(['When', 'From → To', 'Message'], messages.map(function (m) {
          return '<tr><td>' + esc(fmtDate(m.createdAt)) + '</td><td>@' + esc(m.fromHandle || (m.sender && m.sender.handle)) +
            ' → @' + esc(m.toHandle || (m.receiver && m.receiver.handle)) + '</td><td>' + esc(m.body) +
            (m.flagged ? '<div class="error">' + esc(m.flagReason || '') + '</div>' : '') + '</td></tr>';
        }));

        html += '<h2>Users</h2>' + table(['User', 'Role', 'Status', 'KYC / subaccount', 'Action'], users.map(function (u) {
          return '<tr><td>' + avatar(u, 36) + ' <a href="' + profileHref(u.handle) + '">' + esc(u.displayName) + '</a> @' + esc(u.handle) +
            (u.avatarStatus && u.avatarStatus !== 'NONE' ? '<div class="muted">avatar: ' + esc(u.avatarStatus) + '</div>' : '') +
            (u.email ? '<div class="muted">' + esc(u.email) + '</div>' : '') + '</td><td>' + badge(u.role) + ' ' + esc(u.role === 'CAF' ? 'CAF' : u.role === 'CLIENT' ? 'friend' : u.role) +
            '</td><td>' + esc(u.status) + '</td><td class="muted">' + esc(u.kycStatus || '') +
            (u.whopSubaccountId ? ' · ' + esc(u.whopSubaccountId) : '') + '</td><td>' +
            (u.role !== 'ADMIN' ? banButtons(u.handle, u.status) : '') + '</td></tr>';
        }));

        html += '<h2>Subscriptions</h2>' + table(['Friend → CAF', 'Status', 'Price', 'Platform cut', 'Whop ID'], subs.map(function (s) {
          return '<tr><td>@' + esc(s.client && s.client.handle) + ' → @' + esc(s.caf && s.caf.handle) +
            '</td><td>' + esc(s.status) + '</td><td>' + money(s.priceCents) + '</td><td>' + money(s.platformCutCents) +
            '</td><td class="muted">' + esc(s.whopSubscriptionId || '') + '</td></tr>';
        }));

        document.getElementById('admin-body').innerHTML = html;
        wireAdminQueueFilters();
        loadApi('/api/admin/errors').then(function (errData) {
          if (seq !== routeSeq) return;
          var box = document.getElementById('admin-errors');
          if (!box) return;
          var errs = asArray(errData, ['errors']);
          if (!errs.length) {
            box.innerHTML = '<p class="muted">No server errors recorded since this API instance booted' +
              (errData && errData.uptimeSeconds != null ? ' (' + esc(errData.uptimeSeconds) + 's uptime)' : '') +
              '. The list is in-memory and resets on restart, deploy, or free-tier sleep.</p>';
            return;
          }
          box.innerHTML = table(['When', 'Scope', 'Error', 'Request'], errs.map(function (e) {
            return '<tr><td>' + esc(fmtDate(e.ts)) + '</td><td>' + esc(e.scope || '') + '</td><td>' +
              esc((e.name ? e.name + ': ' : '') + (e.message || '')) +
              (e.detail ? '<div class="muted">' + esc(e.detail) + '</div>' : '') +
              '</td><td class="muted">' + esc([e.method, e.path].filter(Boolean).join(' ')) +
              (e.requestId ? '<div>' + esc(e.requestId) + '</div>' : '') + '</td></tr>';
          })) + '<p class="muted">In-memory ring on the API instance (newest first, max ' +
            esc(errData.capacity || 100) + '); resets on restart/deploy/sleep. Full history: structured JSON logs on Render.</p>';
        }).catch(function () {
          var box = document.getElementById('admin-errors');
          if (box && seq === routeSeq) box.innerHTML = '<p class="muted">Recent server errors unavailable right now.</p>';
        });
      });
    }).catch(function (e) {
      if (seq !== routeSeq) return;
      var el = document.getElementById('admin-body');
      if (el) el.innerHTML = errorCard(e.message);
    });
  }
  function wireAdminQueueFilters() {
    var statusSel = document.getElementById('mod-filter-status');
    var typeSel = document.getElementById('mod-filter-type');
    var qInput = document.getElementById('mod-filter-q');
    if (!statusSel) return;
    function apply() {
      adminQueueFilter = { status: statusSel.value, type: typeSel.value, q: qInput.value };
      var q = qInput.value.trim().toLowerCase();
      var shown = 0, total = 0;
      document.querySelectorAll('#mod-queue .mod-card').forEach(function (card) {
        total += 1;
        var okStatus = statusSel.value === 'ALL' || card.getAttribute('data-mod-status') === statusSel.value;
        var okType = typeSel.value === 'all' || card.getAttribute('data-mod-type') === typeSel.value;
        var okQ = !q || card.textContent.toLowerCase().indexOf(q) >= 0;
        var show = okStatus && okType && okQ;
        card.hidden = !show;
        if (show) shown += 1;
      });
      var empty = document.getElementById('mod-queue-empty');
      if (empty) empty.hidden = shown > 0;
      var count = document.getElementById('mod-filter-count');
      if (count) count.textContent = 'Showing ' + shown + ' of ' + total + ' queue items.';
    }
    statusSel.addEventListener('change', apply);
    typeSel.addEventListener('change', apply);
    qInput.addEventListener('input', apply);
    apply();
  }

  /* ---------- policy pages (copy from the src policy pages) ---------- */
  var PAGES = {
    about: '<div class="about-top"><button type="button" class="about-menu-link" data-action="scroll-menu">Menu ↓</button></div>' +
      '<p class="social-icons social-icons-about"><a class="social-icon" href="https://x.com/cuteyeacom" target="_blank" rel="noopener" aria-label="X"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg></a></p>' +
      '<div class="screen-head about-head"><h1>About cuteyea</h1><p><b>Chat with one. Chat with all.</b> Free to use. Registration is optional.</p><p>Cuteyea connects you with people elsewhere around the world for spontaneous chats intended for platonic companionship — sharing humor, laughs, thoughtful life events and everyday experiences, without the expectation of a date or romantic involvement. It is not dating, therapy, or counselling.</p><p class="about-motto">You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p></div>' +
      '<img class="cover-small" src="cover.jpg" alt="A quiet morning diary and coffee moment">' +
      '<div class="card"><p style="margin:0">Every life needs a few people who simply know what to say — the ones whose words settle your mind and remind you that you are seen. cuteyea exists to bring that kind of companionship to people everywhere. Some of the folks you\'ll meet on this app are gifted with special abilities to share genuinely kind words, uplift with exhilarating jokes, and see life clearly from a different perspective. Here, that connection stays purely platonic — healthy conversation and chat-buddy companionship, without the expectation of a date or romantic involvement. You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Platonic, not therapy</h3>' +
      '<p>cuteyea is <b>platonic companionship only</b> — no romance, flirting, dating, sexual content, meetings, or contact outside cuteyea. It is <b>not therapy</b>, counselling or medical care, and CAFs are not therapists or other professionals. For adults <b>18+</b>. Spontaneous chats. Platonic companions.</p>' +
      '<p>In crisis call/text <b>988</b> (US) or your local emergency number. cuteyea is companionship, not crisis care.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">How it works</h3>' +
      '<p>Slide to start chatting as a Guest — free, with no account needed. Meet CAFs, Friends and Guests in spontaneous platonic conversation, and tap <b>New chat</b> anytime to move on. Subscriptions unlock a private diary DM and priority matching; a registered user’s tip earns priority too, while a Guest tip does not.</p>' +
      '<p><a href="#/how-it-works"><b>Read how it works →</b></a></p></div>' +
      '<div class="card" id="about-caf"><h3 style="margin-top:0">CAF</h3>' +
      '<p>A CAF is not a premium tier or a different class. It is the same sign-up with a different intent: a <b>Friend</b> registers to receive companionship, while a <b>CAF</b> registers to give more time, be listed in the directory, engage with Guests and Friends, and earn tips/subscriptions while providing subscriber priority and diary chats. One account can be both. <a href="#/cafs">Read more here</a></p>' +
      '<p><b>Sample CAFs</b> in the directory are clearly labelled placeholder profiles, not real people — they never come online, chat, or receive tips/subscriptions, and they hide away once total accounts reach 50.</p>' +
      '<p><b>Host CAF:</b> @cuteyea_host is our clearly labelled AI-assisted host. It may join when someone is waiting and no human CAF is available, while human CAFs join, and it stops joining chats once total accounts reach 500. It never claims to be human, and it is not counted in the homepage online/in-chat numbers.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Safety</h3>' +
      '<p><b>Admins can read all messages</b> — random chats, diary DMs and posts — for safety. Messages are not end-to-end encrypted and are not private from the platform.</p>' +
      '<p>Phone numbers (digits, spaced or spelled out), emails, handles, links and mentions of other platforms are <b>blocked and deleted immediately</b> — never delivered or stored as a message. Report or block anyone who breaks the rules; Guest sessions and accounts can be banned. <b>Report an issue</b> in the menu/homepage is for app problems and goes to admins separately from reporting a user.</p>' +
      '<p>Read the <a href="#/terms">Terms of Service</a>, <a href="#/rules">Rules</a>, <a href="#/privacy">Privacy Policy</a> and <a href="#/refund">Refunds &amp; cancellation</a>. Questions? <a href="#/contact"><b>Contact us</b></a>.</p></div>' +
      '<div class="card"><p style="margin:0">You can <a href="#" data-install-app><b>add cuteyea as an app to your phone and other mobile devices</b></a> — tap <b>Add</b> on Android or <b>How</b> on iOS to put it on your home screen, no app store needed.</p></div>' +
      '<div class="card" id="about-menu"><h3 style="margin-top:0">Menu</h3><nav class="menu-list">' +
      '<a href="#/about">About</a><a href="#/how-it-works">How it works</a><a href="/articles/">Articles</a><a href="#/cafs">♥ CAF</a><a href="#/feed">Feed</a><a href="#/conversations">Conversations</a><a href="#/messages">Messages</a>' +
      '<a href="#/subscriptions">My subscriptions</a><a href="#/notifications">Notifications</a>' +
      '<a href="#" data-install-app>Add as an app to your phone</a>' +
      '<a href="#/checkins">Surprise check-ins &amp; jokes</a><a href="#/rules">Rules</a><a href="#/terms">Terms of Service</a>' +
      '<a href="#/privacy">Privacy Policy</a><a href="#/refund">Refunds &amp; cancellation</a><a href="#/contact">Contact us</a><a href="#" data-action="share-app">Share this app</a><a href="#/report-issue">Report an issue</a></nav><p class="muted" data-share-status aria-live="polite"></p></div>',
    'how-it-works': '<div class="screen-head about-head"><h1>How it works</h1><p><b>Chat with one. Chat with all.</b> Free to use. Registration is optional.</p><p>Build chat-buddy companionship, share warm encouraging thoughts, and hear what everyday life is like elsewhere around the world — in conversations intended to stay platonic, without the expectation of a date or romantic involvement.</p><p class="about-motto">You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Starting a chat</h3>' +
      '<p><b>Slide to start chatting</b> — drag the purple handle to the end. No account is needed, and there is no 18+ checkbox: the certification text stays above the slider, and sliding to the end confirms that statement. Unregistered users enter as a <b>Guest</b> (shown as Guest #xxxx) and may chat and tip, but cannot subscribe. Registered clients are <b>Friends</b>, who register to receive companionship. <b>CAFs</b> are registered Cute Affection Friends who wear the ♥ CAF badge; a CAF is not premium or a different class, but registers intending to spend more time, engage, be listed, earn tips/subscriptions, and provide subscriber priority and diary chats. It is the same sign-up, chosen by intent, and one person can be both a CAF and a Friend on the same account. CAFs are self-registered — <b>not screened or vetted</b>.</p>' +
      '<p><b>Spontaneous chat &amp; New chat:</b> you are paired with someone online, or wait in line until someone joins. Tap <b>New chat</b> anytime to move on — it looks for another online <b>CAF first, then a Friend, then a Guest, and the Host CAF again only if no one else is available</b>. Starting a New chat replaces any other active chat session for your identity. A chat with no messages from either side for 2 minutes ends automatically, with an option to find someone new; Host chats are exempt from that idle ending and are capped at 3 minutes 30 seconds. Blocked pairs never match.</p><p><b>Online count:</b> the homepage shows nothing when nobody else is online. Otherwise it shows “xx online, xx in a chat” for other people — you and the Host CAF are not counted, real CAFs are counted, and only people in an active matched chat count as in a chat.</p>' +
      '<p><b>Priority:</b> an active subscription matches you to that CAF first next time you log on, when they are available. A registered user’s tip earns a priority credit for that CAF on the next login, used only when that match actually happens. A Guest tip earns no priority, diary DM or subscription.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Diary, subscribe &amp; tip</h3>' +
      '<p>Chat is free. A subscription unlocks a private diary DM with that CAF plus priority matching; a registered Friend\'s tip earns priority matching (Guests can tip via Whop guest checkout, with no diary, priority or subscription). <b>Amounts are never thrown in your face:</b> you only see a CAF\'s amount after you click <b>Subscribe</b> on their profile page, or tap the subscribe/tip icon below their username in chat (first tap shows the tooltip, tap again to open payment). Only a registered CAF shows those icons — never a Guest, ordinary Friend, Sample CAF, or yourself.</p>' +
      '<p><b>What a CAF subscription gives you:</b> a private diary DM with that CAF, priority matching to them first next time you log on (when they are available), and surprise check-ins &amp; jokes in your diary DM (on by default, turn off anytime). Cancel anytime — access continues to the end of the paid period and cancelling can be undone before then.</p>' +
      '<p>CAF access is always free. A CAF may optionally set a preferred suggested amount, or suggest one while chatting for the Friend to accept or decline. Every tip/subscription is tracked to the recipient CAF account in their earnings ledger: gross amount, <b>20% platform cut</b>, and the CAF 80% before WHOP merchant fees (Whop then deducts its merchant fees, so the Whop balance after fees is lower). Minimum tip is $2. The CAF does not see who tipped them. If a refund is requested, Cuteyea Admin messages the CAF in their one-on-one admin thread in the app so they know why their balance changed, and the CAF can reply there. A payment stays pending until Whop confirms it; pending money is not available to withdraw. No payout form at CAF signup — Whop subaccount setup starts only when a CAF first earns or taps Withdraw, and identity/bank/PayPal/card details are entered on Whop, never in cuteyea. Payments run through Whop checkout (20% platform cut; card details are entered on Whop, never in cuteyea). If Whop checkout is unavailable, no charge is made, nothing unlocks and no payout is recorded — please try again shortly.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Sample CAFs</h3><p><b>Sample CAFs</b> are clearly labelled placeholder profiles, not real people — they never come online, chat, or receive tips/subscriptions, and they hide away once total accounts reach 50.</p></div>' +
      '<div class="card"><h3 style="margin-top:0">Reviews, favorites, share &amp; issues</h3><p>Homepage <b>Reviews</b> are sample-labelled until approved real reviews replace them; you can write a review for admin approval. Registered users can favorite a Friend or CAF with ☆/★ (Guests must sign up first, and a Guest partner must register as a Friend or CAF before they can be favorited — only CAFs can be tipped). When a Friend joins chat they are connected first to a favorite CAF, then a CAF they have tipped before, then any CAF, then a favorite Friend, then any Friend, then a Guest. When a CAF joins chat they are connected first to a subscriber, then someone who tipped or favorited them, then any Friend, then a favorite CAF, then any CAF, then a Guest. On your Favorites page you can turn on “Notify me when they come online” for any favorite. <b>Share this app</b> and <b>Report an issue</b> are below Reviews on the homepage and in the menu; reported app issues go to admins separately from reports about a user.</p></div>' +
      '<div class="card"><p style="margin:0">New here? <a href="#/about"><b>About cuteyea</b></a> · <a href="#/cafs"><b>Meet the CAFs</b></a> · <a href="#/chat"><b>Start chatting</b></a></p></div>',
    rules: "<h1>Rules \u2014 Spontaneous chats, platonic companions</h1><div class=\"card\">" +
      "<p><b>Platonic friendship only.</b> No romance, flirting, dating, sexual content, photos for attraction, meetings, or contact outside Cute Affections.</p>" +
      "<p><b>Not therapy.</b> CAFs are registered Cute Affection Friends offering platonic companionship, not therapists, counsellors or medical professionals. No diagnosis or treatment. If your words suggest you may harm yourself, we show you a support card: in crisis, call/text <b>988</b> (US) or your local emergency number.</p>" +
      "<p><b>Admins can read all messages.</b> Diary DMs are private from other members, but platform admins can read diary DMs, random chats and posts for safety and rule enforcement. Messages are not end-to-end encrypted. Do not share anything you need kept from the platform.</p>" +
      "<p><b>No contact details.</b> Phone numbers (digits, spaced or spelled out), emails, social handles, links and mentions of other platforms are blocked in posts, diary DMs, random chat, profile text and check-ins. Blocked text is deleted \u2014 it is not delivered and not stored as a message; the attempt (context, reason, time) is logged for admins. Repeat attempts can suspend or ban your account.</p>" +
      "<p><b>Random chat:</b> Guests may chat without an account as Guest #xxxx. The same platonic rules, admin visibility and contact-detail blocking apply. Guest sessions can be banned. Report or block anyone who breaks these rules.</p>" +
      "<p><b>18+ only.</b> Nickname or first name only.</p>" +
      "<p><b>CAFs are self-registered</b> and are not screened or vetted by Cute Affections. They are not employees or professionals. Profile photos show right away and are flagged for admin review; an admin can remove a photo.</p>" +
      "<p><b>Surprise check-ins and jokes</b> are part of the friendship and are on by default for subscribers \u2014 you can turn them off anytime in Subscriptions or on your profile, and no new ones will be sent to you.</p>" +
      "<p><b>Payments run through Whop checkout.</b> A subscription or tip only counts once Whop confirms payment. Never enter a full card number anywhere in cuteyea.</p>" +
      "<p><b>Your data:</b> on your own profile you can download a JSON copy of your data, or delete your account. Deletion is immediate and cannot be undone; shared threads then show you as Deleted user. See <a href=\"#/privacy\">Privacy Policy</a>.</p>" +
      "<p>You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p>" +
      "</div>",
    terms: "<h1>Terms of Service</h1><div class=\"card\">" +
      "<p class=\"muted\">Last updated 23 December 2026. These Terms of Service describe how cuteyea (Cute Affections) actually works today. Payments are real and run through Whop checkout \u2014 see below. The operator&rsquo;s legal name and address and the governing law are still being finalized and will be published here; you can reach the team through the <a href=\"#/contact\">contact form</a>; until then, treat this page as the current operating terms, not a finished legal contract.</p>" +
      "<h3>What cuteyea is</h3>" +
      "<p>cuteyea is a platonic companionship marketplace for adults (18+). Unregistered users are <b>Guests</b>. Registered clients are <b>Friends</b>. <b>CAFs</b> are registered Cute Affection Friends, and one person may be both a CAF and a Friend on the same account. Companionship here is friendship only \u2014 no romance, flirting, dating, sexual content, meetings, or moving contact outside cuteyea. It is not therapy, counselling or medical care. In crisis, call/text <b>988</b> (US) or your local emergency number.</p>" +
      "<h3>Accounts</h3>" +
      "<p>Guests may use spontaneous chat without an account after attesting they are 18 or older and accepting these Terms and the <a href=\"#/rules\">Rules</a>. To become a Friend or CAF, you sign up with an email, a handle and a password, attest that you are 18 or older, and accept these Terms and the Rules, including admin message visibility. We may send email-verification and password-reset links to your account email. CAFs register themselves: they are <b>not screened, vetted, employed or supervised</b> by cuteyea, and they are not therapists or other professionals. CAF access is always free. Keep your password to yourself; changing or resetting it signs out your other sessions. Accounts that break the Rules may be suspended or banned, and Guest random-chat sessions may be banned.</p>" +
      "<h3>Safety, admins and the contact filter</h3>" +
      "<p><b>Admins can read all messages</b> \u2014 diary DMs, random chats and posts \u2014 for safety and moderation. Messages are stored on our server and are not end-to-end encrypted, and are not private from the platform. Phone numbers (digits, spaced or spelled out), emails, social handles, links and mentions of other platforms are blocked: blocked text is deleted, never delivered and never stored as a message, and the attempt is logged (context, reason and time) for admins. Content may also be flagged for admin review, and posts may be hidden or removed by admins. If your words suggest you may harm yourself, we show you a 988/emergency support card; the message itself is still delivered unless the contact filter deletes it.</p>" +
      "<h3>Subscriptions and tips \u2014 paid through Whop</h3>" +
      "<p>A CAF may suggest a subscription of $10, $20, $30 or $40 per month while chatting, or set a preferred suggested amount on their profile; the friend accepts or declines. An accepted subscription unlocks the private diary DM with that CAF and priority pairing next time the Friend logs on. A tip earns a priority credit for that CAF, used only when that priority match actually happens. Only registered CAFs can receive tips or subscriptions; nobody may tip or subscribe to themselves. Each payment is tracked in a recipient ledger with payer, recipient CAF account, amount, platform cut, CAF 80% before WHOP merchant fees and status. Minimum tip is $2.</p>" +
      "<p><b>Checkout runs on Whop:</b> you pay on Whop&rsquo;s hosted checkout, the charge lands on the CAF&rsquo;s Whop subaccount with a 20% platform application fee, subscriptions renew monthly until cancelled, and the CAF withdraws through Whop after identity/payout setup there. A subscription or tip only counts once Whop confirms payment. <b>If Whop checkout is unavailable, no charge is made and the subscription or tip does not go through</b> — nothing unlocks and no CAF is paid out for a failed checkout. We do not store card or bank details, and you should never enter a full card number in cuteyea.</p>" +
      "<p><b>Cancelling:</b> cancel anytime from the CAF&rsquo;s profile or in <a href=\"#/subscriptions\">Subscriptions</a>. Access and priority pairing continue until the end of the current period, cancelling can be undone before then, and access locks when the period ends. Deleting your account cancels subscriptions immediately instead (see below). See <a href=\"#/refund\">Refunds &amp; cancellation</a>.</p>" +
      "<h3>Check-ins, posts and your content</h3>" +
      "<p>CAFs may send surprise check-ins and jokes to their subscribers, now or scheduled. Receiving them is <b>on by default</b>; turn it off anytime in Subscriptions or on your profile and no new ones will be sent, including already-scheduled ones. What you post or send is visible to its recipients and to admins. You are responsible for what you write; do not post contact details or anything unlawful.</p>" +
      "<h3>Downloading your data and deleting your account</h3>" +
      "<p>On your own profile, under <b>Your data</b>, you can download a JSON copy of your data, or delete your account by typing your handle and re-entering your password. Deletion is <b>immediate and irreversible</b> \u2014 there is no grace period. Your profile, posts, photo, notifications and sign-in tokens are deleted, subscriptions are cancelled at once, and all sessions are signed out. Messages in shared threads remain visible to the other person labelled <b>Deleted user</b>, so their history is not broken. Your handle is reserved so nobody can re-register it and impersonate you; your email address is freed. Admin accounts cannot be deleted from the app. The <a href=\"#/privacy\">Privacy Policy</a> page explains exactly what is deleted and what is kept in anonymized form.</p>" +
      "<h3>Contact us</h3>" +
      "<p>Questions, account help or a safety concern: use the <a href=\"#/contact\">contact form</a> and we will reply to the email address you give there. In crisis call/text <b>988</b> (US) or your local emergency number \u2014 the contact form is not monitored for emergencies.</p>" +
      "<h3>Changes and availability</h3>" +
      "<p>Features, prices, and these terms may change, and the service may be unavailable at times. If these terms change in a way that matters, the updated page will say so with a new date.</p>" +
      "</div>",
    privacy: "<h1>Privacy Policy</h1><div class=\"card\">" +
      "<p class=\"muted\">Last updated 23 December 2026. This page describes what cuteyea (Cute Affections) actually stores and who can see it today. Payments are real and run through Whop checkout; if Whop checkout is unavailable, no charge is made and the payment does not go through. The operator&rsquo;s legal name and address and a support/privacy contact are still being finalized and will be published here.</p>" +
      "<h3>What we store</h3>" +
      "<p>To operate the service we store, on our server database: your account (email, handle, display name, password as a one-way hash, role, 18+ attestation, email-verification state); your profile (bio, timezone, languages, style tags, availability, reply windows, CAF capacity and suggested amount, profile photo if you upload one); your posts and likes; follows and blocks; diary DMs and random-chat messages, including subscription offer cards; subscription and tip records (amounts, platform cut, status, period dates); notifications; surprise check-ins you send or receive and your opt-in choice; reports you file and reports about you; and admin moderation records (flags, hide/remove decisions, audit log).</p>" +
      "<p>We also store safety and security records: contact-filter attempts (context, reason and time \u2014 <b>the blocked text itself is deleted and not stored</b>), crisis-language flags, hashed email-verification/password-reset tokens, session information, rate-limit counters keyed by hashed identifiers, and for Guest random chat a Guest label with hashed token/IP identifiers. Your browser stores your sign-in token and anonymous-chat token locally so you stay signed in.</p>" +
      "<h3>Who can see it</h3>" +
      "<p><b>Admins can read all messages</b> \u2014 diary DMs, random chats and posts \u2014 for safety and moderation. Diary DMs are private from other members (only you, the other person, and admins), but they are <b>not end-to-end encrypted and not private from the platform</b>. Your public profile, CAF directory listing and posts are visible to Guests and registered users. Profile photos show immediately and are flagged for admin review; photo metadata (EXIF) is stripped when you upload.</p>" +
      "<p>Your data is processed by the hosting and database providers that run cuteyea. Email verification and password-reset messages are sent through our email provider from the cuteyea.com sending domain. Whop processes payment and CAF identity/payout details on its own hosted pages.</p>" +
      "<h3>Payments \u2014 Whop checkout, no card data</h3>" +
      "<p>Subscriptions and tips are paid through Whop checkout: Whop processes the card payment on the CAF&rsquo;s Whop subaccount, the 20% platform cut is taken as an application fee, and the CAF withdraws through Whop. If Whop checkout is unavailable, no charge is made, nothing unlocks and no payout is recorded — please try again shortly. We do not store card or bank details. Never enter a full card number in cuteyea.</p>" +
      "<h3>How long we keep it</h3>" +
      "<p>Your data is kept while your account is active. When you delete your account (below), your profile, posts, photo, notifications, follows, blocks, check-in composer records and sign-in tokens are deleted, and what must remain for the other person&rsquo;s thread history, safety records and financial records \u2014 shared messages, subscription/tip records, reports and the admin audit entry \u2014 is kept in <b>anonymized form as &ldquo;Deleted user&rdquo;</b>, without your name, handle, email or photo. Your handle is reserved so it cannot be re-registered; your email address is freed.</p>" +
      "<p>Honest limit: a fixed retention schedule for anonymized records, server logs and backups has not been set yet. It is an open decision that will be published here. Until then, the rule above \u2014 kept while the account is active, deleted or anonymized on account deletion \u2014 is what actually happens.</p>" +
      "<h3>Your choices: export and deletion</h3>" +
      "<p>On your own profile, under <b>Your data</b>: <b>Download my data (JSON)</b> gives you a copy of your profile, posts, diary messages sent and received, random-chat messages, subscriptions, tips, notifications, reports you filed and check-ins. It includes the other side of threads you took part in (labelled by the handle/display name shown to you) and never includes password hashes, token values, Whop ids, admin notes, or reports filed about you.</p>" +
      "<p><b>Delete account</b> asks you to type your handle and re-enter your password, then deletes immediately and irreversibly \u2014 there is no grace period, subscriptions are cancelled at once, and all sessions are signed out. Download your data first if you want a copy. Admin accounts cannot be deleted from the app.</p>" +
      "<p>You can also edit your profile, remove your photo, turn surprise check-ins off, block or report other users, and cancel subscriptions anytime (access continues to the end of the current period). cuteyea is for adults 18+ only.</p>" +
      "</div>",
    refund: "<h1>Refunds &amp; cancellation</h1><div class=\"card\">" +
      "<p class=\"muted\">Last updated 23 December 2026.</p>" +
      "<p><b>Refund policy is being finalized.</b> Subscriptions and tips in cuteyea are paid through Whop checkout; if Whop checkout is unavailable, no charge is made and there is nothing to refund.</p>" +
      "<h3>Cancelling (works today)</h3>" +
      "<p>Cancel anytime from the CAF&rsquo;s profile or in <a href=\"#/subscriptions\">Subscriptions</a>. Cancelling keeps diary DM access and priority pairing until the end of the current period, can be undone before then in Subscriptions, and access locks when the period ends. Deleting your account cancels subscriptions immediately, with no access to period end \u2014 deletion is immediate and irreversible.</p>" +
      "<h3>Refund details still being finalized</h3>" +
      "<p>A final refund policy will be published on this page; until then, use the contact form about a Whop charge you believe was made in error. Still to be decided and published: whether refunds are pro-rated or for full periods only, exceptions (for example a CAF who never replies, or an account banned for breaking the Rules), how chargebacks are handled, tip refunds, refund timing and method, and the operator&rsquo;s legal name, address and support contact for refund requests. Subscription amounts are set by each CAF within the options shown at checkout.</p>" +
      "</div>"
  };

  /* ---------- global click delegation ---------- */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var handle = btn.getAttribute('data-handle');
    if (action === 'share-app') {
      e.preventDefault();
      shareApp(document.querySelector('[data-share-status]'));
    } else if (action === 'scroll-menu') {
      e.preventDefault();
      var target = document.getElementById('about-menu');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (action === 'logout') {
      post('/api/auth/logout', {}, { timeout: 8000, noWake: true }).catch(function () {}).then(function () {
        clearAuth(); location.hash = '#/'; route();
      });
    } else if (action === 'presence-toggle') {
      if (!presence) return;
      post('/api/presence', { available: !presence.available }).then(function (d) {
        presence = Object.assign({}, presence, d); renderPresence();
      }).catch(function () {});
    } else if (action === 'retry-view') {
      route();
    } else if (action === 'retry-cafs') {
      loadHomeCafs(routeSeq);
    } else if (action === 'like') {
      post('/api/posts/like', { postId: btn.getAttribute('data-post-id') }).then(function (d) {
        var count = Number(btn.getAttribute('data-count') || 0) + (d.liked ? 1 : -1);
        btn.setAttribute('data-count', count);
        btn.setAttribute('data-liked', d.liked ? '1' : '');
        btn.textContent = (d.liked ? '♥ ' : '♡ ') + count;
      }).catch(function () { location.hash = '#/login'; });
    } else if (action === 'favorite-notify') {
      if (!me) { showFavGuestMsg(handle); return; }
      var turningOn = btn.getAttribute('aria-pressed') !== 'true';
      btn.disabled = true;
      post('/api/favorites', { handle: handle, notifyOnline: turningOn }).then(function (d) {
        btn.disabled = false;
        btn.setAttribute('aria-pressed', !!d.notifyOnline);
        btn.className = d.notifyOnline ? '' : 'ghost';
        btn.textContent = d.notifyOnline
          ? (d.online ? '🔔 On — @' + handle + ' is online now' : '🔔 On — we will notify you when @' + handle + ' comes online')
          : '🔕 Notify me when @' + handle + ' comes online';
      }).catch(function () { btn.disabled = false; });
    } else if (action === 'favorite-guest') {
      showFavGuestPartnerMsg();
    } else if (action === 'favorite') {
      if (!me) { showFavGuestMsg(handle); return; }
      post('/api/favorites', { handle: handle }).then(function (d) {
        favHandles[handle] = !!d.favorite;
        document.querySelectorAll('[data-action="favorite"][data-handle="' + CSS.escape(handle) + '"]')
          .forEach(function (b) { b.textContent = d.favorite ? '★' : '☆'; b.classList.toggle('is-fav', !!d.favorite); b.setAttribute('aria-pressed', !!d.favorite); });
        if (location.hash === '#/favorites' && reloadView) reloadView();
      }).catch(function (err) { if (err.status === 401) showFavGuestMsg(handle); });
    } else if (action === 'follow') {
      post('/api/follow', { handle: handle }).then(function (d) {
        document.querySelectorAll('[data-action="follow"][data-handle="' + CSS.escape(handle) + '"]')
          .forEach(function (b) { b.textContent = d.following ? 'Following' : 'Follow'; });
      }).catch(function () { location.hash = '#/login'; });
    } else if (action === 'report-user' || action === 'block-user') {
      var block = action === 'block-user';
      post('/api/report', {
        handle: handle,
        reason: block ? 'Blocked from profile' : 'Reported from profile',
        block: block || undefined
      }).then(function () {
        var slot = btn.parentElement.querySelector('[data-report-result]');
        if (slot) slot.textContent = block ? 'Blocked.' : 'Reported.';
      }).catch(function (err) {
        if (err.status === 401) location.hash = '#/login';
      });
    } else if (action === 'tip-open') {
      openTipModal({ handle: handle, displayName: btn.getAttribute('data-name') });
    } else if (action === 'subscribe-ask') {
      openAskSubscribeModal({ handle: handle, displayName: btn.getAttribute('data-name') }, function () { location.hash = '#/chat'; });
    } else if (action === 'subscribe-open') {
      openSubscribeModal({ handle: handle, displayName: btn.getAttribute('data-name') },
        function () { if (reloadView) reloadView(); },
        function (msg) {
          var slot = btn.closest('.card') && btn.closest('.card').querySelector('[data-sub-error]');
          if (slot) slot.textContent = msg;
        },
        function () { location.hash = '#/chat'; });
    } else if (action === 'sub-action') {
      btn.disabled = true;
      post('/api/subscribe', { handle: handle, action: btn.getAttribute('data-sub') })
        .then(function () { if (reloadView) reloadView(); })
        .catch(function (err) {
          btn.disabled = false;
          var slot = btn.closest('.card') && btn.closest('.card').querySelector('[data-sub-error]');
          if (slot) slot.textContent = err.message;
        });
    } else if (action === 'earnings-withdraw' || action === 'earnings-setup') {
      btn.disabled = true;
      var slot = document.querySelector('[data-earnings-status]');
      post('/api/earnings', { action: action === 'earnings-withdraw' ? 'withdraw' : 'setup-payouts' })
        .then(function (d) {
          if (d && d.onboardingUrl) { window.location.href = d.onboardingUrl; return; }
          if (slot) slot.textContent = d.message || (action === 'earnings-withdraw' ? 'Withdrawal request recorded.' : 'Payout setup started.');
          setTimeout(function () { if (reloadView) reloadView(); }, 1200);
        })
        .catch(function (err) { btn.disabled = false; if (slot) slot.textContent = err.message; });
    } else if (action === 'scroll-to-edit') {
      var editForm = document.getElementById('edit-profile-form');
      if (editForm) editForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (action === 'admin-avatar') {
      btn.disabled = true;
      post('/api/admin/avatar', { handle: handle, action: btn.getAttribute('data-avatar-action') })
        .then(function () { if (reloadView) reloadView(); })
        .catch(function () { btn.disabled = false; });
    } else if (action === 'admin-mod') {
      // Moderation queue actions (Batch 5): report resolve/dismiss/reopen/
      // note, post hide/remove/restore, flag clear. The note input on the
      // same card (reports) rides along and lands in the audit log.
      btn.disabled = true;
      var card = btn.closest('.mod-card');
      var noteInput = card ? card.querySelector('.mod-note') : null;
      post('/api/admin/moderation', {
        action: btn.getAttribute('data-mod-action'),
        kind: btn.getAttribute('data-mod-kind') || undefined,
        id: btn.getAttribute('data-mod-id'),
        note: noteInput && noteInput.value.trim() ? noteInput.value.trim() : undefined
      }).then(function () { if (reloadView) reloadView(); })
        .catch(function (err) {
          btn.disabled = false;
          if (card) {
            var slot = card.querySelector('[data-mod-error]');
            if (!slot) {
              slot = document.createElement('p');
              slot.className = 'error status-line';
              slot.setAttribute('data-mod-error', '');
              card.appendChild(slot);
            }
            slot.textContent = err.message;
          }
        });
    } else if (action === 'admin-ban') {
      btn.disabled = true;
      post('/api/admin/ban', { handle: handle, status: btn.getAttribute('data-status') })
        .then(function () { if (reloadView) reloadView(); })
        .catch(function () { btn.disabled = false; });
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeTipModal(); closeSubscribeModal(); closeSuggestModal(); }
  });

  /* ---------- router ---------- */
  var TITLES = {
    '/': 'Spontaneous chats — Platonic companions | cuteyea',
    '/chat': 'Random chat | cuteyea',
    '/cafs': 'CAF | cuteyea',
    '/feed': 'Feed | cuteyea',
    '/login': 'Log in | cuteyea',
    '/signup': 'Sign up | cuteyea',
    '/forgot-password': 'Forgot password | cuteyea',
    '/reset-password': 'Reset password | cuteyea',
    '/verify': 'Verify email | cuteyea',
    '/messages': 'Messages | cuteyea',
    '/conversations': 'Conversations | cuteyea',
    '/subscriptions': 'My subscriptions | cuteyea',
    '/notifications': 'Notifications | cuteyea',
    '/checkins': 'Surprise check-ins & jokes | cuteyea',
    '/admin': 'Admin | cuteyea',
    '/addy': 'addy — cuteyea admin',
    '/about': 'About | cuteyea',
    '/how-it-works': 'How it works | cuteyea',
    '/rules': 'Rules | cuteyea',
    '/terms': 'Terms of Service | cuteyea',
    '/privacy': 'Privacy Policy | cuteyea',
    '/refund': 'Refunds | cuteyea',
    '/reviews': 'Reviews | cuteyea',
    '/contact': 'Contact us | cuteyea',
    '/report-issue': 'Report an issue | cuteyea'
  };
  /* Back arrow (owner Dec 22): every subpage, never homepage/main
     tabs (Chat home, CAF, Feed, Subs, own Profile / Log in tab).
     History back when we navigated in-app, else fallback home. */
  var navStack = [];
  function isMainTab(path, seg) {
    if (path === '/' || path === '/cafs' || path === '/feed' || path === '/subscriptions') return true;
    if (!me && path === '/login') return true;
    if (me && seg[0] === 'u' && seg[1] === me.handle) return true;
    return false;
  }
  function syncBack(path, seg) {
    var hash = location.hash || '#/';
    if (navStack[navStack.length - 1] !== hash) {
      if (navStack[navStack.length - 2] === hash) navStack.pop();
      else navStack.push(hash);
    }
    var btn = document.getElementById('back-btn');
    if (btn) btn.hidden = isMainTab(path, seg);
  }
  function syncBackCurrent() {
    var raw = location.hash.replace(/^#/, '') || '/';
    var path = raw.split('?')[0];
    if (path.length > 1) path = path.replace(/\/+$/, '');
    var btn = document.getElementById('back-btn');
    if (btn && navStack) btn.hidden = isMainTab(path, path.split('/').filter(Boolean).map(decodeURIComponent));
  }
  (function wireBack() {
    var btn = document.getElementById('back-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (navStack.length > 1) history.back();
      else location.hash = '#/';
    });
  })();
  function route() {
    runCleanups();
    closeTipModal(); closeSubscribeModal(); closeSuggestModal();
    var seq = ++routeSeq;
    var raw = location.hash.replace(/^#/, '') || '/';
    var qIndex = raw.indexOf('?');
    var path = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
    var query = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : '');
    if (path.length > 1) path = path.replace(/\/+$/, '');
    var seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    document.title = TITLES[path] || (seg[0] === 'u' && seg[1] ? '@' + seg[1] + ' | cuteyea' : 'Cute Affections');
    document.body.setAttribute('data-route', path);
    if (path !== '/about') lastNonAboutHash = location.hash || '#/';
    syncBack(path, seg);
    syncBurger();
    var tabFor = (path === '/' || path === '/chat') ? 'chat'
      : path === '/cafs' ? 'cafs'
      : path === '/feed' ? 'feed'
      : (path === '/subscriptions' || path === '/checkins') ? 'subs'
      : (path === '/login' || path === '/signup' || seg[0] === 'u' || seg[0] === 'messages' || path === '/conversations' || path === '/notifications' || path === '/admin') ? 'profile' : '';
    document.querySelectorAll('.tabbar a').forEach(function (a) {
      var on = a.getAttribute('data-tab') === tabFor;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    app.scrollTop = 0;

    if (path === '/addy') { location.href = 'addy/'; return; }
    else if (path === '/') viewHome(seq);
    else if (path === '/chat') viewChat(seq, query);
    else if (path === '/cafs') viewCafs(seq, query);
    else if (path === '/favorites') viewFavorites(seq);
    else if (path === '/feed') viewFeed(seq);
    else if (path === '/login') viewAuth(seq, 'login');
    else if (path === '/signup') viewAuth(seq, 'signup');
    else if (path === '/forgot-password') viewForgotPassword(seq);
    else if (path === '/reset-password') viewResetPassword(seq, query);
    else if (path === '/verify') viewVerify(seq, query);
    else if (seg[0] === 'u' && seg[1]) viewProfile(seq, seg[1]);
    else if (path === '/conversations') viewConversations(seq);
    else if (path === '/messages') viewMessages(seq);
    else if (seg[0] === 'messages' && seg[1]) viewThread(seq, seg[1]);
    else if (path === '/subscriptions') viewSubscriptions(seq);
    else if (path === '/notifications') viewNotifications(seq);
    else if (path === '/checkins') viewCheckins(seq);
    else if (path === '/reviews') viewReviews(seq);
    else if (path === '/contact') viewContact(seq);
    else if (path === '/report-issue') viewContact(seq, true);
    else if (path === '/admin') viewAdmin(seq);
    else if (PAGES[seg[0]] && seg.length === 1) {
      app.innerHTML = PAGES[seg[0]] +
        '<nav class="policy-links"><a href="#/rules">Rules</a><a href="#/terms">Terms of Service</a><a href="#/privacy">Privacy Policy</a><a href="#/refund">Refunds</a><a href="#/contact">Contact us</a></nav>' +
        '<p class="fineprint" style="color:var(--muted)">Spontaneous chats. Platonic companions. You have one life to live — live it to the fullest through friendly, platonic conversation with other people across the globe.</p>';
      if (seg[0] === 'about' && query.get('section') === 'caf') {
        var scrollToCaf = function () {
          var cafSection = document.getElementById('about-caf');
          if (!cafSection) return;
          app.scrollTop += cafSection.getBoundingClientRect().top - app.getBoundingClientRect().top - 12;
        };
        requestAnimationFrame(scrollToCaf);
        setTimeout(scrollToCaf, 150);
      }
      reloadView = route;
    }
    else {
      app.innerHTML = '<div class="card"><h1>Not found</h1><p>That page does not exist. <a href="#/">Go home</a> or <a href="#/chat">start a kind conversation</a>.</p></div>';
      reloadView = route;
    }
  }
  if ((location.pathname === '/about' || location.pathname === '/about/') && !location.hash) history.replaceState(null, '', '/#/about');
  if ((location.pathname === '/how-it-works' || location.pathname === '/how-it-works/') && !location.hash) history.replaceState(null, '', '/#/how-it-works');
  if ((location.pathname === '/contact' || location.pathname === '/contact/') && !location.hash) history.replaceState(null, '', '/#/contact');
  if ((location.pathname === '/report-issue' || location.pathname === '/report-issue/') && !location.hash) history.replaceState(null, '', '/#/report-issue');
  window.addEventListener('hashchange', route);

  /* ---------- burger toggle: show/hide How it works ---------- */
  var lastNonAboutHash = '#/';
  function currentPath() {
    var raw = location.hash.replace(/^#/, '') || '/';
    var p = raw.split('?')[0];
    return p.length > 1 ? p.replace(/\/+$/, '') : p;
  }
  function syncBurger() {
    var btn = document.getElementById('burger-btn');
    if (!btn) return;
    var open = currentPath() === '/about';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Hide about' : 'Show about');
    var icon = document.getElementById('burger-icon');
    if (icon) icon.textContent = open ? '✕' : '☰';
  }
  (function wireBurger() {
    var btn = document.getElementById('burger-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (currentPath() === '/about') {
        location.hash = lastNonAboutHash || '#/';
      } else {
        lastNonAboutHash = location.hash || '#/';
        location.hash = '#/about';
      }
    });
  })();


  /* ---------- PWA: installable home-screen app (Dec 20 2026) ----------
     Service worker caches only the static app shell/assets; API calls
     are network-only (never cached), so account/chat data is never
     stale. Trigger shows on every phone (Android + iOS) whether or
     not Chrome fires beforeinstallprompt: older Android phones/Chrome
     often never fire it (engagement heuristics), which left the owner
     seeing no trigger at all. Android "Add" uses the native prompt
     when available, else manual Chrome-menu instructions. iOS "How"
     opens Add-to-Home-Screen instructions. Hidden only when already
     installed (standalone) or dismissed for THIS browser session:
     the old 7-day dismissal hid the trigger after one tap on Add +
     declining Chrome's prompt (owner: "not seeing the pwa trigger
     again", Dec 20), so dismissal is session-only and the old v2
     key is cleared on sight. Trigger re-checks on route change,
     visibility/focus return, and a slow interval so it always comes
     back after leaving a live chat. */
  var deferredInstallPrompt = null;
  function isStandaloneApp() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isAndroidDevice() {
    return /android/i.test(navigator.userAgent);
  }
  /* Tablets + other mobile devices too (owner Dec 20 2026), even though
     the trigger wording says "phone": iPad/iPadOS (incl. desktop Safari
     UA via MacIntel + touch), Android tablets (incl. desktop-mode UA),
     and any touch-first device with a coarse pointer at a small/medium
     viewport. Touchscreen laptops (fine primary pointer) stay excluded;
     desktop only gets the trigger with a native install prompt. */
  function isMobileOrTabletDevice() {
    if (isIosDevice() || isAndroidDevice()) return true;
    if (navigator.userAgentData && navigator.userAgentData.mobile) return true;
    var touch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
    if (!touch) return false;
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var viewport = Math.min(window.innerWidth || 0, window.innerHeight || 0);
    var longest = Math.max(window.innerWidth || 0, window.innerHeight || 0);
    if (coarse && longest <= 1400) return true; // phones + tablets incl. iPad Pro landscape
    if (viewport > 0 && viewport <= 820) return true; // small/medium touch viewport fallback
    return /mobile|tablet|kindle|silk|playbook/i.test(navigator.userAgent);
  }
  function installDismissed() {
    try { localStorage.removeItem('ca_install_dismissed_until_v2'); } catch (e) {}
    try { return sessionStorage.getItem('ca_install_dismissed_session') === '1'; } catch (e) { return false; }
  }
  function dismissInstall() {
    try { sessionStorage.setItem('ca_install_dismissed_session', '1'); } catch (e) {}
    var b = document.getElementById('install-banner');
    if (b) b.remove();
    document.body.classList.remove('install-banner-open');
  }
  function runInstallAction() {
    if (isIosDevice()) { openIosInstallSheet(); return; }
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.then(function (choice) {
        deferredInstallPrompt = null;
        if (choice && choice.outcome === 'accepted') {
          var b = document.getElementById('install-banner');
          if (b) b.remove();
        } // declined native prompt: keep trigger visible for next time
      }).catch(function () { openAndroidInstallSheet(); });
    } else {
      openAndroidInstallSheet();
    }
  }
  function showInstallBanner() {
    var existing = document.getElementById('install-banner');
    var path = currentPath();
    if (path === '/chat' || path.indexOf('/messages/') === 0 ||
        path === '/signup' || path === '/login' || path === '/forgot-password') {
      // Never over a live chat or auth forms (banner covered the
      // Create account button, Dec 24 QA); re-added on exit.
      if (existing) existing.remove();
      document.body.classList.remove('install-banner-open');
      return;
    }
    if (isStandaloneApp() || installDismissed()) { if (existing) existing.remove(); return; }
    if (existing) return;
    var ios = isIosDevice();
    // Phones, tablets and other mobile devices always see the trigger
    // (How on iOS/iPadOS, Add elsewhere); desktop only with a native prompt.
    if (!isMobileOrTabletDevice() && !deferredInstallPrompt) return;
    var banner = document.createElement('div');
    banner.id = 'install-banner';
    banner.className = 'install-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Add as an app to your phone');
    banner.innerHTML = '<img src="icon-192.png" alt="" width="32" height="32">' +
      '<span class="install-banner-text install-banner-text--one">Add as an app to your phone</span>' +
      '<button type="button" class="install-btn" data-install-go>' + (ios ? 'How' : 'Add') + '</button>' +
      '<button type="button" class="install-dismiss" data-install-dismiss aria-label="Dismiss">\u2715</button>';
    (document.querySelector('.app-shell') || document.body).appendChild(banner);
    document.body.classList.add('install-banner-open'); // reserve scroll space so banner covers nothing
    banner.addEventListener('click', function (e) {
      if (e.target.closest('[data-install-dismiss]')) { dismissInstall(); return; }
      if (!e.target.closest('[data-install-go]')) return;
      runInstallAction();
    });
  }
  function openInstallSheet(title, stepsHtml) {
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<div class="modal card" role="dialog" aria-modal="true" aria-label="' + title + '">' +
      '<div style="text-align:center"><img src="icon-192.png" alt="cuteyea logo" width="72" height="72" style="border-radius:18px"></div>' +
      '<h3 style="text-align:center">' + title + '</h3>' +
      '<ol class="ios-install-steps">' + stepsHtml + '</ol>' +
      '<div class="row" style="justify-content:center"><button type="button" data-install-close>Got it</button></div></div>';
    document.body.appendChild(backdrop);
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop || e.target.closest('[data-install-close]')) backdrop.remove();
    });
  }
  function openIosInstallSheet() {
    openInstallSheet('Add as an app to your phone',
      '<li>Tap the <b>Share</b> button in Safari (the square with an arrow pointing up).</li>' +
      '<li>Scroll down and tap <b>Add to Home Screen</b>.</li>' +
      '<li>Tap <b>Add</b> \u2014 cuteyea now opens like an app from your home screen.</li>');
  }
  function openAndroidInstallSheet() {
    openInstallSheet('Add as an app to your phone',
      '<li>Tap the <b>\u22ee menu</b> at the top right of Chrome.</li>' +
      '<li>Tap <b>Install app</b> \u2014 on older Chrome it may say <b>Add to Home screen</b>.</li>' +
      '<li>Tap <b>Install</b> or <b>Add</b> \u2014 cuteyea now opens like an app from your home screen.</li>' +
      '<li>No such option? Open cuteyea.com in <b>Chrome</b> itself (not inside another app) and try again.</li>');
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    showInstallBanner();
  });
  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    var b = document.getElementById('install-banner');
    if (b) b.remove();
  });
  document.addEventListener('click', function (e) {
    var trigger = e.target.closest('[data-install-app]');
    if (!trigger) return;
    e.preventDefault();
    if (isStandaloneApp()) return;
    runInstallAction();
  });
  function showUpdateBanner(worker) {
    if (document.getElementById('update-banner')) return;
    var banner = document.createElement('div');
    banner.id = 'update-banner';
    banner.className = 'install-banner';
    banner.innerHTML = '<span class="install-banner-text"><b>A new version of cuteyea is ready</b>' +
      '<small>Tap Update to refresh — your account and chats stay as they are.</small></span>' +
      '<button type="button" class="install-btn" data-update-go>Update</button>' +
      '<button type="button" class="install-dismiss" data-update-dismiss aria-label="Dismiss update">✕</button>';
    document.querySelector('.app-shell').appendChild(banner);
    banner.addEventListener('click', function (e) {
      if (e.target.closest('[data-update-dismiss]')) { banner.remove(); return; }
      if (e.target.closest('[data-update-go]') && worker) {
        worker.postMessage({ type: 'SKIP_WAITING' });
      }
    });
  }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
        if (reg.waiting && navigator.serviceWorker.controller) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        reg.addEventListener('updatefound', function () {
          var worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', function () {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) worker.postMessage({ type: 'SKIP_WAITING' });
          });
        });
      }).catch(function () { /* PWA is progressive enhancement */ });
      var refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (refreshing) return;
        // Never reload mid-splash: it restarts/blanks the loading bar and
        // delays the homepage. The shell is network-first, so this load
        // is already fresh; the new worker controls the next open.
        if (document.getElementById('splash')) return;
        try {
          var last = +sessionStorage.getItem('ca_sw_reload_at') || 0;
          if (Date.now() - last < 15000) return;
          sessionStorage.setItem('ca_sw_reload_at', String(Date.now()));
        } catch (e) {}
        refreshing = true;
        location.reload();
      });
      navigator.serviceWorker.ready.then(function (reg) {
        function checkUpdate() { reg.update().catch(function () {}); }
        checkUpdate();
        setInterval(checkUpdate, 60000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) checkUpdate(); });
        window.addEventListener('focus', checkUpdate);
        window.addEventListener('pageshow', checkUpdate);
      });
    });
  }
  // Phones see the trigger whether or not beforeinstallprompt fires;
  // re-check on route change so it appears after leaving a live chat.
  setTimeout(showInstallBanner, 800);
  window.addEventListener('hashchange', function () { setTimeout(showInstallBanner, 300); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(showInstallBanner, 300); });
  window.addEventListener('focus', function () { setTimeout(showInstallBanner, 300); });
  window.addEventListener('pageshow', function () { setTimeout(showInstallBanner, 300); });
  setInterval(showInstallBanner, 5000); // safety net: trigger always returns

  /* ---------- boot ---------- */
  wakeApi();         // start any cold wake now, before the user taps
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wakeApi(); });
  window.addEventListener('focus', wakeApi);
  window.addEventListener('online', wakeApi);
  window.addEventListener('pageshow', wakeApi);
  renderNav();       // instant, from cached user if any
  route();           // landing already painted from static HTML
  fetchMe();         // refresh auth state in the background
})();

/* /addy admin page (Dec 20 2026). Standalone: setup-password first login
   (one-time setup key), then password login. Session token in
   sessionStorage only (cleared when the tab closes), sent as x-addy-token.
   Talks to the separate API service (window.CA_API_BASE). */
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  var API = (qs.get('api') || window.CA_API_BASE || 'https://cute-affections-api.onrender.com').replace(/\/+$/, '');
  var app = document.getElementById('app');
  var backBtn = document.getElementById('back-btn');
  if (backBtn) backBtn.addEventListener('click', function () {
    var sameOrigin = false;
    try { sameOrigin = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (e) {}
    if (sameOrigin && history.length > 1) history.back();
    else location.href = '/#/';
  });
  var topActions = document.getElementById('top-actions');
  var data = null;
  var activityMinutes = 20;
  var tab = ['flagged','payments','cafchat','reviews','contact','issues','activity','users','guests','settings'].indexOf(location.hash.replace('#','')) >= 0
    ? location.hash.replace('#','') : 'flagged';
  var flagFilter = { status: 'OPEN', q: '' };
  var userFilter = { q: '', kind: 'all', role: 'all' };
  // Admin <-> CAF one-on-one chat state (Dec 23 2026).
  var cafChat = { threads: null, unreadTotal: 0, selected: null, thread: null, draft: '', q: '', status: '', poll: null };

  function token() { try { return sessionStorage.getItem('ca_addy_token'); } catch (e) { return null; } }
  function setToken(t) {
    try {
      if (t) sessionStorage.setItem('ca_addy_token', t);
      else sessionStorage.removeItem('ca_addy_token');
    } catch (e) {}
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(c) { return '$' + ((Number(c) || 0) / 100).toFixed(2); }
  function fmt(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleString(); }

  // Cold-start resilience: ping health on load, gate calls behind it,
  // auto-retry transient 502/503/504/network for up to ~90s. Only a
  // gentle connection message after the full window — never a waking error.
  var apiAwakeAt = 0, wakePromise = null;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function gentleError() {
    var e = new Error('Connection is taking longer than usual. Please check your connection, then try again.');
    e.network = true; return e;
  }
  function pingHealth(timeoutMs) {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs) : null;
    return fetch(API + '/api/health', { signal: ctrl ? ctrl.signal : undefined }).then(function (r) {
      if (timer) clearTimeout(timer);
      if (r.ok) apiAwakeAt = Date.now();
      return r.ok;
    }, function () { if (timer) clearTimeout(timer); return false; });
  }
  function ensureAwake(deadline) {
    if (Date.now() - apiAwakeAt < 45000) return Promise.resolve(true);
    if (wakePromise) return wakePromise;
    wakePromise = (function loop() {
      var remaining = deadline - Date.now();
      if (remaining <= 0) { wakePromise = null; return Promise.resolve(false); }
      return pingHealth(Math.min(25000, remaining)).then(function (ok) {
        if (ok || Date.now() >= deadline) { wakePromise = null; return ok; }
        return sleep(2000).then(loop);
      });
    })();
    return wakePromise;
  }
  function api(path, opts) {
    opts = opts || {};
    var deadline = Date.now() + (opts.deadlineMs || 90000);
    function attempt() {
      var headers = {};
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (token()) headers['x-addy-token'] = token();
      var ctrl = ('AbortController' in window) ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); },
        Math.min(opts.attemptTimeoutMs || 25000, Math.max(1000, deadline - Date.now()))) : null;
      return fetch(API + path, {
        method: opts.method || 'GET', headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) {
        if (timer) clearTimeout(timer);
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok) { apiAwakeAt = Date.now(); return d; }
          if (r.status === 502 || r.status === 503 || r.status === 504) {
            // Retry GETs only. A POST 502 is a real server answer (e.g.
            // Whop rejected a refund) — retrying it for 90s hid the
            // exact error behind "Processing…" and re-sent a money
            // action. Surface the server's message immediately.
            if ((opts.method || 'GET') === 'GET') {
              apiAwakeAt = 0;
              if (Date.now() < deadline) return retry();
              throw gentleError();
            }
          }
          apiAwakeAt = Date.now();
          var err = new Error(d.error || ('Request failed (' + r.status + ')'));
          err.status = r.status; err.data = d;
          throw err;
        });
      }, function () {
        if (timer) clearTimeout(timer);
        apiAwakeAt = 0;
        // GETs retry on network; POSTs were gated behind health first, and
        // a network failure here is ambiguous, so surface the gentle error.
        if ((opts.method || 'GET') === 'GET' && Date.now() < deadline) return retry();
        throw gentleError();
      });
      function retry() {
        return sleep(2000).then(function () { return ensureAwake(deadline); })
          .then(function () {
            if (Date.now() >= deadline) throw gentleError();
            return attempt();
          });
      }
    }
    return ensureAwake(deadline).then(function (awake) {
      if (!awake && (opts.method || 'GET') !== 'GET') throw gentleError();
      return attempt();
    });
  }
  function post(path, body, opts) {
    var o = { method: 'POST', body: body || {} };
    if (opts) { o.deadlineMs = opts.deadlineMs; o.attemptTimeoutMs = opts.attemptTimeoutMs; }
    return api(path, o);
  }
  ensureAwake(Date.now() + 90000).catch(function () {});

  /* ---------------- auth screens ---------------- */
  function renderTop() {
    topActions.innerHTML = token()
      ? '<button type="button" class="small" id="logout-btn">Log out</button>' : '';
    var b = document.getElementById('logout-btn');
    if (b) b.addEventListener('click', function () {
      post('/api/addy/auth', { action: 'logout' }).catch(function () {});
      setToken(null); data = null; boot();
    });
  }

  function viewSetup() {
    renderTop();
    app.innerHTML = '<div class="card auth-card"><h1>Set your admin password</h1>' +
      '<p class="muted">First login: enter the one-time setup key you were given, then choose the password for this admin page. The setup key stops working once the password is set.</p>' +
      '<form id="setup-form">' +
      '<label for="setup-key">One-time setup key</label>' +
      '<input id="setup-key" autocomplete="off" autocapitalize="characters" required placeholder="XXXX-XXXX-XXXX-XXXX">' +
      '<label for="setup-pw">New admin password</label>' +
      '<input id="setup-pw" type="password" autocomplete="new-password" required placeholder="At least 10 characters, letters + numbers">' +
      '<label for="setup-pw2">Confirm password</label>' +
      '<input id="setup-pw2" type="password" autocomplete="new-password" required>' +
      '<p class="error" id="setup-error" role="alert"></p>' +
      '<button type="submit">Set password &amp; open admin</button></form></div>';
    document.getElementById('setup-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = document.getElementById('setup-error');
      var pw = document.getElementById('setup-pw').value;
      if (pw !== document.getElementById('setup-pw2').value) {
        err.textContent = 'Passwords do not match.'; return;
      }
      err.textContent = 'Setting up…';
      post('/api/addy/auth', {
        action: 'setup', password: pw,
        setupKey: document.getElementById('setup-key').value
      }).then(function (d) {
        setToken(d.token); loadDashboard();
      }).catch(function (e2) { err.textContent = e2.message; });
    });
  }

  function viewLogin() {
    renderTop();
    app.innerHTML = '<div class="card auth-card"><h1>Admin login</h1>' +
      '<p class="muted">Enter your admin password to manage flagged conversations and registered users.</p>' +
      '<form id="login-form">' +
      '<label for="login-pw">Admin password</label>' +
      '<input id="login-pw" type="password" autocomplete="current-password" required>' +
      '<p class="error" id="login-error" role="alert"></p>' +
      '<button type="submit">Log in</button></form></div>';
    document.getElementById('login-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = document.getElementById('login-error');
      err.textContent = 'Checking…';
      post('/api/addy/auth', {
        action: 'login', password: document.getElementById('login-pw').value
      }).then(function (d) {
        setToken(d.token); loadDashboard();
      }).catch(function (e2) {
        err.textContent = e2.message;
        if (e2.data && e2.data.needsSetup) viewSetup();
      });
    });
  }

  /* ---------------- dashboard ---------------- */
  function loadDashboard() {
    renderTop();
    app.innerHTML = '<div class="card"><p>Connecting…</p></div>';
    api('/api/addy/data?activityMinutes=' + activityMinutes).then(function (d) {
      data = d; renderDashboard();
    }).catch(function (e) {
      if (e.status === 401) { setToken(null); boot(); return; }
      app.innerHTML = '<div class="card"><h1>Could not load</h1><p class="error">' + esc(e.message) +
        '</p><button type="button" id="retry-btn">Retry</button></div>';
      document.getElementById('retry-btn').addEventListener('click', loadDashboard);
    });
  }

  function personLabel(p) {
    if (!p) return '—';
    var name = p.handle ? '@' + p.handle : (p.displayName || 'Guest');
    var tags = '';
    if (p.role === 'CAF') tags += ' <span class="badge caf">♥ CAF</span>';
    else if (p.kind === 'guest') tags += ' <span class="badge">Guest</span>';
    else if (p.role === 'CLIENT') tags += ' <span class="badge">Friend</span>';
    if (p.status === 'BANNED') tags += ' <span class="badge banned">Banned</span>';
    if (p.kind && p.kind !== 'human' && p.kind !== 'guest') tags += ' <span class="badge">' + esc(p.kind) + '</span>';
    return esc(name) + tags;
  }

  function renderDashboard() {
    renderTop();
    var o = data.overview;
    var html = '<h1>Admin dashboard</h1>' +
      '<p class="muted">Flagged conversations, registered users and guest sessions. Admins can read messages for safety (disclosed to users).</p>' +
      '<div class="stats">' +
      '<div class="stat"><b>' + o.openFlagged + '</b><span>open flagged / reported users</span></div>' +
      '<div class="stat"><b>' + o.users + '</b><span>registered users</span></div>' +
      '<div class="stat"><b>' + o.cafs + '</b><span>CAFs (' + o.humanCafs + ' human)</span></div>' +
      '<div class="stat"><b>' + o.friends + '</b><span>Friends</span></div>' +
      '<div class="stat"><b>' + o.activeGuestSessions + '</b><span>guests active (10 min)</span></div>' +
      '<div class="stat"><b>' + o.activeSubscriptions + '</b><span>active subscriptions</span></div>' +
      '<div class="stat"><b>' + (o.adminChatUnread || 0) + '</b><span>unread CAF replies (CAF chat)</span></div>' +
      (o.emailUsage && o.emailUsage.today
        ? '<div class="stat"><b>' + o.emailUsage.today.total + ' / ' + o.emailUsage.dailyLimit + '</b><span>Resend emails today (' +
          o.emailUsage.today.verification + ' verification)' + (o.emailUsage.alert ? ' — ALERT' : '') + '</span></div>'
        : '') +
      '</div>' +
      (o.emailUsage && o.emailUsage.alert
        ? '<p class="muted"><b>' + esc(o.emailUsage.message) + '</b></p>' : '') +
      '<p class="muted">Accounts: ' + o.kinds.human + ' human · ' + o.kinds.demo + ' demo · ' +
      o.kinds.qa + ' QA · ' + o.kinds.host + ' host · ' + o.kinds.admin + ' admin' +
      (o.placeholders ? ' · ' + o.placeholders.count + ' sample CAF placeholders (' +
        (o.placeholders.hidden ? 'hidden since ' + fmt(o.placeholders.hiddenAt)
          : 'visible until ' + o.placeholders.threshold + ' total accounts, now ' + (o.placeholders.totalAccounts != null ? o.placeholders.totalAccounts : o.placeholders.realSignups)) + ')' : '') + '</p>' +
      '<div class="tabs" role="tablist">' +
      ['flagged', 'payments', 'cafchat', 'reviews', 'contact', 'issues', 'activity', 'users', 'guests', 'settings'].map(function (t) {
        return '<button type="button" data-tab="' + t + '" class="' + (tab === t ? 'on' : '') + '">' +
          ({ flagged: 'Flagged / reported users', payments: 'Payments & refunds', cafchat: 'CAF chat' + (o.adminChatUnread ? ' (' + o.adminChatUnread + ' unread)' : ''), reviews: 'Reviews' + (o.pendingReviews ? ' (' + o.pendingReviews + ' pending)' : ''), contact: 'Contact messages' + (o.newContactMessages ? ' (' + o.newContactMessages + ' new)' : ''), issues: 'Reported issues' + ((data.contactMessages || []).filter(function (m) { return m.topic === 'Report an issue' && m.status === 'NEW'; }).length ? ' (' + (data.contactMessages || []).filter(function (m) { return m.topic === 'Report an issue' && m.status === 'NEW'; }).length + ' new)' : ''), activity: 'Activity log', users: 'Registered users', guests: 'Guests', settings: 'Settings' })[t] +
          '</button>';
      }).join('') +
      '<button type="button" class="ghost" id="refresh-btn">Refresh</button></div>' +
      '<div id="tab-body"></div>';
    app.innerHTML = html;
    app.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { tab = b.getAttribute('data-tab'); renderDashboard(); });
    });
    document.getElementById('refresh-btn').addEventListener('click', loadDashboard);
    if (tab !== 'cafchat' && cafChat.poll) { clearInterval(cafChat.poll); cafChat.poll = null; }
    if (tab === 'flagged') renderFlagged();
    else if (tab === 'payments') renderPayments();
    else if (tab === 'cafchat') renderCafChat();
    else if (tab === 'reviews') renderReviews();
    else if (tab === 'contact') renderContact(false);
    else if (tab === 'issues') renderContact(true);
    else if (tab === 'activity') renderActivity();
    else if (tab === 'users') renderUsers();
    else if (tab === 'guests') renderGuests();
    else renderSettings();
  }


  /* ---- payments & refunds (Dec 22 2026) ---- */
  function renderPayments() {
    var body = document.getElementById('tab-body');
    var rows = data.payments || [];
    body.innerHTML = '<div class="card"><h3>Payments &amp; refunds</h3>' +
      '<p class="muted">Refund/release returns the full amount to the payer through Whop and reverses the CAF 80% before WHOP merchant fees + 20% platform cut in earnings. ' +
      'Pending payments cannot be refunded until Whop settles them. Payer details here are admin-only — CAFs never see who paid.</p>' +
      (rows.length ? rows.map(function (r) {
        return '<div class="flag-item"><div class="row">' +
          '<span class="badge' + (r.status === 'REFUNDED' ? ' banned' : r.refundable ? ' open' : '') + '">' + esc(r.status) + '</span>' +
          '<span class="badge">' + esc(r.type) + (r.mock ? ' · mock' : '') + '</span>' +
          '<b>' + money(r.amountCents) + '</b><span class="muted">cut ' + money(r.platformCutCents) +
          ' · CAF 80% before WHOP merchant fees ' + money(r.netCents) + '</span>' +
          '<span class="muted">' + esc(fmt(r.createdAt)) + '</span></div>' +
          '<p style="margin:6px 0">From ' + esc(r.payerLabel || 'Guest') + ' to @' + esc(r.recipientHandle || '') + '</p>' +
          (r.refundNote ? '<p class="muted">' + esc(r.refundNote) + '</p>' : '') +
          '<div class="row"><button type="button" class="small ghost" data-message-caf="' + esc(r.recipientHandle || '') +
          '" data-message-amount="' + money(r.amountCents) + '" data-message-type="' + esc(r.type) + '">Message CAF</button>' + (r.refundable
            ? '<button type="button" class="small danger" data-refund-id="' + esc(r.id) + '" data-refund-kind="' + esc(r.kind) +
              '" data-refund-amount="' + money(r.amountCents) + '" data-refund-to="' + esc(r.recipientHandle || '') +
              '">Refund ' + money(r.amountCents) + ' to payer</button>'
            : '<button type="button" class="small ghost" disabled>Refund unavailable</button>') +
          '</div></div>';
      }).join('') : '<p class="muted">No payments yet.</p>') + '</div>';
    body.querySelectorAll('[data-message-caf]').forEach(function (b) {
      b.addEventListener('click', function () {
        cafChat.selected = b.getAttribute('data-message-caf');
        cafChat.thread = null;
        cafChat.draft = 'Hello, this is the Cuteyea admin team. We are writing about a refund request on a ' +
          b.getAttribute('data-message-amount') + ' ' +
          (b.getAttribute('data-message-type') === 'SUBSCRIPTION' ? 'subscription payment' : 'tip') +
          ' paid to you, so you are aware and not confused if your balance changes. ' +
          'We will confirm here once it is processed. Reply to this message if you have any questions.';
        tab = 'cafchat'; renderDashboard();
      });
    });
    body.querySelectorAll('[data-refund-id]').forEach(function (b) {
      b.addEventListener('click', function () {
        var amount = b.getAttribute('data-refund-amount');
        var typed = prompt('Refund ' + amount +
          ' to the payer? This reverses the CAF (@' + b.getAttribute('data-refund-to') +
          ') CAF 80% before WHOP merchant fees and the platform cut. Type REFUND (in uppercase) to confirm:');
        if (typed === null) return;
        if (typed !== 'REFUND') {
          alert('Refund not processed. Type REFUND (in uppercase) to confirm — lowercase will not go through.');
          return;
        }
        b.disabled = true;
        b.textContent = 'Processing refund…';
        var slowTimer = setTimeout(function () {
          b.textContent = 'Still processing with Whop — do not click again…';
        }, 10000);
        // One attempt, bounded: no silent retries of a money action.
        post('/api/addy/action', { action: 'payment-refund', id: b.getAttribute('data-refund-id'),
          kind: b.getAttribute('data-refund-kind'), confirm: typed },
          { deadlineMs: 40000, attemptTimeoutMs: 38000 })
          .then(function (r) {
            clearTimeout(slowTimer);
            alert((r && r.duplicate
              ? 'Refund already processed — no second refund was made.'
              : 'Refund processed: ' + amount + ' refunded to the payer.') +
              (r && r.cafNotified ? ' The CAF has been messaged in CAF chat.' : ' CAF chat notice could not be sent — message the CAF from the CAF chat tab.'));
            loadDashboard();
          })
          .catch(function (e) {
            clearTimeout(slowTimer);
            alert('Refund not processed: ' + e.message);
            b.disabled = false;
            b.textContent = 'Refund ' + amount + ' to payer';
          });
      });
    });
  }


  /* ---- CAF chat: admin <-> CAF one-on-one (Dec 23 2026) ----
     Message any real CAF from here; it lands in their app Messages
     thread with Cuteyea Admin (+ notification), and they reply there.
     Refunds processed in Payments & refunds auto-message the CAF;
     the Message CAF button there pre-fills a refund heads-up here. */
  function loadCafChatThreads() {
    return api('/api/addy/chat').then(function (d) {
      cafChat.threads = d.threads || [];
      cafChat.unreadTotal = d.unreadTotal || 0;
      if (data && data.overview) data.overview.adminChatUnread = cafChat.unreadTotal;
      return d;
    });
  }
  function openCafThread(handle) {
    cafChat.selected = handle;
    return api('/api/addy/chat?handle=' + encodeURIComponent(handle)).then(function (d) {
      cafChat.thread = d;
      return loadCafChatThreads().catch(function () {});
    }).then(function () { if (tab === 'cafchat') renderCafChat(true); })
      .catch(function (e) { cafChat.status = e.message; if (tab === 'cafchat') renderCafChat(true); });
  }
  function renderCafChat(keepScroll) {
    var body = document.getElementById('tab-body');
    if (!body) return;
    if (!cafChat.threads) {
      body.innerHTML = '<div class="card"><h3>CAF chat</h3><p class="muted">Loading CAFs…</p></div>';
      loadCafChatThreads().then(function () {
        if (tab !== 'cafchat') return;
        if (cafChat.selected && !cafChat.thread) openCafThread(cafChat.selected);
        else renderCafChat(true);
      }).catch(function (e) {
        body.innerHTML = '<div class="card"><h3>CAF chat</h3><p class="error">' + esc(e.message) + '</p></div>';
      });
      return;
    }
    if (cafChat.selected && !cafChat.thread) { openCafThread(cafChat.selected); }
    var q = cafChat.q.toLowerCase();
    var list = cafChat.threads.filter(function (t) {
      return !q || (t.handle + ' ' + t.displayName).toLowerCase().indexOf(q) >= 0;
    });
    var threadHtml = '';
    if (cafChat.selected) {
      var th = cafChat.thread;
      threadHtml = '<div class="card" id="caf-thread-card"><h3>@' + esc(cafChat.selected) + '</h3>' +
        (th && th.caf
          ? '<p class="muted">' + esc(th.caf.displayName) + ' · ' + esc(th.caf.status) +
            (th.caf.lastSeenAt ? ' · last seen ' + esc(fmt(th.caf.lastSeenAt)) : '') + '</p>' +
            '<div class="messages caf-messages" id="caf-messages">' +
            (th.messages.length ? th.messages.map(function (m) {
              return '<div class="msg' + (m.mine ? ' mine' : '') + '">' +
                '<div class="who">' + (m.mine ? 'Cuteyea Admin (you)' : '@' + esc(m.senderHandle)) +
                ' <span class="when">' + esc(fmt(m.createdAt)) + '</span>' +
                (m.kind === 'ADMIN' ? ' <span class="badge">admin</span>' : '') + '</div>' +
                '<div style="white-space:pre-wrap">' + esc(m.body) + '</div></div>';
            }).join('') : '<p class="muted">No messages yet — write the first one below.</p>') +
            '</div>'
          : '<p class="muted">Loading thread…</p>') +
        '<form id="caf-send-form"><label for="caf-send-body">Message to @' + esc(cafChat.selected) + '</label>' +
        '<textarea id="caf-send-body" rows="4" maxlength="2000" placeholder="Write to this CAF…">' + esc(cafChat.draft) + '</textarea>' +
        '<p class="muted" id="caf-send-status" role="status">' + esc(cafChat.status) + '</p>' +
        '<div class="row"><button type="submit" id="caf-send-btn">Send to CAF</button>' +
        '<button type="button" class="ghost" id="caf-refund-template">Refund heads-up template</button></div></form></div>';
    } else {
      threadHtml = '<div class="card"><p class="muted">Pick a CAF on the left to open your one-on-one thread. ' +
        'They get an in-app notification and reply in their Messages thread with Cuteyea Admin.</p></div>';
    }
    body.innerHTML = '<div class="card"><h3>CAF chat</h3>' +
      '<p class="muted">One-on-one with any CAF — for refund awareness and account updates. ' +
      'Refunds you process in Payments &amp; refunds message the CAF automatically; use this tab to reach out yourself or answer replies.' +
      (cafChat.unreadTotal ? ' <b>' + cafChat.unreadTotal + ' unread repl' + (cafChat.unreadTotal === 1 ? 'y' : 'ies') + '.</b>' : '') + '</p>' +
      '<div class="searchbar"><input id="caf-chat-q" type="search" placeholder="Search CAF handle or name…" value="' + esc(cafChat.q) + '">' +
      '<button type="button" class="ghost" id="caf-chat-refresh">Refresh</button></div>' +
      (list.length ? list.map(function (t) {
        return '<div class="flag-item"><div class="row">' +
          '<button type="button" class="small' + (cafChat.selected === t.handle ? '' : ' ghost') +
          '" data-caf-thread="' + esc(t.handle) + '">' + esc(t.displayName) + ' @' + esc(t.handle) + '</button>' +
          (t.unreadCount ? '<span class="badge open">' + t.unreadCount + ' unread</span>' : '') +
          '<span class="badge">' + esc(t.status) + '</span>' +
          (t.lastAt ? '<span class="muted">' + esc(fmt(t.lastAt)) + '</span>' : '<span class="muted">no messages yet</span>') +
          '</div>' +
          (t.lastBody ? '<p class="preview">' + (t.lastMine ? 'You: ' : '') + esc(t.lastBody) + '</p>' : '') +
          '</div>';
      }).join('') : '<p class="muted">No CAFs match. Real CAFs appear here once they register (Sample placeholders cannot be messaged).</p>') +
      '</div>' + threadHtml;
    var qEl = document.getElementById('caf-chat-q');
    qEl.addEventListener('input', function (e) {
      cafChat.q = e.target.value; renderCafChat(true);
      var el = document.getElementById('caf-chat-q');
      el.focus(); el.setSelectionRange(el.value.length, el.value.length);
    });
    document.getElementById('caf-chat-refresh').addEventListener('click', function () {
      cafChat.threads = null; cafChat.thread = null; renderCafChat();
    });
    body.querySelectorAll('[data-caf-thread]').forEach(function (b) {
      b.addEventListener('click', function () {
        cafChat.draft = ''; cafChat.status = ''; cafChat.thread = null;
        openCafThread(b.getAttribute('data-caf-thread'));
      });
    });
    var form = document.getElementById('caf-send-form');
    if (form) {
      var ta = document.getElementById('caf-send-body');
      ta.addEventListener('input', function () { cafChat.draft = ta.value; });
      document.getElementById('caf-refund-template').addEventListener('click', function () {
        cafChat.draft = 'Hello, this is the Cuteyea admin team. We are writing about a refund request on a payment made to you, ' +
          'so you are aware and not confused if your balance changes. We will confirm here once it is processed. ' +
          'Reply to this message if you have any questions.';
        ta.value = cafChat.draft; ta.focus();
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = ta.value.trim();
        var statusEl = document.getElementById('caf-send-status');
        if (!text) { statusEl.textContent = 'Write a message first.'; return; }
        var btn = document.getElementById('caf-send-btn');
        btn.disabled = true; statusEl.textContent = 'Sending…';
        post('/api/addy/chat', { handle: cafChat.selected, body: text }).then(function () {
          cafChat.draft = ''; cafChat.status = 'Sent — the CAF has been notified in the app.';
          cafChat.thread = null;
          return openCafThread(cafChat.selected);
        }).catch(function (err) {
          btn.disabled = false;
          statusEl.textContent = 'Not sent: ' + err.message;
        });
      });
      var msgs = document.getElementById('caf-messages');
      if (msgs && !keepScroll) msgs.scrollTop = msgs.scrollHeight;
    }
    if (!cafChat.poll) {
      cafChat.poll = setInterval(function () {
        if (tab !== 'cafchat') { clearInterval(cafChat.poll); cafChat.poll = null; return; }
        var ta2 = document.getElementById('caf-send-body');
        if (ta2 && document.activeElement === ta2) return; // never clobber typing
        loadCafChatThreads().then(function () {
          if (cafChat.selected) return api('/api/addy/chat?handle=' + encodeURIComponent(cafChat.selected))
            .then(function (d) { cafChat.thread = d; });
        }).then(function () { if (tab === 'cafchat') renderCafChat(true); }).catch(function () {});
      }, 15000);
    }
  }

  /* ---- reviews moderation (Dec 21 2026): pending first ---- */
  function renderReviews() {
    var body = document.getElementById('tab-body');
    var reviews = data.reviews || [];
    body.innerHTML = '<div class="card"><h3>Reviews</h3>' +
      '<p class="muted">Site and CAF reviews publish only after approval. ' +
      'Check platonic rules and contact details before approving.</p>' +
      (reviews.length ? reviews.map(function (r) {
        return '<div class="flag-item">' +
          '<div class="row"><span class="badge' + (r.status === 'PENDING' ? ' open' : '') + '">' + esc(r.status) + '</span>' +
          '<span class="badge">' + (r.kind === 'CAF' ? 'CAF review @' + esc(r.cafHandle || '') : 'Site review') + '</span>' +
          '<span class="badge">' + esc(r.rating) + '★</span>' +
          '<span class="muted">' + esc(fmt(r.createdAt)) + '</span></div>' +
          '<p style="margin:8px 0 2px"><b>' + esc(r.authorName) + '</b>' +
          (r.flagReason ? ' <span class="badge banned">Flag: ' + esc(r.flagReason) + '</span>' : '') + '</p>' +
          '<p class="preview">“' + esc(r.body) + '”</p>' +
          (r.adminNote ? '<p class="muted">Note: ' + esc(r.adminNote) + '</p>' : '') +
          '<div class="row">' +
          (r.status !== 'APPROVED' ? '<button type="button" class="small" data-review-action="review-approve" data-id="' + esc(r.id) + '">Approve &amp; publish</button>' : '') +
          (r.status !== 'REJECTED' ? '<button type="button" class="small danger" data-review-action="review-reject" data-id="' + esc(r.id) + '">Reject</button>' : '') +
          '</div></div>';
      }).join('') : '<p class="muted">No reviews submitted yet.</p>') +
      '</div>';
    body.querySelectorAll('[data-review-action]').forEach(function (b) {
      b.addEventListener('click', function () {
        var action = b.getAttribute('data-review-action');
        if (action === 'review-reject' && !confirm('Reject this review? It will not be published.')) return;
        b.disabled = true;
        post('/api/addy/action', { action: action, id: b.getAttribute('data-id') })
          .then(loadDashboard)
          .catch(function (e) { alert(e.message); b.disabled = false; });
      });
    });
  }

  /* ---- contact messages (Dec 22 2026): #/contact submissions ---- */
  function renderContact(issuesOnly) {
    var body = document.getElementById('tab-body');
    var msgs = (data.contactMessages || []).filter(function (m) {
      return issuesOnly ? m.topic === 'Report an issue' : m.topic !== 'Report an issue';
    });
    body.innerHTML = '<div class="card"><h3>' + (issuesOnly ? 'Reported issues' : 'Contact messages') + '</h3>' +
      '<p class="muted">' + (issuesOnly
        ? 'App issues reported through Report an issue (#/report-issue), newest first. Separate from Flagged / reported users, which is user/content moderation. '
        : 'Messages sent through the public contact form (#/contact), newest first. Reported app issues live in their own tab. ') +
      'Reply by email to the sender. Sender details are admin-only — never shown publicly.</p>' +
      (msgs.length ? msgs.map(function (m) {
        return '<div class="flag-item">' +
          '<div class="row"><span class="badge' + (m.status === 'NEW' ? ' open' : '') + '">' + esc(m.status) + '</span>' +
          '<span class="badge">' + esc(m.topic) + '</span>' +
          (m.emailNotified ? '<span class="badge">emailed to hello@cuteyea.com</span>' : '<span class="badge banned">email notification not sent</span>') +
          '<span class="muted">' + esc(fmt(m.createdAt)) + '</span></div>' +
          '<p style="margin:8px 0 2px"><b>' + esc(m.name) + '</b> · ' +
          '<a href="mailto:' + esc(m.email) + '">' + esc(m.email) + '</a></p>' +
          '<p class="preview" style="white-space:pre-wrap">' + esc(m.message) + '</p></div>';
      }).join('') : '<p class="muted">' + (issuesOnly ? 'No reported issues yet.' : 'No contact messages yet.') + '</p>') +
      '</div>';
  }

  /* ---- flagged ---- */
  function renderFlagged() {
    var body = document.getElementById('tab-body');
    var items = data.flagged.filter(function (f) {
      if (flagFilter.status !== 'ALL' && f.status !== flagFilter.status) return false;
      if (flagFilter.q) {
        var hay = JSON.stringify(f).toLowerCase();
        if (hay.indexOf(flagFilter.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    body.innerHTML = '<div class="card"><h3>Flagged / reported users</h3>' +
      '<p class="muted">User and content moderation: reported users, flagged conversations and posts. App problems from Report an issue are in the separate Reported issues tab.</p>' +
      '<div class="searchbar">' +
      '<input id="flag-q" type="search" placeholder="Search flagged…" value="' + esc(flagFilter.q) + '">' +
      '<select id="flag-status">' +
      ['OPEN', 'RESOLVED', 'DISMISSED', 'ALL'].map(function (s) {
        return '<option value="' + s + '"' + (flagFilter.status === s ? ' selected' : '') + '>' +
          (s === 'ALL' ? 'All statuses' : s.charAt(0) + s.slice(1).toLowerCase()) + '</option>';
      }).join('') + '</select></div>' +
      (items.length ? items.map(flagItemHtml).join('')
        : '<p class="muted">Nothing here. No ' + esc(flagFilter.status.toLowerCase()) + ' flagged conversations.</p>') +
      '</div><div id="conversation-box"></div>';
    document.getElementById('flag-q').addEventListener('input', function (e) {
      flagFilter.q = e.target.value; renderFlagged();
      var q = document.getElementById('flag-q');
      q.focus(); q.setSelectionRange(q.value.length, q.value.length);
    });
    document.getElementById('flag-status').addEventListener('change', function (e) {
      flagFilter.status = e.target.value; renderFlagged();
    });
    body.querySelectorAll('[data-flag-open]').forEach(function (b) {
      b.addEventListener('click', function () { openConversation(b.getAttribute('data-flag-open')); });
    });
    body.querySelectorAll('[data-flag-action]').forEach(function (b) {
      b.addEventListener('click', function () { flagAction(b); });
    });
  }

  function flagItemHtml(f) {
    var typeLabel = f.type === 'random' ? 'Random chat' : f.type === 'dm' ? 'Diary DM' : 'Post';
    var html = '<div class="flag-item">' +
      '<div class="row"><span class="badge' + (f.status === 'OPEN' ? ' open' : '') + '">' + esc(f.status) + '</span>' +
      '<span class="badge">' + typeLabel + '</span><span class="badge">' + esc(f.source) + '</span>' +
      '<span class="muted">' + esc(fmt(f.createdAt)) + '</span></div>' +
      '<p style="margin:8px 0 2px"><b>Reason:</b> ' + esc(f.reason || '—') + '</p>' +
      '<p style="margin:2px 0">Reported: ' + personLabel(f.reported) +
      (f.reporter ? ' · Reporter: ' + personLabel(f.reporter) : '') + '</p>' +
      (f.preview ? '<p class="preview">“' + esc(String(f.preview).slice(0, 240)) + '”</p>' : '') +
      (f.adminNote ? '<p class="muted">Note: ' + esc(f.adminNote) + '</p>' : '') +
      '<div class="row">' +
      '<button type="button" class="small" data-flag-open="' + esc(f.id) + '">View conversation</button>';
    if (f.reportId) {
      if (f.status !== 'RESOLVED') html += '<button type="button" class="small ghost" data-flag-action="report-resolve" data-id="' + esc(f.id) + '">Resolve</button>';
      if (f.status !== 'DISMISSED') html += '<button type="button" class="small ghost" data-flag-action="report-dismiss" data-id="' + esc(f.id) + '">Dismiss</button>';
      if (f.status !== 'OPEN') html += '<button type="button" class="small ghost" data-flag-action="report-reopen" data-id="' + esc(f.id) + '">Reopen</button>';
      html += '<button type="button" class="small ghost" data-flag-action="report-note" data-id="' + esc(f.id) + '">Add note</button>';
    }
    if (f.type === 'post') {
      if (f.moderationStatus === 'VISIBLE') html += '<button type="button" class="small ghost" data-flag-action="post-hide" data-id="' + esc(f.id) + '">Hide post</button>';
      if (f.moderationStatus !== 'VISIBLE') html += '<button type="button" class="small ghost" data-flag-action="post-restore" data-id="' + esc(f.id) + '">Restore post</button>';
    }
    if (f.messageId) {
      html += '<button type="button" class="small ghost" data-flag-action="flag-clear" data-id="' + esc(f.id) + '">Clear flag</button>';
    }
    if (f.reported && f.reported.handle && f.reported.status !== 'BANNED') {
      html += '<button type="button" class="small danger" data-flag-action="ban-user" data-id="' + esc(f.id) + '">Ban @' + esc(f.reported.handle) + '</button>';
    }
    if (f.reported && f.reported.kind === 'guest' && f.reported.anonId) {
      html += '<button type="button" class="small danger" data-flag-action="ban-guest" data-id="' + esc(f.id) + '">Ban guest</button>';
    }
    return html + '</div></div>';
  }

  function findFlag(id) {
    return data.flagged.filter(function (f) { return f.id === id; })[0];
  }

  function flagAction(btn) {
    var f = findFlag(btn.getAttribute('data-id'));
    var action = btn.getAttribute('data-flag-action');
    if (!f) return;
    var body = { action: action };
    if (action.indexOf('report-') === 0) { body.kind = f.reportKind; body.id = f.reportId; }
    else if (action.indexOf('post-') === 0) { body.id = f.postId; }
    else if (action === 'flag-clear') {
      body.kind = f.type === 'dm' ? 'dm' : 'random'; body.id = f.messageId;
    } else if (action === 'ban-user') {
      if (!confirm('Ban @' + f.reported.handle + '? They will be signed out immediately.')) return;
      body = { action: 'user-ban', handle: f.reported.handle };
    } else if (action === 'ban-guest') {
      if (!confirm('Ban this guest session?')) return;
      body = { action: 'guest-ban', anonId: f.reported.anonId };
    }
    if (action === 'report-note' || action === 'report-resolve' || action === 'report-dismiss') {
      var note = prompt('Admin note (optional):', f.adminNote || '');
      if (note === null && action === 'report-note') return;
      if (note) body.note = note;
    }
    btn.disabled = true;
    post('/api/addy/action', body).then(loadDashboard)
      .catch(function (e) { alert(e.message); btn.disabled = false; });
  }

  function openConversation(id) {
    var f = findFlag(id);
    if (!f) return;
    var box = document.getElementById('conversation-box');
    box.innerHTML = '<div class="card"><p>Loading conversation…</p></div>';
    box.scrollIntoView({ behavior: 'smooth' });
    var path;
    if (f.type === 'random') path = '/api/addy/conversation?type=random&chatId=' + encodeURIComponent(f.chatId);
    else if (f.type === 'dm') path = '/api/addy/conversation?type=dm&a=' + encodeURIComponent(f.dmPair[0]) + '&b=' + encodeURIComponent(f.dmPair[1]);
    else path = '/api/addy/conversation?type=post&id=' + encodeURIComponent(f.postId);
    api(path).then(function (c) {
      box.innerHTML = '<div class="card"><h3>Conversation</h3>' +
        '<p class="muted">Participants: ' + c.participants.map(function (p) {
          return esc(p.label) + (p.role === 'CAF' ? ' ♥ CAF' : p.kind === 'guest' ? ' (Guest)' : ' (Friend)');
        }).join(' · ') + (c.status ? ' · Chat ' + esc(c.status.toLowerCase()) : '') + '</p>' +
        '<div class="messages">' + (c.messages.length ? c.messages.map(function (m) {
          return '<div class="msg' + (m.flagged ? ' flagged' : '') + '">' +
            '<div class="who">' + esc(m.from) + ' <span class="when">' + esc(fmt(m.createdAt)) + '</span>' +
            (m.flagged ? ' <span class="badge open">flagged: ' + esc(m.flagReason || '') + '</span>' : '') + '</div>' +
            '<div>' + esc(m.body) + '</div></div>';
        }).join('') : '<p class="muted">No messages.</p>') + '</div>' +
        '<button type="button" class="ghost small" id="conv-close">Close</button></div>';
      document.getElementById('conv-close').addEventListener('click', function () { box.innerHTML = ''; });
    }).catch(function (e) {
      box.innerHTML = '<div class="card"><p class="error">' + esc(e.message) + '</p></div>';
    });
  }

  /* ---- activity log ---- */
  function renderActivity() {
    var body = document.getElementById('tab-body');
    var a = data.activity || { people: [], events: [] };
    var stateLabel = { browsing: 'Browsing', waiting: 'Waiting to chat', 'in-chat': 'In chat', left: 'Left' };
    body.innerHTML = '<div class="card"><h3>Who was online</h3>' +
      '<p class="muted">Presence only — no message content. First/last seen are within the selected window.</p>' +
      '<div class="searchbar"><select id="activity-window">' +
      [[20,'Last 20 minutes'],[60,'Last hour'],[1440,'Last 24 hours'],[10080,'Last 7 days']].map(function (o) {
        return '<option value="' + o[0] + '"' + (activityMinutes === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></div>' +
      (a.people.length ? '<table><tr><th>Who</th><th>Role</th><th>State</th><th>First seen</th><th>Last seen</th></tr>' +
        a.people.map(function (p) {
          return '<tr><td>' + esc(p.handle ? '@' + p.handle : p.label) + '</td><td>' + esc(p.roleLabel) +
            '</td><td>' + esc(stateLabel[p.state] || p.state) + '</td><td>' + esc(fmt(p.firstSeenAt)) +
            '</td><td>' + esc(fmt(p.lastSeenAt)) + '</td></tr>';
        }).join('') + '</table>'
        : '<p class="muted">No activity recorded in this window yet.</p>') +
      (a.events.length ? '<h3>Events</h3><table><tr><th>When</th><th>Who</th><th>Role</th><th>Event</th></tr>' +
        a.events.map(function (e) {
          return '<tr><td>' + esc(fmt(e.createdAt)) + '</td><td>' + esc(e.handle ? '@' + e.handle : e.label) +
            '</td><td>' + esc(e.roleLabel) + '</td><td>' + esc(e.event) + '</td></tr>';
        }).join('') + '</table>' : '') + '</div>';
    document.getElementById('activity-window').addEventListener('change', function (e) {
      activityMinutes = Number(e.target.value) || 20; loadDashboard();
    });
  }

  /* ---- users ---- */
  function renderUsers() {
    var body = document.getElementById('tab-body');
    var items = data.users.filter(function (u) {
      if (userFilter.kind !== 'all' && u.kind !== userFilter.kind) return false;
      if (userFilter.role !== 'all' && u.role !== userFilter.role) return false;
      if (userFilter.q) {
        var hay = (u.handle + ' ' + u.displayName + ' ' + u.email).toLowerCase();
        if (hay.indexOf(userFilter.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    body.innerHTML = '<div class="card"><div class="searchbar">' +
      '<input id="user-q" type="search" placeholder="Search handle, name or email…" value="' + esc(userFilter.q) + '">' +
      '<select id="user-kind">' +
      [['all', 'All accounts'], ['human', 'Human'], ['demo', 'Demo'], ['qa', 'QA'], ['host', 'Host'], ['admin', 'Admin']].map(function (o) {
        return '<option value="' + o[0] + '"' + (userFilter.kind === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>' +
      '<select id="user-role">' +
      [['all', 'All roles'], ['CAF', 'CAF'], ['CLIENT', 'Friend'], ['ADMIN', 'Admin']].map(function (o) {
        return '<option value="' + o[0] + '"' + (userFilter.role === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></div>' +
      '<p class="muted">' + items.length + ' user(s)</p>' +
      (items.length ? items.map(userItemHtml).join('') : '<p class="muted">No users match.</p>') +
      '</div>';
    document.getElementById('user-q').addEventListener('input', function (e) {
      userFilter.q = e.target.value; renderUsers();
      var q = document.getElementById('user-q');
      q.focus(); q.setSelectionRange(q.value.length, q.value.length);
    });
    document.getElementById('user-kind').addEventListener('change', function (e) {
      userFilter.kind = e.target.value; renderUsers();
    });
    document.getElementById('user-role').addEventListener('change', function (e) {
      userFilter.role = e.target.value; renderUsers();
    });
    body.querySelectorAll('[data-user-action]').forEach(function (b) {
      b.addEventListener('click', function () { userAction(b); });
    });
    body.querySelectorAll('[data-message-user]').forEach(function (b) {
      b.addEventListener('click', function () {
        cafChat.selected = b.getAttribute('data-message-user');
        cafChat.thread = null; cafChat.draft = '';
        tab = 'cafchat'; renderDashboard();
      });
    });
  }

  function userItemHtml(u) {
    var L = u.ledger;
    var html = '<div class="user-item">' +
      '<div class="row"><b>' + esc(u.displayName) + '</b> <span>@' + esc(u.handle) + '</span>' +
      (u.role === 'CAF' ? '<span class="badge caf">♥ CAF</span>'
        : u.role === 'ADMIN' ? '<span class="badge">ADMIN</span>' : '<span class="badge">Friend</span>') +
      '<span class="badge">' + esc(u.kind) + '</span>' +
      (u.status !== 'ACTIVE' ? '<span class="badge banned">' + esc(u.status) + '</span>' : '') +
      '</div>' +
      '<p class="muted" style="margin:4px 0">' + esc(u.email) + ' · joined ' + esc(fmt(u.createdAt)) +
      ' · email ' + (u.emailVerified ? 'verified' : 'not verified') +
      ' · availability ' + esc(u.availability) + (u.availableForRandom ? ' (in chat pool)' : '') +
      (u.priceCents ? ' · suggests ' + money(u.priceCents) : '') + '</p>' +
      '<p class="muted" style="margin:4px 0">Subs: ' + u.activeSubsAsClient + ' paying · ' +
      u.activeSubsAsCaf + ' subscribers · Tips received ' + money(L.tipsReceivedCents) +
      ' · Sub income ' + money(L.subsReceivedCents) + ' · Paid out ' +
      money(L.tipsSentCents + L.subsPaidCents) + ' (mock ledger)</p>' +
      '<div class="row">';
    if (u.status !== 'DELETED' && u.role !== 'ADMIN') {
      if (u.status !== 'BANNED') html += '<button type="button" class="small danger" data-user-action="user-ban" data-handle="' + esc(u.handle) + '">Ban</button>';
      else html += '<button type="button" class="small ghost" data-user-action="user-unban" data-handle="' + esc(u.handle) + '">Unban</button>';
      if (u.status === 'ACTIVE') html += '<button type="button" class="small ghost" data-user-action="user-suspend" data-handle="' + esc(u.handle) + '">Suspend</button>';
      if (u.status === 'SUSPENDED') html += '<button type="button" class="small ghost" data-user-action="user-unban" data-handle="' + esc(u.handle) + '">Reinstate</button>';
      html += u.role === 'CAF'
        ? '<button type="button" class="small ghost" data-user-action="user-role-client" data-handle="' + esc(u.handle) + '">Make Friend</button>'
        : '<button type="button" class="small ghost" data-user-action="user-role-caf" data-handle="' + esc(u.handle) + '">Make CAF</button>';
      if (u.role === 'CAF' && !u.placeholder) html += '<button type="button" class="small" data-message-user="' + esc(u.handle) + '">Message CAF</button>';
      html += '<button type="button" class="small ghost" data-user-action="user-availability-off" data-handle="' + esc(u.handle) + '">Availability off</button>';
      if (u.emailVerified) html += '<button type="button" class="small ghost" data-user-action="user-verify-reset" data-handle="' + esc(u.handle) + '">Reset verification</button>';
      html += '<button type="button" class="small danger" data-user-action="user-delete" data-handle="' + esc(u.handle) + '">Delete account</button>';
    }
    return html + '</div></div>';
  }

  function userAction(btn) {
    var handle = btn.getAttribute('data-handle');
    var action = btn.getAttribute('data-user-action');
    var body = { action: action, handle: handle };
    if (action === 'user-role-caf') body = { action: 'user-role', handle: handle, role: 'CAF' };
    if (action === 'user-role-client') body = { action: 'user-role', handle: handle, role: 'CLIENT' };
    if (action === 'user-ban' && !confirm('Ban @' + handle + '? They will be signed out immediately.')) return;
    if (action === 'user-delete') {
      var typed = prompt('Delete @' + handle + ' permanently? Type the handle to confirm:');
      if (typed === null) return;
      body.confirm = typed;
    }
    btn.disabled = true;
    post('/api/addy/action', body).then(loadDashboard)
      .catch(function (e) { alert(e.message); btn.disabled = false; });
  }

  /* ---- guests ---- */
  function renderGuests() {
    var body = document.getElementById('tab-body');
    body.innerHTML = '<div class="card"><h3>Guest sessions</h3>' +
      (data.guests.length ? '<table><tr><th>Guest</th><th>Status</th><th>Last seen</th><th></th></tr>' +
        data.guests.map(function (g) {
          return '<tr><td>' + esc(g.label) + '</td><td>' + esc(g.status) + '</td><td>' +
            esc(fmt(g.lastSeenAt)) + '</td><td>' +
            (g.status === 'BANNED'
              ? '<button type="button" class="small ghost" data-guest-action="guest-unban" data-id="' + esc(g.id) + '">Unban</button>'
              : '<button type="button" class="small danger" data-guest-action="guest-ban" data-id="' + esc(g.id) + '">Ban</button>') +
            '</td></tr>';
        }).join('') + '</table>'
        : '<p class="muted">No guest sessions yet.</p>') + '</div>';
    body.querySelectorAll('[data-guest-action]').forEach(function (b) {
      b.addEventListener('click', function () {
        post('/api/addy/action', { action: b.getAttribute('data-guest-action'), anonId: b.getAttribute('data-id') })
          .then(loadDashboard).catch(function (e) { alert(e.message); });
      });
    });
  }

  /* ---- settings ---- */
  function renderSettings() {
    var body = document.getElementById('tab-body');
    body.innerHTML = '<div class="card"><h3>Change admin password</h3>' +
      '<form id="pw-form"><label for="pw-current">Current password</label>' +
      '<input id="pw-current" type="password" autocomplete="current-password" required>' +
      '<label for="pw-new">New password</label>' +
      '<input id="pw-new" type="password" autocomplete="new-password" required placeholder="At least 10 characters, letters + numbers">' +
      '<label for="pw-new2">Confirm new password</label>' +
      '<input id="pw-new2" type="password" autocomplete="new-password" required>' +
      '<p class="error" id="pw-error" role="alert"></p>' +
      '<button type="submit">Change password</button></form>' +
      '<p class="muted">Changing the password signs out every other admin session.</p></div>' +
      '<div class="card"><h3>Recent admin actions</h3>' +
      (data.auditLog.length ? '<table><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Detail</th></tr>' +
        data.auditLog.map(function (a) {
          return '<tr><td>' + esc(fmt(a.createdAt)) + '</td><td>' + esc(a.adminHandle) + '</td><td>' +
            esc(a.action) + '</td><td>' + esc(a.targetHandle || '') + '</td><td>' +
            esc(a.detail || '') + (a.note ? ' — ' + esc(a.note) : '') + '</td></tr>';
        }).join('') + '</table>'
        : '<p class="muted">No admin actions yet.</p>') + '</div>';
    document.getElementById('pw-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = document.getElementById('pw-error');
      var pw = document.getElementById('pw-new').value;
      if (pw !== document.getElementById('pw-new2').value) {
        err.textContent = 'New passwords do not match.'; return;
      }
      post('/api/addy/auth', {
        action: 'change-password',
        password: document.getElementById('pw-current').value, newPassword: pw
      }).then(function (d) {
        setToken(d.token);
        err.style.color = 'green'; err.textContent = 'Password changed.';
      }).catch(function (e2) { err.textContent = e2.message; });
    });
  }

  /* ---------------- boot ---------------- */
  function boot() {
    renderTop();
    app.innerHTML = '<div class="card"><p>Loading admin…</p></div>';
    api('/api/addy/auth').then(function (s) {
      if (!s.passwordSet) viewSetup();
      else if (s.authenticated) loadDashboard();
      else { setToken(null); viewLogin(); }
    }).catch(function (e) {
      app.innerHTML = '<div class="card"><h1>Connection problem</h1>' +
        '<p class="error">' + esc(e.message) + '</p>' +
        '<button type="button" id="retry-btn">Retry</button></div>';
      document.getElementById('retry-btn').addEventListener('click', boot);
    });
  }
  boot();
})();

/* cuteyea /host — private unlinked reports mirror (owner Dec 22 2026).
   No login by owner order; API redacts sender name/email and scrubs
   contact details from text. Nothing on the site links here. */
(function () {
  var app = document.getElementById('app');
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString();
  }
  function who(p) {
    if (!p) return '—';
    var label = p.displayName || p.handle || 'Guest';
    var bits = [label];
    if (p.handle && p.handle !== label) bits.push('@' + p.handle);
    if (p.role) bits.push(p.role === 'CLIENT' ? 'Friend/Guest' : p.role);
    if (p.kind) bits.push(p.kind);
    return bits.join(' · ');
  }
  function render(data) {
    var g = data.gate || {};
    var c = data.counts || {};
    var html = '';
    html += '<section class="card"><h2>Reports</h2>'
      + '<p class="note">' + esc(data.privacy || '') + '</p>'
      + '<div class="counts">'
      + '<span class="pill">' + (c.newIssues || 0) + ' new issues</span>'
      + '<span class="pill">' + (c.openFlaggedUsers || 0) + ' open flagged users</span>'
      + (g.totalAccounts != null
        ? '<span class="pill">' + g.totalAccounts + ' total accounts</span>'
          + '<span class="pill">Host chat ' + (g.hostChatAllowed ? 'allowed' : 'stopped')
          + ' (limit ' + g.hostChatLimit + ')</span>'
        : '')
      + '</div>'
      + '<p class="note">Updated ' + esc(when(data.generatedAt)) + '</p></section>';

    var eu = data.emailUsage;
    if (eu && eu.today) {
      html += '<section class="card"><h2>Email (Resend)' + (eu.alert ? ' — ALERT' : '') + '</h2>'
        + '<div class="counts">'
        + '<span class="pill' + (eu.alert ? ' pill-alert' : '') + '">' + eu.today.total + ' / ' + eu.dailyLimit + ' emails today</span>'
        + '<span class="pill">' + eu.today.verification + ' verification today</span>'
        + '<span class="pill">' + eu.today.passwordReset + ' password-reset</span>'
        + '<span class="pill">' + eu.today.contact + ' contact</span>'
        + '<span class="pill">' + (eu.month ? eu.month.total : 0) + ' / ' + eu.monthlyLimit + ' this month</span>'
        + '</div>'
        + '<p class="note' + (eu.alert ? ' error' : '') + '">' + esc(eu.message || '') + '</p>'
        + '<p class="note">Alert at ' + eu.alertAt + '/day. Counted from app send attempts (' + esc(eu.window || 'UTC') + '); no addresses shown.</p></section>';
    }

    html += '<section class="card"><h2>Reported issues</h2>'
      + '<p class="note">Platform issues from Report an issue. Sender hidden here.</p>';
    if (!data.issues || !data.issues.length) {
      html += '<p class="empty">No reported issues.</p>';
    } else {
      data.issues.forEach(function (i) {
        html += '<article class="report"><div class="meta"><span class="status">'
          + esc(i.status) + '</span> · ' + esc(when(i.createdAt)) + ' · ' + esc(i.id) + '</div>'
          + '<p class="msg">' + esc(i.message) + '</p></article>';
      });
    }
    html += '</section>';

    html += '<section class="card"><h2>Flagged / reported users</h2>'
      + '<p class="note">User-profile and conversation reports, separate from platform issues.</p>';
    if (!data.flaggedUsers || !data.flaggedUsers.length) {
      html += '<p class="empty">No flagged or reported users.</p>';
    } else {
      data.flaggedUsers.forEach(function (f) {
        html += '<article class="report"><div class="meta"><span class="status">'
          + esc(f.status) + '</span> · ' + esc(f.type) + ' · ' + esc(f.source)
          + ' · ' + esc(when(f.createdAt)) + ' · ' + esc(f.id) + '</div>'
          + '<div class="who">Reported: ' + esc(who(f.reported)) + '</div>'
          + '<div class="who">Reporter: ' + esc(who(f.reporter)) + '</div>'
          + '<p class="msg">' + esc(f.reason) + '</p>'
          + (f.preview ? '<p class="msg">“' + esc(f.preview) + '”</p>' : '')
          + '</article>';
      });
    }
    html += '</section>';
    app.innerHTML = html;
  }
  function load() {
    var base = window.CA_API_BASE || 'https://cute-affections-api.onrender.com';
    fetch(base + '/api/host/reports', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(render)
      .catch(function (e) {
        app.innerHTML = '<div class="card"><p class="error">Could not load reports ('
          + esc(e.message) + '). Tap Refresh to try again.</p></div>';
      });
  }
  document.getElementById('refresh').addEventListener('click', load);
  load();
})();

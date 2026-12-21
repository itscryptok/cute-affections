'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

function chatClientId() {
  try {
    let v = sessionStorage.getItem('ca_chat_client');
    if (!v) { v = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 14); sessionStorage.setItem('ca_chat_client', v); }
    return v;
  } catch { return 'c' + Math.random().toString(36).slice(2, 14); }
}
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-chat-client': chatClientId() }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong');
  return d;
}
const money = (c) => `$${(c / 100).toFixed(2)}`;

export function StartChat() {
  const router = useRouter();
  const [adult, setAdult] = useState(false);
  const [err, setErr] = useState('');
  async function start() {
    if (!adult) { setErr('Please attest you are 18 or older first.'); return; }
    try { await post('/api/random', { action: 'start' }); router.push('/chat'); }
    catch (e) { setErr(e.message); }
  }
  return <div className="card form" style={{ maxWidth: 520 }}>
    <label className="radio"><input type="checkbox" checked={adult} onChange={e => setAdult(e.target.checked)} />
      <span>I am 18 or older. I understand this is platonic friendship only — no romance, dating or therapy — and admins can read messages for safety.</span></label>
    {err && <p className="error">{err}</p>}
    <button onClick={start} style={{ fontSize: 19, padding: '14px 22px' }}>Start chatting — no signup needed</button>
    <p className="muted">You will be paired with a random person. Enter as a Guest. Subscription and tip priority come first, then an available CAF, then a logged-in Friend.</p>
  </div>;
}

export function AvailabilityToggle() {
  const [state, setState] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/presence').then(r => r.json()).then(d => { if (alive && d.loggedIn) setState(d); }).catch(() => {});
    const t = setInterval(() => {
      post('/api/presence', { heartbeat: true }).then(d => { if (alive) setState(s => s ? { ...s, ...d } : s); }).catch(() => {});
    }, 8000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  if (!state) return null;
  async function toggle() {
    const d = await post('/api/presence', { available: !state.available }).catch(() => null);
    if (d) setState(s => ({ ...s, ...d }));
  }
  return <span className="row" style={{ gap: 6 }}>
    <button className="ghost" onClick={toggle} title="Be paired with Guests in spontaneous chats">
      {state.available ? '● Available for random chats' : '○ Available for random chats'}
    </button>
    {state.currentChatId && <a className="button" href="/chat">Open chat</a>}
  </span>;
}

function TipModal({ partner, onClose }) {
  const [amount, setAmount] = useState(500);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  async function submit(e) {
    e.preventDefault(); setErr('');
    const f = new FormData(e.target);
    try {
      const d = await post('/api/tip', { handle: partner.handle, amountCents: amount, payerName: f.get('payerName'), cardLast4: f.get('cardLast4') });
      setDone(d);
    } catch (x) { setErr(x.message); }
  }
  return <div className="modal-backdrop" onClick={onClose}><div className="modal card" onClick={e => e.stopPropagation()}>
    <h3 style={{ marginTop: 0 }}>Tip my time — @{partner.handle}</h3>
    {done ? <><p className="ok">Tip sent (mock checkout). {money(done.amountCents)} to @{done.recipientHandle} via their Whop subaccount; platform cut {money(done.platformCutCents)}, they receive {money(done.netCents)}.</p>
      <button onClick={onClose}>Done</button></>
    : <form onSubmit={submit} className="form">
      <div className="row">{[300, 500, 1000, 2000].map(a =>
        <button type="button" key={a} className={amount === a ? '' : 'ghost'} onClick={() => setAmount(a)}>{money(a)}</button>)}</div>
      <label>Custom amount (USD)<input type="number" min="1" max="500" step="1" value={amount / 100}
        onChange={e => setAmount(Math.round(Number(e.target.value) * 100))} /></label>
      <label>Name on payment method<input name="payerName" required /></label>
      <label>Card last 4 digits (mock checkout — no real card is charged or stored)<input name="cardLast4" required pattern="\d{4}" maxLength={4} inputMode="numeric" /></label>
      {err && <p className="error">{err}</p>}
      <div className="row"><button>Pay tip {money(amount)}</button>
      <button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
      <p className="muted">Paid to @{partner.handle}&rsquo;s Whop subaccount, minus the platform cut.</p>
    </form>}
  </div></div>;
}

export function RandomChat() {
  const [st, setSt] = useState(null);
  const [err, setErr] = useState('');
  const [body, setBody] = useState('');
  const [tipOpen, setTipOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const bottomRef = useRef(null);

  async function refresh() {
    try { const r = await fetch('/api/random', { headers: { 'x-chat-client': chatClientId() } }); const d = await r.json(); if (r.ok) { setSt(d); if (d.partnerLeft) setNotice('Your partner left. Finding someone new…'); } else setErr(d.status === 'replaced' ? 'A new chat was started in another session, so this one ended.' : (d.error || '')); }
    catch {}
  }
  useEffect(() => {
    post('/api/random', { action: 'start' }).then(setSt).catch(e => setErr(e.message));
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { const el = bottomRef.current; if (el) el.scrollTop = el.scrollHeight; }, [st?.messages?.length]);

  async function act(action, extra = {}) {
    setErr('');
    try { const d = await post('/api/random', { action, ...extra }); if (d.status) setSt(d); }
    catch (e) { setErr(e.message); }
  }
  async function send(e) {
    e.preventDefault(); if (!body.trim()) return;
    const text = body; setBody('');
    try { setSt(await post('/api/random', { action: 'message', body: text })); }
    catch (e2) { setErr(e2.message); setBody(text); }
  }
  async function subscribe() {
    if (!st.loggedIn) { location.href = '/signup'; return; }
    try {
      await post('/api/subscribe', { handle: st.partner.handle, action: 'subscribe' });
      setNotice(`Subscribed to @${st.partner.handle}. When you come online, you will be paired with them first. Manage or cancel anytime in Subscriptions — cancelling keeps access until the end of the paid period.`);
      refresh();
    } catch (e) { setErr(e.message); }
  }

  if (!st) return <div className="card"><p>Connecting…</p>{err && <p className="error">{err}</p>}</div>;

  if (st.status === 'idle') {
    return <div className="card" style={{ textAlign: 'center', padding: 36 }}>
      <h2>Chat ended</h2>
      <p className="muted">{st.endReason === 'idle-timeout' ? 'This chat ended after 2 minutes with no messages from either side.' : 'Your partner left.'}</p>
      {err && <p className="error">{err}</p>}
      <button onClick={() => act('start')}>Find someone new</button>{' '}
      <button className="ghost" onClick={() => act('leave').then(() => location.href = '/')}>Leave</button>
    </div>;
  }
  if (st.status === 'waiting') {
    return <div className="card" style={{ textAlign: 'center', padding: 36 }}>
      <h2>Connecting...</h2>
      <p className="muted">Finding someone to connect you to</p>
      <div className="waiting-heart" aria-hidden="true">💜</div>
      <p className="muted">Platonic friendship only. Admins can read messages for safety. Contact details are blocked.</p>
      {err && <p className="error">{err}</p>}
      <button className="ghost" onClick={() => act('leave').then(() => location.href = '/')}>Stop waiting</button>
    </div>;
  }

  const p = st.partner;
  return <div>
    <div className="card chat-head">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <b style={{ fontSize: 20 }}>{p.displayName}</b>{' '}
          {p.role === 'CAF' && <span className="badge">♥ CAF</span>}
          {p.handle && <span className="muted"> @{p.handle}</span>}
          {!p.handle && <span className="muted"> (Guest)</span>}
        </div>
        {p.handle && <div className="row">
          <button onClick={() => setTipOpen(true)}>Tip my time</button>
          {p.subscribed
            ? <a className="button ghost-link" href="/subscriptions">Subscribed ✓ Manage</a>
            : <button className="ghost" onClick={subscribe}>Subscribe</button>}
        </div>}
      </div>
      <p className="muted" style={{ margin: '6px 0 0' }}>You are {st.me.displayName}{st.me.handle ? ` (@${st.me.handle})` : ''}. Platonic friendship only — no romance, dating or therapy. Admins can read this chat for safety; contact details are blocked. In crisis call/text 988 (US).</p>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="ghost" onClick={() => act('report').then(() => setNotice('Reported. Admins will review this chat.'))}>Report</button>
        <button className="ghost" onClick={() => act('block')}>Block &amp; next</button>
        {p.handle && <a href={`/u/${p.handle}`}>View profile</a>}
      </div>
      {notice && <p className="ok">{notice}</p>}
    </div>

    <div className="card chat-box" ref={bottomRef}>
      {st.messages.length === 0 && <p className="muted">Say hello — ask how they are, really. Kind words soothe and comfort.</p>}
      {st.messages.map(m => <div key={m.id} className={`msg ${m.mine ? 'mine' : ''}`}>
        {m.body}<div className="muted" style={{ fontSize: 12 }}>{new Date(m.at).toLocaleTimeString()}</div></div>)}
    </div>

    <form onSubmit={send} className="card form">
      <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={2000}
        placeholder="Write a kind message… contact details are blocked." rows={3} />
      {err && <p className="error">{err}</p>}
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button type="submit" style={{ flex: 1 }}>Send</button>
        <button type="button" className="next-btn" onClick={() => act('next')}>New chat</button>
      </div>
      <button type="button" className="ghost" onClick={() => act('leave').then(() => location.href = '/')}>Leave chat</button>
    </form>
    {tipOpen && p.handle && <TipModal partner={p} onClose={() => setTipOpen(false)} />}
  </div>;
}

export function SubscriptionActions({ handle, cancelAtPeriodEnd }) {
  const router = useRouter();
  const [err, setErr] = useState('');
  async function act(action) {
    try { await post('/api/subscribe', { handle, action }); router.refresh(); }
    catch (e) { setErr(e.message); }
  }
  return <span className="row">
    {cancelAtPeriodEnd
      ? <button onClick={() => act('undo-cancel')}>Keep subscription (undo cancel)</button>
      : <button className="ghost danger" onClick={() => act('cancel')}>Cancel subscription</button>}
    {err && <span className="error">{err}</span>}
  </span>;
}

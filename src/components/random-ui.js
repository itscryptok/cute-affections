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
  const [err, setErr] = useState('');
  const [x, setX] = useState(0);
  const [done, setDone] = useState(false);
  const trackRef = useRef(null);
  const drag = useRef(null);
  const maxX = () => Math.max(0, (trackRef.current?.clientWidth || 0) - 60);
  async function start() {
    if (done) return; setDone(true); setX(maxX());
    try { await post('/api/random', { action: 'start' }); router.push('/chat'); }
    catch (e) { setErr(e.message); setDone(false); setX(0); }
  }
  return <div className="card form" style={{ maxWidth: 520 }}>
    <p><span>I am 18 or older. I understand this is platonic friendship only — no romance, dating or therapy — and admins can read messages for safety.</span></p>
    {err && <p className="error">{err}</p>}
    <div ref={trackRef} style={{ position: 'relative', height: 60, borderRadius: 18, background: '#e9e2fb', overflow: 'hidden', touchAction: 'none', userSelect: 'none' }}>
      <span aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: x + 60, background: 'linear-gradient(135deg,#7c5cd6,#5b3bb8)', borderRadius: 18 }} />
      <span aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', paddingLeft: done ? 0 : 44, fontSize: 18, fontWeight: 800, color: done ? '#fff' : '#452a96', pointerEvents: 'none' }}>{done ? 'Connecting…' : 'Slide to start chatting'}</span>
      <button type="button" disabled={done} aria-label="Slide to start chatting. By sliding to the end you confirm the statement above."
        style={{ position: 'absolute', left: 4, top: 4, width: 52, height: 52, border: 0, borderRadius: 14, background: 'linear-gradient(135deg,#7c5cd6,#5b3bb8)', color: '#fff', fontSize: 26, cursor: 'grab', touchAction: 'none', transform: `translateX(${x}px)`, zIndex: 2 }}
        onPointerDown={e => { drag.current = { startX: e.clientX, startPos: x }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => { if (!drag.current || done) return; const nx = Math.min(maxX(), Math.max(0, drag.current.startPos + e.clientX - drag.current.startX)); setX(nx); if (nx >= maxX() - 2) { drag.current = null; start(); } }}
        onPointerUp={() => { if (!drag.current) return; drag.current = null; if (x >= maxX() * 0.92) start(); else setX(0); }}
        onPointerCancel={() => { drag.current = null; setX(0); }}
        onKeyDown={e => { if (e.key === 'End' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(); } else if (e.key === 'ArrowRight') { const nx = Math.min(maxX(), x + Math.max(24, maxX() / 5)); setX(nx); if (nx >= maxX() - 2) start(); } else if (e.key === 'ArrowLeft') setX(Math.max(0, x - Math.max(24, maxX() / 5))); }}>→</button>
    </div>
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
    try {
      const d = await post('/api/tip', { handle: partner.handle, amountCents: amount });
      if (d.checkoutUrl) { window.location.href = d.checkoutUrl; return; }
      setDone(d);
    } catch (x) { setErr(x.message); }
  }
  return <div className="modal-backdrop" onClick={onClose}><div className="modal card" onClick={e => e.stopPropagation()}>
    <h3 style={{ marginTop: 0 }}>Tip my time — @{partner.handle}</h3>
    {done ? <><p className="ok">{done.message || 'Tip recorded.'} {money(done.amountCents)} to @{done.recipientHandle} via their Whop subaccount; platform cut {money(done.platformCutCents)}, their 80% is {money(done.netCents)} before WHOP merchant fees.</p>
      <button onClick={onClose}>Done</button></>
    : <form onSubmit={submit} className="form">
      <div className="row">{[300, 500, 1000, 2000].map(a =>
        <button type="button" key={a} className={amount === a ? '' : 'ghost'} onClick={() => setAmount(a)}>{money(a)}</button>)}</div>
      <label>Custom amount (USD, minimum $3)<input type="number" min="3" max="500" step="1" value={amount / 100}
        onChange={e => setAmount(Math.round(Number(e.target.value) * 100))} /></label>
      {err && <p className="error">{err}</p>}
      <div className="row"><button>Pay tip {money(amount)}</button>
      <button type="button" className="ghost" onClick={onClose}>Cancel</button></div>
      <p className="muted">Continue to Whop checkout to pay @{partner.handle}&rsquo;s Whop subaccount, the platform keeps 20% and the CAF keeps 80% before WHOP merchant fees. Minimum tip $3. Card details are entered on Whop, never here; if Whop checkout is unavailable, no charge is made and the tip does not go through.</p>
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
    if (amount < 300 || amount > 50000) { setErr('Tip must be between $3 and $500.'); return; }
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

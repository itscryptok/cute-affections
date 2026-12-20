// "Online" for the CAF directory (owner Dec 20 2026): a CAF counts as
// online when their presence heartbeat / chat activity was seen recently.
// Logged-in clients heartbeat every 8s (static app), so 90s — the same
// freshness window matching uses (MATCH_FRESH_MS) — tolerates a brief
// app switch without listing people who have actually left.
export const ONLINE_FRESH_MS = 90 * 1000;
export function isOnlineNow(lastSeenValues, now = Date.now()) {
  return (lastSeenValues || []).some((v) => {
    if (!v) return false;
    const t = new Date(v).getTime();
    return Number.isFinite(t) && now - t < ONLINE_FRESH_MS && t - now < ONLINE_FRESH_MS;
  });
}

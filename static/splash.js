/* Splash controller (Dec 22 2026): external file, NOT inline — the live
   CSP is script-src 'self', which silently blocked the old inline
   script (splash repeated every reload, API wake never fired). Loaded
   parser-blocking right after #splash, same position as before. */
(function () {
  var splash = document.getElementById('splash');
  var route = location.hash.replace(/^#/, '');
  var seen = false;
  try { seen = sessionStorage.getItem('cuteyea-splash') === '1'; } catch (e) {}
  if (seen || (route && route !== '/')) { splash.remove(); return; }
  try { sessionStorage.setItem('cuteyea-splash', '1'); } catch (e) {}
  // Wake the API immediately, while the splash is showing.
  var api = 'https://cute-affections-api.onrender.com';
  try { var q = new URLSearchParams(location.search).get('api'); if (q) api = q; } catch (e) {}
  try { fetch(api + '/api/health', { method: 'GET' }).catch(function () {}); } catch (e) {}
  // Homepage is already rendered underneath. The CSS splash-hide
  // animation (same 3s timeline as the ink bar) makes it visible the
  // instant the bar completes; JS just removes the node on the bar's
  // own animationend, with a fallback timer in case the event is missed.
  var ink = splash.querySelector('.splash-ink');
  var done = false;
  function finish() { if (done) return; done = true; splash.remove(); }
  if (ink) ink.addEventListener('animationend', finish);
  setTimeout(finish, 3100);
})();

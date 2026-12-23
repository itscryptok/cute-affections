// Phone-path static/PWA guards (Dec 22 2026): splash 3s + external
// splash.js (live CSP script-src 'self' blocks inline scripts — the old
// inline splash script never ran, so the splash repeated every reload),
// manifest/icons, SW version/precache, viewport, canonical/OG, earn line,
// reviews carousel markup, active-chats line, redirect pages.
// Run: node --test tests/pwa-static.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import vm from 'node:vm';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const exists = (p) => existsSync(new URL(`../${p}`, import.meta.url));

test('no inline executable scripts anywhere in static pages (CSP script-src self)', () => {
  for (const f of ['static/index.html', 'static/contact/index.html',
    'static/about/index.html', 'static/how-it-works/index.html', 'static/addy/index.html']) {
    const html = read(f);
    for (const m of html.matchAll(/<script([^>]*)>/g)) {
      assert.ok(/src=/.test(m[1]) || /application\/ld\+json/.test(m[1]),
        `${f} has inline script: <script${m[1]}>`);
    }
  }
});

test('static scripts parse (a syntax error kills every button/link)', () => {
  for (const f of ['static/app.js', 'static/splash.js', 'static/config.js', 'static/sw.js']) {
    assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), f);
  }
});

test('splash: 3s CSS timeline, external splash.js wired + once-per-session', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('animation:splash-hide .01s linear 3s forwards'));
  assert.ok(html.includes('animation:splash-fill 3s linear forwards'));
  assert.ok(html.includes('<script src="splash.js"></script>'));
  const splash = read('static/splash.js');
  assert.ok(splash.includes("sessionStorage.getItem('cuteyea-splash')"));
  assert.ok(splash.includes("route !== '/'")); // deep links skip splash
  assert.ok(splash.includes('/api/health')); // API wakes behind splash
  assert.ok(splash.includes('setTimeout(finish, 3100)'));
});

test('mobile viewport + canonical/OG/Twitter on cuteyea.com', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'));
  assert.ok(html.includes('<link rel="canonical" href="https://cuteyea.com/">'));
  assert.ok(html.includes('<meta property="og:url" content="https://cuteyea.com/">'));
  assert.ok(html.includes('<meta property="og:image" content="https://cuteyea.com/logo-full.jpg">'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('rel="apple-touch-icon"'));
  assert.ok(html.includes('rel="manifest" href="manifest.webmanifest"'));
});

test('manifest: standalone, icons + screenshot files exist', () => {
  const m = JSON.parse(read('static/manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, './#/');
  assert.equal(m.scope, './');
  assert.ok(m.name && m.short_name && m.theme_color && m.background_color);
  const sizes = m.icons.map((i) => `${i.sizes}:${i.purpose}`);
  assert.ok(sizes.includes('192x192:any') && sizes.includes('512x512:any')
    && sizes.includes('512x512:maskable'), sizes.join(','));
  for (const icon of m.icons) assert.ok(exists(`static/${icon.src}`), icon.src);
  for (const shot of m.screenshots || []) assert.ok(exists(`static/${shot.src}`), shot.src);
  assert.ok(exists('static/apple-touch-icon.png'));
  assert.ok(exists('static/favicon.ico') && statSync(new URL('../static/favicon.ico', import.meta.url)).size > 0);
});

test('service worker: versioned, precaches shell incl. splash.js, API never cached', () => {
  const sw = read('static/sw.js');
  assert.match(sw, /var VERSION = 'cuteyea-shell-v\d+';/);
  for (const asset of ['index.html', 'style.css', 'app.js', 'splash.js', 'config.js',
    'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
    'apple-touch-icon.png']) {
    assert.ok(sw.includes(`'${asset}'`), `precache missing ${asset}`);
    assert.ok(exists(`static/${asset}`), `precached file missing ${asset}`);
  }
  assert.ok(sw.includes('skipWaiting') && sw.includes('clients.claim'));
  assert.ok(sw.includes('isApiRequest'));
  const app = read('static/app.js');
  assert.ok(app.includes("navigator.serviceWorker.register('sw.js'"));
});

test('homepage: earn line, reviews carousel, active-chats line', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('You can earn as a CAF.'));
  assert.ok(html.includes('href="#/how-it-works">See how it works</a>'));
  assert.ok(html.includes('<h2 class="reviews-title">Reviews</h2>'));
  assert.ok(html.includes('id="reviews-track"') && html.includes('id="reviews-dots"'));
  assert.equal((html.match(/<article class="review-card">/g) || []).length, 7);
  assert.ok(html.includes('id="online-count"'));
  const app = read('static/app.js');
  // Dec 22: nothing displays when nobody else is online; otherwise
  // exactly "xx online, xx in a chat" on home/gate only, never waiting/chat.
  assert.ok(app.includes("total + ' online, ' + inChat + ' in a chat</span>'"));
  assert.ok(app.includes('el.hidden = true'));
  assert.ok(!app.includes('No one online right now'));
  assert.ok(!app.includes('waiting to chat'));
  assert.ok(read('static/style.css').includes('.online-count[hidden]{display:none}'));
  // Dec 22: browsing heartbeat POST (Guest visible before Start),
  // 5s refresh, indicator also on waiting + chat screens.
  assert.ok(app.includes("post('/api/presence/online'"));
  assert.ok(app.includes('setInterval(tick, 5000)'));
  assert.ok(!app.includes('waiting-online-count'));
  assert.ok(!app.includes('chat-screen-online-count'));
});

test('homepage headline: one line fits phone width with margin', () => {
  const css = read('static/style.css');
  // Specificity must beat the older .home-screen h1 font-size rules,
  // which previously kept the headline at 28.67px and cut it off.
  assert.ok(css.includes('.home-screen h1.home-headline{'));
  assert.ok(css.includes('font-size:clamp(13px,4.55vw,28px)'));
  assert.ok(css.includes('max-width:calc(100vw - 32px)'));
  assert.ok(css.includes('flex-wrap:nowrap'));
});

test('homepage read more expand: chat-buddy text hidden on landing, fancy box on expand', () => {
  for (const raw of [read('static/index.html'), read('static/app.js')]) {
    const src = raw.replace(/\\'/g, "'"); // app.js escapes apostrophes in strings
    assert.ok(!src.includes('home-roles'));
    assert.ok(!src.includes('Guest, Friend or CAF?'));
    assert.ok(src.includes('home-desc-box'));
    assert.ok(src.includes('You can build the right chat-buddy companionship'));
    assert.ok(src.includes('through healthy, platonic conversations, without the expectation of a date or romantic involvement.'));
    assert.ok(src.includes('Some of the folks you\'ll meet on this app are gifted with special abilities to share genuinely kind words, uplift with exhilarating jokes, and see life clearly from a different perspective. You can build the right chat-buddy companionship and learn'));
  }
  assert.ok(read('static/index.html').includes('id="home-intro" hidden'));
  assert.ok(read('static/app.js').includes('id="chat-home-intro" hidden'));
  const app = read('static/app.js');
  assert.ok(app.includes('intro.hidden = !intro.hidden'));
  const css = read('static/style.css');
  assert.ok(css.includes('.home-desc-box{'));
  assert.ok(css.includes('.home-intro[hidden]{display:none}'));
  assert.ok(css.includes('font-size:15px'));
  assert.ok(css.includes('inset 0 0 0 4px'));
  assert.ok(read('static/index.html').includes('aria-controls="home-intro">read more</button>'));
  assert.ok(app.includes('aria-controls="chat-home-intro">read more</button>'));
  assert.ok(app.includes("collapsed ? 'read more' : 'read less'"));
  assert.ok(css.includes('.home-intro-wrap{max-width:364px;margin:2px auto 4px'));
  assert.ok(css.includes('font-size:14px;font-weight:400'));
  // Owner Dec 22: headline moved into box as regular-weight header;
  // former spot reads "Chat with someone. Chat with anyone.".
  for (const src of [read('static/index.html'), read('static/app.js')]) {
    assert.ok(src.includes('>Chat with someone.</span>'));
    assert.ok(src.includes('>Chat with anyone.</span>'));
    assert.ok(src.includes('home-desc-head'));
    assert.ok(src.indexOf('home-desc-head') > src.indexOf('home-desc-box'));
  }
  assert.ok(css.includes('.home-desc-head{display:block'));
  assert.ok(css.includes('.home-desc-head{display:block;margin:0 0 8px;font-size:clamp(13px,4.2vw,16.5px);line-height:1.3;font-weight:400;white-space:nowrap'));
  assert.ok(css.includes('.home-desc-head .headline-line--one{font-weight:400'));
  assert.ok(css.includes('.home-desc-head .headline-line--two{'));
  // Owner Dec 22: small free/registration note directly below headline,
  // with "read more" on the SAME line, homepage + chat gate (+ Next mirror).
  for (const [src, introId] of [[read('static/index.html'), 'home-intro'], [read('static/app.js'), 'chat-home-intro']]) {
    const note = '<p class="home-free-note">Free to use. Registration is optional. <button type="button" class="home-more-less" data-home-more aria-expanded="false" aria-controls="' + introId + '">read more</button></p>';
    assert.ok(src.includes(note), introId);
    assert.ok(src.indexOf(note) > src.indexOf('Chat with anyone.'));
    assert.ok(src.indexOf(note) < src.indexOf('home-intro-wrap'));
    // exactly one read-more button per surface
    assert.equal(src.split('data-home-more').length - 1, src === read('static/app.js') ? 2 : 1);
  }
  assert.ok(css.includes('.home-free-note .home-more-less{display:inline;min-height:0;padding:0 2px;margin:0;vertical-align:baseline;font-size:14px;line-height:1.3}'));
  assert.ok(read('src/app/page.js').includes('<p className="home-free-note">Free to use. Registration is optional.</p>'));
  assert.ok(css.includes('.home-free-note{margin:5px auto 6px;text-align:center;font-size:14px;font-weight:400'));
});

test('back arrow: subpages only, history back, fallback home', () => {
  const html = read('static/index.html');
  assert.ok(html.includes('id="back-btn"') && html.includes('aria-label="Go back"') && html.includes('hidden'));
  const app = read('static/app.js');
  assert.ok(app.includes("path === '/' || path === '/cafs' || path === '/feed' || path === '/subscriptions'"));
  assert.ok(app.includes('btn.hidden = isMainTab(path, seg)'));
  assert.ok(app.includes('if (navStack.length > 1) history.back()'));
  assert.ok(app.includes("else location.hash = '#/'"));
  assert.ok(read('static/style.css').includes('.back-btn[hidden]{display:none}'));
  assert.ok(read('static/addy/index.html').includes('id="back-btn"'));
});

test('redirect pages: meta refresh + canonical, no inline script', () => {
  for (const [f, route] of [['static/contact/index.html', '/#/contact'],
    ['static/about/index.html', '/#/about'],
    ['static/how-it-works/index.html', '/#/how-it-works']]) {
    const html = read(f);
    assert.ok(html.includes(`content="0; url=${route}"`), f);
    assert.ok(html.includes(`href="https://cuteyea.com/${route.slice(3)}"`), f);
  }
});

test('homepage: only space above Reviews tightened, then +2px', () => {
  const css = read('static/style.css');
  assert.ok(css.includes('body[data-route="/"] .reviews-section{margin-top:22px;padding-top:18px}'));
  // Broad compact-spacing overrides must not return (owner narrowed scope).
  assert.ok(!css.includes('Homepage compact spacing'));
});

test('header: topbar content down 1pt, safe-area preserved', () => {
  const css = read('static/style.css');
  assert.ok(css.includes('.topbar{padding-top:calc(10px + 1pt + env(safe-area-inset-top,0px))}'));
});

test('homepage: Reviews down in one light-purple box, dark contrast text', () => {
  const css = read('static/style.css');
  const html = read('static/index.html');
  assert.ok(css.includes('.reviews-section{background:linear-gradient(180deg,#efeaff,#e2d7ff)'));
  assert.ok(css.includes('.reviews-title{color:#0b1533}'));
  assert.ok(css.includes('.reviews-note{color:#3a3760}'));
  // text under Reviews header +1pt (owner Dec 22 2026)
  assert.ok(css.includes('.reviews-note{color:#c9b8ff;font-size:calc(13.5px + 1pt)'));
  assert.ok(css.includes('.reviews-write a{color:#452a96}'));
  assert.ok(css.includes('.reviews-section .home-links a{color:#452a96}'));
  // home links live inside the reviews box, not below it
  const section = html.slice(html.indexOf('class="reviews-section"'), html.indexOf('</section>', html.indexOf('class="reviews-section"')));
  assert.ok(section.includes('class="home-links"'));
});

test('homepage/chat gate: slide-to-start, no 18+ checkbox, certification text kept', () => {
  const html = read('static/index.html');
  const app = read('static/app.js');
  const css = read('static/style.css');
  for (const src of [html, app]) {
    assert.ok(src.includes('slide-start') && src.includes('slide-handle'));
    assert.ok(src.includes('Slide to start chatting'));
    assert.ok(src.includes('I am 18+. I am entering as a Guest. Platonic only'));
    assert.ok(!src.includes('start-adult') && !src.includes('chat-adult'));
  }
  assert.ok(app.includes('function wireSlideStart'));
  assert.ok(app.includes("store.set('ca_adult', '1')")); // sliding = attestation
  assert.ok(css.includes('.slide-handle{position:absolute;left:4px'));
  assert.ok(css.includes('touch-action:none'));
  // Firefox/older-phone hang (owner Dec 22): pointer + touch/mouse
  // fallback, bounded Connecting (no 90s wake hang), CORS allows the
  // x-chat-client header every API call sends.
  assert.ok(app.includes('window.PointerEvent'));
  assert.ok(app.includes("'touchstart'") && app.includes("'touchmove'") && app.includes("'mousedown'"));
  assert.ok(app.includes('lostpointercapture'));
  assert.ok(app.includes('function fetchWithTimeout'));
  assert.ok(app.includes('timeout: 12000, wakeMs: 20000'));
  assert.ok(app.includes('Still connecting'));
  const mw = read('src/middleware.js');
  assert.ok(mw.includes('x-anon-token,x-chat-client,x-request-id'));
  assert.ok(mw.includes('x-request-id,x-anon-token')); // exposed for client read
});

test('homepage: Share this app below Reviews box, native share + copy fallback', () => {
  const html = read('static/index.html');
  const app = read('static/app.js');
  const css = read('static/style.css');
  const boxEnd = html.indexOf('</section>', html.indexOf('class="reviews-section"'));
  const shareAt = html.indexOf('id="share-app"');
  assert.ok(shareAt > boxEnd, 'share button sits below the light-purple Reviews box');
  assert.ok(html.includes('<span>Share this app</span>'));
  assert.ok(app.includes('function wireShareApp'));
  assert.ok(app.includes('navigator.share(data)'));
  assert.ok(app.includes('navigator.clipboard.writeText(url)'));
  assert.ok(app.includes('Link copied'));
  assert.ok(css.includes('.share-app{display:inline-flex'));
});

test('About/How match latest functionality and intent (Dec 22 audit)', () => {
  const app = read('static/app.js');
  const about = app.slice(app.indexOf('about:'), app.indexOf("'how-it-works':"));
  const how = app.slice(app.indexOf("'how-it-works':"), app.indexOf('rules:'));
  for (const page of [about, how]) {
    assert.ok(page.includes('Chat with someone. Chat with anyone.'));
    assert.ok(page.includes('Free to use. Registration is optional.'));
    assert.ok(!page.includes('Tap <b>Start chatting</b>'));
    assert.ok(!page.includes('talk-buddy'));
  }
  assert.ok(about.includes('Slide to start chatting as a Guest'));
  assert.ok(about.includes('Guest tip does not'));
  assert.ok(about.includes('not a premium tier or a different class'));
  assert.ok(about.includes('not counted in the homepage online/in-chat numbers'));
  assert.ok(about.includes('separately from reporting a user'));
  assert.ok(how.includes('there is no 18+ checkbox'));
  assert.ok(how.includes('sliding to the end confirms that statement'));
  assert.ok(how.includes('cannot subscribe'));
  assert.ok(how.includes('same sign-up, chosen by intent'));
  assert.ok(how.includes('Host chats are exempt'));
  assert.ok(how.includes('xx online, xx in a chat'));
  assert.ok(how.includes('real CAFs are counted'));
  assert.ok(how.includes('Guest tip earns no priority, diary DM or subscription'));
  assert.ok(how.includes('CAF does not see who tipped them'));
  assert.ok(how.includes('pending money is not available to withdraw'));
  assert.ok(how.includes('sample-labelled until approved real reviews replace them'));
  assert.ok(read('static/how-it-works/index.html').includes('slide to start chatting as a Guest for free; registration is optional'));
  assert.ok(read('static/about/index.html').includes('Free to use. Registration is optional'));
  assert.ok(read('src/app/page.js').includes('registered user’s tip earns priority credit'));
});

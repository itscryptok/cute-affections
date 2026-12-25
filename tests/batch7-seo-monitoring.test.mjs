// Batch 7 unit tests (Dec 18 2026): SEO artifacts (static sitemap/robots/
// canonical/OG/Twitter/JSON-LD) + monitoring (structured log scrubbing,
// error ring, request ids). Plain Node, no server or DB needed:
//   node tests/batch7-seo-monitoring.test.mjs
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import {
  logError, recentErrors, errorRingSize, scrubText, scrubPath,
  validRequestId, requestIdFrom, ERROR_RING_CAPACITY, _clearErrorRingForTests,
} from '../src/lib/monitoring.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures += 1;
}

const SITE = 'https://cuteyea.com';
const DESCRIPTION = 'Chat with one. Chat with all. Cuteyea connects you with people elsewhere around the world for spontaneous chats intended for platonic companionship — sharing humor, laughs, thoughtful life events and everyday experiences, without the expectation of a date or romantic involvement. It is not dating, therapy, or counselling.';
const HEADLINE = 'Spontaneous chats — Platonic companions';

/* ---------- sitemap.xml ---------- */
const sitemap = read('static/sitemap.xml');
check('sitemap is XML with urlset', sitemap.startsWith('<?xml') && sitemap.includes('<urlset'));
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
check('sitemap lists landing + articles indexable URLs', locs[0] === `${SITE}/` && locs.includes(`${SITE}/articles/`) && locs.length >= 3, locs.join(','));
check('sitemap has no hash routes (unindexable)', !locs.some((u) => u.includes('#')));

/* ---------- robots.txt ---------- */
const robots = read('static/robots.txt');
check('robots allows all', /User-agent: \*\nAllow: \//.test(robots));
check('robots advertises absolute sitemap', robots.includes(`Sitemap: ${SITE}/sitemap.xml`));

/* ---------- index.html head ---------- */
const html = read('static/index.html');
const meta = (attr, name) => {
  const m = html.match(new RegExp(`<meta ${attr}="${name}" content="([^"]*)"`));
  return m ? m[1] : null;
};
check('canonical is absolute site root', html.includes(`<link rel="canonical" href="${SITE}/">`));
check('og:url absolute', meta('property', 'og:url') === `${SITE}/`);
check('og:image absolute', meta('property', 'og:image') === `${SITE}/logo-full.jpg`);
check('twitter:image absolute', meta('name', 'twitter:image') === `${SITE}/logo-full.jpg`);
check('og:description is the exact current description', meta('property', 'og:description') === DESCRIPTION);
check('twitter:description is the exact current description', meta('name', 'twitter:description') === DESCRIPTION);
const desc = meta('name', 'description') || '';
check('meta description leads with headline + exact description',
  desc.startsWith(`${HEADLINE}:`) && desc.includes(DESCRIPTION), desc.slice(0, 80));
check('og:title carries headline', (meta('property', 'og:title') || '').includes(HEADLINE));
check('favicon + apple-touch-icon present',
  html.includes('rel="icon"') && html.includes('rel="apple-touch-icon"') && html.includes('icon-192.png'));
check('hero logo preloaded', html.includes('rel="preload" as="image" href="logo-wide.png"'));
check('no CAP anywhere in index.html', !/\bCAP\b/.test(html));

/* ---------- JSON-LD ---------- */
const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
let ld = null;
try { ld = JSON.parse(ldMatch[1]); } catch { /* handled below */ }
check('JSON-LD parses', !!ld);
const graph = (ld && ld['@graph']) || [];
const byType = Object.fromEntries(graph.map((n) => [n['@type'], n]));
check('JSON-LD has Organization + WebSite + WebPage',
  !!(byType.Organization && byType.WebSite && byType.WebPage), Object.keys(byType).join(','));
check('JSON-LD descriptions exact on all nodes',
  graph.length === 3 && graph.every((n) => n.description === DESCRIPTION));
check('JSON-LD headline exact', byType.WebPage && byType.WebPage.headline === HEADLINE);
check('JSON-LD urls absolute on live origin',
  graph.every((n) => String(n.url || '').startsWith(`${SITE}/`)) &&
  String(byType.Organization.logo).startsWith(`${SITE}/`));

/* ---------- monitoring: scrubbing ---------- */
check('scrub removes DB connection string',
  !scrubText('connect postgres://user:s3cr3t@host:5432/db failed').includes('s3cr3t'));
check('scrub removes bearer token',
  !scrubText('Authorization: Bearer abc.def.ghi').includes('abc.def'));
check('scrub removes key=value credentials',
  !scrubText('password=hunter2 token: xyz123').match(/hunter2|xyz123/));
check('scrub keeps ordinary message readable',
  scrubText('chat member lookup failed for participant p123') ===
  'chat member lookup failed for participant p123');
check('scrubPath strips query string (tokens in links)',
  scrubPath('/reset-password?token=supersecret') === '/reset-password');

/* ---------- monitoring: ring + structured entry ---------- */
_clearErrorRingForTests();
const quiet = console.error; const lines = [];
console.error = (l) => lines.push(l);
try {
  logError('test.scope', new Error('boom password=hunter2'), {
    requestId: 'req-12345678', method: 'POST', path: '/api/messages?token=abc', status: 500,
  });
  for (let i = 0; i < ERROR_RING_CAPACITY + 5; i++) logError('test.flood', new Error(`e${i}`));
} finally { console.error = quiet; }
let parsed = null;
try { parsed = JSON.parse(lines[0]); } catch { /* below */ }
check('error log line is single-line JSON', !!parsed && !lines[0].includes('\n'));
check('log entry carries ts/level/scope/requestId/method/path/status',
  parsed && parsed.level === 'error' && parsed.scope === 'test.scope' &&
  parsed.requestId === 'req-12345678' && parsed.method === 'POST' &&
  parsed.path === '/api/messages' && parsed.status === 500 && !!parsed.ts);
check('log entry message scrubbed', parsed && !parsed.message.includes('hunter2'));
check('ring capped at capacity', errorRingSize() === ERROR_RING_CAPACITY, String(errorRingSize()));
const recent = recentErrors(3);
check('recentErrors newest first + limited',
  recent.length === 3 && recent[0].message === `e${ERROR_RING_CAPACITY + 4}`);
_clearErrorRingForTests();
check('ring clears', errorRingSize() === 0 && recentErrors().length === 0);

/* ---------- monitoring: request ids ---------- */
check('validRequestId accepts uuid-ish, rejects junk',
  validRequestId('123e4567-e89b-12d3-a456-426614174000') !== null &&
  validRequestId('x') === null && validRequestId('has spaces in it') === null);
check('requestIdFrom honours caller header',
  requestIdFrom({ headers: new Map([['x-request-id', 'caller-id-123']]) }) !== null);
const generated = requestIdFrom(null);
check('requestIdFrom generates when absent', typeof generated === 'string' && generated.length >= 8);

/* ---------- wiring: health + admin errors + middleware ---------- */
const health = read('src/app/api/health/route.js');
check('health checks DB + reports uptime/version/commit, no env dump',
  health.includes('SELECT 1') && health.includes('uptimeSeconds') &&
  health.includes('RENDER_GIT_COMMIT') && !health.includes('process.env)'));
const adminErrors = read('src/app/api/admin/errors/route.js');
check('admin errors endpoint is admin-gated', adminErrors.includes("role !== 'ADMIN'"));
const middleware = read('src/middleware.js');
check('middleware assigns + echoes x-request-id',
  middleware.includes("'x-request-id'") && middleware.includes('requestHeaders.set'));
const instrumentation = read('src/instrumentation.js');
check('instrumentation captures unhandled errors', instrumentation.includes('onRequestError'));
const appJs = read('static/app.js');
check('admin view shows recent server errors', appJs.includes('/api/admin/errors') && appJs.includes('Recent server errors'));
check('no CAP in app.js', !/\bCAP\b/.test(appJs));

/* ---------- schema indexes match apply script ---------- */
const schema = read('prisma/schema.prisma');
const apply = read('prisma/apply-batch7-schema.mjs');
const schemaIdx = new Set();
for (const m of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
  for (const ix of m[2].matchAll(/@@index\(\[([^\]]+)\]\)/g)) {
    schemaIdx.add(`${m[1]}_${ix[1].split(',').map((s) => s.trim()).join('_')}_idx`);
  }
}
const applyIdx = [...apply.matchAll(/"(\w+_idx)" ON/g)].map((m) => m[1]);
check('apply script indexes all declared in schema',
  applyIdx.length >= 30 && applyIdx.every((n) => schemaIdx.has(n)), `${applyIdx.length} indexes`);
for (const needed of ['Message_senderId_createdAt_idx', 'Message_receiverId_createdAt_idx',
  'Report_reporterId_createdAt_idx', 'RandomReport_reporterParticipantId_createdAt_idx',
  'Participant_state_wantsChat_queueSince_idx', 'ChatMember_participantId_idx',
  'RandomMessage_chatId_createdAt_idx']) {
  check(`index present: ${needed}`, applyIdx.includes(needed));
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
process.exit(failures ? 1 : 0);

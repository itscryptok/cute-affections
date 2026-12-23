# Cute Affections Marketplace (prototype, mock Whop)

X-like marketplace: CAF (registered Cute Affection Friend) + CAF (Cute Affection Friend/client)
self-signup, ♥ CAF badge self-selected at signup, profiles, public posts/feed,
CAF directory + filters, subscriptions gating private
diary DMs, admin sees all messages, contact-detail filter (phone digits/spaced/
spelled-out, emails, handles, links) in posts and DMs.

**State is server-backed** (Prisma + SQLite database on the server), shared by all
visitors — not per-browser/localStorage.

## Placeholder Sample CAFs (Dec 20 2026)
10 honestly-labeled **Sample CAF** placeholder profiles (Maya, June, Ruth,
Tola, Grace, Sam, Priya, Noah, Elena, David) fill the directory until real
CAFs join. `User.placeholder=true` protects them from demo/QA cleanup
(delete/ban/role-change blocked in /addy + deleteAccount); they are excluded
from matching, online, subscribe and tip, and login is disabled. They
auto-hide permanently from directory/feed/search/profile once **total
accounts reach 50** (real human signups + placeholders; QA/demo/host/admin
excluded so test accounts cannot trigger it early), counted server-side in
`src/lib/placeholder.js` (checked on directory/feed/profile/signup//addy;
`placeholderHiddenAt` stamped once, never cleared). /addy overview shows
placeholder count, total-account progress toward 50 and hidden state. Created/converted by
`prisma/apply-placeholder-schema.mjs` (idempotent).

## Run locally
```bash
npm install --ignore-scripts   # prisma engines download on generate
cp .env.example .env
npx prisma generate
npx prisma db push
npm run db:seed
npm run build
npm start        # http://localhost:3000
```
Demo logins: seed accounts exist; passwords come from SEED_ADMIN_PASSWORD / SEED_DEMO_PASSWORD env vars (never committed).

## Whop integration status
Mock adapter in `src/lib/whop.js` — no real keys, no real money. Interface:
createSubaccount, createSubscription (with platform cut), cancelSubscription.
To go sandbox: set WHOP_API_KEY, WHOP_COMPANY_ID, WHOP_ENV=sandbox in env
(never commit keys) and implement the Whop for Platforms API calls + webhook
(subscription active/cancelled -> DM unlock/lock) inside the adapter.

## Production path (Render)
- Switch prisma datasource provider to postgresql, DATABASE_URL = Render Postgres.
- Set SESSION_SECRET, NEXT_PUBLIC_SITE_URL (real domain), PLATFORM_CUT_PERCENT.
- Owner decisions pending: Render tier, domain, platform cut %,
  refund policy, owner payout/identity verification, Whop sandbox keys.

## V2 random chat (Dec 16, 2026)
Landing starts a random conversation (no signup, 18+ attestation, Guest #xxxx).
Matching priority: subscriber<->subscribed, random->available logged-in (CAF first),
random<->random, else waiting queue. Tip my time + Subscribe beside logged-in
username; Next person at bottom. Palette: light purple + deep navy.
Screenshots: screenshots-v2/ (landing, waiting, chat).

## Terminology + pricing (Dec 18, 2026)
CAFs are **registered Cute Affection Friends**; clients are just **friends**. Internal DB role values are unchanged to avoid breaking
accounts: role `CAF` = registered friend, role `CLIENT` = friend. Route
`#/cafs` and API `/api/cafs` are kept.
CAF access is always free. At signup a CAF may **optionally** pick a
preferred suggested amount ($10/$20/$30/$40 option buttons) or Skip/decide
later; it is editable in profile settings. While chatting, a CAF taps
**Suggest subscription**, picks a tier, and an offer card appears in the
conversation; the CAF accepts (subscription created at that amount, mock
payment, platform cut recorded, diary DM + priority pairing unlocked) or
declines (chat stays free, one pending offer per conversation). If a CAF has
a preferred tier, the CAF Subscribe button subscribes at that tier after a
confirmation showing it; if none, it shows "Ask [CAF] to suggest a
subscription" instead of inventing a price. Directory: "Free to chat ·
subscription by suggestion" or the preferred tier labelled as a suggestion.

## Email verification + password reset (Batch 2, Dec 18 2026)
- Soft gate: new signups are unverified but can use the app immediately; a
  "verify your email" banner with a Resend button shows until verified.
  Pre-existing/demo accounts were backfilled as verified.
- Tokens (`AuthToken` table): 32-byte random, only the SHA-256 hash stored,
  single-use, verify link 24h / reset link 1h, 60s resend cooldown, issuing
  a new token invalidates earlier unused ones. Forgot-password always
  returns the same generic message (no account enumeration). A completed
  reset bumps `User.sessionVersion`, revoking all existing session tokens
  (legacy pre-Batch-2 tokens work only while sessionVersion is 0), and marks
  the email verified.
- API: `POST /api/auth/verify-email`, `/resend-verification`,
  `/forgot-password`, `/reset-password`. UI routes: `#/verify?token=…`,
  `#/forgot-password`, `#/reset-password?token=…`, forgot link on login.
- Mailer (`src/lib/mailer.js`) is provider-agnostic: set `RESEND_API_KEY`
  (+ `MAIL_FROM` on a verified sending domain) OR `SMTP_HOST/PORT/USER/PASS`
  (+ `MAIL_FROM`). With neither configured, emails are not sent and the link
  is written to the server log only — never returned by the API.
  HUMAN LOOP: email provider credentials + a verified sending domain
  (SPF/DKIM DNS) are still needed before real mail goes out.

## Profile editing + CAF onboarding (Batch 3, Dec 18 2026)
- Edit own profile on `#/u/<handle>` (CAF + Friend): display name, bio,
  timezone (IANA select), language(s), style tags, availability
  (Open/Limited/Waitlist), reply windows; CAF also capacity (1-200) and
  preferred suggested subscription ($10/$20/$30/$40 or none). API:
  `PATCH /api/profile` with any subset of fields (legacy `{priceCents}`-only
  PATCH still works; capacity/price are CAF-only, 403 for friends). All
  text fields run the contact filter — a hit deletes/blocks the save with
  the deleted notice (422, field named) and logs a FilterAttempt with no
  excerpt. Directory filters (timezone/language/style) and profile pages
  reflect edits immediately.
- Avatar upload: JPG/PNG/WebP only, max 2MB. Client resizes/compresses to
  <=512px JPEG; server re-validates by magic bytes, re-encodes with sharp
  (orientation applied, EXIF/metadata stripped; pure-JS EXIF-strip
  fallback in `src/lib/avatar.js`) and stores a data URL in the existing
  DB ($0, no new storage). **Moderation choice: a new avatar shows
  immediately and is flagged `PENDING_REVIEW` in the admin queue**
  (`#/admin` Avatar review queue, Approve/Remove via
  `POST /api/admin/avatar`); removal restores the initials avatar. The UI
  states this next to the upload control.
- CAF onboarding checklist on own profile with progress % over 4
  actionable steps: complete profile (bio+timezone+language saved), set
  availability+reply windows, choose preferred amount or explicitly none
  (choosing a tier at signup counts; skipping is confirmed here), conduct
  attestation (platonic, no contact details, admin reads, crisis routing
  to 988) stored with timestamp. Whop KYC is a placeholder step —
  "coming when payouts open", excluded from %, no fake KYC (human loop:
  payouts/KYC open with Whop verification). At 100% a "Go available"
  prompt toggles random-chat availability. Friends get a light checklist:
  complete profile + verify email (banner from Batch 2). Checklist is
  computed server-side (`src/lib/onboarding.js`) and returned in
  `selfUser.onboarding` (`/api/me`, profile `self`, PATCH response).
- Schema: 7 new nullable/defaulted `User` columns applied once via
  `prisma/apply-batch3-schema.mjs` through a temporary Render start
  command, then reverted to `npm start` (Batch 2 pattern). No backfill:
  existing users start with an incomplete checklist by design.

## Notifications/unread + surprise check-ins (Batch 4, Dec 18 2026)
- Unread: `ThreadRead.lastReadAt` per (reader, other); unread = diary DMs +
  registered random-chat messages after it. `GET /api/conversations` and
  `GET /api/messages` return real `unreadCount`/`totalUnread`; opening a
  diary thread marks it read. Pre-Batch-4 history was backfilled as read.
  Badges: Subs tab + topbar envelope = unread messages; Profile tab +
  topbar bell = unread notifications; Conversations entries show the
  message count. Counts ride the existing presence heartbeat poll (8s).
- Notifications (`Notification` table, `#/notifications`, bell in topbar):
  NEW_DM, NEW_SUBSCRIBER, OFFER_SUGGESTED, OFFER_ACCEPTED, OFFER_DECLINED,
  TIP_RECEIVED, CHECKIN_RECEIVED. Mark one/all read; tapping navigates to
  the relevant thread/chat/subs. API: `GET/POST /api/notifications`.
  **No push and no email yet** — email provider is still a pending human
  loop (Batch 2); the client polls.
- Surprise check-ins & jokes (`#/checkins`, CAF composer; entry also in
  Subs/Profile): pick one of 12 seeded platonic templates
  (`src/lib/checkin-templates.js`) or write your own (contact filter +
  crisis check both block the broadcast, 422, logged with no excerpt),
  audience = all active subscribers (resolved at delivery) or selected,
  send now or schedule (composer timezone -> stored UTC). Delivery creates
  a diary DM from the CAF (`Message.kind` CHECKIN|JOKE) + notification.
  CAF sees sent/scheduled list and can cancel scheduled. Friends opt
  in/out in Subs/Profile/check-ins — **default ON with a clear opt-out**
  (chosen so surprises work from day one; opting out stops future ones,
  including already-scheduled, since opt-in is re-checked at delivery).
  API: `GET/POST /api/checkins` (+ `{action:'cancel'|'process-due'}`),
  opt-in via `PATCH /api/profile {checkinsOptIn}`.
- **Scheduling limitation ($0, no cron service):** due check-ins are
  processed on API requests/polls (presence heartbeat, notifications,
  conversations, thread poll, check-ins endpoints), throttled per
  instance. If nobody is using the app and the free API is asleep, a
  scheduled check-in delivers on the next request after its time — late,
  never lost. A real scheduler is the upgrade path off the free tier.
- Schema applied once via `prisma/apply-batch4-schema.mjs` through a
  temporary Render start command, then reverted to `npm start`
  (Batch 2/3 pattern; shared paid emus-db, schema cute_affections).

## Moderation queue + rate limiting + session hardening (Batch 5, Dec 18 2026)
- **Moderation queue** (`#/admin`): reports + random-chat reports with
  status OPEN/RESOLVED/DISMISSED, admin notes, resolve/dismiss/reopen;
  flagged posts/DMs/random messages and contact-filter attempts in one
  queue with status/type/search filters; repeat-offender counts per user
  (reports + filter attempts + flags); flagged-post **hide/remove +
  restore** (soft — row kept, feed serves VISIBLE only, restore also
  clears the flag); flag-clear for posts/DMs/random. API:
  `POST /api/admin/moderation`, queue data in `GET /api/admin/data`
  (`?status=OPEN|RESOLVED|DISMISSED` filters reports server-side).
- **Audit log** (`AdminAuditLog`, shown in `#/admin`): every admin action —
  BAN/UNBAN/SUSPEND/REINSTATE (incl. anonymous sessions),
  AVATAR_APPROVE/REMOVE, REPORT_RESOLVE/DISMISS/REOPEN/NOTE,
  POST_HIDE/REMOVE/RESTORE, FLAG_CLEAR — with admin handle, target,
  detail and note. Banning also bumps `sessionVersion`, so the banned
  user's tokens die immediately and don't resurrect on unban.
- **Rate limiting** (`src/lib/rate-limit.js`, friendly 429 +
  `retryAfter` seconds + `Retry-After` header; limits are generous,
  abuse-only): DB-backed (`RateLimitEvent`, hashed keys, survives
  restarts) for signup (20/h IP, 5/h email), login failure lockout
  (5/15min account+IP, 10/h account, 20/15min IP; success clears),
  forgot-password (10/h IP, 5/h email, on top of the 60s cooldown) and
  resend-verification (5/h account, 20/h IP). In-memory sliding window
  for random-chat start/next (60/h actor, 120/h IP) and messages
  (90/min actor), posts (30/h account), DMs (60/10min account), tips
  (20/h actor), subscribe attempts (30/h account), reports (30/h).
  **Limitation:** the free API is a single instance, so in-memory buckets
  are authoritative today; if it scales past one instance they become
  per-instance and should move to the DB table/Redis (DB-backed buckets
  are already instance-safe). DB-backed checks fail open on DB error so
  an outage never locks everyone out of auth.
- **Session hardening** (`src/lib/auth.js`): tokens now expire after
  **30 days** (`userId.sessionVersion.exp.jti.hmac`), refresh on activity
  (`/api/me` + presence heartbeat return a fresh token once the current
  one is >24h old; the client stores any token it receives), **logout
  revokes the presented token** (jti-hash denylist, `RevokedToken`),
  password change (new `POST /api/auth/change-password` + profile form)
  and reset revoke all tokens via `sessionVersion`. Legacy pre-Batch-5
  tokens still verify once and are refreshed into the new format, so
  existing logins survive the deploy. `SESSION_SECRET` is env-only in
  production: missing/placeholder **fails closed** (no dev-secret
  fallback); the fallback exists only when `NODE_ENV != production`.
  Verified present by name in the API service env (value never read).
- **Security headers**: API responses get a strict JSON-only CSP
  (`default-src 'none'`), nosniff, frame-deny, no-referrer,
  Permissions-Policy (middleware + `next.config.mjs` for Next pages).
  The static site gets CSP (`script-src 'self'`, `style-src 'unsafe-inline'`
  for inline style attributes, `img-src data:` for avatars, connect-src
  pinned to the API origin), nosniff, frame-deny, referrer and
  Permissions-Policy via Render static-site headers (set through the
  Render API; mirrored in `static/_headers`).
- Schema applied once via `prisma/apply-batch5-schema.mjs` through a
  temporary Render start command, then reverted to `npm start`
  (Batch 2/3/4 pattern; shared paid emus-db, schema cute_affections).
  Existing reports backfill as OPEN (the real backlog); existing posts
  as VISIBLE.

## Account deletion + data export + legal pages (Batch 6, Dec 18 2026)
- **Export** (`GET /api/account/export`, "Your data" card on own profile):
  logged-in JSON download (`cuteyea-data-<handle>-<date>.json`) of own
  profile, posts, diary DMs sent/received, random-chat messages from chats
  taken part in, subscriptions both directions, tips sent/received,
  notifications, reports filed (+random), check-ins sent/received, likes,
  follows/followers, blocks made, filter attempts, auth-token metadata.
  Partner data is handle/display name + the shared thread only. Never
  included: password hashes, token values/hashes, Whop ids, admin notes,
  reports about the exporter. Mock payments are disclosed in the file.
  Rate-limited (10/h account, 30/h IP).
- **Deletion** (`POST /api/account/delete {confirmHandle, password}`):
  immediate and irreversible, no grace period; confirm by typing the exact
  handle AND re-entering the password. **Admin accounts cannot be deleted
  from the app (403).** Active subscriptions in both directions are
  cancelled first via the Whop adapter (mock today; a live Whop failure
  aborts deletion rather than orphaning billing — wire real cancellation
  in `cancelSubscription` before payments go live). The User row becomes
  an anonymized tombstone (status DELETED + `deletedAt`, display "Deleted
  user", handle `deleted_<hash>`, email replaced, random password hash,
  sessionVersion bumped): profile/posts/avatar/follows/blocks/
  notifications/auth tokens/thread-reads/check-in composer rows are
  deleted; shared diary/random messages, subscription/tip records,
  reports and filter attempts stay anonymized so partner thread history
  remains readable read-only as "Deleted user" (conversations + messages
  list + thread view handle this; sending to a deleted account is 403).
  Partner notifications naming the account are anonymized; tips snapshots
  anonymized; live random chat is ended and the participant anonymized
  (offer-card bodies scrubbed). **Handle choice: the original handle is
  RESERVED forever** (`ReservedHandle`, signup rejects it generically) so
  nobody can impersonate the deleted user; **the email is freed** for
  rejoin. Admin audit entry `ACCOUNT_DELETE` (adminHandle
  `account-owner`, no original handle/email/name); admin ban/reinstate on
  a tombstone is 409. Deleted accounts: login fails, tokens dead, profile
  404, out of CAF directory/feed, cannot be followed/reported/tipped/
  notified, scheduled check-ins never send.
- **Legal pages** (static `#/rules|terms|privacy|refund` + Next mirrors):
  "(prototype draft)" removed. Terms/Privacy now describe built behaviour
  exactly (admin reads all, filter deletes blocked text + logs attempt
  without excerpt, crisis 988 card, platonic/not-therapy, CAFs
  self-registered not screened, avatar immediate + admin review,
  check-ins default-on with opt-out, mock payments with no real charge/
  payout and no card storage, cancel-anytime access-to-period-end with
  undo, export + immediate deletion as above). Retention interim wording
  is honest: kept while account active; deleted/anonymized on deletion;
  fixed retention schedule for anonymized records/logs/backups not yet
  set. Refunds page states the refund policy is being finalized, no real
  payments yet, and lists what must be decided before real charges.
  **Not invented:** operator legal name/address, support/privacy email,
  governing law, refund pro-rating/exceptions/chargebacks — all flagged
  on-page as to-be-published before real payments, and listed as human
  decisions in the Batch 6 report. Tip modal copy corrected to mock.
- Schema applied once via `prisma/apply-batch6-schema.mjs` through a
  temporary Render start command, then reverted to `npm start`
  (Batch 2-5 pattern; shared paid emus-db, schema cute_affections).
  Adds `User.deletedAt` + `ReservedHandle`; no backfill.

## SEO + monitoring (Batch 7, Dec 18 2026)
- **SEO (static site):** `static/sitemap.xml` + `static/robots.txt` served
  live; absolute canonical / `og:url` / `og:image` / `twitter:image` /
  JSON-LD URLs on the current live origin
  `https://cute-affections.onrender.com/` (until a real domain is
  connected — human loop; then swap the origin in `static/index.html`,
  `static/sitemap.xml` and `static/robots.txt` together, and set
  `NEXT_PUBLIC_SITE_URL` on the API service to match). Meta description is
  headline-led ("Spontaneous chats — Platonic companionship: …") and carries
  the exact current description; OG/Twitter descriptions and every JSON-LD
  node (Organization + WebSite + WebPage, headline on WebPage) use that
  exact description. Favicon + apple-touch-icon (192/512), hero logo
  preloaded. The Next pages on the API origin mirror the same metadata /
  JSON-LD / sitemap / robots pointing at the public origin.
  **Limitation:** the app is hash-routed (`#/cafs`, `#/feed`, `#/rules`, …)
  and crawlers strip URL fragments, so only the landing page is indexable
  and the sitemap lists exactly one URL. Indexable sub-pages need real
  paths (prerendered/server-rendered) — that arrives with the domain work,
  not before.
- **Health:** `GET /api/health` returns `{ok, service, status, timestamp,
  uptimeSeconds, startedAt, version, commit, db:{ok, latencyMs},
  requestId}` — a real DB round-trip (`SELECT 1`, 5s cap); DB down reads
  `status:"degraded"` + HTTP 503 instead of a fake ok. `commit` comes from
  Render's `RENDER_GIT_COMMIT` when present. No secrets/counts; safe to
  poll publicly, `Cache-Control: no-store`.
- **Structured error logging:** every server error is one JSON line on the
  console (`ts, level, scope, requestId, method, path, status, name,
  message, stack`) via `src/lib/monitoring.js`; messages/stacks are
  scrubbed (connection strings, bearer tokens, `key=value` credentials,
  long opaque blobs) and paths are stored without query strings
  (verify/reset tokens travel in URLs). Unhandled route errors are
  captured by `src/instrumentation.js` (`onRequestError`). Middleware
  assigns/honours `x-request-id` on every API request and echoes it on the
  response, so a user report can be matched to the exact log line.
- **Admin-visible recent errors:** the last 100 errors are kept in an
  in-memory ring on the API instance, served admin-only at
  `GET /api/admin/errors` and shown in `#/admin` ("Recent server errors").
  It resets on restart/deploy/free-tier sleep — empty means "none since
  this instance booted". Durable history is the Render log stream.
- **Uptime checks:** the existing daytime warming cron already pings the
  API (keeps the free instance warm 7 AM–11 PM); point it at
  `/api/health` if it doesn't already. An external uptime service
  (alerting when health is non-200 / `db.ok` is false, incl. overnight
  when warming is off) is optional and needs a human to pick/create the
  account — none is wired, and none is needed for the app to run.
- **DB indexes:** 32 indexes added for message/report/participant lookups
  (thread + unread + flagged + admin-latest), matching-queue/stale-sweep
  participant scans, chat membership, directory (role/status), moderation
  and subscription/tip lookups — Postgres does not auto-index FK columns,
  and these had none. Declared as `@@index` in `prisma/schema.prisma`,
  applied once via `prisma/apply-batch7-schema.mjs` through a temporary
  Render start command, then reverted to `npm start` (Batch 2–6 pattern;
  shared paid emus-db, schema cute_affections). Existing Batch 4/5 indexes
  (notifications, check-ins, reports status/reported, audit, rate-limit,
  revoked tokens) were already in place and are unchanged.

## Dec 19, 2026 — CAF-only icons, dual role, priority, ledger
- Tip/Subscribe are small icon buttons **below the partner username** in
  random chat + diary DM, shown **only for a registered CAF** partner
  (never Guest/ordinary Friend/self). First tap = underlined tooltip link ("Tip my time"/
  "Subscribe"/"Subscribed"); tapping the tooltip link or the icon again
  opens the payment/manage sheet. Server also rejects
  tip/subscribe to non-CAF (403) and self-pay (400).
- **Dual role:** a Friend can register as CAF on the same account
  (profile → "Become a CAF", optional $10/$20/$30/$40); CAFs keep Friend
  abilities (tip/subscribe other CAFs, CAF↔CAF matching).
- **Priority matching:** active subscription = top priority next login;
  a tip grants a `PriorityCredit` (most recent first) consumed only after
  an actual priority match. Offline/busy priority CAF = waiting with
  "Skip priority" (credit retained). Block/report overrides priority.
- **Recipient ledger:** `PaymentLedger` tracks payer, recipient CAF
  account/handle, type, amount/currency, cut/net, status, mock flag, Whop
  ref/subaccount placeholder, subscription/chat ids, idempotency key.
  CAF sees received, payer sees sent + priority status in Subs; admin
  audits in `#/admin`. Payments remain **mock** (Whop payout/cut human loop).
- Schema applied via `prisma/apply-dec19-schema.mjs` (temporary Render
  start command, reverted to `npm start`); existing tips/subs backfilled
  into the ledger. Tests: `tests/dec19-e2e.mjs` (local + live ALL PASS),
  screenshots `screenshots-dec19/`.

## Lazy Whop subaccounts + CAF earnings (Dec 21 2026)
Approved architecture: one Whop subaccount per CAF, created lazily — no
payout form/subaccount at signup or become-CAF. First tip/subscription
received or Withdraw/Set-up-payouts tap flips onboarding to pending;
identity + bank/PayPal/card are entered on Whop hosted pages, never in
cuteyea. Platform cut is fixed **20%** in `src/lib/whop.js` (old env
values cannot override). Subs tab shows CAF earnings: gross tips/subs,
20% cut, CAF 80% before WHOP merchant fees, Whop balance after WHOP merchant fees (read back from Whop when available), available now, pending, ledger, withdrawal
requests (`PayoutRequest`, lazy DDL). API: `GET/POST /api/earnings`
(setup-payouts|withdraw), webhook stub `POST /api/webhooks/whop`
(untrusted until signature verification wired). **Mock until owner
Whop payout verification + WHOP_API_KEY/WHOP_COMPANY_ID/
WHOP_WEBHOOK_SECRET in Render env** — available-now $0, withdrawals
PENDING_PAYOUT_SETUP, no real money. How-it-works states subscriber
benefits: private diary DM, priority matching next login, surprise
check-ins/jokes, cancel anytime to period end.

## Random-chat idle timeout (Dec 21 2026)
A random chat with no message from either side for **2 minutes** ends
automatically (`idle-timeout`): clock starts at match, any message resets
it, last-30s warning shows in chat. Both sides get the ended notice and a
**Find someone new** requeue option; nobody is auto-requeued (avoids instant
silent rematch, plus 120s mutual avoid). Enforced server-side on every
random-chat poll/action (`expireIdleChats` in `src/lib/random.js`), so a
message after the deadline cannot revive the chat. Tests:
`tests/chat-idle-timeout.test.mjs`.

## Contact form (Dec 22 2026)
- Page `#/contact` (name / email / topic / message) with `/contact`
  redirecting to it (`static/contact/index.html` + pathname handling in
  `static/app.js`). Linked from the footer (kept one line on phones),
  the About menu + safety card, Terms ("Contact us" section) and the
  policy-links nav.
- API `POST /api/contact`: validation (name 2–80, valid email, topic
  from a fixed list, message 10–2,000 chars), contact filter on
  name/message (phone/links/handles/other platforms/email blocked,
  422, reason-only FilterAttempt log) — the email field itself is
  exempt so the team can reply. Honeypot field + DB-backed rate
  limits (10/h per IP, 5/h per email, hashed keys, no IP stored).
- Stored in `ContactMessage` (lazy idempotent DDL in
  `src/lib/contact.js`, shared emus-db / cute_affections schema, no
  new DB) and listed newest-first in /addy ("Contact messages" tab,
  admin session required; unauthenticated `/api/addy/data` is 401).
- Email notification to hello@cuteyea.com (override
  `CONTACT_NOTIFY_EMAIL`) via the existing mailer (Resend/SMTP) with
  reply-to = sender, only when a provider is configured; the stored
  copy is authoritative, mail failure never loses a message
  (`emailNotified` flag in /addy). Sender details are never exposed
  publicly or written to logs (mailer `redactLog`, email scrubber in
  `src/lib/monitoring.js`). Success message shown in-page.
- Tests: `tests/contact.test.mjs`. SW bumped to cuteyea-shell-v52.

## Phone-path static/PWA fix (Dec 22 2026)
Live CSP is `script-src 'self'`, which silently blocked the inline
splash script in `static/index.html` (splash repeated on every reload /
deep link, once-per-session flag never set, API wake fetch never fired;
CSS still hid it at 3s) and the inline `location.replace` on the
/contact, /about, /how-it-works redirect pages (meta refresh carried
them). Splash logic moved verbatim to external `static/splash.js`
(parser-blocking, same position), redirect inline scripts removed,
`static/favicon.ico` added (was 404), manifest served as
`application/manifest+json` via a Render header rule for
`/manifest.webmanifest` (mirrored in `static/_headers`). SW bumped to
cuteyea-shell-v53, precache + network-first core include splash.js.
Guard: `tests/pwa-static.test.mjs` (no inline executable scripts in
static pages, splash 3s, manifest/icons, SW precache, viewport,
canonical/OG, earn line, reviews carousel, active-chats line).


## Earnings display + $3 minimum tip (Dec 23 2026)
Owner-approved: minimum tip is **$3** (server `MIN_TIP_CENTS=300` in
`src/lib/whop.js`, static + Next tip modals). Local `netCents` is only
the CAF **80% before WHOP merchant fees** and is labelled exactly that
in earnings, ledger, tips received/sent, notifications and admin —
never "net withdrawable". `earningsFor` also reads the CAF Whop
subaccount balance (`getWhopAccountBalance`, current breakdown +
legacy shapes) and shows the after-fee total/available/pending when
Whop answers; otherwise a dash, no invented amount. (Dec 22 Host:
$1+$2 tips = $2.40 before WHOP merchant fees, $1.55 after fees.)

# Cute Affections — static frontend

Vanilla HTML/CSS/JS SPA, no build step. Deploy this folder as a static site;
the API runs as a separate service. The landing page is static HTML and paints
instantly even while the API service is asleep; CAF cards and chat connect
asynchronously: page load pings API health, every call gates behind it and
transient failures auto-retry up to ~90s behind a calm "Connecting…" state.

- `index.html` — shell + instant landing + SEO/OG meta (Batch 7: absolute
  canonical/OG/Twitter/JSON-LD on https://cute-affections.onrender.com/)
- `sitemap.xml` / `robots.txt` — Batch 7; only `/` is indexable (hash
  routes are unindexable — crawlers strip fragments). Swap the origin in
  these + index.html together when a real domain is connected.
- `style.css` — `src/app/globals.css` verbatim + small SPA additions
- `config.js` — `window.CA_API_BASE` (default `https://cute-affections-api.onrender.com`)
- `app.js` — hash router: `#/` `#/chat` `#/cafs` `#/feed` `#/login` `#/signup`
  `#/u/:handle` `#/messages` `#/messages/:handle` `#/subscriptions` `#/admin`
  `#/rules` `#/terms` `#/privacy` `#/refund`
- `cover.jpg` — copied from `public/` (also used as favicon/apple-touch-icon)

Local test: serve this folder (`python3 -m http.server`) and append
`?api=http://localhost:3000` to point at a local API.

## API contract assumed

All calls go to `CA_API_BASE + /api/...` with `Authorization: Bearer <ca_token>`
and `x-anon-token: <ca_anon>` headers when present (localStorage). CORS must
allow those headers from the static origin.

- `POST /api/auth/login|signup` → `{user, token}` (token persisted to
  `ca_token`; `sessionToken`/`accessToken` also accepted). Signup body:
  `{displayName, handle, role: CLIENT (CAF) | CAF, email, password, adult, consent}`.
- `POST /api/auth/logout` → `{ok:true}`
- `GET /api/me` → `{user: <publicUser>|null}` (bare user object also accepted)
- `GET /api/cafs` → `{cafs: [<publicUser + subscriberCount>]}` (bare array OK)
- `GET /api/feed` → `{posts: [{id, body, createdAt, author, likeCount, likedByMe}]}`
- `GET /api/profile?handle=` → `{user, posts, isFollowing, followerCount,
  followingCount, subscription}` (404 when unknown)
- `GET /api/messages` → `{threads: [{other, subscription:{status}}]}`
- `GET /api/messages?handle=` → `{partner, subscribed, subscriptionStatus,
  messages: [{id, body, mine, createdAt}]}`
- `GET /api/subscriptions` → `{subscriptions: [{caf, priceCents, status,
  currentPeriodEnd, cancelAtPeriodEnd}], tips: [...]}`
- `GET /api/admin/data` → `{stats, users, dmMessages, randomMessages,
  flaggedPosts, attempts, reports, subscriptions, tips, anons, randomReports}`
  (message rows use `fromHandle/fromLabel/toHandle`)
- Existing POSTs unchanged: `/api/random` (`start|message|leave|next|report|block`;
  response must include `anonToken` for anonymous sessions so the static site
  can persist it — an `x-anon-token` response header also works, and the API
  must accept that token back via the `x-anon-token` request header),
  `/api/presence`, `/api/posts`, `/api/posts/like`, `/api/follow`,
  `/api/account/export` (GET, JSON download of own data),
  `/api/account/delete` (POST {confirmHandle, password}; immediate,
  admin accounts blocked),
  `/api/subscribe` (`subscribe|cancel|undo-cancel`), `/api/tip`,
  `/api/messages`, `/api/report`, `/api/admin/ban`,
  `GET /api/health` (detailed: db ok/latency, uptime, version/commit),
  `GET /api/admin/errors` (admin-only recent server errors, in-memory ring).

The frontend is tolerant of the alternate shapes noted above, but the first
shape listed is what it renders best.

# Cute Affections Marketplace (prototype, mock Whop)

X-like marketplace: CAF (registered Cute Affection Friend) + CAF (Cute Affection Friend/client)
self-signup, ♥ CAF badge self-selected at signup, profiles, public posts/feed,
CAF directory + filters, subscriptions gating private
diary DMs, admin sees all messages, contact-detail filter (phone digits/spaced/
spelled-out, emails, handles, links) in posts and DMs.

**State is server-backed** (Prisma + SQLite database on the server), shared by all
visitors — not per-browser/localStorage.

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
Landing starts a random conversation (no signup, 18+ attestation, Stranger #xxxx).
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

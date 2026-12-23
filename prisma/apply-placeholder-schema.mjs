// Dec 20 2026: placeholder Sample CAF profiles (owner order).
// Idempotent: adds User.placeholder / placeholderHiddenAt, converts the 6
// seed CAFs to placeholders and creates 4 more (10 total, varied names /
// bios / timezones / languages, platonic). Sample CAFs are honestly
// labeled in the UI, excluded from matching/online/subscribe/tip, login
// disabled, and protected from demo/QA cleanup by the placeholder flag.
// Auto-hide at 50 total accounts is enforced server-side in
// src/lib/placeholder.js. Runs once via temporary Render start command,
// then reverted to `npm start`. Shared emus-db — never a new DB.
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { classifyAccount } from '../src/lib/placeholder.js';

const db = new PrismaClient();
for (const sql of [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "placeholder" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "placeholderHiddenAt" TIMESTAMP(3)`,
]) await db.$executeRawUnsafe(sql);

const SAMPLES = [
  ['maya_warm', 'Maya', 'Warm chat buddy with genuinely kind words. I remember the small details and cheer your small wins.', 'America/Chicago', 'English', 'warm,encouraging,gentle'],
  ['june_sunny', 'June', 'Sunny check-ins and jokes, honest encouragement, zero judgement. Spontaneous chats. Platonic companions.', 'America/New_York', 'English,Spanish', 'funny,sunny,upbeat'],
  ['ruth_calm', 'Ruth', 'Calm evening reflections and steady friendship for busy people and parents.', 'America/Los_Angeles', 'English', 'calm,reflective,steady'],
  ['tola_kind', 'Tola', 'Kind words that soothe and comfort. Career, family, faith and everyday life — diary it here.', 'America/Chicago', 'English,Yoruba', 'kind,faith-friendly,encouraging'],
  ['grace_notes', 'Grace', 'Weekly reflections, gratitude prompts, and surprise check-ins to brighten ordinary days.', 'Europe/London', 'English,French', 'gentle,gratitude,poetic'],
  ['sam_steady', 'Sam', 'Steady platonic friendship for men and women who miss being asked: how are you, really?', 'America/Denver', 'English', 'steady,practical,encouraging'],
  ['priya_morning', 'Priya', 'Morning chai and gentle conversation about work, family and the small joys in between.', 'Asia/Kolkata', 'English,Hindi', 'gentle,thoughtful,morning'],
  ['noah_listens', 'Noah', 'A good listener for long days. Thoughtful life stories, light humour, no pressure.', 'America/Toronto', 'English,French', 'listener,thoughtful,humour'],
  ['elena_sol', 'Elena', 'Warm, sunny companionship and kind words to brighten an ordinary afternoon.', 'Europe/Madrid', 'Spanish,English', 'warm,sunny,kind'],
  ['david_kind', 'David', 'Encouragement and genuinely kind words — career talk, family talk, and a joke when you need one.', 'Africa/Lagos', 'English', 'encouraging,steady,funny'],
];
const POSTS = {
  priya_morning: 'Sample post: small morning gratitude — one good thing before the day gets busy.',
  noah_listens: 'Sample post: someone asking "how are you, really?" can change a whole evening.',
  elena_sol: 'Sample post: kind words cost nothing and can carry a person all day.',
  david_kind: 'Sample post: kind words and feeling noticed can brighten an ordinary day.',
};

for (const [handle, displayName, bio, timezone, languages, styleTags] of SAMPLES) {
  const data = {
    displayName, bio, timezone, languages, styleTags,
    role: 'CAF', status: 'ACTIVE', isAdult: true, placeholder: true,
    priceCents: null, whopSubaccountId: null, kycStatus: 'NOT_STARTED',
    availableForRandom: false, availability: 'Open',
    // Random unknown password; login is also blocked for placeholders.
    passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
  };
  const u = await db.user.upsert({
    where: { email: `${handle}@demo.local` },
    update: data,
    create: { email: `${handle}@demo.local`, handle, emailVerifiedAt: new Date(), ...data },
  });
  await db.participant.updateMany({
    where: { userId: u.id },
    data: { state: 'OFFLINE', available: false, wantsChat: false, currentChatId: null, queueSince: null },
  }).catch(() => {});
  const post = POSTS[handle];
  if (post && !(await db.post.findFirst({ where: { authorId: u.id, body: post } }))) {
    await db.post.create({ data: { authorId: u.id, body: post } });
  }
}

const users = await db.user.findMany({
  select: { handle: true, email: true, role: true, status: true, placeholder: true, placeholderHiddenAt: true },
});
const placeholders = users.filter((u) => u.placeholder);
const real = users.filter((u) => u.status !== 'DELETED' && classifyAccount(u) === 'human');
console.log('[placeholder] samples:', placeholders.length,
  placeholders.map((u) => '@' + u.handle).join(' '),
  '| hidden:', placeholders.some((u) => u.placeholderHiddenAt),
  '| real signups:', real.length, real.map((u) => '@' + u.handle).join(' '));
if (placeholders.length !== 10) process.exitCode = 1;
await db.$disconnect();

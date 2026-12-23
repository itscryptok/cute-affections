// Contact-info filter (owner order Dec 18 2026): ANY mention of other/social
// platforms, phone numbers (digits, spaced, spelled-out, mixed), emails,
// links and social handles is blocked. Blocked text is deleted immediately:
// never delivered, never stored as a message; callers log reason/context/user
// only, with NO excerpt/content.
const WORDS = {zero:0,oh:0,o:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
const PLATFORMS = ['whatsapp','telegram','signal','snapchat','snap','instagram','insta','ig','facebook','fb','messenger','tiktok','discord','kik','wechat','viber','imessage','facetime','zoom','skype','twitter','threads','youtube','twitch','reddit','pinterest','linkedin','cashapp','venmo','zelle','paypal','onlyfans','fansly','patreon','linktree','beacons'];
const PLATFORM_RE = new RegExp('\\b(' + PLATFORMS.join('|') + ')\\b', 'i');
// spaced/punctuated spellings of long platform names, e.g. "w h a t s a p p"
const COMPACT_PLATFORMS = ['whatsapp','telegram','instagram','snapchat','facebook','messenger','tiktok','discord','linktree','onlyfans','cashapp','facetime','imessage'];
export const DELETED_NOTICE = "Message deleted: contact details and other platforms aren't allowed here.";
export function checkContact(text) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t)) return {blocked:true, reason:'email address'};
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|app|link|gg)\b)/i.test(t)) return {blocked:true, reason:'link'};
  if (/\bx\.com\b/i.test(lower)) return {blocked:true, reason:'other platform mention'};
  if (PLATFORM_RE.test(lower)) return {blocked:true, reason:'other platform mention'};
  const compact = lower.replace(/[^a-z]/g, '');
  for (const name of COMPACT_PLATFORMS) if (compact.includes(name)) return {blocked:true, reason:'other platform mention'};
  if (/(^|\s)@[a-z0-9_.]{3,}/i.test(t)) return {blocked:true, reason:'social handle'};
  const digitRuns = t.match(/\+?[\d][\d\s().-]{5,}\d/g) || [];
  for (const r of digitRuns) { if ((r.match(/\d/g)||[]).length >= 7) return {blocked:true, reason:'phone number (digits)'}; }
  const tokens = lower.replace(/[^a-z\s-]/g,' ').split(/[\s-]+/).filter(Boolean);
  let run = 0, maxRun = 0;
  for (const tok of tokens) { if (tok in WORDS) { run++; maxRun = Math.max(maxRun, run); } else run = 0; }
  if (maxRun >= 7) return {blocked:true, reason:'phone number (spelled out)'};
  const mixed = lower.match(/(\b\d\b|\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)[\s,-]*/g) || [];
  if (mixed.join(' ').split(/\s+/).filter(Boolean).length >= 10) return {blocked:true, reason:'phone number (mixed)'};
  return {blocked:false};
}
// Crisis language (owner order Dec 18 2026, Batch 1): when a sender uses
// self-harm language, the message is still delivered (unless the contact
// filter deletes it), the message is admin-flagged, and the SENDER instantly
// sees a gentle card with 988/emergency help. No diagnosis or counselling.
// Patterns are first-person / explicit so everyday phrases do NOT trigger:
// "this traffic is killing me", "die laughing", "kill time", "dead tired"
// must stay silent. Mirrored client-side in static/app.js (checkCrisisClient);
// the server also returns crisis:true so the card shows even if lists differ.
export const CRISIS_REASON = 'crisis language — redirect to 988/emergency';
const CRISIS_PATTERNS = [
  /\bkill(ing)? myself\b/,
  /\bend(ing)? my (own )?life\b/,
  /\btak(e|ing) my own life\b/,
  /\bsuicid(e|al)\b/,
  /\b(want|wishing|wish) (to die|i (was|were) dead)\b/,
  /\bwant(ed)? to die\b/,
  /\bwanna die\b/,
  /\bdon'?t want to (live|be alive)\b/,
  /\bdo not want to (live|be alive)\b/,
  /\bhurt(ing)? myself\b/,
  /\bharm(ing)? myself\b/,
  /\bself[-\s]?harm(ing)?\b/,
  /\bno reason to live\b/,
  /\bnothing to live for\b/,
  /\bbetter off dead\b/,
  /\bbetter off without me\b/,
  /\bend(ing)? it all(?![-\w])/,
  /\bwant to end it\b/,
  /\bcan'?t go on(?!\s+stage\b)/,
  /\bcan ?not go on(?!\s+stage\b)/,
];
export function crisisCheck(text) {
  const t = String(text || '').toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/\s+/g, ' ');
  return CRISIS_PATTERNS.some((re) => re.test(t));
}
// "hotel" alone is everyday travel talk ("Staying in the hotel" was
// false-flagged Dec 22 2026) — only flag it with invitation/meetup context:
// come/meet/join me at a hotel, my hotel room, book a hotel for us, etc.
const FLAG_PATTERNS = [
  [/\b(sex|sexual|nude|naked|horny|kiss me|sleep with|affair with me|be my (girl|boy)friend|date me|meet me|come over)\b/i,'romantic/sexual language'],
  [/\b((come|meet|join|visit|see) (me |us )?(at|in|to) (the |my |a |this )?hotel|my hotel room|hotel room (tonight|with me|for us)|(book|get) (a |the )?hotel( room)? (for us|together|tonight)|spend the night (with me|at (the |my )?hotel)|hotel (with me|tonight(?=\?)))\b/i,'romantic/sexual language'],
  [/\b(therapy|therapist|counsell?ing|diagnos|depression treatment|mental health treatment|heal you|healing)\b/i,'therapy/healing claim'],
  [/\b(send money|gift card|wire transfer|crypto|bitcoin|investment opportunity|guaranteed returns)\b/i,'possible scam'],
];
export function flagCheck(text){
  if (crisisCheck(text)) return CRISIS_REASON;
  for (const [re,reason] of FLAG_PATTERNS) if (re.test(text)) return reason;
  return null;
}

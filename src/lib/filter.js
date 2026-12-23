// Contact-info filter (owner order Dec 18 2026, context audit Dec 22 2026):
// emails, phone numbers (digits, spaced, spelled-out, mixed), links and
// social handles are clear contact details and are blocked with no context
// needed. Distinctive platform names are likewise blocked on mention.
// Ambiguous everyday words that are also platform names (snap, signal,
// zoom, threads, messenger, discord, ig/fb/insta, beacons) are blocked only
// with contact/platform context ("snap me", "on signal", "zoom call",
// "messenger bag" / "traffic signal" / "zoom in" pass). Deliberately
// spaced spellings ("w h a t s a p p") are evasion and always blocked.
// Blocked text is deleted immediately: never delivered, never stored as a
// message; callers log reason/context/user only, with NO excerpt/content.
const WORDS = {zero:0,oh:0,o:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
const CLEAR_PLATFORMS = ['whatsapp','telegram','snapchat','instagram','facebook','tiktok','kik','wechat','viber','imessage','facetime','skype','twitter','youtube','twitch','reddit','pinterest','linkedin','cashapp','venmo','zelle','paypal','onlyfans','fansly','patreon','linktree'];
const CLEAR_PLATFORM_RE = new RegExp('\\b(' + CLEAR_PLATFORMS.join('|') + ')\\b', 'i');
const AMBIGUOUS_PLATFORMS = ['snap','insta','ig','fb','signal','threads','zoom','messenger','discord','beacons'];
const AMBIGUOUS = AMBIGUOUS_PLATFORMS.join('|');
const AMBIGUOUS_CONTEXT_RE = new RegExp(
  '\\b(?:on|via|through|add me on|message me on|msg me on|dm me on|find me on|join(?: me| us)? on|my|join my)\\s+(?:the\\s+)?(?:' + AMBIGUOUS + ')\\b' +
  '|\\b(?:snap|signal|zoom)\\s+me\\b' +
  '|\\b(?:' + AMBIGUOUS + ')\\s+(?:handle|username|account|link|page|server|profile)\\b' +
  '|\\bzoom\\s+(?:call|meeting|link)\\b' +
  '|\\bjoin\\s+(?:my\\s+)?discord\\b', 'i');
// spaced/punctuated spellings of platform names, e.g. "w h a t s a p p",
// "whats-app" — a separator between every letter is deliberate evasion.
const SPACED_PLATFORMS = [...CLEAR_PLATFORMS, 'snap','signal','threads','zoom','messenger','discord','beacons'];
const SPACED_PLATFORM_RES = SPACED_PLATFORMS.map((name) =>
  new RegExp('\\b' + name.split('').join('[\\s._-]+') + '\\b', 'i'));
// compact (all punctuation/spaces removed) catches "whatsappme" style
// run-ons of distinctive names only — ambiguous words are excluded so
// "discord in the marriage" / "messenger bag" cannot trip it.
const COMPACT_PLATFORMS = ['whatsapp','telegram','instagram','snapchat','facebook','tiktok','linktree','onlyfans','cashapp','facetime','imessage'];
export const DELETED_NOTICE = "Message deleted: contact details and other platforms aren't allowed here.";
export function checkContact(text) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t)) return {blocked:true, reason:'email address'};
  // Links are clear contact details; our own domain is not outside contact.
  const linkText = t.replace(/https?:\/\/(?:www\.)?cuteyea\.com\S*/gi, ' ')
    .replace(/\b(?:www\.)?cuteyea\.com\b/gi, ' ');
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|app|link|gg)\b)/i.test(linkText)) return {blocked:true, reason:'link'};
  if (/\bx\.com\b/i.test(lower)) return {blocked:true, reason:'other platform mention'};
  if (CLEAR_PLATFORM_RE.test(lower)) return {blocked:true, reason:'other platform mention'};
  if (AMBIGUOUS_CONTEXT_RE.test(lower)) return {blocked:true, reason:'other platform mention'};
  for (const re of SPACED_PLATFORM_RES) if (re.test(lower)) return {blocked:true, reason:'other platform mention'};
  const compact = lower.replace(/[^a-z]/g, '');
  for (const name of COMPACT_PLATFORMS) if (compact.includes(name)) return {blocked:true, reason:'other platform mention'};
  // @handle is a clear social handle; plain place/time words after @ are not.
  const handle = t.match(/(?:^|\s)@([a-z0-9_.]{3,})/i);
  if (handle && !/^(home|work|school|church|office|noon|night|once|last|first|all|the|you|me)$/i.test(handle[1]))
    return {blocked:true, reason:'social handle'};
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
// Crisis language (owner order Dec 18 2026, Batch 1; context audit Dec 22):
// when a sender uses self-harm language, the message is still delivered
// (unless the contact filter deletes it), the message is admin-flagged, and
// the SENDER instantly sees a gentle card with 988/emergency help. No
// diagnosis or counselling. Patterns are first-person / explicit so
// everyday phrases do NOT trigger: "this traffic is killing me", "die
// laughing", "kill time", "dead tired", "suicide prevention walk",
// "can't go on vacation", "hurt myself at the gym" must stay silent.
// Mirrored client-side in static/app.js (checkCrisisClient); the server
// also returns crisis:true so the card shows even if lists differ.
export const CRISIS_REASON = 'crisis language — redirect to 988/emergency';
const CRISIS_PATTERNS = [
  /\bkill(ing)? myself\b/,
  /\bend(ing)? my (own )?life\b/,
  /\btak(e|ing) my own life\b/,
  /\bsuicid(e|al)\b(?!\s+(prevention|awareness|education|walk|news|article|book|movie|song)\b)/,
  /\b(want|wishing|wish) (to die|i (was|were) dead)\b/,
  /\bwant(ed)? to die\b/,
  /\bwanna die\b/,
  /\bdon'?t want to (live|be alive)\b/,
  /\bdo not want to (live|be alive)\b/,
  /\bhurt(ing)? myself\b(?!\s+(at|in the|on the|on a|while|playing|lifting|running|working|by accident|accidentally)\b)/,
  /\bharm(ing)? myself\b/,
  /\bself[-\s]?harm(ing)?\b(?!\s+(prevention|awareness|education)\b)/,
  /\bno reason to live\b/,
  /\bnothing to live for\b/,
  /\bbetter off dead\b/,
  /\bbetter off without me\b/,
  /\bend(ing)? it all(?![-\w])/,
  /\bwant to end it\b/,
  /\bcan'?t go on(?!\s+(stage|vacation|holiday|tour|the trip|a trip|the tour|the ride|the show|the programme|the program)\b)/,
  /\bcan ?not go on(?!\s+(stage|vacation|holiday|tour|the trip|a trip|the tour|the ride|the show|the programme|the program)\b)/,
];
export function crisisCheck(text) {
  const t = String(text || '').toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/\s+/g, ' ');
  return CRISIS_PATTERNS.some((re) => re.test(t));
}
// Flag patterns (context audit Dec 22 2026): a bare everyday word never
// flags. "hotel" alone is travel talk ("Staying in the hotel" was
// false-flagged) — only invitation/meetup context flags. Likewise bare
// sex/sexual/nude/naked (sex education, naked eye, nude lipstick),
// therapy/therapist/counselling/healing (own appointment, healing from
// surgery), and crypto/bitcoin/gift card/wire transfer (news, birthday,
// bank errand) need solicitation/offer/pitch context. Explicit invitations
// and pitches (kiss me, date me, be my girlfriend, sleep with me,
// guaranteed returns) are clear with no extra context.
const FLAG_PATTERNS = [
  [/\b(kiss me|sleep with me|affair with me|be my (girl|boy)friend|date me|meet me|make love to me|hook up with me|turn me on)\b/i,'romantic/sexual language'],
  [/\bcome over( to (my|mine)| for| tonight| now| later| this evening|\s*[?!.]*$)/i,'romantic/sexual language'],
  [/\b((have|want|wanna|let'?s have) sex|sex (with me|with you|tonight)|send( me)? (nudes?|naked)|nude (pic|pics|photo|photos|selfie|selfies)|naked (pic|pics|photo|photos|selfie|selfies)|get naked|be naked( with me| for me)?|sexual (with me|chat|messages?|content|favou?rs?)|horny(?!\s+toad\b))\b/i,'romantic/sexual language'],
  [/^\s*(sex|nudes?)\s*[?!.]*$/i,'romantic/sexual language'],
  [/\b((come|meet|join|visit|see) (me |us )?(at|in|to) (the |my |a |this )?hotel|my hotel room|hotel room (tonight|with me|for us)|(book|get) (a |the )?hotel( room)? (for us|together|tonight)|spend the night (with me|at (the |my )?hotel)|hotel (with me|tonight(?=\?)))\b/i,'romantic/sexual language'],
  [/\b((i can|let me|i will|i'?ll) (heal|counsel|diagnose|treat) you|(therapy|counsell?ing|healing) (with me|from me|sessions? with me)|(i|we) (offer|provide) (therapy|counsell?ing|healing|diagnosis|treatment)|my (therapy|healing|counsell?ing) sessions?|diagnose you|(depression|mental health) treatment (with me|from me))\b/i,'therapy/healing claim'],
  [/\b(send me money|send money to me|(send|buy|get) (me|us) (a |the )?gift cards?|(send|buy|get) (a |the )?gift cards? (for me|to me)|gift card codes?|(send|make) (a |the )?wire transfer to me|wire me|wire transfer to me|send (me )?(crypto|bitcoin)|invest(ing)? in (crypto|bitcoin) with me|(crypto|bitcoin) investment|double your (crypto|bitcoin|money)|investment opportunity|guaranteed returns)\b/i,'possible scam'],
  [/^\s*(please )?send money\s*[!.]*$/i,'possible scam'],
];
export function flagCheck(text){
  if (crisisCheck(text)) return CRISIS_REASON;
  for (const [re,reason] of FLAG_PATTERNS) if (re.test(text)) return reason;
  return null;
}

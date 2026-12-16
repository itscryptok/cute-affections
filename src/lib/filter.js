// Contact-info filter: blocks phone numbers (digits, spaced, spelled-out),
// emails, links and social handles in DMs and posts. Attempts are logged by callers.
const WORDS = {zero:0,oh:0,o:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
export function checkContact(text) {
  const t = String(text || '');
  const lower = t.toLowerCase();
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t)) return {blocked:true, reason:'email address'};
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|app|link|gg)\b)/i.test(t)) return {blocked:true, reason:'link'};
  if (/\b(whatsapp|telegram|signal|snapchat|instagram|insta|facebook|messenger|tiktok|discord|kik|wechat|viber|imessage|facetime|zoom|skype)\b/i.test(lower) && /\b(me|my|on|at|add|find|message|text|call|dm)\b/i.test(lower))
    return {blocked:true, reason:'outside-contact handle'};
  if (/(^|\s)@[a-z0-9_.]{3,}/i.test(t) && /\b(insta|snap|tiktok|telegram|whatsapp|handle|username)\b/i.test(lower))
    return {blocked:true, reason:'social handle'};
  // digits, spaced/punctuated digits: 7+ digits in a run
  const digitRuns = t.match(/\+?[\d][\d\s().-]{5,}\d/g) || [];
  for (const r of digitRuns) { if ((r.match(/\d/g)||[]).length >= 7) return {blocked:true, reason:'phone number (digits)'}; }
  // spelled-out numbers: 7+ number-words in sequence (allow separators)
  const tokens = lower.replace(/[^a-z\s-]/g,' ').split(/[\s-]+/).filter(Boolean);
  let run = 0, maxRun = 0;
  for (const tok of tokens) { if (tok in WORDS) { run++; maxRun = Math.max(maxRun, run); } else run = 0; }
  if (maxRun >= 7) return {blocked:true, reason:'phone number (spelled out)'};
  // mixed digit+word sequences e.g. "555 five five five 1234"
  const mixed = lower.match(/(\b\d\b|\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)[\s,-]*/g) || [];
  if (mixed.join(' ').split(/\s+/).filter(Boolean).length >= 10) return {blocked:true, reason:'phone number (mixed)'};
  return {blocked:false};
}
const FLAG_PATTERNS = [
  [/\b(sex|sexual|nude|naked|horny|kiss me|sleep with|affair with me|be my (girl|boy)friend|date me|meet me|hotel|come over)\b/i,'romantic/sexual language'],
  [/\b(therapy|therapist|counsell?ing|diagnos|depression treatment|mental health treatment|heal you|healing)\b/i,'therapy/healing claim'],
  [/\b(kill myself|suicide|self[- ]harm|end my life|want to die)\b/i,'crisis language — redirect to 988/emergency'],
  [/\b(send money|gift card|wire transfer|crypto|bitcoin|investment opportunity|guaranteed returns)\b/i,'possible scam'],
];
export function flagCheck(text){ for (const [re,reason] of FLAG_PATTERNS) if (re.test(text)) return reason; return null; }

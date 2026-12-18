// Surprise check-in templates + schedule parsing (Batch 4, Dec 18 2026).
// Pure module (no DB imports) so it is unit-testable with plain node --test;
// src/lib/checkins.js re-exports these for the API routes.

// Seeded template catalog (12): platonic check-ins + gentle jokes.
// No romance, no therapy, no contact details — every template passes the
// contact filter and crisis check (unit-tested).
export const CHECKIN_TEMPLATES = [
  { id: 'checkin-morning', kind: 'CHECKIN', label: 'Morning hello',
    body: 'Good morning, friend. Just checking in — how are you, really? Whatever today holds, I am cheering for you from here.' },
  { id: 'checkin-small-win', kind: 'CHECKIN', label: 'Small win',
    body: 'Surprise check-in: name one small win from this week, however tiny. I will celebrate it with you — small faithful steps count.' },
  { id: 'checkin-water', kind: 'CHECKIN', label: 'Water & stretch',
    body: 'Friendly assignment from your CAF: drink a glass of water, stretch your shoulders, and take three slow breaths. That is the whole task.' },
  { id: 'checkin-gratitude', kind: 'CHECKIN', label: 'Gratitude prompt',
    body: 'Gratitude prompt: what is one ordinary moment at home this week that you are quietly thankful for? Diary it here when you have a minute.' },
  { id: 'checkin-evening', kind: 'CHECKIN', label: 'Evening wind-down',
    body: 'Evening check-in. The day asked a lot of you, and you showed up for your family anyway. Rest well tonight — you are noticed and appreciated.' },
  { id: 'checkin-kind-word', kind: 'CHECKIN', label: 'Kind word at home',
    body: 'Little idea for today: tell your partner one specific kind thing you noticed about them this week. Then come tell me how it landed.' },
  { id: 'checkin-proud', kind: 'CHECKIN', label: 'Proud of you',
    body: 'Just so you hear it from someone today: staying faithful and kind when affection feels quiet is real strength. I am proud of you, friend.' },
  { id: 'joke-coffee', kind: 'JOKE', label: 'Coffee joke',
    body: 'A little joke for your day: why did the coffee file a police report? It got mugged. Hope that earned at least a small smile.' },
  { id: 'joke-scarecrow', kind: 'JOKE', label: 'Scarecrow joke',
    body: 'Joke delivery: why did the scarecrow win an award? Because he was outstanding in his field. You are outstanding in yours too, by the way.' },
  { id: 'joke-calendar', kind: 'JOKE', label: 'Calendar joke',
    body: 'Quick one: why are calendars so popular? Because their days are numbered. Unlike my check-ins — those keep coming, friend.' },
  { id: 'joke-plant', kind: 'JOKE', label: 'Plant joke',
    body: 'Why did the houseplant go to the party? To branch out. Consider this your reminder to branch out a little this week too — a walk counts.' },
  { id: 'joke-bicycle', kind: 'JOKE', label: 'Bicycle joke',
    body: 'Why could the bicycle not stand up by itself? It was two-tired. Rest up tonight, friend — even bicycles need a stand sometimes.' },
];

export function templateById(id) {
  return CHECKIN_TEMPLATES.find((t) => t.id === id) || null;
}

const MAX_SCHEDULE_MS = 90 * 864e5;
// Validate a requested schedule instant (ISO string, already UTC from the
// composer). Returns {date} or {error}. Pure — unit-tested.
export function parseScheduledFor(value, now = new Date()) {
  if (value == null || value === '') return { date: null };
  const date = new Date(value);
  if (isNaN(date)) return { error: 'That schedule time is not a valid date/time.' };
  if (date.getTime() < now.getTime() - 60e3) {
    return { error: 'That time is already past — pick a future time, or send now.' };
  }
  if (date.getTime() - now.getTime() > MAX_SCHEDULE_MS) {
    return { error: 'Please schedule within the next 90 days.' };
  }
  return { date };
}


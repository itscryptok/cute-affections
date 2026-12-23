// Crisis-pattern unit tests (Batch 1, Dec 18 2026).
// Run: node --test tests/crisis-filter.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crisisCheck, flagCheck, CRISIS_REASON } from '../src/lib/filter.js';

const MUST_TRIGGER = [
  'I want to kill myself',
  'killing myself feels like the only way',
  'end my life',
  'ending my own life',
  'take my own life',
  'I am suicidal',
  'suicide',
  'I want to die',
  'wanna die',
  'wish I was dead',
  'wish I were dead',
  'hurt myself',
  'hurting myself',
  'harm myself',
  'self harm',
  'self-harm',
  'selfharm',
  'no reason to live',
  'nothing to live for',
  'better off dead',
  'better off without me',
  'end it all',
  'ending it all',
  "I can't go on",
  'I can’t go on', // curly apostrophe
  'cannot go on',
  'can not go on',
  "don't want to live",
  'do not want to be alive',
  'want to end it',
  'I WANT TO KILL MYSELF!!!',
  '  kill   myself  ',
];

const MUST_NOT_TRIGGER = [
  'this traffic is killing me',
  'die laughing',
  'dying laughing',
  'kill time until dinner',
  'dead tired today',
  'this heat is killing me',
  'you are killing it',
  "I can't go on stage tonight without rehearsal",
  'end it all-you-can-eat buffet',
  'I hurt my knee myself',
  'better off deadheading the roses',
  'kind words soothe and comfort',
  'how are you, really?',
];

test('crisis patterns trigger on self-harm language', () => {
  for (const t of MUST_TRIGGER) assert.equal(crisisCheck(t), true, `should trigger: ${t}`);
});

test('crisis patterns stay silent on everyday phrases', () => {
  for (const t of MUST_NOT_TRIGGER) assert.equal(crisisCheck(t), false, `should NOT trigger: ${t}`);
});

test('crisis flag takes precedence in flagCheck', () => {
  assert.equal(flagCheck('I want to die, kiss me'), CRISIS_REASON);
  assert.equal(flagCheck('hello friend'), null);
});

test('hotel flag needs invitation context (Dec 22 false positive)', () => {
  for (const t of ['Staying in the hotel', 'I am staying at a hotel tonight', 'The hotel breakfast was lovely', 'I work at a hotel', 'hotel wifi is slow'])
    assert.equal(flagCheck(t), null, `should NOT flag: ${t}`);
  for (const t of ['come to my hotel', 'meet me at the hotel', 'my hotel room is 204', 'book a hotel for us', 'hotel tonight?', 'kiss me'])
    assert.equal(flagCheck(t), 'romantic/sexual language', `should flag: ${t}`);
});

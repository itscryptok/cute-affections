import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAccount, countRealSignups, placeholdersShouldHide,
  visibleInDirectory, placeholderState, REAL_SIGNUP_HIDE_THRESHOLD,
} from '../src/lib/placeholder.js';

const real = (n) => Array.from({ length: n }, (_, i) => ({
  handle: `person_${i}`, email: `person${i}@example.com`, role: i % 2 ? 'CAF' : 'CLIENT', status: 'ACTIVE',
}));

test('classify: placeholder/host/demo/qa/admin excluded, human counted', () => {
  assert.equal(classifyAccount({ handle: 'grace_notes', placeholder: true, email: 'grace_notes@demo.local' }), 'placeholder');
  assert.equal(classifyAccount({ handle: 'cuteyea_host', email: 'cuteyea_host@cuteyea.com' }), 'host');
  assert.equal(classifyAccount({ handle: 'faithful_heart', email: 'faithful_heart@demo.local' }), 'demo');
  assert.equal(classifyAccount({ handle: 'd20_online_cgckxe', email: 'x@example.com' }), 'qa');
  assert.equal(classifyAccount({ handle: 'd19_cafa_43f451', email: 'x@example.com' }), 'qa');
  assert.equal(classifyAccount({ handle: 'qa_verify_12200545', email: 'itscryptok+cuteyea-verify-test@gmail.com' }), 'qa');
  assert.equal(classifyAccount({ handle: 'admin', role: 'ADMIN', email: 'admin@cuteaffections.local' }), 'admin');
  assert.equal(classifyAccount({ handle: 'real_person', email: 'real@example.com', role: 'CAF' }), 'human');
});

test('threshold: visible at 19 real, hide at 20 real (30 total incl 10 placeholders)', () => {
  assert.equal(REAL_SIGNUP_HIDE_THRESHOLD, 20);
  assert.equal(placeholdersShouldHide(19, false), false);
  assert.equal(placeholdersShouldHide(20, false), true);
  assert.equal(placeholdersShouldHide(25, false), true);
});

test('hidden once stays hidden even if real count drops', () => {
  assert.equal(placeholdersShouldHide(3, true), true);
  assert.equal(visibleInDirectory(
    { placeholder: true, placeholderHiddenAt: new Date(), status: 'ACTIVE' }, { hidden: false }), false);
});

test('count: 10 placeholders + QA/demo/host/admin never inflate real count', () => {
  const users = [
    ...real(19),
    ...Array.from({ length: 10 }, (_, i) => ({ handle: `sample_${i}`, placeholder: true, status: 'ACTIVE', email: `s${i}@demo.local` })),
    { handle: 'qa_x', email: 'qa@example.com', status: 'ACTIVE' },
    { handle: 'cuteyea_host', email: 'h@cuteyea.com', status: 'ACTIVE' },
    { handle: 'gone', email: 'gone@example.com', status: 'DELETED' },
  ];
  assert.equal(countRealSignups(users), 19);
  assert.equal(countRealSignups([...users, ...real(1).map((u) => ({ ...u, handle: 'twentieth', email: 't@example.com' }))]), 20);
});

test('placeholderState stamps hiddenAt once at threshold, permanent after', async () => {
  const mkDb = (users) => ({
    user: {
      findMany: async () => users,
      updateMany: async ({ data }) => {
        let n = 0;
        for (const u of users) if (u.placeholder && !u.placeholderHiddenAt) { u.placeholderHiddenAt = data.placeholderHiddenAt; n++; }
        return { count: n };
      },
    },
  });
  const samples = Array.from({ length: 10 }, (_, i) => ({
    handle: `sample_${i}`, placeholder: true, placeholderHiddenAt: null, status: 'ACTIVE', email: `s${i}@demo.local`,
  }));
  const users = [...real(19), ...samples];
  let st = await placeholderState(mkDb(users));
  assert.equal(st.realCount, 19); assert.equal(st.hidden, false);
  assert.equal(samples.every((s) => !s.placeholderHiddenAt), true);
  users.push({ handle: 'twentieth', email: 't@example.com', role: 'CLIENT', status: 'ACTIVE' });
  st = await placeholderState(mkDb(users));
  assert.equal(st.realCount, 20); assert.equal(st.hidden, true); assert.ok(st.hiddenAt);
  assert.equal(samples.every((s) => s.placeholderHiddenAt), true);
  // Count drops below threshold later: still hidden, stamp unchanged.
  const stamp = samples[0].placeholderHiddenAt;
  st = await placeholderState(mkDb([...real(2), ...samples]));
  assert.equal(st.hidden, true);
  assert.equal(samples[0].placeholderHiddenAt, stamp);
});

test('directory visibility: real always, sample until hidden', () => {
  const sample = { placeholder: true, placeholderHiddenAt: null, status: 'ACTIVE' };
  assert.equal(visibleInDirectory(sample, { hidden: false }), true);
  assert.equal(visibleInDirectory(sample, { hidden: true }), false);
  assert.equal(visibleInDirectory({ placeholder: false, status: 'ACTIVE' }, { hidden: true }), true);
});

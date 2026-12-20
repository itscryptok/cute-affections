import test from 'node:test'; import assert from 'node:assert';
// activity.js imports Prisma db; role/state helpers are pure.
process.env.DATABASE_URL ||= 'postgresql://u:p@localhost:5432/x?schema=public';
const { activityRole, activityState } = await import('../src/lib/activity.js');
test('roles', () => {
  assert.equal(activityRole({kind:'ANON'}), 'Guest');
  assert.equal(activityRole({userId:'1',role:'CLIENT',handle:'a'}), 'Friend');
  assert.equal(activityRole({userId:'1',role:'CAF',handle:'a'}), 'CAF');
  assert.equal(activityRole({userId:'1',role:'CAF',handle:'cuteyea_host'}), 'Host');
});
test('states', () => {
  assert.equal(activityState({state:'WAITING',wantsChat:true}), 'waiting');
  assert.equal(activityState({state:'CHATTING',currentChatId:'c'}), 'in-chat');
  assert.equal(activityState({state:'OFFLINE'}), 'left');
  assert.equal(activityState({state:'IDLE'}), 'browsing');
});

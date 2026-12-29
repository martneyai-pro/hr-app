import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let server;
let db;
let boss;
let ana;
let ben;
const PASSWORD = 'test-password';
async function call(method, path, body, { cookie } = boss) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const addPerson = async (name, role = 'employee') => {
  const email = `${name}@example.com`;
  const { id } = (await call('POST', '/employees', { name, email })).body;
  await call('PUT', `/employees/${id}/login`, { role, password: PASSWORD });
  return { id, cookie: (await call('POST', '/login', { email, password: PASSWORD }, { cookie: '' })).cookie };
};
// 2026-03-05 is a Thursday, so the default dates hold 3 weekdays and a weekend.
const ask = (who, changes, as = who) => call('POST', '/leave',
  { employeeId: who.id, type: 'Vacation', from: '2026-03-05', to: '2026-03-09', reason: 'Trip', ...changes }, as);
const decide = (id, approve, as = boss, reason) => call('POST', `/leave/${id}`, { approve, reason }, as);
const cancel = (id, as = boss) => call('POST', `/leave/${id}/cancel`, undefined, as);
const list = async (as = boss, query = '') => (await call('GET', `/leave${query}`, undefined, as)).body;
const attendance = () => db.prepare('SELECT date, status, note FROM attendance ORDER BY date').all().map((r) => ({ ...r }));
const record = (who, date, status, note = '') => call('PUT', '/attendance', { employeeId: who.id, date, status, note });

before(async () => {
  db = openDb(':memory:');
  server = createApp(db, { now: () => new Date('2026-03-02T09:00:00') }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(() => server.close());
beforeEach(async () => {
  db.exec('DELETE FROM users; DELETE FROM attendance; DELETE FROM employees;');
  boss = { cookie: (await call('POST', '/setup', { email: 'boss@example.com', password: PASSWORD }, { cookie: '' })).cookie };
  ana = await addPerson('ana');
  ben = await addPerson('ben');
  await call('PUT', `/employees/${ana.id}/schedule`,
    { from: '2026-01-01', start: '08:00', end: '17:00', breakMinutes: 60, days: [1, 2, 3, 4, 5] });
});

test('approved leave fills working days only', async () => {
  assert.equal((await call('GET', `/leave/days?employeeId=${ana.id}&from=2026-03-05&to=2026-03-09`, undefined, ana)).body.days, 3);
  const { id } = (await ask(ana)).body;
  assert.deepEqual(attendance(), []);
  assert.equal((await call('GET', '/daily')).body.pendingLeave, 1);
  assert.equal((await decide(id, true)).status, 204);
  assert.deepEqual(attendance(), ['2026-03-05', '2026-03-06', '2026-03-09'].map((date) => ({ date, status: 'leave', note: 'Vacation leave' })));
  assert.equal((await decide(id, false)).status, 409);
  const { pending, decided } = await list(ana);
  assert.deepEqual([pending.length, decided[0].status, decided[0].days, decided[0].canCancel], [0, 'approved', 3, false]);
  assert.equal((await call('GET', '/daily')).body.pendingLeave, 0);
});

test('without a schedule every day counts', async () => {
  await ask(ben);
  assert.equal((await list(ben)).pending[0].days, 5);
});

test('declining keeps attendance and shows the reason', async () => {
  const { id } = (await ask(ana)).body;
  assert.equal((await decide(id, false, boss, 'Too busy')).status, 204);
  assert.deepEqual(attendance(), []);
  const [r] = (await list(ana)).decided;
  assert.deepEqual([r.status, r.decision, 'decidedBy' in r], ['declined', 'Too busy', false]);
  assert.equal((await ask(ana)).status, 201); // may ask again
});

test('a day at work stops the whole approval', async () => {
  const { id } = (await ask(ana)).body;
  await record(ana, '2026-03-06', 'present');
  const res = await decide(id, true);
  assert.equal(res.status, 409);
  assert.match(res.body.error, /2026-03-06/);
  assert.deepEqual(attendance().map((r) => r.status), ['present']);
  assert.equal((await list()).pending.length, 1);
});

test('cancelling approved leave restores attendance, except days changed since', async () => {
  await record(ana, '2026-03-05', 'absent', 'No call');
  const { id } = (await ask(ana)).body;
  await decide(id, true);
  await record(ana, '2026-03-09', 'present');
  assert.equal((await cancel(id, ana)).status, 403);
  assert.equal((await cancel(id)).status, 204);
  assert.deepEqual(attendance(), [
    { date: '2026-03-05', status: 'absent', note: 'No call' }, { date: '2026-03-09', status: 'present', note: '' }]);
  assert.equal((await cancel(id)).status, 409);
});

test('employees see, request and cancel only their own leave', async () => {
  const { id } = (await ask(ana)).body;
  assert.equal((await list(ben)).pending.length, 0);
  assert.equal((await ask(ana, {}, ben)).status, 403);
  assert.equal((await call('GET', `/leave/days?employeeId=${ana.id}&from=2026-03-05&to=2026-03-09`, undefined, ben)).status, 403);
  assert.equal((await cancel(id, ben)).status, 404);
  assert.equal((await decide(id, true, ana)).status, 403);
  assert.equal((await cancel(id, ana)).status, 204);
  assert.equal((await decide(id, true)).status, 409);
});

test('HR/Admin files for others but decides their own only when alone', async () => {
  assert.equal((await ask(ana, {}, boss)).status, 201);
  const cara = await addPerson('cara', 'hr');
  const { id } = (await ask(cara)).body;
  assert.equal((await list(cara)).pending.find((r) => r.id === id).canDecide, false);
  assert.equal((await decide(id, true, cara)).status, 403);
  db.exec("DELETE FROM users WHERE email = 'boss@example.com'");
  assert.equal((await decide(id, true, cara)).status, 204);
});

test('history holds approved leave only, and employees see just their own', async () => {
  const { id } = (await ask(ana)).body;
  const other = (await ask(ben, { from: '2027-02-01', to: '2027-02-01' })).body.id;
  const history = async (as) => (await call('GET', '/leave/history', undefined, as)).body.leaves;
  const view = (leaveId, as) => call('GET', `/leave/${leaveId}`, undefined, as);
  assert.deepEqual(await history(), []);
  assert.equal((await view(id)).status, 404); // still waiting
  await decide(id, true);
  await decide(other, true);
  assert.deepEqual((await history()).map((r) => r.id), [other, id]); // newest first, any year
  const [mine, ...rest] = await history(ana);
  assert.deepEqual([mine.id, rest.length, 'decidedBy' in mine], [id, 0, false]);
  const { body } = await view(id);
  assert.deepEqual([body.name, body.reason, body.decidedBy, body.today], ['ana', 'Trip', 'boss@example.com', '2026-03-02']);
  assert.deepEqual(body.dates, ['2026-03-05', '2026-03-06', '2026-03-09']);
  assert.ok(body.decidedAt);
  assert.equal('decidedBy' in (await view(id, ana)).body, false);
  assert.equal((await view(id, ben)).status, 404);
  assert.equal((await view('x')).status, 404);
  assert.equal((await call('GET', '/leave/history', undefined, { cookie: '' })).status, 401);
  await cancel(id);
  assert.deepEqual([(await history(ana)).length, (await view(id)).status], [0, 404]);
});

test('overlapping and invalid requests are rejected', async () => {
  await ask(ana);
  assert.equal((await ask(ana, { from: '2026-03-09', to: '2026-03-10' })).status, 409);
  assert.equal((await ask(ana, { from: '2026-03-10', to: '2026-03-10' })).status, 201);
  assert.equal((await ask(ben)).status, 201); // someone else's dates do not matter
  for (const bad of [{ type: 'Other' }, { from: 'x' }, { from: '2026-04-02', to: '2026-04-01' }, { to: '2027-03-06' }, { reason: ' ' },
    { from: '2026-03-14', to: '2026-03-15' }]) { // the last is a weekend
    assert.equal((await ask(ana, bad)).status, 400, JSON.stringify(bad));
  }
  await call('PATCH', `/employees/${ana.id}`, { active: false });
  assert.equal((await ask(ana, { from: '2026-05-04', to: '2026-05-04' }, boss)).status, 409);
});

test('decided leave is listed by year, pending leave always', async () => {
  const { id } = (await ask(ana, { from: '2026-12-31', to: '2027-01-01' })).body;
  assert.equal((await list(ana, '?year=2030')).pending.length, 1);
  await decide(id, true);
  const counts = await Promise.all(['', '?year=2027', '?year=2028'].map(async (q) => (await list(ana, q)).decided.length));
  assert.deepEqual(counts, [1, 1, 0]);
  assert.equal((await call('GET', '/leave?year=x')).status, 400);
});

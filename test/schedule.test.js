import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let clock;
let server;
let db;
let id;
let cookie = '';
async function call(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const SHIFT = { from: '2026-03-01', start: '08:00', end: '17:00', breakMinutes: 60, days: [1, 2, 3, 4, 5] };
const schedule = (changes) => call('PUT', `/employees/${id}/schedule`, { ...SHIFT, ...changes });
const attend = (date, status, checkIn) => call('PUT', '/attendance', { employeeId: id, date, status, checkIn });
const checkIn = async (when) => {
  clock = new Date(when);
  return (await call('POST', '/attendance/check-in', { employeeId: id })).body.status;
};
const page = async () => (await call('GET', `/employees/${id}?month=2026-03`)).body;
const deduction = async () => {
  await call('PUT', `/employees/${id}/salary`, { amount: '22000' }); // 1000 a day
  return (await call('POST', '/payslips', { employeeId: id, month: '2026-03' })).body.items;
};

before(async () => {
  clock = new Date('2026-03-02T09:00:00');
  db = openDb(':memory:');
  server = createApp(db, { now: () => clock }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  cookie = (await call('POST', '/setup', { email: 'boss@example.com', password: 'test-password' })).cookie;
});
after(() => server.close());
beforeEach(async () => {
  clock = new Date('2026-03-02T09:00:00');
  db.exec('DELETE FROM attendance; DELETE FROM payslips; DELETE FROM salaries; DELETE FROM employees;');
  id = (await call('POST', '/employees', { name: 'Ana', email: 'ana@example.com' })).body.id;
});

test('check-in follows the schedule, and rest days are never late', async () => {
  assert.equal((await schedule()).status, 200);
  assert.equal(await checkIn('2026-03-02T08:00:00'), 'present');
  assert.equal(await checkIn('2026-03-03T08:01:00'), 'late');
  await schedule({ from: '2026-03-06', start: '13:00', end: '22:00' });
  assert.equal(await checkIn('2026-03-06T12:55:00'), 'present');
  assert.equal(await checkIn('2026-03-07T14:00:00'), 'present'); // Saturday
  assert.deepEqual((await page()).attendance.map((r) => r.lateMinutes), [0, 0, 1, 0]);
});

test('each late day is deducted by the schedule it had', async () => {
  await attend('2026-03-02', 'late', '09:30'); // default: 30 of 480 minutes
  await schedule({ from: '2026-03-03' });
  await attend('2026-03-03', 'late', '09:00'); // 60 of 480
  await schedule({ from: '2026-03-10', start: '10:00', end: '14:00', breakMinutes: 0 });
  await attend('2026-03-10', 'late', '10:30'); // 30 of 240
  await attend('2026-03-14', 'late', '12:00'); // Saturday, a rest day
  assert.deepEqual(await deduction(), [
    { kind: 'deduction', label: 'Tardiness (120 min late)', amount: 6250 + 12500 + 12500, tardiness: true }]);
});

test('recorded days are updated only when asked, and only those the schedule covers', async () => {
  await schedule({ from: '2026-03-09', start: '09:00', end: '18:00' });
  await attend('2026-02-27', 'present', '08:30');
  await attend('2026-03-02', 'present', '08:30');
  await attend('2026-03-03', 'leave');
  await attend('2026-03-09', 'present', '08:30');
  const statuses = () => db.prepare('SELECT status FROM attendance ORDER BY date').all().map((r) => r.status);
  await schedule();
  assert.deepEqual(statuses(), ['present', 'present', 'leave', 'present']);
  await schedule({ recheck: true });
  assert.deepEqual(statuses(), ['present', 'late', 'leave', 'present']);
});

test('a schedule can be replaced and removed', async () => {
  await schedule();
  await schedule({ start: '07:00', days: [6, 1, 1] });
  assert.deepEqual((await page()).schedules, [{ from: '2026-03-01', start: '07:00', end: '17:00', breakMinutes: 60, days: '16' }]);
  assert.equal((await call('DELETE', `/employees/${id}/schedule/2026-03-01`)).status, 204);
  assert.equal((await call('DELETE', `/employees/${id}/schedule/2026-03-01`)).status, 404);
  assert.deepEqual((await page()).schedules, []);
});

test('invalid schedules are rejected', async () => {
  for (const bad of [{ from: 'x' }, { start: '' }, { end: '25:00' }, { end: '08:00' }, { breakMinutes: 540 }, { breakMinutes: -1 },
    { breakMinutes: '60' }, { days: [] }, { days: [7] }, { days: '12' }, { recheck: 'yes' }]) {
    assert.equal((await schedule(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await page()).schedules, []);
});

test('the daily page gives the start time each day is judged by, or none on a rest day', async () => {
  const start = async (date) => (await call('GET', `/daily?date=${date}`)).body.attendance[0].start;
  await schedule({ from: '2026-03-03' });
  assert.equal(await start('2026-03-02'), '09:00'); // before the schedule: the default
  assert.equal(await start('2026-03-03'), '08:00');
  assert.equal(await start('2026-03-07'), null); // Saturday
});

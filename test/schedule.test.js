import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  assert.deepEqual((await page()).schedules, [{ from: '2026-03-01', start: '07:00', end: '17:00', breakMinutes: 60, days: '16', hours: {} }]);
  assert.equal((await call('DELETE', `/employees/${id}/schedule/2026-03-01`)).status, 204);
  assert.equal((await call('DELETE', `/employees/${id}/schedule/2026-03-01`)).status, 404);
  assert.deepEqual((await page()).schedules, []);
});

test('invalid schedules are rejected', async () => {
  for (const bad of [{ from: 'x' }, { start: '' }, { end: '25:00' }, { end: '08:00' }, { breakMinutes: 540 }, { breakMinutes: -1 },
    { breakMinutes: '60' }, { days: [] }, { days: [7] }, { days: '12' }, { recheck: 'yes' },
    { hours: null }, { hours: { 6: { start: '08:00', end: '12:00', breakMinutes: 0 } } }, { hours: { 5: null } }, { hours: { 5: { start: '08:00' } } },
    { hours: { 5: { start: '12:00', end: '08:00', breakMinutes: 0 } } }]) {
    assert.equal((await schedule(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await page()).schedules, []);
});

test('each working day can have its own hours', async () => {
  const friday = { start: '10:00', end: '14:00', breakMinutes: 0 };
  const { body } = await schedule({ hours: { 1: { start: '08:00', end: '17:00', breakMinutes: 60 }, 5: friday } });
  assert.deepEqual(body[0].hours, { 5: friday }); // Monday is the same as the rest
  assert.equal(await checkIn('2026-03-05T09:00:00'), 'late'); // Thursday, 60 of 480 minutes
  assert.equal(await checkIn('2026-03-06T10:00:00'), 'present');
  await attend('2026-03-13', 'late', '10:30'); // Friday, 30 of 240
  assert.equal(await checkIn('2026-03-07T12:00:00'), 'present'); // Saturday, a rest day
  const start = async (date) => (await call('GET', `/daily?date=${date}`)).body.attendance[0].start;
  assert.deepEqual([await start('2026-03-05'), await start('2026-03-06'), await start('2026-03-07')], ['08:00', '10:00', null]);
  assert.equal((await deduction())[0].amount, 12500 + 12500);
  await schedule({ recheck: true }); // the same hours every day again
  assert.deepEqual((await page()).schedules[0].hours, {});
  assert.equal((await page()).attendance.find((r) => r.date === '2026-03-06').lateMinutes, 120);
});

test('a night shift ends the next day', async () => {
  const night = { start: '17:00', end: '01:00', breakMinutes: 0 };
  assert.equal((await schedule(night)).status, 200);
  assert.equal((await schedule({ start: '09:00', end: '05:00' })).status, 400); // 5 PM typed as 5 AM
  const checkOut = async (when) => {
    clock = new Date(when);
    return call('POST', '/attendance/check-out', { employeeId: id });
  };
  const open = async () => (await call('GET', '/daily')).body.attendance[0].openShift;
  assert.equal(await checkIn('2026-03-02T17:30:00'), 'late');
  assert.equal(await open(), null);
  clock = new Date('2026-03-03T01:05:00');
  assert.equal(await open(), '17:30');
  assert.equal((await call('POST', '/attendance/check-in', { employeeId: id })).status, 409);
  const { status, body } = await checkOut('2026-03-03T01:05:00');
  assert.deepEqual([status, body.date, body.check_out], [200, '2026-03-02', '01:05']);
  assert.equal(await open(), null);
  assert.equal((await checkOut('2026-03-03T01:06:00')).status, 409);
  assert.equal(await checkIn('2026-03-03T17:00:00'), 'present');
  // Forgotten: too late to check out, so the next shift can start and HR fills in the time.
  assert.equal((await checkOut('2026-03-04T05:01:00')).status, 409);
  assert.equal(await checkIn('2026-03-04T17:00:00'), 'present');
  const fix = (date) => call('PUT', '/attendance', { employeeId: id, date, status: 'present', checkIn: '17:00', checkOut: '01:00' });
  assert.equal((await fix('2026-03-03')).status, 200);
  assert.equal((await fix('2026-02-27')).status, 400); // before the night schedule
  assert.equal((await deduction())[0].amount, 6250); // 30 of 480 minutes
});

test('a database from before hours per day keeps its schedules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hr-'));
  const path = join(dir, 'hr.db');
  try {
    let old = openDb(path);
    old.exec(`ALTER TABLE schedules DROP COLUMN hours;
      INSERT INTO employees (id, name, email) VALUES (1, 'Ana', 'ana@example.com');
      INSERT INTO schedules VALUES (1, '2026-03-01', '08:00', '17:00', 60, '12345');`);
    old.close();
    old = openDb(path);
    assert.deepEqual({ ...old.prepare('SELECT start_time, days, hours FROM schedules').get() }, { start_time: '08:00', days: '12345', hours: '{}' });
    old.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the daily page gives the start time each day is judged by, or none on a rest day', async () => {
  const start = async (date) => (await call('GET', `/daily?date=${date}`)).body.attendance[0].start;
  await schedule({ from: '2026-03-03' });
  assert.equal(await start('2026-03-02'), '09:00'); // before the schedule: the default
  assert.equal(await start('2026-03-03'), '08:00');
  assert.equal(await start('2026-03-07'), null); // Saturday
});

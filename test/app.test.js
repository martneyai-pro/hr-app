import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let clock;
let server;
let db;
const at = (hhmm) => { clock = new Date(`2026-03-02T${hhmm}:00`); };
async function call(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}
const add = async (name) => (await call('POST', '/employees', { name, email: `${name}@example.com` })).body.id;

before(async () => {
  db = openDb(':memory:');
  server = createApp(db, { now: () => clock }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(() => server.close());
beforeEach(() => {
  db.exec('DELETE FROM attendance; DELETE FROM daily_info; DELETE FROM employees;');
  at('09:00');
});

test('check-in is on time at the cutoff and late after it', async () => {
  const [a, b] = [await add('ana'), await add('ben')];
  assert.equal((await call('POST', '/attendance/check-in', { employeeId: a })).body.status, 'present');
  at('09:01');
  assert.equal((await call('POST', '/attendance/check-in', { employeeId: b })).body.status, 'late');
  assert.equal((await call('POST', '/attendance/check-in', { employeeId: b })).status, 409);
});

test('check-out requires a check-in and happens once', async () => {
  const employeeId = await add('ana');
  assert.equal((await call('POST', '/attendance/check-out', { employeeId })).status, 409);
  await call('POST', '/attendance/check-in', { employeeId });
  at('17:30');
  assert.equal((await call('POST', '/attendance/check-out', { employeeId })).body.check_out, '17:30');
  assert.equal((await call('POST', '/attendance/check-out', { employeeId })).status, 409);
});

test('corrections overwrite the day and are validated', async () => {
  const employeeId = await add('ana');
  const base = { employeeId, date: '2026-03-01' };
  await call('PUT', '/attendance', { ...base, status: 'present', checkIn: '08:00', checkOut: '16:00' });
  await call('PUT', '/attendance', { ...base, status: 'leave', note: 'Vacation' });
  const day = (await call('GET', '/daily?date=2026-03-01')).body;
  assert.equal(day.summary.leave, 1);
  assert.equal(day.attendance[0].checkIn, null);
  for (const bad of [{ status: 'x' }, { status: 'absent', checkIn: '08:00' },
    { status: 'present', checkIn: '10:00', checkOut: '09:00' }, { status: 'present', date: '2026-02-30' }]) {
    assert.equal((await call('PUT', '/attendance', { ...base, ...bad })).status, 400);
  }
});

test('inactive employees leave today but keep their history', async () => {
  const id = await add('ana');
  await call('PUT', '/attendance', { employeeId: id, date: '2026-03-01', status: 'present' });
  await call('PATCH', `/employees/${id}`, { active: false });
  assert.equal((await call('GET', '/daily')).body.summary.total, 0);
  assert.equal((await call('GET', '/daily?date=2026-03-01')).body.summary.total, 1);
});

test('duplicate emails are rejected', async () => {
  await add('ana');
  assert.equal((await call('POST', '/employees', { name: 'A', email: 'ANA@example.com' })).status, 409);
});

test('daily information belongs to its date and can be removed', async () => {
  const { id } = (await call('POST', '/daily-info', { date: '2026-03-02', title: 'Fire drill' })).body;
  assert.equal((await call('GET', '/daily')).body.info.length, 1);
  assert.equal((await call('GET', '/daily?date=2026-03-03')).body.info.length, 0);
  assert.equal((await call('DELETE', `/daily-info/${id}`)).status, 204);
  assert.equal((await call('GET', '/daily')).body.info.length, 0);
});

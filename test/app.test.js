import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

let clock;
let server;
let db;
const at = (hhmm) => { clock = new Date(`2026-03-02T${hhmm}:00`); };
let hrCookie;
const PASSWORD = 'test-password';
async function call(method, path, body, cookie = hrCookie) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const login = (email, password = PASSWORD) => call('POST', '/login', { email, password }, '');
const addLogin = async (name, role = 'employee') => {
  const id = await add(name);
  assert.equal((await call('PUT', `/employees/${id}/login`, { role, password: PASSWORD })).status, 204);
  return { id, cookie: (await login(`${name}@example.com`)).cookie };
};
const add = async (name) => (await call('POST', '/employees', { name, email: `${name}@example.com` })).body.id;

before(async () => {
  db = openDb(':memory:');
  server = createApp(db, { now: () => clock }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(() => server.close());
beforeEach(async () => {
  db.exec('DELETE FROM users; DELETE FROM attendance; DELETE FROM daily_info; DELETE FROM monthly_info; DELETE FROM employees;');
  at('09:00');
  const res = await call('POST', '/setup', { email: 'boss@example.com', password: PASSWORD }, '');
  assert.equal(res.status, 201);
  hrCookie = res.cookie;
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

test('monthly information shows every day of its month and can be edited and removed', async () => {
  const titles = async (date, cookie) => (await call('GET', `/daily?date=${date}`, undefined, cookie)).body.monthly.map((i) => i.title);
  const notice = { month: '2026-03', title: 'Audit month', body: 'Keep receipts' };
  const created = await call('POST', '/monthly-info', notice);
  assert.equal(created.status, 201);
  const path = `/monthly-info/${created.body.id}`;
  for (const date of ['2026-03-01', '2026-03-15', '2026-03-31']) assert.deepEqual(await titles(date), ['Audit month']);
  for (const date of ['2026-02-28', '2026-04-01', '2025-03-15']) assert.deepEqual(await titles(date), []);
  const { cookie } = await addLogin('ana');
  assert.deepEqual(await titles('2026-03-15', cookie), ['Audit month']); // employees can read it

  for (const bad of [{ month: '2026-13' }, { month: '2026-3' }, { month: undefined }, { title: ' ' }, { body: 'x'.repeat(5001) }]) {
    assert.equal((await call('POST', '/monthly-info', { ...notice, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal((await call('PUT', path, { ...notice, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('PUT', path, { month: '2026-04', title: 'Moved', body: '' })).status, 200);
  assert.deepEqual(await titles('2026-03-15'), []);
  assert.deepEqual(await titles('2026-04-30'), ['Moved']);
  assert.equal((await call('DELETE', path)).status, 204);
  assert.deepEqual(await titles('2026-04-30'), []);
  assert.equal((await call('DELETE', path)).status, 404);
  assert.equal((await call('PUT', path, notice)).status, 404);
});

test('setup works once and the session reports the role', async () => {
  assert.equal((await call('POST', '/setup', { email: 'x@example.com', password: PASSWORD }, '')).status, 409);
  assert.deepEqual((await call('GET', '/session')).body,
    { user: { email: 'boss@example.com', role: 'hr', name: null, employeeId: null }, setup: false, setupCode: false });
  assert.equal((await call('GET', '/session', undefined, '')).body.user, null);
});

const HR_ONLY = [['GET', '/employees'], ['POST', '/employees'], ['PATCH', '/employees/1'],
  ['PUT', '/employees/1/login'], ['PUT', '/attendance'], ['POST', '/daily-info'], ['DELETE', '/daily-info/1'],
  ['POST', '/monthly-info'], ['PUT', '/monthly-info/1'], ['DELETE', '/monthly-info/1'],
  ['GET', '/detail-requests'], ['POST', '/detail-requests/1'],
  ['GET', '/payroll'], ['PUT', '/employees/1/salary'], ['PUT', '/employees/1/schedule'], ['DELETE', '/employees/1/schedule/2026-03-01'], ['POST', '/payslips'],
  ['GET', '/payslips/1'], ['PUT', '/payslips/1'], ['DELETE', '/payslips/1']];

test('signed-out callers get 401 everywhere', async () => {
  for (const [method, path] of [...HR_ONLY, ['GET', '/daily'], ['POST', '/attendance/check-in'],
    ['POST', '/attendance/check-out'], ['POST', '/password'],
    ['GET', '/details'], ['POST', '/details'], ['POST', '/details/request']]) {
    assert.equal((await call(method, path, undefined, '')).status, 401, `${method} ${path}`);
  }
});

test('employees are limited to their own attendance', async () => {
  const other = await add('ben');
  const { id, cookie } = await addLogin('ana');
  for (const [method, path] of HR_ONLY) {
    assert.equal((await call(method, path, undefined, cookie)).status, 403, `${method} ${path}`);
  }
  for (const path of ['/attendance/check-in', '/attendance/check-out']) {
    assert.equal((await call('POST', path, { employeeId: other }, cookie)).status, 403);
    assert.ok((await call('POST', path, { employeeId: id }, cookie)).status < 300);
  }
  const day = (await call('GET', '/daily', undefined, cookie)).body;
  assert.deepEqual(day.attendance.map((r) => r.employeeId), [id]);
  assert.equal(day.summary, null);
});

test('sign-in checks the password, and signing out ends the session', async () => {
  assert.equal((await login('boss@example.com', 'wrong-password')).status, 401);
  assert.equal((await login('nobody@example.com')).status, 401);
  const { cookie } = await login('BOSS@example.com');
  assert.equal((await call('GET', '/daily', undefined, cookie)).status, 200);
  await call('POST', '/logout', undefined, cookie);
  assert.equal((await call('GET', '/daily', undefined, cookie)).status, 401);
});

test('repeated wrong passwords are blocked for a while', async () => {
  await addLogin('guess');
  for (let i = 0; i < 10; i++) assert.equal((await login('guess@example.com', 'wrong-password')).status, 401);
  assert.equal((await login('guess@example.com')).status, 429);
  at('09:15');
  assert.equal((await login('guess@example.com')).status, 204);
});

test('sessions expire after 7 days', async () => {
  clock = new Date('2026-03-09T09:00:00');
  assert.equal((await call('GET', '/daily')).status, 401);
});

test('password resets, removed logins and deactivation cut access at once', async () => {
  const { id, cookie } = await addLogin('ana');
  const put = (body) => call('PUT', `/employees/${id}/login`, body);
  await put({ role: 'employee', password: 'another-password' });
  assert.equal((await call('GET', '/daily', undefined, cookie)).status, 401);
  assert.equal((await login('ana@example.com')).status, 401);
  const second = (await login('ana@example.com', 'another-password')).cookie;
  await call('PATCH', `/employees/${id}`, { active: false });
  assert.equal((await call('GET', '/daily', undefined, second)).status, 401);
  assert.equal((await login('ana@example.com', 'another-password')).status, 401);
  await call('PATCH', `/employees/${id}`, { active: true });
  assert.equal((await put({ role: 'none' })).status, 204);
  assert.equal((await call('GET', '/daily', undefined, second)).status, 401);
  assert.equal((await put({ role: 'employee' })).status, 400);
});

test('users change their own password with the current one', async () => {
  const { cookie } = await addLogin('ana');
  const change = (current, password) => call('POST', '/password', { current, password }, cookie);
  assert.equal((await change('wrong-password', 'new-password')).status, 400);
  assert.equal((await change(PASSWORD, 'short')).status, 400);
  assert.equal((await change(PASSWORD, 'new-password')).status, 204);
  assert.equal((await login('ana@example.com', 'new-password')).status, 204);
});

test('HR added as an employee keeps one login and cannot lock themself out', async () => {
  const id = await add('boss');
  assert.equal((await call('GET', '/session')).body.user.name, 'boss');
  assert.equal((await call('PUT', `/employees/${id}/login`, { role: 'none' })).status, 409);
  assert.equal((await call('PATCH', `/employees/${id}`, { active: false })).status, 409);
});

test('an employee page shows one month, to HR and that employee only', async () => {
  const other = await add('ben');
  const { id, cookie } = await addLogin('ana');
  for (const date of ['2026-02-28', '2026-03-01', '2026-03-31']) {
    await call('PUT', '/attendance', { employeeId: id, date, status: 'present' });
  }
  await call('PUT', '/attendance', { employeeId: other, date: '2026-03-01', status: 'absent' });
  const page = (await call('GET', `/employees/${id}`, undefined, cookie)).body;
  assert.equal(page.employee.email, 'ana@example.com');
  assert.deepEqual(page.attendance.map((r) => r.date), ['2026-03-31', '2026-03-01']);
  assert.deepEqual(page.summary, { present: 2, late: 0, absent: 0, leave: 0 });
  assert.equal((await call('GET', `/employees/${id}?month=2026-02`)).body.attendance.length, 1);
  assert.equal((await call('GET', `/employees/${id}?month=2026-13`)).status, 400);
  assert.equal((await call('GET', `/employees/${other}`, undefined, cookie)).status, 403);
  assert.equal((await call('GET', `/employees/${id}`, undefined, '')).status, 401);
  assert.equal((await call('GET', '/employees/99999')).status, 404);
});

test('the verse stays the same all day and changes the next day', async () => {
  const verse = async (query = '') => (await call('GET', `/daily${query}`)).body.verse;
  at('00:00');
  const first = await verse();
  assert.ok(first.reference && first.text);
  at('23:59');
  assert.deepEqual(await verse(), first);
  assert.deepEqual(await verse('?date=2026-01-15'), first); // always today's, whichever day is open
  clock = new Date('2026-03-03T00:00:00');
  assert.notDeepEqual(await verse(), first);
});

const DETAILS = {
  phone: '0917 123 4567', birthDate: '1995-05-20', address: '1 Sample Street', civilStatus: 'Single',
  emergencyName: 'Sample Contact', emergencyPhone: '+63 917 765 4321',
};

test('employees save their details once, and changes wait for HR', async () => {
  const { id, cookie } = await addLogin('ana');
  const mine = async () => (await call('GET', '/details', undefined, cookie)).body;
  const ask = (changes) => call('POST', '/details/request', { ...DETAILS, ...changes }, cookie);
  assert.deepEqual(await mine(), { details: null, request: null });
  assert.equal((await ask({ phone: '0999 999 9999' })).status, 409); // nothing saved yet
  assert.equal((await call('POST', '/details', DETAILS, cookie)).status, 201);
  assert.equal((await call('POST', '/details', { ...DETAILS, phone: '0999 999 9999' }, cookie)).status, 409);
  assert.equal((await ask({})).status, 400); // no difference
  assert.equal((await ask({ phone: '0999 999 9999' })).status, 201);
  assert.equal((await ask({ phone: '0888 888 8888' })).status, 409); // one at a time
  assert.deepEqual((await mine()).details, DETAILS);
  assert.equal((await call('GET', '/daily')).body.pendingRequests, 1);

  const [request] = (await call('GET', '/detail-requests')).body;
  assert.equal(request.data.phone, '0999 999 9999');
  assert.equal((await call('POST', `/detail-requests/${request.id}`, { approve: true }, cookie)).status, 403);
  assert.equal((await call('POST', `/detail-requests/${request.id}`, {})).status, 400);
  assert.equal((await call('POST', `/detail-requests/${request.id}`, { approve: true })).status, 204);
  assert.equal((await call('POST', `/detail-requests/${request.id}`, { approve: false })).status, 409);
  assert.equal((await mine()).details.phone, '0999 999 9999');
  assert.equal((await call('GET', `/employees/${id}`)).body.details.phone, '0999 999 9999');
});

test('birthdays of the month are listed by day, without the birth year', async () => {
  const people = {};
  for (const [name, birthDate] of [['ana', '1995-05-20'], ['ben', '1988-05-03'], ['cara', '2000-02-29'], ['dan', '1990-05-10']]) {
    people[name] = await addLogin(name);
    assert.equal((await call('POST', '/details', { ...DETAILS, birthDate }, people[name].cookie)).status, 201);
  }
  await add('eve'); // no details yet
  await call('PATCH', `/employees/${people.dan.id}`, { active: false });
  const birthdays = async (date, cookie) => (await call('GET', `/daily?date=${date}`, undefined, cookie)).body.birthdays;
  const may = [{ name: 'ben', day: '05-03' }, { name: 'ana', day: '05-20' }];
  for (const cookie of [hrCookie, people.cara.cookie]) assert.deepEqual(await birthdays('2026-05-15', cookie), may);
  assert.deepEqual(await birthdays('2027-02-01'), [{ name: 'cara', day: '02-29' }]);
  assert.deepEqual(await birthdays('2026-06-01'), []);
});

test('a declined change leaves the details alone and can be sent again', async () => {
  const { cookie } = await addLogin('ana');
  await call('POST', '/details', DETAILS, cookie);
  await call('POST', '/details/request', { ...DETAILS, address: 'Elsewhere' }, cookie);
  const [{ id }] = (await call('GET', '/detail-requests')).body;
  await call('POST', `/detail-requests/${id}`, { approve: false, reason: 'Need proof' });
  const { details, request } = (await call('GET', '/details', undefined, cookie)).body;
  assert.deepEqual(details, DETAILS);
  assert.deepEqual([request.status, request.reason], ['declined', 'Need proof']);
  assert.equal((await call('POST', '/details/request', { ...DETAILS, address: 'Elsewhere' }, cookie)).status, 201);
  assert.equal((await call('POST', '/detail-requests/99999', { approve: true })).status, 404);
});

test('details are validated and need an employee login', async () => {
  const { cookie } = await addLogin('ana');
  for (const bad of [{ phone: 'abc' }, { phone: '123' }, { birthDate: '2026-03-03' }, { birthDate: '1995-02-30' },
    { address: ' ' }, { civilStatus: 'Other' }, { emergencyName: '' }, { emergencyPhone: '' }]) {
    assert.equal((await call('POST', '/details', { ...DETAILS, ...bad }, cookie)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('POST', '/details', DETAILS)).status, 409); // HR login without an employee record
});

test('the monthly tardiness is only ever your own, for HR/Admin too', async () => {
  const ana = await addLogin('ana');
  const ben = await addLogin('ben');
  const late = (employeeId, date, checkIn) => call('PUT', '/attendance', { employeeId, date, status: 'late', checkIn });
  await late(ben.id, '2026-03-10', '09:30');
  await late(ben.id, '2026-03-03', '09:15');
  await late(ben.id, '2026-03-04'); // no check-in time
  await late(ben.id, '2026-02-27', '10:00'); // another month
  await call('PUT', '/attendance', { employeeId: ana.id, date: '2026-03-03', status: 'present', checkIn: '09:20' });
  const tardiness = async (cookie) => (await call('GET', '/daily?date=2026-03-15', undefined, cookie)).body.tardiness;
  assert.deepEqual(await tardiness(ben.cookie), { minutes: 45, days: [
    { date: '2026-03-03', minutes: 15 }, { date: '2026-03-04', minutes: 0 }, { date: '2026-03-10', minutes: 30 }] });
  assert.deepEqual(await tardiness(ana.cookie), { minutes: 0, days: [] });
  const cara = await addLogin('cara', 'hr');
  assert.deepEqual(await tardiness(cara.cookie), { minutes: 0, days: [] });
  assert.equal(await tardiness(), null); // an HR login without an employee
});

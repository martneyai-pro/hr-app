import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';

const month = '2026-03';
let server;
let db;
let employeeId;
let cookie = '';
async function call(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : null, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const setSalary = (amount) => call('PUT', `/employees/${employeeId}/salary`, { amount });
const create = () => call('POST', '/payslips', { employeeId, month });

before(async () => {
  db = openDb(':memory:');
  server = createApp(db, { now: () => new Date('2026-03-02T09:00:00') }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  cookie = (await call('POST', '/setup', { email: 'boss@example.com', password: 'test-password' })).cookie;
});
after(() => server.close());
beforeEach(async () => {
  db.exec('DELETE FROM attendance; DELETE FROM payslips; DELETE FROM salaries; DELETE FROM employees;');
  employeeId = (await call('POST', '/employees', { name: 'Ana', email: 'ana@example.com' })).body.id;
});

test('a payslip needs a salary and exists once per month', async () => {
  assert.equal((await create()).status, 409);
  await setSalary('1500.50');
  const slip = await create();
  assert.equal(slip.status, 201);
  assert.equal(slip.body.net, 150050);
  assert.equal((await create()).status, 409);
});

test('net pay is exact and totals add up', async () => {
  await setSalary('1000.10');
  const { id } = (await create()).body;
  const items = [{ kind: 'addition', label: 'Bonus', amount: '0.20' }, { kind: 'deduction', label: 'Advance', amount: '100.30' }];
  assert.equal((await call('PUT', `/payslips/${id}`, { base: '1000.10', items })).body.net, 90000);
  const payroll = (await call('GET', '/payroll')).body;
  assert.equal(payroll.month, month);
  assert.deepEqual(payroll.totals, { payslips: 1, base: 100010, additions: 20, deductions: 10030, net: 90000 });
  assert.equal((await call('GET', '/payroll?month=2026-04')).body.totals.payslips, 0);
});

test('salary changes do not alter existing payslips', async () => {
  await setSalary('1000');
  const { id } = (await create()).body;
  await setSalary('2000');
  assert.equal((await call('GET', `/payslips/${id}`)).body.base, 100000);
});

test('invalid payslip changes are rejected and leave it untouched', async () => {
  await setSalary('100');
  const { id } = (await create()).body;
  const item = { kind: 'addition', label: 'Bonus', amount: '5' };
  await call('PUT', `/payslips/${id}`, { base: '100', items: [item] });
  for (const bad of [{ base: '-1', items: [] }, { base: '1.234', items: [] }, { base: '100' },
    { base: '100', items: [{ ...item, kind: 'x' }] }, { base: '100', items: [{ ...item, label: '' }] },
    { base: '100', items: [{ ...item, amount: '0' }] }, { base: '100', items: [{ ...item, kind: 'deduction', amount: '100.01' }] }]) {
    assert.equal((await call('PUT', `/payslips/${id}`, bad)).status, 400);
  }
  assert.equal((await call('GET', `/payslips/${id}`)).body.net, 10500);
  assert.equal((await setSalary('abc')).status, 400);
});

test('removing a payslip removes its items and allows a new one', async () => {
  await setSalary('100');
  const { id } = (await create()).body;
  await call('PUT', `/payslips/${id}`, { base: '100', items: [{ kind: 'addition', label: 'Bonus', amount: '5' }] });
  assert.equal((await call('DELETE', `/payslips/${id}`)).status, 204);
  assert.equal((await call('GET', `/payslips/${id}`)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payslip_items').get().n, 0);
  assert.equal((await create()).body.net, 10000);
});

test('salaries are not exposed by the employee list or page', async () => {
  await setSalary('100');
  assert.ok(!JSON.stringify((await call('GET', `/employees/${employeeId}`)).body).includes('10000'));
  assert.ok(!('salary' in (await call('GET', '/employees')).body[0]));
});

const attend = (date, status, checkIn) => call('PUT', '/attendance', { employeeId, date, status, checkIn });

test('late check-ins are deducted when a payslip is created', async () => {
  await setSalary('22000'); // 1000 a day, 125 an hour
  await attend('2026-03-02', 'late', '09:30');
  await attend('2026-03-03', 'late', '10:15');
  await attend('2026-03-04', 'present', '09:45'); // excused by HR
  await attend('2026-03-05', 'late'); // no time to count from
  await attend('2026-02-27', 'late', '12:00'); // another month
  const slip = (await create()).body;
  assert.deepEqual(slip.items, [{ kind: 'deduction', label: 'Tardiness (105 min late)', amount: 21875, tardiness: true }]);
  assert.equal(slip.net, 2200000 - 21875);
});

test('a late day deducts at most one day of pay', async () => {
  await setSalary('22000');
  await attend('2026-03-02', 'late', '23:00');
  assert.equal((await create()).body.deductions, 100000);
});

test('tardiness is recalculated on request and stays marked after saving', async () => {
  await setSalary('22000');
  const { id, items } = (await create()).body;
  assert.deepEqual(items, []);
  const recalculate = async (base) => (await call('GET', `/payslips/${id}/tardiness?base=${base}`));
  assert.equal((await recalculate('22000')).body.item, null);
  await attend('2026-03-02', 'late', '10:00');
  assert.equal((await call('GET', `/payslips/${id}`)).body.deductions, 0);
  const { item } = (await recalculate('44000')).body;
  assert.equal(item.amount, 25000);
  assert.equal((await recalculate('x')).status, 400);
  const saved = await call('PUT', `/payslips/${id}`, { base: '44000', items: [{ ...item, amount: '250.00' }] });
  assert.deepEqual(saved.body.items, [item]);
});

test('a database from before tardiness deductions is upgraded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hr-'));
  const path = join(dir, 'hr.db');
  try {
    let old = openDb(path);
    old.exec('ALTER TABLE payslip_items DROP COLUMN tardiness');
    old.close();
    old = openDb(path);
    assert.deepEqual(old.prepare('SELECT tardiness FROM payslip_items').all(), []);
    old.close();
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('employees see their own net salary for each month of the year, and nobody else\'s', async () => {
  const hrCookie = cookie;
  await setSalary('1000');
  const { id } = (await create()).body;
  await call('PUT', `/payslips/${id}`, { base: '1000', items: [{ kind: 'deduction', label: 'Advance', amount: '100.50' }] });
  await call('POST', '/payslips', { employeeId, month: '2025-12' }); // another year
  const other = (await call('POST', '/employees', { name: 'Ben', email: 'ben@example.com' })).body.id;
  const netPayOf = async (loginId, email, query = '') => {
    await call('PUT', `/employees/${loginId}/login`, { role: 'employee', password: 'test-password' });
    try {
      cookie = '';
      cookie = (await call('POST', '/login', { email, password: 'test-password' })).cookie;
      assert.ok(!('netPay' in (await call('GET', '/daily')).body));
      return (await call('GET', `/net-pay${query}`)).body.months;
    } finally {
      cookie = hrCookie;
    }
  };
  const ana = await netPayOf(employeeId, 'ana@example.com');
  assert.deepEqual(ana.map((m) => m.month.slice(5)), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12']);
  assert.deepEqual(ana.filter((m) => m.net !== null), [{ month, net: 89950 }]);
  assert.deepEqual((await netPayOf(employeeId, 'ana@example.com', '?year=2025')).at(-1), { month: '2025-12', net: 100000 });
  assert.equal(await netPayOf(employeeId, 'ana@example.com', '?year=x'), undefined);
  assert.ok((await netPayOf(other, 'ben@example.com')).every((m) => m.net === null));
  assert.equal((await call('GET', '/net-pay')).status, 409); // an HR login without an employee
  db.exec('DELETE FROM users WHERE employee_id IS NOT NULL');
});

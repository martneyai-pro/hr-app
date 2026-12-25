import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tableView } from '../public/table.js';

const rows = [
  { name: 'Cara', department: 'Sales', position: 'Lead', status: 'late', checkIn: '09:30', note: '' },
  { name: 'ana', department: 'Operations', position: 'Driver', status: 'present', checkIn: '08:00', note: '' },
  { name: 'Ben', department: '', position: 'Clerk', status: null, checkIn: null, note: 'New sales hire' },
];
const names = (options) => tableView(rows, options).rows.map((r) => r.name);

test('search needs every word and ignores case', () => {
  assert.deepEqual(names({ search: 'SALES' }), ['Ben', 'Cara']);
  assert.deepEqual(names({ search: ' sales lead ' }), ['Cara']);
  assert.deepEqual(names({ search: 'nobody' }), []);
});

test('status filter includes employees with nothing recorded', () => {
  assert.deepEqual(names({ status: 'late' }), ['Cara']);
  assert.deepEqual(names({ status: 'unrecorded' }), ['Ben']);
});

test('sorting works both ways and keeps blanks last', () => {
  assert.deepEqual(names({}), ['ana', 'Ben', 'Cara']);
  assert.deepEqual(names({ descending: true }), ['Cara', 'Ben', 'ana']);
  assert.deepEqual(names({ sort: 'checkIn' }), ['ana', 'Cara', 'Ben']);
  assert.deepEqual(names({ sort: 'checkIn', descending: true }), ['Cara', 'ana', 'Ben']);
  assert.deepEqual(names({ sort: 'status' }), ['ana', 'Cara', 'Ben']);
  assert.equal(rows[0].name, 'Cara'); // the input is untouched
});

test('pages are split and an out-of-range page is corrected', () => {
  assert.deepEqual(names({ size: 2, page: 2 }), ['Cara']);
  const view = tableView(rows, { size: 2, page: 9 });
  assert.deepEqual([view.page, view.pages, view.total, view.start], [2, 2, 3, 2]);
  const none = tableView([], { page: 3 });
  assert.deepEqual([none.page, none.pages, none.total], [1, 1, 0]);
});

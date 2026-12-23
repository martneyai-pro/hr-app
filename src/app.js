import express from 'express';
import { fileURLToPath } from 'node:url';

const STATUSES = ['present', 'late', 'absent', 'leave'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function parseDate(value) {
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = ok ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'date must be a valid YYYY-MM-DD date');
  }
  return value;
}
function text(value, field, { required = false, max = 200 } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new HttpError(400, `${field} must be text`);
  const s = (value ?? '').trim();
  if (required && !s) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long (max ${max})`);
  return s;
}
function time(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !TIME.test(value)) throw new HttpError(400, `${field} must be HH:MM`);
  return value;
}

/** `lateAfter` is the last on-time check-in (HH:MM); `now` is injectable for tests. */
export function createApp(db, { lateAfter = '09:00', now = () => new Date() } = {}) {
  if (!TIME.test(lateAfter)) throw new Error('LATE_AFTER must be HH:MM');
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50kb' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use((req, _res, next) => { req.body ??= {}; next(); });

  const employee = (id) => {
    const row = Number.isInteger(id) && db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Employee not found');
    return row;
  };
  const record = (id, date) =>
    db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(id, date);

  // Everything needed for one day's screen.
  app.get('/api/daily', (req, res) => {
    const today = localDate(now());
    const date = req.query.date === undefined ? today : parseDate(req.query.date);
    const attendance = db.prepare(`
      SELECT e.id AS employeeId, e.name, e.department, e.position, a.status,
             a.check_in AS checkIn, a.check_out AS checkOut, COALESCE(a.note, '') AS note
      FROM employees e LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = ?
      WHERE e.active = 1 OR a.id IS NOT NULL
      ORDER BY e.name COLLATE NOCASE`).all(date);
    const summary = { total: attendance.length, present: 0, late: 0, absent: 0, leave: 0, unrecorded: 0 };
    for (const row of attendance) summary[row.status ?? 'unrecorded']++;
    const info = db.prepare('SELECT id, title, body FROM daily_info WHERE date = ? ORDER BY id').all(date);
    res.json({ date, today, summary, attendance, info });
  });

  app.get('/api/employees', (_req, res) => {
    res.json(db.prepare('SELECT * FROM employees ORDER BY name COLLATE NOCASE').all());
  });
  app.post('/api/employees', (req, res) => {
    const name = text(req.body.name, 'name', { required: true });
    const email = text(req.body.email, 'email', { required: true });
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'email is not valid');
    if (db.prepare('SELECT 1 FROM employees WHERE email = ?').get(email)) {
      throw new HttpError(409, 'An employee with that email already exists');
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO employees (name, email, department, position) VALUES (?, ?, ?, ?)')
      .run(name, email, text(req.body.department, 'department'), text(req.body.position, 'position'));
    res.status(201).json(employee(Number(lastInsertRowid)));
  });
  // Deactivate rather than delete, so attendance history is kept.
  app.patch('/api/employees/:id', (req, res) => {
    const { id } = employee(Number(req.params.id));
    if (typeof req.body.active !== 'boolean') throw new HttpError(400, 'active must be true or false');
    db.prepare('UPDATE employees SET active = ? WHERE id = ?').run(Number(req.body.active), id);
    res.json(employee(id));
  });

  app.post('/api/attendance/check-in', (req, res) => {
    const e = employee(req.body.employeeId);
    if (!e.active) throw new HttpError(409, 'Employee is inactive');
    const d = now();
    const date = localDate(d);
    const at = localTime(d);
    if (record(e.id, date)) throw new HttpError(409, 'Attendance is already recorded for today');
    db.prepare('INSERT INTO attendance (employee_id, date, status, check_in) VALUES (?, ?, ?, ?)')
      .run(e.id, date, at > lateAfter ? 'late' : 'present', at);
    res.status(201).json(record(e.id, date));
  });
  app.post('/api/attendance/check-out', (req, res) => {
    const e = employee(req.body.employeeId);
    const d = now();
    const date = localDate(d);
    const r = record(e.id, date);
    if (!r?.check_in) throw new HttpError(409, 'Employee has not checked in today');
    if (r.check_out) throw new HttpError(409, 'Employee has already checked out');
    const at = localTime(d);
    if (at < r.check_in) throw new HttpError(409, 'Check-out cannot be before check-in');
    db.prepare('UPDATE attendance SET check_out = ? WHERE id = ?').run(at, r.id);
    res.json(record(e.id, date));
  });
  // HR correction: replaces the record for that employee and day.
  app.put('/api/attendance', (req, res) => {
    const e = employee(req.body.employeeId);
    const date = parseDate(req.body.date);
    const { status } = req.body;
    if (!STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
    const checkIn = time(req.body.checkIn, 'checkIn');
    const checkOut = time(req.body.checkOut, 'checkOut');
    if ((status === 'absent' || status === 'leave') && (checkIn || checkOut)) {
      throw new HttpError(400, `Times cannot be set when status is ${status}`);
    }
    if (checkOut && !checkIn) throw new HttpError(400, 'Check-out needs a check-in');
    if (checkOut && checkOut < checkIn) throw new HttpError(400, 'Check-out cannot be before check-in');
    db.prepare(`INSERT INTO attendance (employee_id, date, status, check_in, check_out, note)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (employee_id, date) DO UPDATE SET status = excluded.status,
        check_in = excluded.check_in, check_out = excluded.check_out, note = excluded.note`)
      .run(e.id, date, status, checkIn, checkOut, text(req.body.note, 'note', { max: 500 }));
    res.json(record(e.id, date));
  });

  app.post('/api/daily-info', (req, res) => {
    const date = parseDate(req.body.date);
    const title = text(req.body.title, 'title', { required: true });
    const body = text(req.body.body, 'body', { max: 5000 });
    const { lastInsertRowid } = db
      .prepare('INSERT INTO daily_info (date, title, body) VALUES (?, ?, ?)').run(date, title, body);
    res.status(201).json({ id: Number(lastInsertRowid), date, title, body });
  });
  app.delete('/api/daily-info/:id', (req, res) => {
    const { changes } = db.prepare('DELETE FROM daily_info WHERE id = ?').run(Number(req.params.id));
    if (!changes) throw new HttpError(404, 'Item not found');
    res.status(204).end();
  });

  app.use('/api', () => { throw new HttpError(404, 'Not found'); });
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });
  return app;
}

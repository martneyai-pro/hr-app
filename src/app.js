import express from 'express';
import { fileURLToPath } from 'node:url';
import { createLimiter, createSessions, hashPassword, sameSecret, verifyPassword } from './auth.js';
import { addLeaveRoutes } from './leave.js';
import { renderPage } from './page.js';
import { addPayrollRoutes } from './payroll.js';
import { addScheduleRoutes, createSchedules } from './schedule.js';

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
function parseMonth(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new HttpError(400, 'month must be a valid YYYY-MM month');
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

function email(value) {
  const s = text(value, 'email', { required: true });
  if (!/^\S+@\S+\.\S+$/.test(s)) throw new HttpError(400, 'email is not valid');
  return s;
}
function newPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new HttpError(400, 'Password must be 8 to 200 characters');
  }
  return value;
}

const CIVIL_STATUSES = ['', 'Single', 'Married', 'Widowed', 'Separated', 'Divorced'];
function phone(value, field) {
  const s = text(value, field, { required: true, max: 30 });
  if (!/^\+?[\d\s()-]+$/.test(s) || s.replace(/\D/g, '').length < 7) {
    throw new HttpError(400, `${field} must be a valid phone number`);
  }
  return s;
}
/** Checks the personal details form. The key order is fixed, so results can be compared as JSON. */
function personalDetails(body, today) {
  const details = {
    phone: phone(body.phone, 'Phone'),
    birthDate: parseDate(body.birthDate),
    address: text(body.address, 'Address', { required: true, max: 500 }),
    civilStatus: text(body.civilStatus, 'Civil status'),
    emergencyName: text(body.emergencyName, 'Emergency contact name', { required: true }),
    emergencyPhone: phone(body.emergencyPhone, 'Emergency contact phone'),
  };
  if (details.birthDate > today) throw new HttpError(400, 'Birth date cannot be in the future');
  if (!CIVIL_STATUSES.includes(details.civilStatus)) throw new HttpError(400, 'Civil status is not valid');
  return details;
}

/**
 * `lateAfter` is the last on-time check-in (HH:MM) and `workHours` the hours per day for employees without
 * a schedule; `workDays` per month sets the pay rate for tardiness deductions; `now` is injectable for tests.
 * `trustProxy` is how many proxies stand in front (0 for none); with any, sign-in needs HTTPS. `setupCode`
 * lets whoever knows it create the first account from another computer.
 */
export function createApp(db, { lateAfter = '09:00', workDays = 22, workHours = 8, currency = '', trustProxy = 0, setupCode = '', now = () => new Date() } = {}) {
  if (!TIME.test(lateAfter)) throw new Error('LATE_AFTER must be HH:MM');
  if (!(workDays > 0 && workDays <= 31)) throw new Error('WORK_DAYS must be more than 0 and at most 31');
  if (!(workHours > 0 && workHours <= 24)) throw new Error('WORK_HOURS must be more than 0 and at most 24');
  if (!(Number.isInteger(trustProxy) && trustProxy >= 0)) throw new Error('TRUST_PROXY must be 0 or the number of proxies');
  if (setupCode && setupCode.length < 16) throw new Error('SETUP_CODE must be at least 16 characters');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy); // so req.ip is the visitor, not the proxy
  app.use(express.json({ limit: '50kb' }));
  const folder = new URL('../public/', import.meta.url);
  app.get(['/', '/index.html'], (_req, res) => { res.set('Cache-Control', 'no-cache').type('html').send(renderPage(folder)); });
  app.use(express.static(fileURLToPath(folder)));
  app.use((req, _res, next) => { req.body ??= {}; next(); });

  const employee = (id) => {
    const row = Number.isInteger(id) && db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Employee not found');
    return row;
  };
  const record = (id, date) =>
    db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(id, date);

  const schedules = createSchedules(db, { lateAfter, workHours });
  const sessions = createSessions(db, now, trustProxy > 0);
  const limiter = createLimiter(now);
  const dummyHash = hashPassword('unused');
  const needsSetup = () => !db.prepare('SELECT 1 FROM users').get();
  const publicUser = ({ email, role, name, employeeId }) => ({ email, role, name: name ?? null, employeeId: employeeId ?? null });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.user = sessions.user(req);
    next();
  });
  app.get('/api/session', (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null, setup: needsSetup(), setupCode: needsSetup() && Boolean(setupCode) });
  });
  // A proxy on this computer also connects from 127.0.0.1, so the address typed in the browser must be local too.
  const fromThisComputer = (req) => trustProxy === 0
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '')
    && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
  // First run only: creates the first HR/Admin, with the setup code if there is one, else only from this computer.
  app.post('/api/setup', async (req, res) => {
    if (setupCode) {
      const { code } = req.body;
      if (!limiter.allow(`setup|${req.ip}`)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
      if (typeof code !== 'string' || !sameSecret(code, setupCode)) throw new HttpError(403, 'Wrong setup code');
    } else if (!fromThisComputer(req)) {
      throw new HttpError(403, 'Set up the first account on the computer running the server, or set SETUP_CODE');
    }
    const address = email(req.body.email);
    const password = newPassword(req.body.password);
    if (!needsSetup()) throw new HttpError(409, 'Setup is already done');
    const hash = await hashPassword(password);
    if (!needsSetup()) throw new HttpError(409, 'Setup is already done');
    const own = db.prepare('SELECT id, active FROM employees WHERE email = ?').get(address);
    if (own && !own.active) throw new HttpError(409, 'That employee is inactive');
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (email, password_hash, role, employee_id) VALUES (?, ?, 'hr', ?)")
      .run(address, hash, own?.id ?? null);
    sessions.start(req, res, Number(lastInsertRowid));
    res.status(201).end();
  });
  app.post('/api/login', async (req, res) => {
    const address = text(req.body.email, 'email', { required: true });
    const { password } = req.body;
    if (typeof password !== 'string' || password.length > 200) throw new HttpError(400, 'password is required');
    const key = `${req.ip}|${address.toLowerCase()}`;
    if (!limiter.allow(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    const find = () => db.prepare(`SELECT u.id, u.password_hash AS hash FROM users u
      LEFT JOIN employees e ON e.id = u.employee_id
      WHERE u.email = ? AND (e.id IS NULL OR e.active = 1)`).get(address);
    const user = find();
    // Always check a hash, so timing does not reveal which emails exist.
    const ok = await verifyPassword(password, user?.hash ?? await dummyHash);
    // Look again: the login may have been reset or removed meanwhile.
    if (!user || !ok || find()?.hash !== user.hash) throw new HttpError(401, 'Wrong email or password');
    limiter.clear(key);
    sessions.start(req, res, user.id);
    res.status(204).end();
  });
  app.post('/api/logout', (req, res) => {
    sessions.end(req, res);
    res.status(204).end();
  });

  // Every route below needs a signed-in user; those marked `hr` need HR/Admin.
  app.use('/api', (req, _res, next) => {
    if (!req.user) throw new HttpError(401, 'Please sign in');
    next();
  });
  const hr = (req, _res, next) => {
    if (req.user.role !== 'hr') throw new HttpError(403, 'Only HR/Admin can do that');
    next();
  };
  // HR may record attendance for anyone, employees only for themselves.
  const attendee = (req) => {
    if (req.user.role !== 'hr' && req.body.employeeId !== req.user.employeeId) {
      throw new HttpError(403, 'You can only record your own attendance');
    }
    return employee(req.body.employeeId);
  };

  app.post('/api/password', async (req, res) => {
    const password = newPassword(req.body.password);
    const { hash } = db.prepare('SELECT password_hash AS hash FROM users WHERE id = ?').get(req.user.id);
    const { current } = req.body;
    if (typeof current !== 'string' || !await verifyPassword(current, hash)) {
      throw new HttpError(400, 'Current password is wrong');
    }
    const { changes } = db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
      .run(await hashPassword(password), req.user.id, hash);
    if (!changes) throw new HttpError(409, 'Your login was changed meanwhile');
    sessions.endAll(req.user.id);
    sessions.start(req, res, req.user.id);
    res.status(204).end();
  });
  // Create, change or remove an employee's login. The password is optional when one exists.
  app.put('/api/employees/:id/login', hr, async (req, res) => {
    const e = employee(Number(req.params.id));
    if (e.id === req.user.employeeId) throw new HttpError(409, 'You cannot change your own access');
    const { role } = req.body;
    if (!['hr', 'employee', 'none'].includes(role)) throw new HttpError(400, 'role must be hr, employee or none');
    if (role === 'none') {
      db.prepare('DELETE FROM users WHERE employee_id = ?').run(e.id);
      return res.status(204).end();
    }
    const hash = req.body.password ? await hashPassword(newPassword(req.body.password)) : null;
    const user = db.prepare('SELECT id FROM users WHERE employee_id = ?').get(e.id);
    if (user) {
      db.prepare('UPDATE users SET role = ?, password_hash = COALESCE(?, password_hash) WHERE id = ?')
        .run(role, hash, user.id);
      if (hash) sessions.endAll(user.id);
    } else {
      if (!hash) throw new HttpError(400, 'A password is needed for a new login');
      db.prepare('INSERT INTO users (email, password_hash, role, employee_id) VALUES (?, ?, ?, ?)')
        .run(e.email, hash, role, e.id);
    }
    res.status(204).end();
  });

  // Personal details: the employee saves them once; after that, HR/Admin must approve each change.
  const ownId = (req) => {
    if (!req.user.employeeId) throw new HttpError(409, 'Your login is not linked to an employee');
    return req.user.employeeId;
  };
  const detailsOf = (id) => {
    const row = db.prepare('SELECT data FROM employee_details WHERE employee_id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
  };
  const stamp = () => `${localDate(now())} ${localTime(now())}`;
  const pendingCount = () => db.prepare("SELECT COUNT(*) AS n FROM detail_requests WHERE status = 'pending'").get().n;

  app.get('/api/details', (req, res) => {
    const id = ownId(req);
    const request = db.prepare(`SELECT data, status, reason, created_at AS createdAt
      FROM detail_requests WHERE employee_id = ? ORDER BY id DESC LIMIT 1`).get(id);
    res.json({ details: detailsOf(id), request: request ? { ...request, data: JSON.parse(request.data) } : null });
  });
  app.post('/api/details', (req, res) => {
    const id = ownId(req);
    const { changes } = db.prepare(`INSERT INTO employee_details (employee_id, data, saved_at)
      VALUES (?, ?, ?) ON CONFLICT (employee_id) DO NOTHING`)
      .run(id, JSON.stringify(personalDetails(req.body, localDate(now()))), stamp());
    if (!changes) throw new HttpError(409, 'Your details are already saved. Ask HR/Admin to approve a change.');
    res.status(201).end();
  });
  app.post('/api/details/request', (req, res) => {
    const id = ownId(req);
    const details = detailsOf(id);
    if (!details) throw new HttpError(409, 'Save your details first');
    const data = JSON.stringify(personalDetails(req.body, localDate(now())));
    if (data === JSON.stringify(details)) throw new HttpError(400, 'Nothing was changed');
    const { changes } = db.prepare(`INSERT INTO detail_requests (employee_id, data, created_at)
      VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(id, data, stamp());
    if (!changes) throw new HttpError(409, 'You already have a change waiting for approval');
    res.status(201).end();
  });
  app.get('/api/detail-requests', hr, (_req, res) => {
    const rows = db.prepare(`
      SELECT r.id, r.employee_id AS employeeId, e.name, r.created_at AS createdAt, r.data, d.data AS details
      FROM detail_requests r JOIN employees e ON e.id = r.employee_id
      JOIN employee_details d ON d.employee_id = r.employee_id
      WHERE r.status = 'pending' ORDER BY r.id`).all();
    res.json(rows.map((r) => ({ ...r, data: JSON.parse(r.data), details: JSON.parse(r.details) })));
  });
  app.post('/api/detail-requests/:id', hr, (req, res) => {
    const id = Number(req.params.id);
    const { approve } = req.body;
    if (typeof approve !== 'boolean') throw new HttpError(400, 'approve must be true or false');
    const reason = approve ? '' : text(req.body.reason, 'Reason', { max: 500 });
    const request = Number.isInteger(id) && db.prepare('SELECT * FROM detail_requests WHERE id = ?').get(id);
    if (!request) throw new HttpError(404, 'Request not found');
    if (request.status !== 'pending') throw new HttpError(409, 'This request was already decided');
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE detail_requests SET status = ?, reason = ?, decided_at = ?, decided_by = ? WHERE id = ?')
        .run(approve ? 'approved' : 'declined', reason, stamp(), req.user.email, id);
      if (approve) {
        db.prepare('UPDATE employee_details SET data = ?, saved_at = ? WHERE employee_id = ?')
          .run(request.data, stamp(), request.employee_id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.status(204).end();
  });

  // One employee's late days in a month.
  const tardinessOf = (id, month) => {
    const days = db.prepare(`SELECT date, check_in AS checkIn FROM attendance
      WHERE employee_id = ? AND status = 'late' AND date BETWEEN ? AND ? ORDER BY date`)
      .all(id, `${month}-01`, `${month}-31`)
      .map(({ date, checkIn }) => ({ date, minutes: schedules.lateMinutes(id, date, checkIn) }));
    return { days, minutes: days.reduce((total, d) => total + d.minutes, 0) };
  };

  // Everything needed for one day's screen. Employees get only their own attendance.
  app.get('/api/daily', (req, res) => {
    const today = localDate(now());
    const date = req.query.date === undefined ? today : parseDate(req.query.date);
    const isHr = req.user.role === 'hr';
    const attendance = db.prepare(`
      SELECT e.id AS employeeId, e.name, e.department, e.position, a.status,
             a.check_in AS checkIn, a.check_out AS checkOut, COALESCE(a.note, '') AS note,
             u.role AS loginRole
      FROM employees e LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = ?
      LEFT JOIN users u ON u.employee_id = e.id
      WHERE (e.active = 1 OR a.id IS NOT NULL) AND (? OR e.id = ?)
      ORDER BY e.name COLLATE NOCASE`).all(date, Number(isHr), req.user.employeeId);
    const summary = { total: attendance.length, present: 0, late: 0, absent: 0, leave: 0, unrecorded: 0 };
    for (const row of attendance) {
      summary[row.status ?? 'unrecorded']++;
      // A check-in after this is late; null on a rest day, when none is.
      row.start = schedules.isWorkday(row.employeeId, date) ? schedules.forDate(row.employeeId, date).start : null;
      // The check-in time of last night's shift while it still needs a check-out.
      row.openShift = (date === today && !row.status && schedules.openShift(row.employeeId, date, localTime(now()))?.checkIn) || null;
    }
    const info = db.prepare('SELECT id, title, body FROM daily_info WHERE date = ? ORDER BY id').all(date);
    const monthly = db.prepare('SELECT id, month, title, body FROM monthly_info WHERE month = ? ORDER BY id').all(date.slice(0, 7));
    // Everyone sees these, so only the name and MM-DD are sent, never the birth year.
    const birthdays = db.prepare(`
      SELECT e.name, substr(json_extract(d.data, '$.birthDate'), 6) AS day
      FROM employee_details d JOIN employees e ON e.id = d.employee_id
      WHERE e.active = 1 AND substr(day, 1, 2) = ?
      ORDER BY day, e.name COLLATE NOCASE`).all(date.slice(5, 7));
    res.json({ date, today, summary: isHr ? summary : null, attendance, info, monthly, birthdays,
      // Only ever the signed-in person's own, HR/Admin included.
      tardiness: req.user.employeeId ? tardinessOf(req.user.employeeId, date.slice(0, 7)) : null,
      pendingRequests: isHr ? pendingCount() : null,
      pendingLeave: isHr ? leave.pendingCount() : null });
  });

  app.get('/api/employees', hr, (_req, res) => {
    res.json(db.prepare('SELECT * FROM employees ORDER BY name COLLATE NOCASE').all());
  });
  app.post('/api/employees', hr, (req, res) => {
    const name = text(req.body.name, 'name', { required: true });
    const address = email(req.body.email);
    if (db.prepare('SELECT 1 FROM employees WHERE email = ?').get(address)) {
      throw new HttpError(409, 'An employee with that email already exists');
    }
    const { lastInsertRowid } = db
      .prepare('INSERT INTO employees (name, email, department, position) VALUES (?, ?, ?, ?)')
      .run(name, address, text(req.body.department, 'department'), text(req.body.position, 'position'));
    // An HR/Admin who signed up before being added as an employee keeps the same login.
    db.prepare('UPDATE users SET employee_id = ? WHERE email = ? AND employee_id IS NULL')
      .run(lastInsertRowid, address);
    res.status(201).json(employee(Number(lastInsertRowid)));
  });
  // Read-only page for one employee: details and a month of attendance.
  app.get('/api/employees/:id', (req, res) => {
    const id = Number(req.params.id);
    if (req.user.role !== 'hr' && id !== req.user.employeeId) {
      throw new HttpError(403, 'You can only see your own page');
    }
    const { name, email: address, department, position, active } = employee(id);
    const today = localDate(now());
    const thisMonth = today.slice(0, 7);
    const month = req.query.month === undefined ? thisMonth : parseDate(`${req.query.month}-01`).slice(0, 7);
    const attendance = db.prepare(`
      SELECT date, status, check_in AS checkIn, check_out AS checkOut, note
      FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC`)
      .all(id, `${month}-01`, `${month}-31`);
    const summary = { present: 0, late: 0, absent: 0, leave: 0 };
    for (const row of attendance) {
      summary[row.status]++;
      row.lateMinutes = row.status === 'late' ? schedules.lateMinutes(id, row.date, row.checkIn) : 0;
    }
    res.json({
      employee: { id, name, email: address, department, position, active: active === 1 },
      details: detailsOf(id), month, thisMonth, today, summary, attendance,
      schedules: schedules.list(id), defaultStart: lateAfter,
    });
  });
  // Deactivate rather than delete, so attendance history is kept.
  app.patch('/api/employees/:id', hr, (req, res) => {
    const { id } = employee(Number(req.params.id));
    if (typeof req.body.active !== 'boolean') throw new HttpError(400, 'active must be true or false');
    if (!req.body.active && id === req.user.employeeId) throw new HttpError(409, 'You cannot deactivate yourself');
    db.prepare('UPDATE employees SET active = ? WHERE id = ?').run(Number(req.body.active), id);
    res.json(employee(id));
  });

  app.post('/api/attendance/check-in', (req, res) => {
    const e = attendee(req);
    if (!e.active) throw new HttpError(409, 'Employee is inactive');
    const d = now();
    const date = localDate(d);
    const at = localTime(d);
    if (record(e.id, date)) throw new HttpError(409, 'Attendance is already recorded for today');
    if (schedules.openShift(e.id, date, at)) throw new HttpError(409, 'Check out of last night\'s shift first');
    db.prepare('INSERT INTO attendance (employee_id, date, status, check_in) VALUES (?, ?, ?, ?)')
      .run(e.id, date, schedules.lateMinutes(e.id, date, at) ? 'late' : 'present', at);
    res.status(201).json(record(e.id, date));
  });
  app.post('/api/attendance/check-out', (req, res) => {
    const e = attendee(req);
    const d = now();
    const date = localDate(d);
    const r = record(e.id, date);
    const at = localTime(d);
    const open = !r && schedules.openShift(e.id, date, at);
    if (open) {
      db.prepare('UPDATE attendance SET check_out = ? WHERE id = ?').run(at, open.id);
      return res.json(record(e.id, open.date));
    }
    if (!r?.check_in) throw new HttpError(409, 'Employee has not checked in today');
    if (r.check_out) throw new HttpError(409, 'Employee has already checked out');
    if (at < r.check_in) throw new HttpError(409, 'Check-out cannot be before check-in');
    db.prepare('UPDATE attendance SET check_out = ? WHERE id = ?').run(at, r.id);
    res.json(record(e.id, date));
  });
  // HR correction: replaces the record for that employee and day.
  app.put('/api/attendance', hr, (req, res) => {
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
    if (checkOut && checkOut < checkIn && !schedules.forDate(e.id, date).overnight) throw new HttpError(400, 'Check-out cannot be before check-in');
    db.prepare(`INSERT INTO attendance (employee_id, date, status, check_in, check_out, note)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (employee_id, date) DO UPDATE SET status = excluded.status,
        check_in = excluded.check_in, check_out = excluded.check_out, note = excluded.note`)
      .run(e.id, date, status, checkIn, checkOut, text(req.body.note, 'note', { max: 500 }));
    res.json(record(e.id, date));
  });

  app.post('/api/daily-info', hr, (req, res) => {
    const date = parseDate(req.body.date);
    const title = text(req.body.title, 'title', { required: true });
    const body = text(req.body.body, 'body', { max: 5000 });
    const { lastInsertRowid } = db
      .prepare('INSERT INTO daily_info (date, title, body) VALUES (?, ?, ?)').run(date, title, body);
    res.status(201).json({ id: Number(lastInsertRowid), date, title, body });
  });
  app.delete('/api/daily-info/:id', hr, (req, res) => {
    const { changes } = db.prepare('DELETE FROM daily_info WHERE id = ?').run(Number(req.params.id));
    if (!changes) throw new HttpError(404, 'Item not found');
    res.status(204).end();
  });

  const monthlyInfo = (body) => ({
    month: parseMonth(body.month),
    title: text(body.title, 'title', { required: true }),
    body: text(body.body, 'body', { max: 5000 }),
  });
  app.post('/api/monthly-info', hr, (req, res) => {
    const { month, title, body } = monthlyInfo(req.body);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO monthly_info (month, title, body) VALUES (?, ?, ?)').run(month, title, body);
    res.status(201).json({ id: Number(lastInsertRowid), month, title, body });
  });
  app.put('/api/monthly-info/:id', hr, (req, res) => {
    const id = Number(req.params.id);
    const { month, title, body } = monthlyInfo(req.body);
    const { changes } = db.prepare('UPDATE monthly_info SET month = ?, title = ?, body = ? WHERE id = ?')
      .run(month, title, body, id);
    if (!changes) throw new HttpError(404, 'Item not found');
    res.json({ id, month, title, body });
  });
  app.delete('/api/monthly-info/:id', hr, (req, res) => {
    const { changes } = db.prepare('DELETE FROM monthly_info WHERE id = ?').run(Number(req.params.id));
    if (!changes) throw new HttpError(404, 'Item not found');
    res.status(204).end();
  });

  const leave = addLeaveRoutes(app, db, {
    hr, employee, HttpError, parseDate, schedules, stamp, text, today: () => localDate(now()),
  });
  addScheduleRoutes(app, db, schedules, { hr, employee, HttpError, parseDate, time });
  const { netPay } = addPayrollRoutes(app, db, {
    hr, employee, currency, currentMonth: () => localDate(now()).slice(0, 7), HttpError, parseMonth, schedules, text, workDays,
  });

  // The signed-in person's own net salary for each month of a year.
  app.get('/api/net-pay', (req, res) => {
    const id = ownId(req);
    const thisYear = localDate(now()).slice(0, 4);
    const year = req.query.year === undefined ? thisYear : parseMonth(`${req.query.year}-01`).slice(0, 4);
    res.json({ year, thisYear, currency, months: netPay(id, year) });
  });

  app.use('/api', () => { throw new HttpError(404, 'Not found'); });
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });
  return app;
}

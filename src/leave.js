export const LEAVE_TYPES = ['Vacation', 'Sick', 'Emergency', 'Unpaid'];
const MAX_DAYS = 366; // calendar days in one request

/**
 * Leave requests: filed by employees, or by HR/Admin for them, then approved or declined by HR/Admin.
 * Approval marks each scheduled working day as leave in attendance; cancelling undoes that.
 * Returns `pendingCount()`.
 */
export function addLeaveRoutes(app, db, { hr, employee, HttpError, parseDate, schedules, stamp, text, today }) {
  const transaction = (work) => {
    db.exec('BEGIN');
    try {
      work();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  const parseRange = ({ from, to }) => {
    const range = { from: parseDate(from), to: parseDate(to) };
    if (range.to < range.from) throw new HttpError(400, 'Last day cannot be before the first day');
    if ((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 >= MAX_DAYS) {
      throw new HttpError(400, `Leave can cover at most ${MAX_DAYS} days`);
    }
    return range;
  };
  const workingDays = (employeeId, from, to) => {
    const dates = [];
    for (const d = new Date(`${from}T00:00:00Z`); ; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      if (date > to) return dates;
      if (schedules.isWorkday(employeeId, date)) dates.push(date);
    }
  };
  // Employees may act only for themselves; HR/Admin for anyone.
  const target = (req, id) => {
    if (req.user.role !== 'hr' && id !== req.user.employeeId) throw new HttpError(403, 'You can only request your own leave');
    return employee(id);
  };
  const find = (value) => {
    const id = Number(value);
    const row = Number.isInteger(id) && db.prepare(`SELECT id, employee_id AS employeeId, type, from_date AS "from",
      to_date AS "to", status FROM leave_requests WHERE id = ?`).get(id);
    if (!row) throw new HttpError(404, 'Leave request not found');
    return row;
  };
  // HR/Admin cannot decide their own request, unless nobody else could.
  const canDecide = (user, employeeId) => user.role === 'hr' && (employeeId !== user.employeeId
    || !db.prepare(`SELECT 1 FROM users u LEFT JOIN employees e ON e.id = u.employee_id
      WHERE u.role = 'hr' AND u.employee_id IS NOT ? AND (e.id IS NULL OR e.active = 1)`).get(employeeId));
  const canCancel = (user, { employeeId, status }) => status === 'pending'
    ? user.role === 'hr' || employeeId === user.employeeId
    : status === 'approved' && user.role === 'hr';

  // Everything waiting, plus the decided requests touching one year. Employees get only their own.
  app.get('/api/leave', (req, res) => {
    const { user } = req;
    const isHr = user.role === 'hr';
    const thisYear = today().slice(0, 4);
    const year = req.query.year === undefined ? thisYear : parseDate(`${req.query.year}-01-01`).slice(0, 4);
    const rows = db.prepare(`
      SELECT r.id, r.employee_id AS employeeId, e.name, r.type, r.from_date AS "from", r.to_date AS "to", r.reason,
             r.status, r.decision, r.created_at AS createdAt, r.decided_by AS decidedBy,
             (SELECT COUNT(*) FROM leave_days d WHERE d.request_id = r.id) AS days
      FROM leave_requests r JOIN employees e ON e.id = r.employee_id
      WHERE (? OR r.employee_id = ?) AND (r.status = 'pending' OR (r.from_date <= ? AND r.to_date >= ?))
      ORDER BY r.from_date DESC, r.id DESC`).all(Number(isHr), user.employeeId ?? null, `${year}-12-31`, `${year}-01-01`)
      .map(({ decidedBy, ...r }) => ({
        ...r,
        ...(isHr && { decidedBy }),
        // Approved leave keeps the days it was given, even if the schedule changes later.
        days: r.status === 'approved' ? r.days : workingDays(r.employeeId, r.from, r.to).length,
        canDecide: r.status === 'pending' && canDecide(user, r.employeeId),
        canCancel: canCancel(user, r),
      }));
    res.json({
      year, types: LEAVE_TYPES,
      pending: rows.filter((r) => r.status === 'pending').reverse(), // soonest first
      decided: rows.filter((r) => r.status !== 'pending'),
    });
  });
  // How many working days a request would use.
  app.get('/api/leave/days', (req, res) => {
    const { id } = target(req, Number(req.query.employeeId));
    const { from, to } = parseRange(req.query);
    res.json({ days: workingDays(id, from, to).length });
  });

  // Approved leave of every year, newest first, with the working days each one was given. Employees get only their own.
  const approved = (user, id = null) => {
    const isHr = user.role === 'hr';
    const days = db.prepare('SELECT date FROM leave_days WHERE request_id = ? ORDER BY date');
    return db.prepare(`
      SELECT r.id, r.employee_id AS employeeId, e.name, e.department, e.position, r.type, r.from_date AS "from",
             r.to_date AS "to", r.reason, r.created_at AS createdAt, r.decided_at AS decidedAt, r.decided_by AS decidedBy
      FROM leave_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.status = 'approved' AND (? OR r.employee_id = ?) AND (? IS NULL OR r.id = ?)
      ORDER BY r.from_date DESC, r.id DESC`).all(Number(isHr), user.employeeId ?? null, id, id)
      .map(({ decidedBy, ...r }) => ({ ...r, ...(isHr && { decidedBy }), dates: days.all(r.id).map((d) => d.date) }));
  };
  app.get('/api/leave/history', (req, res) => {
    res.json({ today: today(), types: LEAVE_TYPES, leaves: approved(req.user) });
  });
  app.get('/api/leave/:id', (req, res) => {
    const id = Number(req.params.id);
    const [leave] = Number.isInteger(id) ? approved(req.user, id) : [];
    if (!leave) throw new HttpError(404, 'Approved leave not found');
    res.json({ today: today(), ...leave });
  });

  app.post('/api/leave', (req, res) => {
    const { id, active } = target(req, req.body.employeeId);
    if (!active) throw new HttpError(409, 'Employee is inactive');
    const { type } = req.body;
    if (!LEAVE_TYPES.includes(type)) throw new HttpError(400, `type must be one of ${LEAVE_TYPES.join(', ')}`);
    const { from, to } = parseRange(req.body);
    const reason = text(req.body.reason, 'Reason', { required: true, max: 500 });
    if (!workingDays(id, from, to).length) throw new HttpError(400, 'There are no working days in those dates');
    const other = db.prepare(`SELECT from_date AS "from", to_date AS "to", status FROM leave_requests
      WHERE employee_id = ? AND status IN ('pending', 'approved') AND from_date <= ? AND to_date >= ?`).get(id, to, from);
    if (other) throw new HttpError(409, `Those dates overlap ${other.status} leave from ${other.from} to ${other.to}`);
    const { lastInsertRowid } = db.prepare(`INSERT INTO leave_requests (employee_id, type, from_date, to_date, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, type, from, to, reason, stamp());
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  const decide = (id, status, decision, user) => db.prepare(`UPDATE leave_requests
    SET status = ?, decision = ?, decided_at = ?, decided_by = ? WHERE id = ?`).run(status, decision, stamp(), user.email, id);

  // Marks the working days as leave, remembering what was recorded there before.
  const markLeave = ({ id, employeeId, type, from, to }) => {
    const dates = workingDays(employeeId, from, to);
    if (!dates.length) throw new HttpError(409, 'There are no working days left in those dates');
    const recorded = new Map(db.prepare('SELECT date, status, note FROM attendance WHERE employee_id = ? AND date BETWEEN ? AND ?')
      .all(employeeId, from, to).map((r) => [r.date, r]));
    const worked = dates.filter((date) => ['present', 'late'].includes(recorded.get(date)?.status));
    if (worked.length) throw new HttpError(409, `Already recorded as at work on ${worked.join(', ')}. Correct the attendance or decline the request.`);
    for (const date of dates) {
      const before = recorded.get(date);
      db.prepare('INSERT INTO leave_days (request_id, date, old_status, old_note) VALUES (?, ?, ?, ?)')
        .run(id, date, before?.status ?? null, before?.note ?? '');
      db.prepare(`INSERT INTO attendance (employee_id, date, status, note) VALUES (?, ?, 'leave', ?)
        ON CONFLICT (employee_id, date) DO UPDATE SET status = excluded.status, note = excluded.note`)
        .run(employeeId, date, `${type} leave`);
    }
  };
  // Puts back what was there before. Days HR/Admin has since changed to something else are left alone.
  const unmarkLeave = ({ id, employeeId }) => {
    for (const day of db.prepare('SELECT date, old_status AS status, old_note AS note FROM leave_days WHERE request_id = ?').all(id)) {
      if (day.status) {
        db.prepare("UPDATE attendance SET status = ?, note = ? WHERE employee_id = ? AND date = ? AND status = 'leave'")
          .run(day.status, day.note, employeeId, day.date);
      } else {
        db.prepare("DELETE FROM attendance WHERE employee_id = ? AND date = ? AND status = 'leave'").run(employeeId, day.date);
      }
    }
    db.prepare('DELETE FROM leave_days WHERE request_id = ?').run(id);
  };

  app.post('/api/leave/:id', hr, (req, res) => {
    const { approve } = req.body;
    if (typeof approve !== 'boolean') throw new HttpError(400, 'approve must be true or false');
    const decision = approve ? '' : text(req.body.reason, 'Reason', { max: 500 });
    const request = find(req.params.id);
    if (request.status !== 'pending') throw new HttpError(409, `This request was already ${request.status}`);
    if (!canDecide(req.user, request.employeeId)) throw new HttpError(403, 'Another HR/Admin must decide your own request');
    transaction(() => {
      if (approve) markLeave(request);
      decide(request.id, approve ? 'approved' : 'declined', decision, req.user);
    });
    res.status(204).end();
  });
  app.post('/api/leave/:id/cancel', (req, res) => {
    const request = find(req.params.id);
    if (req.user.role !== 'hr' && request.employeeId !== req.user.employeeId) throw new HttpError(404, 'Leave request not found');
    if (!['pending', 'approved'].includes(request.status)) throw new HttpError(409, `This request was already ${request.status}`);
    if (!canCancel(req.user, request)) throw new HttpError(403, 'Only HR/Admin can cancel approved leave');
    transaction(() => {
      unmarkLeave(request);
      decide(request.id, 'cancelled', '', req.user);
    });
    res.status(204).end();
  });

  return { pendingCount: () => db.prepare("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'pending'").get().n };
}

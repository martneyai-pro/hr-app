const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const weekday = (date) => String(new Date(`${date}T00:00:00Z`).getUTCDay()); // 0 is Sunday

/**
 * Work schedules. Each one applies from its date until the employee's next one starts. Days before
 * the first use the default: start at `lateAfter`, `workHours` a day, every day of the week.
 * `hours` holds the weekdays whose start, end or break differ from the schedule's own.
 */
export function createSchedules(db, { lateAfter, workHours }) {
  const fallback = { start: lateAfter, days: '0123456', dayMinutes: workHours * 60 };
  const list = (employeeId) => db.prepare(`
    SELECT from_date AS "from", start_time AS start, end_time AS "end", break_minutes AS breakMinutes, days, hours
    FROM schedules WHERE employee_id = ? ORDER BY from_date DESC`).all(employeeId)
    .map((s) => ({ ...s, hours: JSON.parse(s.hours) }));
  const forDate = (employeeId, date) => {
    const s = list(employeeId).find((row) => row.from <= date);
    if (!s) return fallback;
    const { start, end, breakMinutes } = s.hours[weekday(date)] ?? s;
    return { start, days: s.days, dayMinutes: toMinutes(end) - toMinutes(start) - breakMinutes };
  };
  /** Minutes after the scheduled start; 0 when on time, without a check-in, or on a rest day. */
  const lateMinutes = (employeeId, date, checkIn) => {
    const { start, days } = forDate(employeeId, date);
    return checkIn && days.includes(weekday(date)) ? Math.max(0, toMinutes(checkIn) - toMinutes(start)) : 0;
  };
  const isWorkday = (employeeId, date) => forDate(employeeId, date).days.includes(weekday(date));
  return { fallback, forDate, isWorkday, lateMinutes, list };
}

/** Lets HR/Admin set and remove schedules. */
export function addScheduleRoutes(app, db, schedules, { hr, employee, HttpError, parseDate, time }) {
  const parseHours = (body) => {
    const start = time(body?.start, 'Start');
    const end = time(body?.end, 'End');
    if (!start || !end) throw new HttpError(400, 'Start and end times are required');
    const { breakMinutes } = body;
    if (!Number.isInteger(breakMinutes) || breakMinutes < 0) throw new HttpError(400, 'Break must be a whole number of minutes');
    if (toMinutes(end) - toMinutes(start) <= breakMinutes) {
      throw new HttpError(400, 'End must be after start, with time left after the break');
    }
    return { start, end, breakMinutes };
  };
  const parse = (body) => {
    const from = parseDate(body.from);
    const usual = parseHours(body);
    const { days, hours = {}, recheck = false } = body;
    if (!Array.isArray(days) || !days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      throw new HttpError(400, 'Pick at least one working day');
    }
    if (typeof hours !== 'object' || hours === null || Object.keys(hours).some((d) => !days.map(String).includes(d))) {
      throw new HttpError(400, 'hours must be listed by working day');
    }
    // Only the days that differ are kept.
    const own = Object.entries(hours).map(([d, h]) => [d, parseHours(h)])
      .filter(([, h]) => Object.keys(usual).some((key) => h[key] !== usual[key]));
    if (typeof recheck !== 'boolean') throw new HttpError(400, 'recheck must be true or false');
    return { from, ...usual, days: [...new Set(days)].sort().join(''), hours: JSON.stringify(Object.fromEntries(own)), recheck };
  };
  // Marks recorded days late or present again, for the days this schedule covers.
  const recheckDays = (id, from) => {
    const next = schedules.list(id).findLast((s) => s.from > from)?.from ?? '9999-12-31';
    const rows = db.prepare(`SELECT id, date, check_in AS checkIn FROM attendance
      WHERE employee_id = ? AND date >= ? AND date < ? AND check_in IS NOT NULL AND status IN ('present', 'late')`).all(id, from, next);
    const update = db.prepare('UPDATE attendance SET status = ? WHERE id = ?');
    for (const r of rows) update.run(schedules.lateMinutes(id, r.date, r.checkIn) ? 'late' : 'present', r.id);
  };

  // Replaces the schedule starting on the same date, if there is one.
  app.put('/api/employees/:id/schedule', hr, (req, res) => {
    const { id } = employee(Number(req.params.id));
    const s = parse(req.body);
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO schedules (employee_id, from_date, start_time, end_time, break_minutes, days, hours)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (employee_id, from_date) DO UPDATE SET start_time = excluded.start_time,
          end_time = excluded.end_time, break_minutes = excluded.break_minutes, days = excluded.days, hours = excluded.hours`)
        .run(id, s.from, s.start, s.end, s.breakMinutes, s.days, s.hours);
      if (s.recheck) recheckDays(id, s.from);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json(schedules.list(id));
  });
  app.delete('/api/employees/:id/schedule/:from', hr, (req, res) => {
    const { changes } = db.prepare('DELETE FROM schedules WHERE employee_id = ? AND from_date = ?')
      .run(Number(req.params.id), req.params.from);
    if (!changes) throw new HttpError(404, 'Schedule not found');
    res.status(204).end();
  });
}

const KINDS = ['addition', 'deduction'];
const MAX_ITEMS = 50;

/**
 * Salaries and payslips, for HR/Admin only. Amounts are whole cents. Returns `netPay(employeeId, year)`,
 * which lists January to December, with null for months without a payslip.
 */
export function addPayrollRoutes(app, db, { hr, employee, currency, currentMonth, HttpError, parseMonth, schedules, text, workDays }) {
  // Money arrives as a decimal like 1500.50.
  const money = (value, field) => {
    const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(typeof value === 'number' ? String(value) : value);
    if (!match) throw new HttpError(400, `${field} must be a positive amount with up to 2 decimals`);
    return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  };
  // The deduction for a month's late check-ins, or null when there is none. Each day uses the schedule
  // it had: its start time, and its hours for the base pay's rate per minute.
  // Only days with status late count, so HR/Admin can excuse one by marking it present.
  const tardiness = (employeeId, month, base) => {
    const lateByDayLength = new Map(); // summed first, so rounding happens once
    let late = 0;
    for (const { date, checkIn } of db.prepare(`SELECT date, check_in AS checkIn FROM attendance
      WHERE employee_id = ? AND date BETWEEN ? AND ? AND status = 'late'`).all(employeeId, `${month}-01`, `${month}-31`)) {
      const { dayMinutes } = schedules.forDate(employeeId, date);
      const counted = Math.min(schedules.lateMinutes(employeeId, date, checkIn), dayMinutes);
      late += counted;
      lateByDayLength.set(dayMinutes, (lateByDayLength.get(dayMinutes) ?? 0) + counted);
    }
    let owed = 0;
    for (const [dayMinutes, total] of lateByDayLength) owed += (base * total) / (workDays * dayMinutes);
    const amount = Math.min(Math.round(owed), base);
    return amount ? { kind: 'deduction', label: `Tardiness (${late} min late)`, amount, tardiness: true } : null;
  };
  // Adds the items and the calculated totals to a payslip row.
  const withTotals = (slip) => {
    const items = db.prepare('SELECT kind, label, amount, tardiness FROM payslip_items WHERE payslip_id = ? ORDER BY id').all(slip.id)
      .map((i) => ({ ...i, tardiness: i.tardiness === 1 }));
    const sum = (kind) => items.filter((i) => i.kind === kind).reduce((total, i) => total + i.amount, 0);
    const additions = sum('addition');
    const deductions = sum('deduction');
    return { ...slip, items, additions, deductions, net: slip.base + additions - deductions };
  };
  const payslip = (id) => {
    const row = db.prepare(`
      SELECT p.id, p.employee_id AS employeeId, p.month, p.base, e.name, e.department, e.position
      FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.id = ?`).get(Number(id));
    if (!row) throw new HttpError(404, 'Payslip not found');
    return withTotals(row);
  };
  const addItem = (payslipId, i) => db.prepare('INSERT INTO payslip_items (payslip_id, kind, label, amount, tardiness) VALUES (?, ?, ?, ?, ?)')
    .run(payslipId, i.kind, i.label, i.amount, Number(i.tardiness));
  const transaction = (work) => {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };
  const parseItems = (items) => {
    if (!Array.isArray(items) || items.length > MAX_ITEMS) throw new HttpError(400, `items must be a list of up to ${MAX_ITEMS}`);
    return items.map((item) => {
      if (!KINDS.includes(item?.kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(', ')}`);
      const amount = money(item.amount, 'amount');
      if (!amount) throw new HttpError(400, 'amount must be more than 0');
      return { kind: item.kind, label: text(item.label, 'label', { required: true }), amount, tardiness: item.kind === 'deduction' && item.tardiness === true };
    });
  };

  app.get('/api/payroll', hr, (req, res) => {
    const month = req.query.month === undefined ? currentMonth() : parseMonth(req.query.month);
    const slips = new Map(db.prepare('SELECT id, employee_id AS employeeId, base FROM payslips WHERE month = ?')
      .all(month).map((slip) => [slip.employeeId, withTotals(slip)]));
    const rows = db.prepare(`
      SELECT e.id AS employeeId, e.name, e.department, e.active, s.amount AS salary
      FROM employees e LEFT JOIN salaries s ON s.employee_id = e.id
      ORDER BY e.name COLLATE NOCASE`).all()
      .map((e) => ({ ...e, active: Boolean(e.active), payslip: slips.get(e.employeeId) ?? null }))
      .filter((e) => e.active || e.payslip);
    const totals = { payslips: slips.size, base: 0, additions: 0, deductions: 0, net: 0 };
    for (const slip of slips.values()) {
      for (const key of ['base', 'additions', 'deductions', 'net']) totals[key] += slip[key];
    }
    res.json({ month, currency, totals, rows });
  });

  app.put('/api/employees/:id/salary', hr, (req, res) => {
    const { id } = employee(Number(req.params.id));
    const amount = money(req.body.amount, 'amount');
    db.prepare(`INSERT INTO salaries (employee_id, amount) VALUES (?, ?)
      ON CONFLICT (employee_id) DO UPDATE SET amount = excluded.amount`).run(id, amount);
    res.json({ employeeId: id, salary: amount });
  });

  // The salary and tardiness are copied, so later salary or attendance changes do not alter this payslip.
  app.post('/api/payslips', hr, (req, res) => {
    const e = employee(req.body.employeeId);
    const month = parseMonth(req.body.month);
    if (!e.active) throw new HttpError(409, 'Employee is inactive');
    const salary = db.prepare('SELECT amount FROM salaries WHERE employee_id = ?').get(e.id);
    if (!salary) throw new HttpError(409, 'Set a monthly salary first');
    if (db.prepare('SELECT 1 FROM payslips WHERE employee_id = ? AND month = ?').get(e.id, month)) {
      throw new HttpError(409, 'This employee already has a payslip for that month');
    }
    const id = transaction(() => {
      const { lastInsertRowid } = db.prepare('INSERT INTO payslips (employee_id, month, base) VALUES (?, ?, ?)')
        .run(e.id, month, salary.amount);
      const late = tardiness(e.id, month, salary.amount);
      if (late) addItem(lastInsertRowid, late);
      return lastInsertRowid;
    });
    res.status(201).json(payslip(id));
  });
  // Calculates tardiness again from current attendance. Nothing is saved until the payslip is.
  app.get('/api/payslips/:id/tardiness', hr, (req, res) => {
    const { employeeId, month } = payslip(req.params.id);
    res.json({ item: tardiness(employeeId, month, money(req.query.base, 'base')) });
  });
  app.get('/api/payslips/:id', hr, (req, res) => {
    res.json({ ...payslip(req.params.id), currency });
  });
  app.put('/api/payslips/:id', hr, (req, res) => {
    const { id } = payslip(req.params.id);
    const base = money(req.body.base, 'base');
    const items = parseItems(req.body.items);
    const net = items.reduce((total, i) => total + (i.kind === 'addition' ? i.amount : -i.amount), base);
    if (net < 0) throw new HttpError(400, 'Deductions cannot be more than the total pay');
    transaction(() => {
      db.prepare('UPDATE payslips SET base = ? WHERE id = ?').run(base, id);
      db.prepare('DELETE FROM payslip_items WHERE payslip_id = ?').run(id);
      for (const i of items) addItem(id, i);
    });
    res.json(payslip(id));
  });
  app.delete('/api/payslips/:id', hr, (req, res) => {
    const { id } = payslip(req.params.id);
    db.prepare('DELETE FROM payslips WHERE id = ?').run(id);
    res.status(204).end();
  });

  const netPay = (employeeId, year) => {
    const slips = new Map(db.prepare('SELECT id, month, base FROM payslips WHERE employee_id = ? AND month BETWEEN ? AND ?')
      .all(employeeId, `${year}-01`, `${year}-12`).map((slip) => [slip.month, withTotals(slip).net]));
    return Array.from({ length: 12 }, (_, i) => {
      const month = `${year}-${String(i + 1).padStart(2, '0')}`;
      return { month, net: slips.get(month) ?? null };
    });
  };
  return { netPay };
}

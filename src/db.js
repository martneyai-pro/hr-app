import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      department TEXT NOT NULL DEFAULT '',
      position TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('present','late','absent','leave')),
      check_in TEXT,
      check_out TEXT,
      note TEXT NOT NULL DEFAULT '',
      UNIQUE (employee_id, date)
    );
    CREATE TABLE IF NOT EXISTS daily_info (
      id INTEGER PRIMARY KEY,
      date TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS daily_info_date ON daily_info(date);
    -- Notices shown on every day of a month (YYYY-MM).
    CREATE TABLE IF NOT EXISTS monthly_info (
      id INTEGER PRIMARY KEY,
      month TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS monthly_info_month ON monthly_info(month);
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('hr','employee')),
      employee_id INTEGER UNIQUE REFERENCES employees(id),
      CHECK (role = 'hr' OR employee_id IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    -- Personal details, as JSON. Written once by the employee, then only by an approved request.
    CREATE TABLE IF NOT EXISTS employee_details (
      employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      saved_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS detail_requests (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending_request ON detail_requests(employee_id) WHERE status = 'pending';
    -- Work schedules, each used from its date until the next one. days holds weekday digits, 0 is Sunday.
    -- hours is JSON with the weekdays that differ: {"5": {"start", "end", "breakMinutes"}}.
    CREATE TABLE IF NOT EXISTS schedules (
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      from_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      break_minutes INTEGER NOT NULL,
      days TEXT NOT NULL,
      hours TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (employee_id, from_date)
    );
    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      from_date TEXT NOT NULL,
      to_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','cancelled')),
      decision TEXT NOT NULL DEFAULT '', -- why it was declined
      created_at TEXT NOT NULL,
      decided_at TEXT,
      decided_by TEXT,
      CHECK (from_date <= to_date)
    );
    CREATE INDEX IF NOT EXISTS leave_requests_employee ON leave_requests(employee_id, from_date);
    -- Days marked as leave by an approved request, with the attendance they replaced (null when none).
    CREATE TABLE IF NOT EXISTS leave_days (
      request_id INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      old_status TEXT,
      old_note TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (request_id, date)
    );
    -- Payroll amounts are whole cents.
    CREATE TABLE IF NOT EXISTS salaries (
      employee_id INTEGER PRIMARY KEY REFERENCES employees(id),
      amount INTEGER NOT NULL CHECK (amount >= 0)
    );
    CREATE TABLE IF NOT EXISTS payslips (
      id INTEGER PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      month TEXT NOT NULL,
      base INTEGER NOT NULL CHECK (base >= 0),
      UNIQUE (employee_id, month)
    );
    CREATE TABLE IF NOT EXISTS payslip_items (
      id INTEGER PRIMARY KEY,
      payslip_id INTEGER NOT NULL REFERENCES payslips(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('addition','deduction')),
      label TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      tardiness INTEGER NOT NULL DEFAULT 0 -- 1 when calculated from late check-ins
    );
    CREATE INDEX IF NOT EXISTS payslip_items_payslip ON payslip_items(payslip_id);
  `);
  // Databases made before tardiness deductions lack this column.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('payslip_items') WHERE name = 'tardiness'").get()) {
    db.exec('ALTER TABLE payslip_items ADD COLUMN tardiness INTEGER NOT NULL DEFAULT 0');
  }
  // Databases made before each weekday could have its own hours lack this one.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('schedules') WHERE name = 'hours'").get()) {
    db.exec("ALTER TABLE schedules ADD COLUMN hours TEXT NOT NULL DEFAULT '{}'");
  }
  return db;
}

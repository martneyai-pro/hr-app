import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { openDb } from './db.js';

const { PORT = 3000, HOST = '127.0.0.1', LATE_AFTER = '09:00', WORK_DAYS = 22, WORK_HOURS = 8, CURRENCY = '' } = process.env;
const DB_PATH = process.env.DB_PATH ?? fileURLToPath(new URL('../data/hr.db', import.meta.url));

// Traffic is plain HTTP: put HTTPS in front before setting HOST to anything but localhost.
createApp(openDb(DB_PATH), {
  lateAfter: LATE_AFTER, workDays: Number(WORK_DAYS), workHours: Number(WORK_HOURS), currency: CURRENCY,
}).listen(Number(PORT), HOST, (err) => {
  if (err) throw err;
  console.log(`HR app running at http://${HOST}:${PORT}`);
});

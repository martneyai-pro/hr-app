import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'hr_session';
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await scryptAsync(password, salt, 64), key);
}

/** Compares two secrets without revealing by timing how much of them matches. */
export function sameSecret(a, b) {
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** Sessions live in the database; only a hash of each token is stored. `httpsOnly` keeps cookies off plain HTTP. */
export function createSessions(db, now, httpsOnly = false) {
  const digest = (token) => createHash('sha256').update(token).digest('hex');
  const tokenOf = (req) => /(?:^|;\s*)hr_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const options = (req) => ({ httpOnly: true, sameSite: 'strict', secure: httpsOnly || req.secure, path: '/' });
  return {
    start(req, res, userId) {
      const token = randomBytes(32).toString('base64url');
      const time = now().getTime();
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(time);
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(digest(token), userId, time + SESSION_MS);
      res.cookie(COOKIE, token, { ...options(req), maxAge: SESSION_MS });
    },
    /** The signed-in user, or undefined. Deactivated employees lose access at once. */
    user(req) {
      const token = tokenOf(req);
      return token && db.prepare(`
        SELECT u.id, u.email, u.role, u.employee_id AS employeeId, e.name
        FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN employees e ON e.id = u.employee_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND (e.id IS NULL OR e.active = 1)`)
        .get(digest(token), now().getTime());
    },
    end(req, res) {
      const token = tokenOf(req);
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
      res.clearCookie(COOKIE, options(req));
    },
    endAll(userId) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    },
  };
}

/** Slows password guessing. Kept in memory, so a restart clears it. */
export function createLimiter(now) {
  const attempts = new Map();
  return {
    /** Counts an attempt; false when there have been too many. */
    allow(key) {
      const time = now().getTime();
      for (const [k, a] of attempts) if (a.until <= time) attempts.delete(k);
      const entry = attempts.get(key) ?? { count: 0, until: time + FAILURE_WINDOW_MS };
      attempts.set(key, entry);
      return ++entry.count <= MAX_FAILURES;
    },
    clear: (key) => attempts.delete(key),
  };
}

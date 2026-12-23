# HR app

Daily attendance and daily information for a team. Node.js, Express and SQLite.

    npm install
    npm start        # http://127.0.0.1:3000
    npm test

Needs Node 22.13 or newer. Data is stored in `data/hr.db`, which git ignores.

## Settings (environment variables)

| Name | Default | Meaning |
| --- | --- | --- |
| `LATE_AFTER` | `09:00` | Check-ins after this time are marked late |
| `TZ` | system | Time zone for dates and times, e.g. `Europe/London` |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `DB_PATH` | `data/hr.db` | Database file |

## Known limits

- **There is no login.** Anyone who can reach the server can read and change
  everything, so keep it on localhost until sign-in and roles are added.
- Shifts that pass midnight are not supported.

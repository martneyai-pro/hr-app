# HR app

Daily attendance and daily information for a team. Node.js, Express, SQLite and Tailwind CSS.

    npm install
    npm start        # http://127.0.0.1:3000
    npm test

Needs Node 22.13 or newer. Data is stored in `data/hr.db`, which git ignores.

## Accounts

The first time you open the app, on the computer running it, it asks you to create the
first HR/Admin account. After that, HR/Admin uses the **Login** button next to an
employee to create, change or remove their login.

| Role | Can do |
| --- | --- |
| HR/Admin | Everything: employees, logins, all attendance, daily and monthly information |
| Employee | Check in and out, see their own attendance, read daily and monthly information, fill in their own details |

Click a name to open that employee's read-only page: their details and attendance by
month. Employees can open only their own.

**Monthly information** on the daily page holds notices that show on every day of their
month. HR/Admin adds, edits and removes them; employees can read them. To post for another
month, first pick any date in it. The card also lists that month's birthdays, taken from
**My details** of active employees. Everyone signed in sees the name and day, not the year.

The daily page shows a Bible verse that changes every day, taken in turn from the list in
`src/verses.js`. It is shown in English (King James Version); the list also keeps the Tagalog text.

Employees fill in **My details** (phone, birth date, address, civil status, emergency
contact) and can save it once. Later changes wait under **Change requests** until
HR/Admin approves or declines them. Only HR/Admin and that employee can see the details,
apart from the birthday list above.

Sessions last 7 days. Resetting a password signs that person out everywhere.

## Styling

The page uses Tailwind CSS. Brand colors and shared styles are in `src/styles.css`.
`npm start` builds them into `public/tailwind.css`, which git ignores. While editing
the page, keep `npm run dev:css` running to rebuild on every change.

## Settings (environment variables)

| Name | Default | Meaning |
| --- | --- | --- |
| `LATE_AFTER` | `09:00` | Check-ins after this time are marked late |
| `TZ` | system | Time zone for dates and times, e.g. `Europe/London` |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `DB_PATH` | `data/hr.db` | Database file |

## Known limits

- The server speaks plain HTTP. Put HTTPS in front before making it reachable from
  other computers, or passwords can be read on the network.
- There is no "forgot password" email. HR/Admin sets a new password instead, so keep
  at least two HR/Admin accounts.
- Shifts that pass midnight are not supported.

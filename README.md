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
| HR/Admin | Everything: employees, logins, all attendance, daily and monthly information, leave, payroll |
| Employee | Check in and out, see their own attendance, read daily and monthly information, see their own net salary, request leave, fill in their own details |

Click a name to open that employee's read-only page: their details and attendance by
month. Employees can open only their own.

**Monthly information** on the daily page holds notices that show on every day of their
month. HR/Admin adds, edits and removes them; employees can read them. To post for another
month, first pick any date in it. The card also lists that month's birthdays, taken from
**My details** of active employees. Everyone signed in sees the name and day, not the year.

It also counts the signed-in person's own tardiness that month, with a label for every late day and
its minutes. Nobody sees anyone else's there; HR/Admin finds it on each employee's page.

Employees fill in **My details** (phone, birth date, address, civil status, emergency
contact) and can save it once. Later changes wait under **Change requests** until
HR/Admin approves or declines them. Only HR/Admin and that employee can see the details,
apart from the birthday list above.

## Work schedules

On an employee's page, HR/Admin presses **Set schedule** to give them a start and end time, an
unpaid break and working days. Tick **Different times per day** to give each working day its own start,
end and break. A check-in after the start is late; on other days of the week it
never is. A schedule applies from its date until the next one, so a shift change does not affect
earlier days. Employees without a schedule use `LATE_AFTER` and `WORK_HOURS`, every day.

An end before the start is on the next day, so 17:00 to 01:00 is a night shift, up to 16 hours long.
It counts for the day it starts. After midnight, **Check out** closes last night's shift until 4 hours
after its end; after that, HR/Admin fills in the check-out with **Edit** on the day the shift started.

When HR/Admin edits a day's check-in time, the status changes to late or present to match the
schedule. To excuse a late day, set the status back to present before saving.

Days already recorded keep their status unless **Also update days already recorded** is ticked.

## Leave

On the **Leave** page, employees pick a type (vacation, sick, emergency or unpaid), the first and last
day, and give a reason. HR/Admin approves or declines each request, and can file one for an employee.

Approving marks every working day in the dates as **On leave** in attendance. Rest days in the
employee's schedule are skipped; without a schedule every day counts, weekends included. A day
already recorded as present or late stops the approval, so correct that day or decline the request.

Employees can cancel a request while it waits. Only HR/Admin can cancel approved leave, which puts
attendance back as it was. Nobody decides their own request, unless they are the only HR/Admin.

**Approved leave history** on that page lists approved leave from every year, with filters for employee,
type and year. **View** opens one leave with its reason, its days and when it was approved. HR/Admin sees
everyone's and who approved it; employees see only their own. Cancelled leave is not in the history.

There are no half days, leave balances or pay deductions, unpaid leave included. The types are
listed at the top of `src/leave.js`.

## Payroll

HR/Admin only. Set each employee's monthly salary, create payslips for a month, then add
additions and deductions by hand. A payslip copies the salary when it is created, so later
salary changes do not alter it. **View** opens a payslip to print or save as PDF.

Employees see only their own net salary: **My details** lists it from January to December, one
year at a time. It appears as soon as the payslip is created and follows every edit.

**Tardiness** is deducted automatically when a payslip is created, for every day marked late
in that month:

    monthly salary / WORK_DAYS / hours per day / 60 x minutes after the scheduled start

Hours per day come from the employee's schedule, without the break.

A day never deducts more than a full day's pay. To excuse a late day, change its status to
present. Late days without a check-in time are not deducted. The amount is copied like the
salary: if attendance changes after the payslip is created, open **Edit**, press
**Recalculate tardiness** and save. Create payslips after the month ends to include every day.

Payroll does not calculate tax or deduct absences, and payslips are not locked after payment.

## Sessions

Sessions last 7 days. Resetting a password signs that person out everywhere.

## Styling

The page uses Tailwind CSS. Brand colors and shared styles are in `src/styles.css`.
`npm start` builds them into `public/tailwind.css`, which git ignores. While editing
the page, keep `npm run dev:css` running to rebuild on every change.

The page adds a version to the address of each script and stylesheet (`src/page.js`), so browsers load
a changed file at once, even when the web host lets them keep files for days.

## Settings (environment variables)

| Name | Default | Meaning |
| --- | --- | --- |
| `LATE_AFTER` | `09:00` | Check-ins after this time are late, for employees without a schedule |
| `WORK_DAYS` | `22` | Working days per month, for the tardiness rate |
| `WORK_HOURS` | `8` | Working hours per day, for employees without a schedule |
| `CURRENCY` | none | Label shown before payroll amounts, e.g. `PHP` |
| `TZ` | system | Time zone for dates and times, e.g. `Europe/London` |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `DB_PATH` | `data/hr.db` | Database file |
| `TRUST_PROXY` | `0` | How many proxies stand in front of the app, usually `1` when hosted |
| `SETUP_CODE` | none | Secret needed to create the first account from another computer, at least 16 characters |

## Hosting it online

A web host puts its own server (a proxy) in front of the app and handles HTTPS there. Set:

- `TRUST_PROXY=1`, so the sign-in limit sees each visitor's own address, and sign-in works only over HTTPS.
- `SETUP_CODE` to a long random secret. The page asks for it when creating the first account. Without
  it, the first account can only be made on the computer running the app. Remove it afterwards.
- `DB_PATH` to a folder that updates do not replace, and back that file up.
- `TZ` to your time zone, or check-in times will be wrong.

Do not set `TRUST_PROXY` without a proxy: visitors could then fake their address.

## Known limits

- The server speaks plain HTTP. Put HTTPS in front (see above) before making it reachable from
  other computers, or passwords can be read on the network.
- There is no "forgot password" email. HR/Admin sets a new password instead, so keep
  at least two HR/Admin accounts.
- Shifts that pass midnight are not supported.

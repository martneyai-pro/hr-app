import { createHero } from './hero.js';
import { createLanding } from './landing.js';
import { createLeave } from './leave.js';
import { createLeaveHistory } from './leave-history.js';
import { createPayroll } from './payroll.js';
import { tableView } from './table.js';

const $ = (id) => document.getElementById(id);
const LABELS = { total: 'Employees', present: 'Present', late: 'Late', absent: 'Absent', leave: 'On leave', unrecorded: 'Not recorded' };
// Full class names, so Tailwind can find them when it builds the styles.
const STATUS_CLASS = {
  present: 'bg-green-100 text-green-900', late: 'bg-amber-100 text-amber-900',
  absent: 'bg-red-100 text-red-900', leave: 'bg-sky-100 text-sky-900', unrecorded: 'bg-slate-200 text-navy',
};
let user;
let setup = false;
let needsCode = false;
let loginFor;
let current;
let editing;
let editStart; // when the employee being edited starts that day, or null on a rest day
let editingMonthly;
let profile;
let loadId = 0;
const TABLE_DEFAULTS = { search: '', status: '', sort: 'name', descending: false, page: 1, size: 10 };
const table = { ...TABLE_DEFAULTS };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const raw = await res.text();
  const data = raw ? JSON.parse(raw) : null;
  if (res.status === 401 && user) { // the session ended
    setup = false;
    showSignIn();
  }
  if (!res.ok) throw new Error(data.error);
  return data;
}
async function attempt(action, dialogError) {
  for (const box of [$('error'), $('sign-in-error'), dialogError]) if (box) box.hidden = true;
  try {
    await action();
  } catch (err) {
    const errorBox = dialogError ?? $($('sign-in').hidden ? 'error' : 'sign-in-error');
    errorBox.textContent = err.message;
    errorBox.hidden = false;
  }
}
async function load(date) {
  const id = ++loadId;
  const data = await api('GET', `/daily${date ? `?date=${date}` : ''}`);
  if (id !== loadId) return; // a newer date was picked meanwhile
  current = data;
  render();
}
const act = (method, path, body) => attempt(async () => {
  await api(method, path, body);
  await load(current.date);
});
const button = (label, onclick) => el('button', {
  type: 'button', textContent: label, onclick,
  className: /^(Remove|Decline|Cancel leave|Cancel request)$/.test(label) ? 'btn btn-danger' : 'btn',
});
const primary = (label, onclick) => Object.assign(button(label, onclick), { className: 'btn-primary' });
// A round badge with someone's initials; the same name always gets the same color.
function avatar(name) {
  const words = name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : ''].map((word) => [...word][0] ?? '').join('').toUpperCase();
  const node = el('span', { className: 'avatar', ariaHidden: 'true', textContent: initials });
  node.dataset.color = [...name].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % 6;
  return node;
}
const person = (id, name, about = '') => el('div', { className: 'flex items-center gap-3' }, avatar(name),
  el('div', { className: 'min-w-0' }, el('a', { href: `#employee-${id}`, className: 'link inline-block min-w-28 font-semibold whitespace-normal', textContent: name }),
    el('div', { className: 'text-sm text-muted', textContent: about })));
// A colored number box; the tone is a status, or one of the same colors for money.
function tile(label, value, tone) {
  const node = el('div', { className: 'tile' }, el('dt', { textContent: label }), el('dd', { textContent: value }));
  node.dataset.tone = tone;
  return node;
}
// On phones a table row becomes a card, and each cell shows its column name (see .stack in styles.css).
const labelCells = new MutationObserver((changes) => {
  for (const row of changes.flatMap((change) => [...change.addedNodes])) {
    if (!row.isConnected) continue; // already replaced by a newer render
    const columns = [...row.closest('table').tHead.rows[0].cells].filter((th) => !th.hidden);
    [...row.cells].forEach((cell, i) => { cell.dataset.label = (columns[i].querySelector('button') ?? columns[i]).firstChild.textContent; });
  }
});
for (const table of document.querySelectorAll('.stack')) labelCells.observe(table.tBodies[0], { childList: true });

function showSignIn() {
  user = null;
  loadId++; // ignore anything still loading
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('rows').replaceChildren();
  Object.assign(table, TABLE_DEFAULTS);
  $('search').value = $('status-filter').value = '';
  $('page-size').value = table.size;
  $('info').replaceChildren();
  $('monthly').replaceChildren();
  $('birthdays').replaceChildren();
  $('tardiness').replaceChildren();
  $('net-pay').replaceChildren();
  $('tardiness-total').textContent = $('net-pay-total').textContent = '';
  $('summary').replaceChildren();
  $('my-day').replaceChildren();
  $('who').replaceChildren();
  hero.clear();
  $('account').hidden = $('content').hidden = $('profile').hidden = true;
  $('nav').hidden = $('details').hidden = $('requests').hidden = true;
  $('payroll').hidden = $('payslip').hidden = $('leave').hidden = $('leave-history').hidden = $('leave-view').hidden = true;
  for (const id of ['profile-details', 'profile-personal', 'profile-schedules', 'profile-rows', 'details-facts', 'details-pending-changes', 'request-list']) {
    $(id).replaceChildren();
  }
  payroll.clear();
  leave.clear();
  leaveHistory.clear();
  $('details-form').reset();
  $('app-header').hidden = $('app').hidden = true;
  $('sign-in').hidden = false;
  $('setup-hint').hidden = !setup;
  $('sign-in-title').textContent = $('sign-in-button').textContent = setup ? 'Create account' : 'Sign in';
  const { password, code } = $('sign-in-form').elements;
  $('setup-code').hidden = code.disabled = !(setup && needsCode);
  password.autocomplete = setup ? 'new-password' : 'current-password';
  password.minLength = setup ? 8 : 0;
  landing.open();
}
async function start() {
  const session = await api('GET', '/session');
  setup = session.setup;
  needsCode = session.setupCode;
  if (!session.user) return showSignIn();
  user = session.user;
  const isHr = user.role === 'hr';
  $('who').replaceChildren(avatar(user.name ?? user.email), `${user.name ?? user.email} (${isHr ? 'HR/Admin' : 'Employee'})`);
  $('summary').hidden = $('info-add').hidden = $('monthly-add').hidden = $('actions-column').hidden = $('add-employee').hidden = !isHr;
  $('table-tools').hidden = $('pager').hidden = !isHr;
  $('list-title').textContent = isHr ? 'Employee list' : 'My attendance';
  $('nav').querySelector('[data-page=details]').hidden = !user.employeeId;
  $('nav').querySelector('[data-page=payroll]').hidden = !isHr;
  showRequestCount(isHr ? 0 : null);
  showLeaveCount(null);
  await route();
}
// The address picks the page: #employee-5 is that employee's page, #payslip-5 is one
// payslip, #leave-5 one approved leave, #details, #leave, #leave-history, #requests and #payroll are their own pages, and anything else is the daily one.
async function route() {
  const { hash } = location;
  const id = /^#employee-(\d+)$/.exec(hash)?.[1];
  const slip = user.role === 'hr' && /^#payslip-(\d+)$/.exec(hash)?.[1];
  const leaveId = /^#leave-(\d+)$/.exec(hash)?.[1];
  const page = id ? 'profile' : slip ? 'payslip' : hash === '#details' && user.employeeId ? 'details'
    : leaveId ? 'leave-view' : hash === '#leave-history' ? 'leave-history' : hash === '#leave' ? 'leave' : hash === '#requests' && user.role === 'hr' ? 'requests'
      : hash === '#payroll' && user.role === 'hr' ? 'payroll' : 'content';
  const loaders = {
    profile: () => loadProfile(id), details: loadDetails, leave: () => leave.load(), requests: loadRequests,
    'leave-history': () => leaveHistory.load(), 'leave-view': () => leaveHistory.loadLeave(leaveId),
    payroll: () => payroll.load(), payslip: () => payroll.loadPayslip(slip), content: () => load(current?.date),
  };
  try {
    await loaders[page]();
  } catch (err) {
    if (page === 'content' || !user) throw err;
    history.replaceState(null, '', location.pathname);
    await route();
    throw err;
  }
  if (!user || location.hash !== hash) return; // signed out or moved on meanwhile
  $('sign-in').hidden = true;
  $('app-header').hidden = $('app').hidden = false;
  $('account').hidden = $('nav').hidden = false;
  for (const name of Object.keys(loaders)) $(name).hidden = name !== page;
  $('date-label').hidden = page !== 'content';
  introduce(page);
  scrollTo(0, 0);
  for (const link of $('nav').children) {
    if (link.dataset.page === (page.startsWith('leave-') ? 'leave' : page)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
// The title and the cat's words for each page. The daily page's words come from render().
function introduce(page) {
  const waiting = (count) => count ? `${count} waiting for you!` : 'All caught up!';
  const isHr = user.role === 'hr';
  const [title, about, says] = {
    content: [],
    profile: ['Employee page', 'Schedule, personal details and attendance.', 'Nice to see you!'],
    details: ['My details', 'Your contact information and your pay.', 'All about you!'],
    leave: ['Leave', 'Ask for time off and see where each request stands.', isHr ? waiting($('leave-pending').children.length) : 'Time to recharge?'],
    'leave-history': ['Leave history', isHr ? 'Every approved leave, newest first.' : 'Your approved leave, newest first.', 'Rest is important!'],
    'leave-view': ['Approved leave', 'The dates, the reason and when it was approved.', 'Enjoy the break!'],
    requests: ['Change requests', 'Approve or decline the changes employees asked for.', waiting($('request-list').children.length)],
    payroll: ['Payroll', 'Salaries and payslips, month by month.', 'Payday is a good day!'],
    payslip: ['Payslip', 'Ready to print or save as PDF.', 'Looks good to me!'],
  }[page];
  hero.title(title, about ?? '', user.name);
  if (says) hero.say(says);
}
async function loadProfile(employeeId, month) {
  const id = ++loadId;
  const data = await api('GET', `/employees/${employeeId}${month ? `?month=${month}` : ''}`);
  if (id !== loadId) return;
  profile = data;
  renderProfile();
}
const badge = (status) =>
  el('span', { className: `badge ${STATUS_CLASS[status]}`, textContent: LABELS[status] });
const fact = (label, value) => el('div', {},
  el('dt', { className: 'text-sm text-muted', textContent: label }),
  el('dd', { className: 'font-semibold wrap-anywhere', textContent: value }));
const formatDay = (date, options) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...options });

function renderProfile() {
  const { employee, month, thisMonth, summary, attendance } = profile;
  $('profile-name').replaceChildren(avatar(employee.name), employee.name);
  $('profile-personal-empty').hidden = Boolean(profile.details);
  $('profile-personal').replaceChildren(...(profile.details ? detailFacts(profile.details) : []));
  $('profile-details').replaceChildren(
    fact('Email', employee.email), fact('Department', employee.department || 'Not set'),
    fact('Position', employee.position || 'Not set'), fact('Status', employee.active ? 'Active' : 'Inactive'));
  renderSchedules();
  $('profile-month').textContent = `Attendance, ${formatDay(`${month}-01`, { month: 'long', year: 'numeric' })}`;
  $('month-next').disabled = month >= thisMonth;
  $('profile-summary').replaceChildren(...Object.entries(summary).map(([key, count]) => tile(LABELS[key], count, key)));
  $('profile-empty').hidden = attendance.length > 0;
  $('profile-rows').replaceChildren(...attendance.map((r) => el('tr', { className: '*:px-2.5 *:py-2' },
    el('td', { textContent: formatDay(r.date, { weekday: 'short', day: 'numeric', month: 'short' }) }),
    el('td', {}, badge(r.status)),
    el('td', { textContent: r.checkIn ?? '-' }),
    el('td', { textContent: r.checkOut ?? '-' }),
    el('td', { textContent: r.lateMinutes || '-' }),
    el('td', { className: 'min-w-32 whitespace-normal wrap-anywhere', textContent: r.note }))));
}

const WEEK = ['1', '2', '3', '4', '5', '6', '0']; // Monday first; 0 is Sunday
// 2026-03-01 is a Sunday.
const dayName = (digit) => formatDay(`2026-03-0${Number(digit) + 1}`, { weekday: 'short' });
$('schedule-days').append(...WEEK.map((digit) => el('label', { className: 'day' },
  el('input', { type: 'checkbox', name: 'days', value: digit }), dayName(digit))));
const HOURS = { start: 'Start', end: 'End', breakMinutes: 'Break (min)' };
// One row of times per weekday, used when "Different times per day" is ticked.
const hourRows = new Map(WEEK.map((digit) => {
  const name = formatDay(`2026-03-0${Number(digit) + 1}`, { weekday: 'long' });
  const inputs = Object.fromEntries(Object.keys(HOURS).map((key) => [key, el('input', {
    className: 'field min-w-0 px-2', required: true, ariaLabel: `${name} ${HOURS[key]}`,
    ...(key === 'breakMinutes' ? { type: 'number', min: '0', max: '1439', step: '1' } : { type: 'time' }) })]));
  const row = el('fieldset', { className: 'hours-row' }, el('legend', { className: 'font-semibold', textContent: name }),
    ...Object.entries(inputs).map(([key, input]) => el('label', { className: 'grid gap-1 text-sm text-muted' }, HOURS[key], input)));
  return [digit, { row, inputs }];
}));
$('schedule-hours').append(...[...hourRows.values()].map(({ row }) => row));
// A disabled fieldset is neither checked nor sent, so hidden times cannot block saving.
function syncSchedule() {
  const { perDay, days } = $('schedule-form').elements;
  $('schedule-same').hidden = $('schedule-same').disabled = perDay.checked;
  $('schedule-hours').hidden = !perDay.checked;
  for (const box of days) {
    const { row } = hourRows.get(box.value);
    row.hidden = row.disabled = !(perDay.checked && box.checked);
  }
}
const fillHours = (digit, hours) => { for (const key of Object.keys(HOURS)) hourRows.get(digit).inputs[key].value = hours[key]; };
const readHours = (fields) => ({ start: fields.start.value, end: fields.end.value, breakMinutes: Number(fields.breakMinutes.value) });
$('schedule-days').onchange = syncSchedule;
$('schedule-form').elements.perDay.onchange = (e) => {
  const { elements } = $('schedule-form');
  if (e.target.checked) for (const digit of WEEK) fillHours(digit, { start: elements.start.value, end: elements.end.value, breakMinutes: elements.breakMinutes.value });
  syncSchedule();
};
// Days with the same times share a line: "Mon Tue Wed 08:00–17:00, 60 min break".
function scheduleLines(s) {
  const lines = new Map();
  for (const digit of WEEK.filter((d) => s.days.includes(d))) {
    const { start, end, breakMinutes } = s.hours[digit] ?? s;
    const times = `${start}\u2013${end}${end < start ? ' (next day)' : ''}, ${breakMinutes ? `${breakMinutes} min` : 'no'} break`;
    lines.set(times, [...(lines.get(times) ?? []), dayName(digit)]);
  }
  return [...lines].map(([times, days]) => `${days.join(' ')}: ${times}`);
}

function renderSchedules() {
  const { employee, schedules, defaultStart, today } = profile;
  const isHr = user.role === 'hr';
  const now = schedules.find((s) => s.from <= today);
  $('schedule-set').hidden = !isHr;
  $('profile-schedules').replaceChildren(...schedules.map((s) => {
    const from = formatDay(s.from, { day: 'numeric', month: 'short', year: 'numeric' });
    const row = el('li', { className: 'note flex flex-wrap items-center gap-x-3 gap-y-1' },
      el('div', { className: s === now ? 'font-semibold' : 'text-muted' }, ...scheduleLines(s).map((line) => el('p', { textContent: line }))),
      el('span', { className: 'text-sm text-muted', textContent: `from ${from}${s === now ? ' (current)' : ''}` }));
    if (isHr) {
      row.append(button('Remove', () => confirm(`Remove the schedule from ${from}? Days it covered will use the one before it.`) && attempt(async () => {
        await api('DELETE', `/employees/${employee.id}/schedule/${s.from}`);
        await loadProfile(employee.id, profile.month);
      })));
    }
    return row;
  }));
  if (!now) {
    $('profile-schedules').append(el('li', { className: 'note', textContent: `Default: late after ${defaultStart}, every day.` }));
  }
}
$('schedule-set').onclick = () => {
  const { employee, schedules, defaultStart, today } = profile;
  const s = schedules.find((row) => row.from <= today) ?? { start: defaultStart, end: '', breakMinutes: 0, days: '12345', hours: {} };
  const { elements } = $('schedule-form');
  $('schedule-form').reset();
  $('schedule-name').textContent = `Work schedule, ${employee.name}`;
  $('schedule-error').hidden = true;
  elements.from.value = today;
  for (const key of ['start', 'end', 'breakMinutes']) elements[key].value = s[key];
  for (const box of elements.days) box.checked = s.days.includes(box.value);
  elements.perDay.checked = Object.keys(s.hours).length > 0;
  for (const digit of WEEK) fillHours(digit, s.hours[digit] ?? s);
  syncSchedule();
  $('schedule').showModal();
};
$('schedule-cancel').onclick = () => $('schedule').close();
$('schedule-form').onsubmit = (e) => {
  e.preventDefault();
  const { elements } = e.target;
  attempt(async () => {
    const days = [...elements.days].filter((box) => box.checked).map((box) => box.value);
    const perDay = elements.perDay.checked && days.length > 0;
    // With different times, the first working day's are sent as the usual ones.
    await api('PUT', `/employees/${profile.employee.id}/schedule`, {
      from: elements.from.value, ...readHours(perDay ? hourRows.get(days[0]).inputs : elements),
      days: days.map(Number),
      hours: perDay ? Object.fromEntries(days.map((digit) => [digit, readHours(hourRows.get(digit).inputs)])) : {},
      recheck: elements.recheck.checked,
    });
    $('schedule').close();
    await loadProfile(profile.employee.id, profile.month);
  }, $('schedule-error'));
};
// Call before loading; the result tells whether that load is still the latest one.
const startLoad = () => { const id = ++loadId; return () => id === loadId; };
const showLeaveCount = (count) => { $('leave-count').textContent = count || ''; }; // HR/Admin only
const landing = createLanding($);
const hero = createHero($);
const payroll = createPayroll({ $, api, attempt, button, el, formatDay, person, primary, startLoad, tile });
const leave = createLeave({ $, api, attempt, button, el, formatDay, getUser: () => user, person, primary, showCount: showLeaveCount, startLoad });
const leaveHistory = createLeaveHistory({ $, api, button, el, fact, formatDay, getUser: () => user, person, startLoad, tile });
function changeMonth(step) {
  const d = new Date(`${profile.month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + step);
  attempt(() => loadProfile(profile.employee.id, d.toISOString().slice(0, 7)));
}
$('month-prev').onclick = () => changeMonth(-1);
$('month-next').onclick = () => changeMonth(1);
window.onhashchange = () => user && attempt(route);

const DETAIL_LABELS = {
  phone: 'Phone', birthDate: 'Birth date', address: 'Address', civilStatus: 'Civil status',
  emergencyName: 'Emergency contact name', emergencyPhone: 'Emergency contact phone',
};
const detailText = (key, value) => !value ? 'Not given'
  : key === 'birthDate' ? formatDay(value, { day: 'numeric', month: 'long', year: 'numeric' }) : value;
const detailFacts = (details) => Object.entries(DETAIL_LABELS).map(([key, label]) => fact(label, detailText(key, details[key])));
// Only the fields that differ, as "current" next to "requested".
const changeList = (from, to) => el('dl', { className: 'grid gap-3' }, ...Object.entries(DETAIL_LABELS)
  .filter(([key]) => from[key] !== to[key])
  .map(([key, label]) => el('div', {},
    el('dt', { className: 'text-sm text-muted', textContent: label }),
    el('dd', { className: 'wrap-anywhere' }, el('del', { className: 'text-muted', textContent: detailText(key, from[key]) }),
      ' \u2192 ', el('ins', { className: 'font-semibold no-underline', textContent: detailText(key, to[key]) })))));

let mine;
async function loadDetails() {
  const id = ++loadId;
  const [data, pay] = await Promise.all([api('GET', '/details'), api('GET', '/net-pay')]);
  if (id !== loadId) return;
  mine = data;
  renderDetails();
  renderNetPay(pay);
}
// The signed-in person's own net salary, January to December.
let payYear;
function renderNetPay({ year, thisYear, currency, months }) {
  payYear = Number(year);
  $('net-pay-title').textContent = `My net salary, ${year}`;
  $('year-next').disabled = year >= thisYear;
  const most = Math.max(...months.map(({ net }) => net ?? 0), 1);
  $('net-pay').replaceChildren(...months.map(({ month, net }) => {
    const bar = el('div', { className: 'pay-bar' });
    bar.style.width = `${(Math.max(net ?? 0, 0) / most) * 100}%`;
    return el('tr', { className: '*:px-2.5 *:py-1.5' },
    el('td', { textContent: formatDay(`${month}-01`, { month: 'long' }) }), el('td', { className: 'hidden sm:table-cell' }, bar),
    el('td', { className: `text-right tabular-nums ${net === null ? 'text-muted' : ''}`, textContent: net === null ? 'No payslip' : payroll.money(net) }));
  }));
  $('net-pay-total').textContent = payroll.money(months.reduce((total, { net }) => total + (net ?? 0), 0), currency);
}
// Loads only the pay, so a details form being filled in is left alone.
const changeYear = (step) => attempt(async () => {
  const id = ++loadId;
  const pay = await api('GET', `/net-pay?year=${payYear + step}`);
  if (id === loadId) renderNetPay(pay);
});
$('year-prev').onclick = () => changeYear(-1);
$('year-next').onclick = () => changeYear(1);
function renderDetails(changing = false) {
  const { details, request } = mine;
  const pending = request?.status === 'pending';
  const form = $('details-form');
  $('details-pending').hidden = !pending;
  if (pending) {
    $('details-pending-date').textContent = `Sent ${request.createdAt}. Your current details stay in use until it is approved.`;
    $('details-pending-changes').replaceChildren(changeList(details, request.data));
  }
  $('details-decided').hidden = !request || pending;
  $('details-decided').textContent = request?.status === 'declined'
    ? `Your last change was declined${request.reason ? `: ${request.reason}` : '.'}` : 'Your last change was approved.';
  $('details-hint').textContent = !details
    ? 'You can save this form only once, so check it first. After that, HR/Admin must approve any change.'
    : changing ? 'Edit what needs to change. It takes effect once HR/Admin approves it.'
      : 'Your details are saved. HR/Admin must approve any change.';
  $('details-saved').hidden = !details || changing;
  $('details-facts').replaceChildren(...(details ? detailFacts(details) : []));
  $('details-change').hidden = pending;
  form.hidden = Boolean(details) && !changing;
  $('details-submit').textContent = details ? 'Send for approval' : 'Save details';
  $('details-cancel').hidden = !details;
  form.reset();
  if (details) for (const key of Object.keys(DETAIL_LABELS)) form.elements[key].value = details[key];
}
$('details-change').onclick = () => renderDetails(true);
$('details-cancel').onclick = () => renderDetails();
$('details-form').onsubmit = (e) => {
  e.preventDefault();
  if (!mine.details && !confirm('Save your details? You can do this only once. Later changes need HR/Admin approval.')) return;
  attempt(async () => {
    await api('POST', mine.details ? '/details/request' : '/details', Object.fromEntries(new FormData(e.target)));
    await loadDetails();
  });
};

function showRequestCount(count) {
  $('nav').querySelector('[data-page=requests]').hidden = count == null; // HR/Admin only
  $('request-count').textContent = count || '';
}
async function loadRequests() {
  const id = ++loadId;
  const requests = await api('GET', '/detail-requests');
  if (id !== loadId) return;
  showRequestCount(requests.length);
  $('requests-empty').hidden = requests.length > 0;
  $('request-list').replaceChildren(...requests.map((r) => {
    const reason = el('input', { className: 'field', maxLength: 500 });
    const decide = (approve) => attempt(async () => {
      try {
        await api('POST', `/detail-requests/${r.id}`, { approve, reason: reason.value });
      } finally {
        if (user) await loadRequests(); // also shows when someone else decided first
      }
    });
    return el('section', { className: 'card' },
      el('h3', { className: 'mb-4' }, person(r.employeeId, r.name, `Sent ${r.createdAt}`)),
      changeList(r.details, r.data),
      el('label', { className: 'mt-4 mb-3 grid max-w-md gap-1' }, 'Reason if declining (optional, the employee sees it)', reason),
      el('div', { className: 'flex gap-2' }, primary('Approve', () => decide(true)), button('Decline', () => decide(false))));
  }));
}

function renderTable() {
  const isHr = user.role === 'hr';
  const { date, today, attendance } = current;
  const view = tableView(attendance, table);
  table.page = view.page;
  for (const th of $('columns').querySelectorAll('[data-sort]')) {
    const active = th.dataset.sort === table.sort;
    if (active) th.setAttribute('aria-sort', table.descending ? 'descending' : 'ascending');
    else th.removeAttribute('aria-sort');
    th.querySelector('span').textContent = active ? (table.descending ? '\u2193' : '\u2191') : '';
  }
  $('empty').hidden = view.total > 0;
  $('empty').textContent = attendance.length ? 'No employees match your search.'
    : isHr ? 'No employees yet. Add the first one below.' : 'No attendance to show.';
  $('range').textContent = view.total ? `Showing ${view.start + 1}\u2013${view.start + view.rows.length} of ${view.total}` : '';
  $('page').textContent = `Page ${view.page} of ${view.pages}`;
  $('page-prev').disabled = view.page === 1;
  $('page-next').disabled = view.page === view.pages;
  $('rows').replaceChildren(...view.rows.map((r) => {
    const actions = el('div', { className: 'actions' });
    const employeeId = r.employeeId;
    if (date === today && !r.status && !r.openShift) actions.append(primary('Check in', () => act('POST', '/attendance/check-in', { employeeId })));
    if (date === today && (r.openShift || (r.checkIn && !r.checkOut))) actions.append(button('Check out', () => act('POST', '/attendance/check-out', { employeeId })));
    if (isHr) actions.append(button('Edit', () => openEdit(r)), button('Login', () => openLogin(r)));
    const status = r.status ?? 'unrecorded';
    return el('tr', { className: '*:px-2.5 *:py-2' },
      el('td', {}, person(employeeId, r.name, r.position)),
      el('td', { textContent: r.department || '–' }),
      el('td', {}, badge(status)),
      el('td', { textContent: r.checkIn ?? '–' }),
      el('td', { textContent: r.checkOut ?? '–' }),
      el('td', { className: 'min-w-32 whitespace-normal wrap-anywhere', textContent: r.note }),
      ...(isHr ? [el('td', {}, actions)] : [])); // employees use the big button in renderMyDay
  }));
}
// One big button for the signed-in person's own check-in and check-out, today only.
function renderMyDay() {
  const { date, today, attendance, summary } = current;
  const row = attendance.find((r) => r.employeeId === user.employeeId);
  const step = (path, cheer) => () => attempt(async () => {
    await api('POST', `/attendance/${path}`, { employeeId: user.employeeId });
    await load(current.date);
    hero.cheer(cheer);
  });
  let [title, about, says, action] = ['', '', 'Hello there!'];
  if (!row) says = 'Hello there!';
  else if (row.openShift) {
    [title, about, says] = ['You’re on last night’s shift', `Since ${row.openShift}. Check out when you finish.`, 'Almost done!'];
    action = primary('Check out', step('check-out', 'Nice work tonight!'));
  } else if (!row.status) {
    [title, about, says] = ['Ready to start?', 'You have not checked in yet today.', 'Ready when you are!'];
    action = primary('Check in', step('check-in', 'Yay, you’re in!'));
  } else if (row.checkIn && !row.checkOut) {
    [title, about, says] = ['You’re checked in', `Since ${row.checkIn}. Check out when you finish for the day.`, 'Have a great day!'];
    action = primary('Check out', step('check-out', 'Nice work today!'));
  } else if (row.checkOut) [title, about, says] = ['All done for today', `${row.checkIn ?? '–'} to ${row.checkOut}. Enjoy your time off!`, 'Nice work today!'];
  else if (row.status === 'leave') [title, about, says] = ['You’re on leave today', 'Rest well and enjoy your day.', 'Enjoy your day off!'];
  else [title, about] = [`Marked ${LABELS[row.status].toLowerCase()} today`, 'If this is wrong, please tell HR/Admin.'];
  $('my-day').hidden = date !== today || !row;
  $('my-day').replaceChildren(el('div', {}, el('h2', { className: 'text-2xl font-extrabold', textContent: title }), el('p', { textContent: about })), ...(action ? [action] : []));
  if (summary) {
    says = !summary.total ? 'Let’s add your team!' : summary.unrecorded ? `${summary.unrecorded} not recorded yet` : 'Everyone is recorded!';
  } else if (date !== today) says = 'Let’s look back!';
  hero.say(says);
}
// The signed-in person's own late days, one tick each. Hidden for logins without an employee.
function renderTardiness() {
  const { date, tardiness } = current;
  $('tardiness-section').hidden = !tardiness;
  if (!tardiness) return;
  const { days, minutes } = tardiness;
  $('tardiness-title').textContent = `My ${formatDay(date, { month: 'long' })} tardiness`;
  $('tardiness-total').textContent = days.length
    ? `Late ${days.length} ${days.length === 1 ? 'time' : 'times'}, ${minutes} min` : 'Not late this month.';
  $('tardiness').replaceChildren(...days.map((d) => el('li', {
    className: `badge ${STATUS_CLASS.late}`,
    textContent: `${formatDay(d.date, { month: 'short', day: 'numeric' })}${d.minutes ? `, ${d.minutes} min` : ''}`,
  })));
}
function render() {
  const isHr = user.role === 'hr';
  const { date, summary, info, monthly, birthdays } = current;
  $('date').value = date;
  showRequestCount(current.pendingRequests);
  showLeaveCount(current.pendingLeave);
  $('summary').replaceChildren(...Object.entries(summary ? LABELS : {}).map(([key, label]) =>
    tile(label, summary[key], key)));
  renderMyDay();
  renderTable();
  $('info').replaceChildren(...(info.length ? info.map((i) => el('li', { className: 'note bg-amber-100 wrap-anywhere' },
    el('strong', { textContent: i.title }), el('p', { className: 'my-1 whitespace-pre-wrap', textContent: i.body }),
    ...(isHr ? [button('Remove', () => confirm(`Remove "${i.title}"?`) && act('DELETE', `/daily-info/${i.id}`))] : [])))
    : [el('li', { className: 'empty', textContent: 'Nothing posted for this day.' })]));
  $('monthly-month').textContent = `Shown every day of ${formatDay(date, { month: 'long', year: 'numeric' })}`;
  $('monthly').replaceChildren(...(monthly.length ? monthly.map((i) => el('li', { className: 'note bg-sky-100 wrap-anywhere' },
    el('strong', { textContent: i.title }), el('p', { className: 'my-1 whitespace-pre-wrap', textContent: i.body }),
    ...(isHr ? [el('div', { className: 'flex gap-2' }, button('Edit', () => openMonthlyEdit(i)),
      button('Remove', () => confirm(`Remove "${i.title}"?`) && act('DELETE', `/monthly-info/${i.id}`)))] : [])))
    : [el('li', { className: 'empty', textContent: 'Nothing posted for this month.' })]));
  renderTardiness();
  $('birthdays-title').textContent = `${formatDay(date, { month: 'long' })} birthdays`;
  // 2000 is a leap year, so 29 February is always a valid date here.
  $('birthdays').replaceChildren(...(birthdays.length ? birthdays.map((b) => el('li', { className: 'flex items-center gap-3' }, avatar(b.name),
    el('span', { className: 'grow font-semibold wrap-anywhere', textContent: b.name }),
    el('span', { className: 'whitespace-nowrap text-muted', textContent: formatDay(`2000-${b.day}`, { day: 'numeric', month: 'long' }) })))
    : [el('li', { className: 'empty', textContent: 'No birthdays this month.' })]));
}

function updateTable(changes) {
  Object.assign(table, { page: 1 }, changes);
  renderTable();
}
$('search').oninput = (e) => updateTable({ search: e.target.value });
$('status-filter').onchange = (e) => updateTable({ status: e.target.value });
$('page-size').onchange = (e) => updateTable({ size: Number(e.target.value) });
$('page-prev').onclick = () => updateTable({ page: table.page - 1 });
$('page-next').onclick = () => updateTable({ page: table.page + 1 });
for (const th of $('columns').querySelectorAll('[data-sort]')) {
  const { sort } = th.dataset;
  th.querySelector('button').onclick = () => updateTable({ sort, descending: table.sort === sort && !table.descending });
}

const editForm = $('edit-form').elements;
function syncTimes() {
  const off = ['absent', 'leave'].includes(editForm.status.value);
  for (const field of [editForm.checkIn, editForm.checkOut]) {
    field.disabled = off;
    if (off) field.value = '';
  }
}
function openEdit(r) {
  editing = { employeeId: r.employeeId, date: current.date };
  editStart = r.start;
  $('edit-start').textContent = r.start
    ? `Late after ${r.start}. Changing the check-in updates the status; to excuse a late day, set it to Present afterwards.`
    : 'Rest day: a check-in is never late.';
  $('edit-name').textContent = `${r.name}, ${current.date}`;
  $('edit-error').hidden = true;
  editForm.status.value = r.status ?? 'present';
  editForm.checkIn.value = r.checkIn ?? '';
  editForm.checkOut.value = r.checkOut ?? '';
  editForm.note.value = r.note;
  syncTimes();
  $('edit').showModal();
}
editForm.status.onchange = syncTimes;
// Both times are HH:MM, so they compare as text. HR/Admin can still pick another status afterwards.
editForm.checkIn.oninput = () => {
  const { value } = editForm.checkIn;
  if (value) editForm.status.value = editStart && value > editStart ? 'late' : 'present';
};
$('cancel').onclick = () => $('edit').close();
$('edit-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('PUT', '/attendance', { ...editing, ...Object.fromEntries(new FormData(e.target)) });
    $('edit').close();
    await load(editing.date);
  }, $('edit-error'));
};
$('info-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('POST', '/daily-info', { date: current.date, ...Object.fromEntries(new FormData(e.target)) });
    e.target.reset();
    await load(current.date);
  });
};
$('monthly-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('POST', '/monthly-info', { month: current.date.slice(0, 7), ...Object.fromEntries(new FormData(e.target)) });
    e.target.reset();
    await load(current.date);
  });
};
const monthlyForm = $('monthly-edit-form').elements;
function openMonthlyEdit(i) {
  editingMonthly = i.id;
  $('monthly-edit-error').hidden = true;
  for (const key of ['month', 'title', 'body']) monthlyForm[key].value = i[key];
  $('monthly-edit').showModal();
}
$('monthly-cancel').onclick = () => $('monthly-edit').close();
$('monthly-edit-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('PUT', `/monthly-info/${editingMonthly}`, Object.fromEntries(new FormData(e.target)));
    $('monthly-edit').close();
    await load(current.date);
  }, $('monthly-edit-error'));
};
$('employee-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('POST', '/employees', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await load(current.date);
  });
};
const loginForm = $('login-form').elements;
function syncLogin() {
  const none = loginForm.role.value === 'none';
  loginForm.password.disabled = none;
  if (none) loginForm.password.value = '';
  loginForm.password.required = !none && !loginFor.loginRole;
}
function openLogin(r) {
  loginFor = r;
  $('login-form').reset();
  $('login-name').textContent = `Login for ${r.name}`;
  $('login-password-label').textContent = r.loginRole ? 'New password (blank keeps the current one)' : 'Password (at least 8 characters)';
  $('login-error').hidden = true;
  loginForm.role.value = r.loginRole ?? 'employee';
  syncLogin();
  $('login').showModal();
}
loginForm.role.onchange = syncLogin;
$('login-cancel').onclick = () => $('login').close();
$('login-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('PUT', `/employees/${loginFor.employeeId}/login`, Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    $('login').close();
    await load(current.date);
  }, $('login-error'));
};
$('open-password').onclick = () => {
  $('password-form').reset();
  $('password-error').hidden = true;
  $('password').showModal();
};
$('password-cancel').onclick = () => $('password').close();
$('password-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('POST', '/password', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    $('password').close();
  }, $('password-error'));
};
$('sign-in-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    try {
      await api('POST', setup ? '/setup' : '/login', Object.fromEntries(new FormData(e.target)));
    } catch (err) {
      landing.oops();
      throw err;
    }
    e.target.reset();
    await start();
  });
};
$('logout').onclick = () => attempt(async () => {
  await api('POST', '/logout');
  history.replaceState(null, '', location.pathname);
  current = undefined;
  setup = false;
  showSignIn();
});
$('date').onchange = (e) => e.target.value && attempt(() => load(e.target.value));
attempt(start);

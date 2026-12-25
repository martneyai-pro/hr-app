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
let loginFor;
let current;
let editing;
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
async function attempt(action, errorBox = $('error')) {
  errorBox.hidden = true;
  try {
    await action();
  } catch (err) {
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
const button = (label, onclick) => el('button', { type: 'button', className: 'btn', textContent: label, onclick });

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
  $('summary').replaceChildren();
  $('account').hidden = $('content').hidden = $('profile').hidden = true;
  $('nav').hidden = $('details').hidden = $('requests').hidden = true;
  for (const id of ['profile-details', 'profile-personal', 'profile-rows', 'details-facts', 'details-pending-changes', 'request-list']) {
    $(id).replaceChildren();
  }
  $('details-form').reset();
  $('sign-in').hidden = false;
  $('setup-hint').hidden = !setup;
  $('sign-in-title').textContent = $('sign-in-button').textContent = setup ? 'Create account' : 'Sign in';
  const { password } = $('sign-in-form').elements;
  password.autocomplete = setup ? 'new-password' : 'current-password';
  password.minLength = setup ? 8 : 0;
}
async function start() {
  const session = await api('GET', '/session');
  setup = session.setup;
  if (!session.user) return showSignIn();
  user = session.user;
  const isHr = user.role === 'hr';
  $('who').textContent = `${user.name ?? user.email} (${isHr ? 'HR/Admin' : 'Employee'})`;
  $('summary').hidden = $('info-form').hidden = $('monthly-form').hidden = $('add-employee').hidden = !isHr;
  $('table-tools').hidden = $('pager').hidden = !isHr;
  $('list-title').textContent = isHr ? 'Employee list' : 'My attendance';
  $('nav').querySelector('[data-page=details]').hidden = !user.employeeId;
  showRequestCount(null);
  await route();
}
// The address picks the page: #employee-5 is that employee's page, #details and #requests
// are their own pages, and anything else is the daily one.
async function route() {
  const { hash } = location;
  const id = /^#employee-(\d+)$/.exec(hash)?.[1];
  const page = id ? 'profile' : hash === '#details' && user.employeeId ? 'details'
    : hash === '#requests' && user.role === 'hr' ? 'requests' : 'content';
  const loaders = { profile: () => loadProfile(id), details: loadDetails, requests: loadRequests, content: () => load(current?.date) };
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
  $('account').hidden = $('nav').hidden = false;
  for (const name of Object.keys(loaders)) $(name).hidden = name !== page;
  $('date-label').hidden = page !== 'content';
  for (const link of $('nav').children) {
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
async function loadProfile(employeeId, month) {
  const id = ++loadId;
  const data = await api('GET', `/employees/${employeeId}${month ? `?month=${month}` : ''}`);
  if (id !== loadId) return;
  profile = data;
  renderProfile();
}
const badge = (status) =>
  el('span', { className: `rounded px-2 py-0.5 text-sm ${STATUS_CLASS[status]}`, textContent: LABELS[status] });
const fact = (label, value) => el('div', {},
  el('dt', { className: 'text-sm text-muted', textContent: label }),
  el('dd', { className: 'wrap-anywhere', textContent: value }));
const formatDay = (date, options) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...options });

function renderProfile() {
  const { employee, month, thisMonth, summary, attendance } = profile;
  $('profile-name').textContent = employee.name;
  $('profile-personal-empty').hidden = Boolean(profile.details);
  $('profile-personal').replaceChildren(...(profile.details ? detailFacts(profile.details) : []));
  $('profile-details').replaceChildren(
    fact('Email', employee.email), fact('Department', employee.department || 'Not set'),
    fact('Position', employee.position || 'Not set'), fact('Status', employee.active ? 'Active' : 'Inactive'));
  $('profile-month').textContent = `Attendance, ${formatDay(`${month}-01`, { month: 'long', year: 'numeric' })}`;
  $('month-next').disabled = month >= thisMonth;
  $('profile-summary').replaceChildren(...Object.entries(summary).map(([key, count]) => fact(LABELS[key], count)));
  $('profile-empty').hidden = attendance.length > 0;
  $('profile-rows').replaceChildren(...attendance.map((r) => el('tr', { className: '*:px-2.5 *:py-2' },
    el('td', { textContent: formatDay(r.date, { weekday: 'short', day: 'numeric', month: 'short' }) }),
    el('td', {}, badge(r.status)),
    el('td', { textContent: r.checkIn ?? '-' }),
    el('td', { textContent: r.checkOut ?? '-' }),
    el('td', { className: 'min-w-32 whitespace-normal wrap-anywhere', textContent: r.note }))));
}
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
  const data = await api('GET', '/details');
  if (id !== loadId) return;
  mine = data;
  renderDetails();
}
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
  $('request-count').textContent = count ? ` (${count})` : '';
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
    const approve = button('Approve', () => decide(true));
    approve.className = 'btn-primary';
    return el('section', { className: 'card' },
      el('h3', { className: 'font-bold' }, el('a', { href: `#employee-${r.employeeId}`, className: 'link', textContent: r.name })),
      el('p', { className: 'mb-3 text-sm text-muted', textContent: `Sent ${r.createdAt}` }),
      changeList(r.details, r.data),
      el('label', { className: 'mt-4 mb-3 grid max-w-md gap-1' }, 'Reason if declining (optional, the employee sees it)', reason),
      el('div', { className: 'flex gap-2' }, approve, button('Decline', () => decide(false))));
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
    const actions = el('div', { className: 'flex gap-2' });
    const employeeId = r.employeeId;
    if (date === today && !r.status) actions.append(button('Check in', () => act('POST', '/attendance/check-in', { employeeId })));
    if (date === today && r.checkIn && !r.checkOut) actions.append(button('Check out', () => act('POST', '/attendance/check-out', { employeeId })));
    if (isHr) actions.append(button('Edit', () => openEdit(r)), button('Login', () => openLogin(r)));
    const status = r.status ?? 'unrecorded';
    return el('tr', { className: '*:px-2.5 *:py-2' },
      el('td', {}, el('a', { href: `#employee-${employeeId}`, className: 'link', textContent: r.name }),
        el('div', { className: 'text-sm text-muted', textContent: r.position })),
      el('td', { textContent: r.department || '–' }),
      el('td', {}, badge(status)),
      el('td', { textContent: r.checkIn ?? '–' }),
      el('td', { textContent: r.checkOut ?? '–' }),
      el('td', { className: 'min-w-32 whitespace-normal wrap-anywhere', textContent: r.note }),
      el('td', {}, actions));
  }));
}
// Words appear one by one. Only redrawn for a new verse, so other updates do not replay it.
function renderVerse() {
  const { verse, today } = current;
  if ($('verse-reference').textContent === verse.reference) return;
  $('verse').dataset.weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // picks the colors
  $('verse-reference').textContent = verse.reference;
  $('verse-text').replaceChildren(...verse.text.split(' ').flatMap((word, i, words) => {
    const span = el('span', { className: 'verse-word', textContent: word });
    span.style.animationDelay = `${i * Math.min(60, 1500 / words.length)}ms`; // long verses go faster
    return [span, ' '];
  }));
}
function render() {
  const isHr = user.role === 'hr';
  const { date, summary, info, monthly, birthdays } = current;
  $('date').value = date;
  showRequestCount(current.pendingRequests);
  renderVerse();
  $('summary').replaceChildren(...Object.entries(summary ? LABELS : {}).map(([key, label]) =>
    el('div', { className: 'rounded-lg border border-line bg-white px-3.5 py-2.5' },
      el('dt', { className: 'text-sm text-muted', textContent: label }),
      el('dd', { className: 'text-2xl font-semibold', textContent: summary[key] }))));
  renderTable();
  $('info').replaceChildren(...(info.length ? info.map((i) => el('li', { className: 'py-2 wrap-anywhere' },
    el('strong', { textContent: i.title }), el('p', { className: 'my-1 whitespace-pre-wrap', textContent: i.body }),
    ...(isHr ? [button('Remove', () => confirm(`Remove "${i.title}"?`) && act('DELETE', `/daily-info/${i.id}`))] : [])))
    : [el('li', { className: 'py-2', textContent: 'Nothing posted for this day.' })]));
  $('monthly-month').textContent = `Shown every day of ${formatDay(date, { month: 'long', year: 'numeric' })}`;
  $('monthly').replaceChildren(...(monthly.length ? monthly.map((i) => el('li', { className: 'py-2 wrap-anywhere' },
    el('strong', { textContent: i.title }), el('p', { className: 'my-1 whitespace-pre-wrap', textContent: i.body }),
    ...(isHr ? [el('div', { className: 'flex gap-2' }, button('Edit', () => openMonthlyEdit(i)),
      button('Remove', () => confirm(`Remove "${i.title}"?`) && act('DELETE', `/monthly-info/${i.id}`)))] : [])))
    : [el('li', { className: 'py-2', textContent: 'Nothing posted for this month.' })]));
  $('birthdays-title').textContent = `${formatDay(date, { month: 'long' })} birthdays`;
  // 2000 is a leap year, so 29 February is always a valid date here.
  $('birthdays').replaceChildren(...(birthdays.length ? birthdays.map((b) => el('li', { className: 'flex justify-between gap-3 py-2' },
    el('span', { className: 'wrap-anywhere', textContent: b.name }),
    el('span', { className: 'whitespace-nowrap text-muted', textContent: formatDay(`2000-${b.day}`, { day: 'numeric', month: 'long' }) })))
    : [el('li', { className: 'py-2', textContent: 'No birthdays this month.' })]));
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
    await api('POST', setup ? '/setup' : '/login', Object.fromEntries(new FormData(e.target)));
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

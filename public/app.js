const $ = (id) => document.getElementById(id);
const LABELS = { total: 'Employees', present: 'Present', late: 'Late', absent: 'Absent', leave: 'On leave', unrecorded: 'Not recorded' };
let current;
let editing;
let loadId = 0;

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
  const data = res.status === 204 ? null : await res.json();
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
const button = (label, onclick) => el('button', { type: 'button', textContent: label, onclick });

function render() {
  const { date, today, summary, attendance, info } = current;
  $('date').value = date;
  $('summary').replaceChildren(...Object.entries(LABELS).map(([key, label]) =>
    el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: summary[key] }))));
  $('empty').hidden = attendance.length > 0;
  $('rows').replaceChildren(...attendance.map((r) => {
    const actions = el('div', { className: 'actions' });
    const employeeId = r.employeeId;
    if (date === today && !r.status) actions.append(button('Check in', () => act('POST', '/attendance/check-in', { employeeId })));
    if (date === today && r.checkIn && !r.checkOut) actions.append(button('Check out', () => act('POST', '/attendance/check-out', { employeeId })));
    actions.append(button('Edit', () => openEdit(r)));
    return el('tr', {},
      el('td', { textContent: r.name, title: r.position }),
      el('td', { textContent: r.department || '–' }),
      el('td', {}, el('span', { className: `status ${r.status ?? ''}`, textContent: LABELS[r.status ?? 'unrecorded'] })),
      el('td', { textContent: r.checkIn ?? '–' }),
      el('td', { textContent: r.checkOut ?? '–' }),
      el('td', { className: 'note', textContent: r.note }),
      el('td', {}, actions));
  }));
  $('info').replaceChildren(...(info.length ? info.map((i) => el('li', {},
    el('strong', { textContent: i.title }), el('p', { textContent: i.body }),
    button('Remove', () => confirm(`Remove "${i.title}"?`) && act('DELETE', `/daily-info/${i.id}`))))
    : [el('li', { textContent: 'Nothing posted for this day.' })]));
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
$('employee-form').onsubmit = (e) => {
  e.preventDefault();
  attempt(async () => {
    await api('POST', '/employees', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await load(current.date);
  });
};
$('date').onchange = (e) => e.target.value && attempt(() => load(e.target.value));
attempt(() => load());

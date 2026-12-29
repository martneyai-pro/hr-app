/** The Leave page. Helpers come from app.js. */
export function createLeave({ $, api, attempt, button, el, formatDay, getUser, person, primary, showCount, startLoad }) {
  const form = $('leave-form').elements;
  // Full class names, so Tailwind can find them when it builds the styles.
  const STATUS = {
    approved: ['Approved', 'bg-green-100 text-green-900'],
    declined: ['Declined', 'bg-red-100 text-red-900'],
    cancelled: ['Cancelled', 'bg-slate-200 text-navy'],
  };
  let year;
  let previewId = 0;

  const isHr = () => getUser().role === 'hr';
  const dates = (r, options) => [...new Set([r.from, r.to])]
    .map((date) => formatDay(date, { day: 'numeric', month: 'short', year: 'numeric', ...options })).join(' – ');
  const count = (days) => `${days} working ${days === 1 ? 'day' : 'days'}`;

  async function load(newYear = year) {
    const isLatest = startLoad();
    const [data, employees] = await Promise.all([
      api('GET', `/leave${newYear ? `?year=${newYear}` : ''}`), isHr() ? api('GET', '/employees') : []]);
    if (!isLatest()) return;
    year = Number(data.year);
    renderForm(data.types, employees.filter((e) => e.active));
    renderPending(data.pending);
    renderDecided(data.decided);
    if (isHr()) showCount(data.pending.length);
  }
  // Also reloads after a failure, which shows when someone else decided first.
  const act = (path, body) => attempt(async () => {
    try {
      await api('POST', path, body);
    } finally {
      if (getUser()) await load();
    }
  });

  // Keeps what is already chosen, since this also runs when a request is decided.
  function renderForm(types, employees) {
    const own = getUser().employeeId;
    const chosen = form.employeeId.value || String(own ?? '');
    $('leave-employee').hidden = !isHr();
    form.employeeId.disabled = !isHr();
    form.employeeId.replaceChildren(el('option', { value: '', textContent: 'Choose an employee' }),
      ...employees.map((e) => el('option', { value: e.id, textContent: e.name })));
    form.employeeId.value = employees.some((e) => String(e.id) === chosen) ? chosen : '';
    if (!form.type.options.length) form.type.append(...types.map((type) => el('option', { textContent: type })));
  }
  function renderPending(requests) {
    $('leave-none').hidden = requests.length > 0;
    $('leave-pending').replaceChildren(...requests.map((r) => {
      const actions = el('div', { className: 'mt-3 flex flex-wrap gap-2' });
      const item = el('li', { className: 'note' }, ...(isHr() ? [person(r.employeeId, r.name)] : []),
        el('p', { className: 'mt-1 font-semibold wrap-anywhere', textContent: `${r.type} leave` }),
        el('p', { textContent: `${dates(r, { weekday: 'short' })}, ${count(r.days)}` }),
        el('p', { className: 'my-1 whitespace-pre-wrap wrap-anywhere', textContent: r.reason }),
        el('p', { className: 'text-sm text-muted', textContent: `Sent ${r.createdAt}` }));
      if (r.canDecide) {
        const reason = el('input', { className: 'field', maxLength: 500 });
        item.append(el('label', { className: 'mt-3 grid max-w-md gap-1' }, 'Reason if declining (optional, the employee sees it)', reason));
        actions.append(primary('Approve', () => act(`/leave/${r.id}`, { approve: true })), button('Decline', () => act(`/leave/${r.id}`, { approve: false, reason: reason.value })));
      } else if (isHr()) {
        item.append(el('p', { className: 'text-sm text-muted', textContent: 'Another HR/Admin must decide your own request.' }));
      }
      if (r.employeeId === getUser().employeeId) {
        actions.append(button('Cancel request', () => confirm('Cancel this leave request?') && act(`/leave/${r.id}/cancel`)));
      }
      item.append(actions);
      return item;
    }));
  }
  function renderDecided(requests) {
    $('leave-year').textContent = `${isHr() ? 'Leave' : 'My leave'} in ${year}`;
    $('leave-empty').hidden = requests.length > 0;
    $('leave-name-column').hidden = !isHr();
    $('leave-rows').replaceChildren(...requests.map((r) => {
      const [label, colors] = STATUS[r.status];
      const by = r.decidedBy ? `By ${r.decidedBy}` : '';
      return el('tr', { className: '*:px-2.5 *:py-2' },
        ...(isHr() ? [el('td', {}, person(r.employeeId, r.name))] : []),
        el('td', { textContent: r.type }),
        el('td', { textContent: dates(r) }),
        el('td', { className: 'tabular-nums', textContent: r.days }),
        el('td', { className: 'min-w-40 whitespace-normal wrap-anywhere', textContent: r.reason }),
        el('td', { className: 'min-w-32 whitespace-normal wrap-anywhere' },
          el('span', { className: `badge ${colors}`, textContent: label }),
          el('div', { className: 'text-sm text-muted', textContent: [r.decision, by].filter(Boolean).join('. ') })),
        el('td', {}, el('div', { className: 'actions' },
          ...(r.status === 'approved' ? [button('View', () => { location.hash = `leave-${r.id}`; })] : []),
          ...(r.canCancel ? [button('Cancel leave', () =>
          confirm(`Cancel this leave for ${r.name}? Its days are also removed from attendance.`) && act(`/leave/${r.id}/cancel`))] : []))));
    }));
  }

  const employeeId = () => isHr() ? Number(form.employeeId.value) : getUser().employeeId;
  // Shows how many working days the chosen dates use.
  async function preview() {
    const id = ++previewId;
    const { from, to } = form;
    to.min = from.value;
    $('leave-days').textContent = '';
    if (!from.value || !to.value || !employeeId()) return;
    let message;
    try {
      const { days } = await api('GET', `/leave/days?employeeId=${employeeId()}&from=${from.value}&to=${to.value}`);
      message = days ? `Uses ${count(days)}. Rest days are not counted.` : 'There are no working days in those dates.';
    } catch (err) {
      message = err.message;
    }
    if (id === previewId) $('leave-days').textContent = message;
  }
  form.from.onchange = () => {
    if (!form.to.value) form.to.value = form.from.value;
    preview();
  };
  form.to.onchange = form.employeeId.onchange = preview;
  $('leave-form').onsubmit = (e) => {
    e.preventDefault();
    attempt(async () => {
      await api('POST', '/leave', { ...Object.fromEntries(new FormData(e.target)), employeeId: employeeId() });
      resetForm();
      await load();
    }, $('leave-error'));
  };
  function resetForm() {
    previewId++; // ignore a count still loading
    $('leave-form').reset();
    form.to.min = '';
    $('leave-days').textContent = '';
    $('leave-error').hidden = true;
  }
  $('leave-prev').onclick = () => attempt(() => load(year - 1));
  $('leave-next').onclick = () => attempt(() => load(year + 1));

  /** Forget everything when someone signs out, so the next person cannot see it. */
  function clear() {
    year = undefined;
    resetForm();
    for (const id of ['leave-pending', 'leave-rows']) $(id).replaceChildren();
    form.employeeId.replaceChildren();
  }
  return { load, clear };
}

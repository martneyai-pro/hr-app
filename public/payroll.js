/** The Payroll and Payslip pages. Helpers come from app.js; amounts from the server are whole cents. */
export function createPayroll({ $, api, attempt, button, el, formatDay, startLoad }) {
  let current;
  let editing;

  const money = (cents, currency = '') =>
    `${currency} ${(cents / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim();
  const monthName = (month) => formatDay(`${month}-01`, { month: 'long', year: 'numeric' });
  const amount = (cents) => el('td', { className: 'text-right tabular-nums', textContent: cents == null ? '–' : money(cents) });
  const missing = () => current.rows.filter((r) => r.active && !r.payslip && r.salary !== null);

  async function load(month = current?.month) {
    const isLatest = startLoad();
    const data = await api('GET', `/payroll${month ? `?month=${month}` : ''}`);
    if (!isLatest()) return;
    current = data;
    render();
  }
  const act = (method, path, body) => attempt(async () => {
    await api(method, path, body);
    await load();
  });

  function render() {
    const { month, currency, totals, rows } = current;
    $('payroll-month').value = month;
    $('payroll-title').textContent = `Payroll, ${monthName(month)}`;
    $('payroll-totals').replaceChildren(...[
      ['Payslips', totals.payslips], ['Base pay', money(totals.base, currency)],
      ['Additions', money(totals.additions, currency)], ['Deductions', money(totals.deductions, currency)],
      ['Total net pay', money(totals.net, currency)],
    ].map(([label, value]) => el('div', { className: 'rounded-lg border border-line bg-white px-3.5 py-2.5' },
      el('dt', { className: 'text-sm text-muted', textContent: label }),
      el('dd', { className: 'text-xl font-semibold wrap-anywhere', textContent: value }))));
    $('payroll-create-all').disabled = missing().length === 0;
    $('payroll-empty').hidden = rows.length > 0;
    $('payroll-rows').replaceChildren(...rows.map((r) => {
      const p = r.payslip;
      const actions = el('div', { className: 'flex gap-2' }, button(r.salary === null ? 'Set salary' : 'Salary', () => openSalary(r)));
      if (p) {
        actions.append(
          button('Edit', () => openPayslip(r)),
          button('View', () => { location.hash = `payslip-${p.id}`; }),
          button('Remove', () => confirm(`Remove the payslip for ${r.name}?`) && act('DELETE', `/payslips/${p.id}`)),
        );
      } else if (r.active && r.salary !== null) {
        actions.append(button('Create payslip', () => act('POST', '/payslips', { employeeId: r.employeeId, month })));
      }
      return el('tr', { className: '*:px-2.5 *:py-2' },
        el('td', {}, el('a', { href: `#employee-${r.employeeId}`, className: 'link', textContent: r.name }),
          el('div', { className: 'text-sm text-muted', textContent: r.department })),
        amount(r.salary), amount(p?.base), amount(p?.additions), amount(p?.deductions), amount(p?.net), el('td', {}, actions));
    }));
  }
  $('payroll-month').onchange = (e) => /^\d{4}-\d{2}$/.test(e.target.value) && attempt(() => load(e.target.value));
  $('payroll-create-all').onclick = () => attempt(async () => {
    $('payroll-create-all').disabled = true; // render() turns it back on when needed
    const { month } = current;
    try {
      for (const { employeeId } of missing()) await api('POST', '/payslips', { employeeId, month });
    } finally {
      if (current) await load(month); // `current` is gone after signing out
    }
  });

  function openSalary(r) {
    editing = r.employeeId;
    $('salary-name').textContent = r.name;
    $('salary-error').hidden = true;
    $('salary-form').elements.amount.value = r.salary === null ? '' : (r.salary / 100).toFixed(2);
    $('salary').showModal();
  }
  $('salary-cancel').onclick = () => $('salary').close();
  $('salary-form').onsubmit = (e) => {
    e.preventDefault();
    attempt(async () => {
      await api('PUT', `/employees/${editing}/salary`, Object.fromEntries(new FormData(e.target)));
      $('salary').close();
      await load();
    }, $('salary-error'));
  };

  const readItems = () => [...$('payslip-items').children].map((row) => ({
    kind: row.dataset.kind,
    label: row.querySelector('[name=label]').value,
    amount: row.querySelector('[name=amount]').value,
    tardiness: 'tardiness' in row.dataset,
  }));
  function updateNet() {
    const cents = (value) => Math.round(Number(value) * 100);
    const net = readItems().reduce((total, i) => total + (i.kind === 'addition' ? 1 : -1) * cents(i.amount), cents($('payslip-base').value));
    $('payslip-edit-net').textContent = money(net, current.currency);
  }
  function addItem(kind, item) {
    const name = kind === 'addition' ? 'Addition' : 'Deduction';
    const label = el('input', { name: 'label', className: 'field min-w-0', required: true, maxLength: 200,
      value: item?.label ?? '', placeholder: 'Description', ariaLabel: `${name} description` });
    const value = el('input', { name: 'amount', className: 'field min-w-0', type: 'number', min: '0.01', max: '999999999.99', step: '0.01',
      required: true, value: item ? (item.amount / 100).toFixed(2) : '', placeholder: 'Amount', ariaLabel: `${name} amount` });
    const row = el('div', { className: 'grid grid-cols-2 items-center gap-2 sm:grid-cols-[6rem_1fr_8rem_auto]' },
      el('span', { textContent: name }), label, value, button('Remove', () => { row.remove(); updateNet(); }));
    row.dataset.kind = kind;
    if (item?.tardiness) row.dataset.tardiness = '';
    $('payslip-items').append(row);
    if (!item) label.focus();
  }
  function openPayslip(r) {
    editing = r.payslip.id;
    $('payslip-edit-name').textContent = `${r.name}, ${monthName(current.month)}`;
    $('payslip-error').hidden = $('payslip-tardiness').hidden = true;
    $('payslip-base').value = (r.payslip.base / 100).toFixed(2);
    $('payslip-items').replaceChildren();
    for (const item of r.payslip.items) addItem(item.kind, item);
    updateNet();
    $('payslip-edit').showModal();
  }
  $('add-addition').onclick = () => addItem('addition');
  $('add-deduction').onclick = () => addItem('deduction');
  // Replaces the tardiness line using current attendance and the base pay in the form.
  $('update-tardiness').onclick = () => attempt(async () => {
    const id = editing;
    const { item } = await api('GET', `/payslips/${id}/tardiness?base=${encodeURIComponent($('payslip-base').value)}`);
    if (id !== editing || !$('payslip-edit').open) return; // closed or switched meanwhile
    for (const row of $('payslip-items').querySelectorAll('[data-tardiness]')) row.remove();
    if (item) addItem(item.kind, item);
    updateNet();
    $('payslip-tardiness').textContent = item ? `${item.label}: ${money(item.amount, current.currency)}. Save to keep it.` : 'No tardiness to deduct this month.';
    $('payslip-tardiness').hidden = false;
  }, $('payslip-error'));
  $('payslip-form').oninput = updateNet;
  $('payslip-cancel').onclick = () => $('payslip-edit').close();
  $('payslip-form').onsubmit = (e) => {
    e.preventDefault();
    attempt(async () => {
      await api('PUT', `/payslips/${editing}`, { base: $('payslip-base').value, items: readItems() });
      $('payslip-edit').close();
      await load();
    }, $('payslip-error'));
  };

  async function loadPayslip(id) {
    const isLatest = startLoad();
    const p = await api('GET', `/payslips/${id}`);
    if (!isLatest()) return;
    const line = (label, value) => el('tr', { className: '*:px-2.5 *:py-2' },
      el('td', { className: 'wrap-anywhere', textContent: label }), el('td', { className: 'text-right tabular-nums', textContent: value }));
    const items = (kind, sign) => p.items.filter((i) => i.kind === kind).map((i) => line(i.label, `${sign}${money(i.amount)}`));
    $('payslip-month').textContent = monthName(p.month);
    $('payslip-name').textContent = p.name;
    $('payslip-job').textContent = [p.position, p.department].filter(Boolean).join(', ');
    $('payslip-lines').replaceChildren(line('Base pay', money(p.base)), ...items('addition', '+'), ...items('deduction', '−'));
    $('payslip-net').textContent = money(p.net, p.currency);
  }
  $('payslip-print').onclick = () => print();

  /** Forget everything when someone signs out, so the next person cannot see it. */
  function clear() {
    current = undefined;
    for (const id of ['payroll-rows', 'payroll-totals', 'payslip-lines', 'payslip-items']) $(id).replaceChildren();
    for (const id of ['payslip-month', 'payslip-name', 'payslip-job', 'payslip-net', 'payslip-edit-net', 'payslip-edit-name', 'salary-name']) $(id).textContent = '';
    $('salary-form').reset();
    $('payslip-form').reset();
  }
  return { load, loadPayslip, clear, money };
}

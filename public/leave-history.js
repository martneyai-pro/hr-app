/** The Leave history page and the page of one approved leave. Helpers come from app.js. */
export function createLeaveHistory({ $, api, button, el, fact, formatDay, getUser, person, startLoad, tile }) {
  const FILTERS = ['history-search', 'history-type', 'history-year'];
  // Full class names, so Tailwind can find them when it builds the styles.
  const PHASE = {
    upcoming: ['Upcoming', 'bg-sky-100 text-sky-900'],
    now: ['On leave now', 'bg-amber-100 text-amber-900'],
    finished: ['Finished', 'bg-green-100 text-green-900'],
  };
  let current;

  const isHr = () => getUser().role === 'hr';
  const day = (date, options) => formatDay(date, { day: 'numeric', month: 'short', year: 'numeric', ...options });
  const range = ({ from, to }, options) => [...new Set([from, to])].map((date) => day(date, options)).join(' – ');
  const phase = ({ from, to }, today) => today < from ? 'upcoming' : today > to ? 'finished' : 'now';
  const phaseBadge = (leave, today) => {
    const [label, colors] = PHASE[phase(leave, today)];
    return el('span', { className: `badge ${colors}`, textContent: label });
  };

  async function load() {
    const isLatest = startLoad();
    const data = await api('GET', '/leave/history');
    if (!isLatest()) return;
    current = data;
    const years = data.leaves.flatMap((r) => [r.from.slice(0, 4), r.to.slice(0, 4)]);
    fill('history-type', 'All types', data.types);
    fill('history-year', 'All years', [...new Set(years)].sort().reverse());
    $('history-search-label').hidden = $('history-name-column').hidden = !isHr();
    render();
  }
  // Keeps the chosen filter when coming back from one leave, as long as it still exists.
  function fill(id, all, values) {
    const chosen = $(id).value;
    $(id).replaceChildren(el('option', { value: '', textContent: all }),
      ...values.map((value) => el('option', { value, textContent: value })));
    $(id).value = values.includes(chosen) ? chosen : '';
  }
  function render() {
    const { today, leaves } = current;
    const [search, type, year] = FILTERS.map((id) => $(id).value.trim());
    const rows = leaves.filter((r) => r.name.toLowerCase().includes(search.toLowerCase()) && (!type || r.type === type)
      && (!year || (r.from.slice(0, 4) <= year && r.to.slice(0, 4) >= year)));
    // Leave that crosses New Year counts only its days in the chosen year.
    const days = rows.flatMap((r) => r.dates).filter((date) => date.startsWith(year)).length;
    $('history-summary').replaceChildren(tile('Approved leaves', rows.length, 'present'),
      tile(year ? `Working days in ${year}` : 'Working days', days, 'leave'),
      tile('Upcoming', rows.filter((r) => phase(r, today) === 'upcoming').length, 'late'));
    $('history-empty').hidden = rows.length > 0;
    $('history-empty').textContent = leaves.length ? 'No approved leave matches your filters.' : 'No approved leave yet.';
    $('history-rows').replaceChildren(...rows.map((r) => el('tr', { className: '*:px-2.5 *:py-2' },
      ...(isHr() ? [el('td', {}, person(r.employeeId, r.name, r.department))] : []),
      el('td', { textContent: r.type }),
      el('td', { textContent: range(r) }),
      el('td', { className: 'tabular-nums', textContent: r.dates.length }),
      el('td', {}, phaseBadge(r, today)),
      el('td', { textContent: r.decidedAt ? day(r.decidedAt.slice(0, 10)) : '–' }),
      el('td', {}, Object.assign(button('View', () => { location.hash = `leave-${r.id}`; }),
        { ariaLabel: `View ${r.name}, ${r.type} leave, ${range(r)}` })))));
  }
  for (const id of FILTERS) $(id).oninput = render;

  async function loadLeave(id) {
    const isLatest = startLoad();
    const r = await api('GET', `/leave/${id}`);
    if (!isLatest()) return;
    $('leave-view-title').textContent = `${r.type} leave`;
    $('leave-view-phase').replaceChildren(phaseBadge(r, r.today));
    $('leave-view-person').replaceChildren(person(r.employeeId, r.name, [r.position, r.department].filter(Boolean).join(', ')));
    $('leave-view-facts').replaceChildren(
      fact('Dates', range(r, { weekday: 'short' })), fact('Working days', r.dates.length),
      fact('Requested', r.createdAt), fact('Approved', r.decidedAt ?? 'Not recorded'),
      ...(isHr() ? [fact('Approved by', r.decidedBy ?? 'Not recorded')] : []));
    $('leave-view-reason').textContent = r.reason;
    $('leave-view-days').replaceChildren(...r.dates.map((date) => el('li', { className: 'badge bg-sky-100 text-sky-900',
      textContent: day(date, { weekday: 'short' }) })));
  }

  /** Forget everything when someone signs out, so the next person cannot see it. */
  function clear() {
    current = undefined;
    $('history-search').value = '';
    for (const id of ['history-type', 'history-year', 'history-summary', 'history-rows', 'leave-view-title', 'leave-view-phase',
      'leave-view-person', 'leave-view-facts', 'leave-view-reason', 'leave-view-days']) $(id).replaceChildren();
  }
  return { load, loadLeave, clear };
}

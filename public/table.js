const STATUS_ORDER = ['present', 'late', 'absent', 'leave', 'unrecorded'];
const compareText = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

/** Searches, filters, sorts and pages the employee list. Does not change `rows`. */
export function tableView(rows, { search = '', status = '', sort = 'name', descending = false, page = 1, size = 10 } = {}) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = rows.filter((r) => {
    if (status && (r.status ?? 'unrecorded') !== status) return false;
    const text = [r.name, r.position, r.department, r.note].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const compare = (a, b) => {
    if (sort === 'status') {
      const order = (r) => STATUS_ORDER.indexOf(r.status ?? 'unrecorded');
      return (order(a) - order(b)) * (descending ? -1 : 1);
    }
    // Blank values stay at the end in both directions.
    if (!a[sort] || !b[sort]) return Number(!a[sort]) - Number(!b[sort]);
    return compareText(a[sort], b[sort]) * (descending ? -1 : 1);
  };
  found.sort((a, b) => compare(a, b) || compareText(a.name, b.name));
  const pages = Math.max(1, Math.ceil(found.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { rows: found.slice(start, start + size), total: found.length, page: current, pages, start };
}

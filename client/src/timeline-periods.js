// Periods of the "over time" charts (Combat's Kills Over Time, Mining's Tonnes Over Time): the API
// gives each column a period, "2026-11-03" (a day, or the Monday a week starts) or "2026-11" (a
// month), in the browser's local time (the page sends its UTC offset).

/** A period as a short axis label or a full one. */
export function formatPeriod(period, bucket, isShort) {
  if (bucket === 'month') {
    const [year, month] = period.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, isShort ? { month: 'short', year: '2-digit', timeZone: 'UTC' } : { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const date = new Date(`${period}T00:00:00Z`);
  if (isShort) return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const full = date.toLocaleDateString(undefined, { weekday: bucket === 'day' ? 'short' : undefined, year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return bucket === 'week' ? `Week of ${full}` : full;
}

/**
 * A period's time as a from/to range for the API (to is inclusive, so it ends a second before the
 * next period).
 */
export function periodRange(period, bucket) {
  const [year, month, day = 1] = period.split('-').map(Number);
  const start = new Date(year, month - 1, day);
  const end = bucket === 'month' ? new Date(year, month, 1) : new Date(year, month - 1, day + (bucket === 'week' ? 7 : 1));
  return { from: start.toISOString(), to: new Date(end.getTime() - 1000).toISOString() };
}

/**
 * ColumnChart's props for clicking a column to narrow the whole page to its time: onSelectPeriod
 * gets { label, from, to }. None once every column is already the page's own time (one day
 * clicked), since it can't narrow any further.
 */
export function periodClickProps(periods, bucket, rangeParams, onSelectPeriod) {
  const isAlreadyShown = ({ period }) => {
    const range = periodRange(period, bucket);
    return range.from === rangeParams.from && range.to === rangeParams.to;
  };
  if (periods.every(isAlreadyShown)) return {};
  return {
    onSelectGroup: (group) => onSelectPeriod({ label: group.fullLabel, ...periodRange(group.key, bucket) }),
    selectHint: `Click to show only this ${bucket}`,
  };
}

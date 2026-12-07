import CopyableSystem from '../../components/CopyableSystem.jsx';
import { Badge } from '../../components/ui.jsx';
import { formatNumber } from '../../format.js';

/** Shared display helpers for hauling projects. */

const KIND_BADGES = {
  colonisation: { tone: 'info', label: 'Colonization' },
  colonisation_loading: { tone: 'info', label: 'Colonization Loading' },
  booze_cruise: { tone: 'live', label: 'Booze Cruise' },
  booze_cruise_prep: { tone: 'live', label: 'Booze Cruise Prep' },
  community_goal: { tone: 'accent', label: 'Community Goal' },
  carrier: { tone: 'neutral', label: 'Carrier' },
  station: { tone: 'neutral', label: 'Station' },
  manual: { tone: 'warning', label: 'Your Project', title: 'Made by you, from a start and end time' },
};

/** The kinds, for a filter menu. */
export const KIND_OPTIONS = Object.entries(KIND_BADGES).map(([value, badge]) => ({ value, label: badge.label }));

const PERIOD_DURATIONS_MS = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, '90d': 90 * 864e5, '1y': 365 * 864e5 };

/**
 * The projects matching the list's filters: search (title, the places, their systems, what was
 * carried, the community goal), period (hauled in it at all), and kind.
 * filters: { search, period, from, to, kind }, as useListFilters gives them with the kind added.
 */
export function filterProjects(projects, { search, period, from, to, kind }) {
  const searchText = search?.trim().toLowerCase() ?? '';
  const periodStart = PERIOD_DURATIONS_MS[period] ? Date.now() - PERIOD_DURATIONS_MS[period] : (from ? Date.parse(`${from}T00:00:00`) : null);
  const periodEnd = !PERIOD_DURATIONS_MS[period] && to ? Date.parse(`${to}T23:59:59`) : null;
  return projects.filter((project) => {
    if (kind && project.kind !== kind) return false;
    const startMs = Date.parse(project.startAt);
    const endMs = project.lastActivityAt ? Date.parse(project.lastActivityAt) : startMs;
    if (periodStart !== null && endMs < periodStart) return false;
    if (periodEnd !== null && startMs > periodEnd) return false;
    if (!searchText) return true;
    const searched = [
      project.title, project.autoTitle, project.hub?.name, project.hub?.starSystem, project.communityGoal?.title,
      ...project.places.flatMap((place) => [place.name, place.starSystem]),
      ...project.commodities.map((commodity) => commodity.name),
    ];
    return searched.some((text) => text?.toLowerCase().includes(searchText));
  });
}

export function renderKind(project) {
  const badge = KIND_BADGES[project.kind] ?? { tone: 'neutral', label: project.kind };
  return <Badge tone={badge.tone} title={badge.title}>{badge.label}</Badge>;
}

export function formatTonnes(tonnes) {
  return `${formatNumber(Math.round(tonnes ?? 0))} t`;
}

/** A market (station or carrier), with its system on hover; a click copies the system. */
export function renderMarket(market) {
  if (!market) return <span className="muted">—</span>;
  if (!market.starSystem) return market.name;
  return <CopyableSystem starSystem={market.starSystem} title={`${market.name} · ${market.starSystem}`}>{market.name}</CopyableSystem>;
}

/** "Picked up at", "Dropped off at" for a hub or other end. */
export function describeDirection(isLoad) {
  return isLoad ? 'Picked up at' : 'Dropped off at';
}

export function describeCommanders(project) {
  return project.commanders.map((commander) => `CMDR ${commander.commanderName}`).join(', ');
}

/** A journal timestamp as a value for <input type="datetime-local">, in local time. */
export function toLocalInputValue(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return offsetDate.toISOString().slice(0, 16);
}

/** A datetime-local value (local time) as an ISO time, or null when empty. */
export function fromLocalInputValue(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

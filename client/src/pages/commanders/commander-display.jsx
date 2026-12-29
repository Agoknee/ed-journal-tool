import { formatDateTime, formatNumber } from '../../format.js';

/** What a commander's card and their row in the table (CommandersPage.jsx, CommandersTable.jsx) both show. */

/** The ranks shown, in order; CQC is only in Ranks and Reputation. */
export const DISPLAYED_RANKS = [
  { key: 'Combat', label: 'Combat' }, { key: 'Trade', label: 'Trade' }, { key: 'Explore', label: 'Exploration' },
  { key: 'Exobiologist', label: 'Exobiology' }, { key: 'Soldier', label: 'Mercenary' },
  { key: 'Federation', label: 'Federal Navy' }, { key: 'Empire', label: 'Imperial Navy' },
];

/** Where in the system a commander is, from their last location: { label, value, copyText }, or null when that isn't known. */
export function describePlace(location) {
  if (location?.is_docked) {
    return {
      label: 'Docked At',
      // A carrier with a known name reads "Name (CALLSIGN)"; anything else "Name (StationType)".
      value: location.carrier_name
        ? `${location.carrier_name} (${location.station_name})`
        : `${location.station_name ?? '—'}${location.station_type ? ` (${location.station_type})` : ''}`,
      copyText: location.station_name,
    };
  }
  if (!location?.body) return null;
  return {
    label: 'Near',
    // Only a system's lone star has the system's own name, which Location already shows.
    value: location.body === location.star_system ? 'Star' : location.body,
    copyText: location.body,
  };
}

/** Whether a commander has any Merc Coin to show: some now, or some ever earned (operations' rewards). */
export const hasMercCoins = (mercCoins) => Boolean(mercCoins && (mercCoins.current > 0 || mercCoins.earned > 0));

/** The Merc Coin hover: only the game's statistics give it, once per login, so it can be behind. */
export function describeMercCoins(mercCoins) {
  const lines = [
    `As of the last login, ${formatDateTime(mercCoins.at)} (the game's statistics). Earning or spending some shows at the next login.`,
    mercCoins.earned !== null && `Earned in all: ${formatNumber(mercCoins.earned)}`,
    mercCoins.spent !== null && `Spent in all: ${formatNumber(mercCoins.spent)}`,
    mercCoins.spentOnGear !== null && `On Merc gear: ${formatNumber(mercCoins.spentOnGear)}`,
    mercCoins.spentOnEngineering !== null && `On engineering: ${formatNumber(mercCoins.spentOnEngineering)}`,
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * The game calls a private group just "Group": it's shown as Private Group, with the group's name
 * in the hover so a long name doesn't crowd the card. The name is as typed into the game, often all
 * lowercase, so each word gets a capital; the rest is left alone (a group called "SDC" stays "SDC").
 */
export function formatGameMode(gameMode, groupName) {
  if (!gameMode) return null;
  if (gameMode !== 'Group') return gameMode;
  if (!groupName) return 'Private Group';
  const titledName = groupName.replace(/(^|\s)(\p{Ll})/gu, (match, space, letter) => space + letter.toUpperCase());
  return <span title={`Private Group: ${titledName}`}>Private Group</span>;
}

/**
 * Links from the reporting banner to where a commander's reporting can be resumed: their card on
 * the Commanders page ("#/commanders/<id>"), or the Reporting section in Settings
 * ("#/settings/reporting"). Each page scrolls to its target once it's there.
 */
export function commanderCardHref(commanderId) {
  return `#/commanders/${commanderId}`;
}

export const REPORTING_SETTINGS_HREF = '#/settings/reporting';
export const REPORTING_SETTINGS_ELEMENT_ID = 'settings-reporting';

/** The commander id in "#/commanders/<id>", or null. */
export function commanderIdFromHash() {
  const match = /^#\/commanders\/(\d+)/.exec(window.location.hash);
  return match ? Number(match[1]) : null;
}

/**
 * For a link's onClick: following the link the page is already at changes nothing, so it wouldn't
 * scroll; this scrolls to the element instead.
 */
export function scrollToLinkTarget(clickEvent, href, elementId) {
  const element = document.getElementById(elementId);
  if (element && window.location.hash === href) {
    clickEvent.preventDefault();
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

export function showCommanderCard(clickEvent, commanderId) {
  scrollToLinkTarget(clickEvent, commanderCardHref(commanderId), `commander-card-${commanderId}`);
}

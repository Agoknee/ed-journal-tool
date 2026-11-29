/**
 * Links to a commander's card on the Commanders page: "#/commanders/<id>". CommandersPage scrolls to
 * the card once the cards are there.
 */
export function commanderCardHref(commanderId) {
  return `#/commanders/${commanderId}`;
}

/** The commander id in "#/commanders/<id>", or null. */
export function commanderIdFromHash() {
  const match = /^#\/commanders\/(\d+)/.exec(window.location.hash);
  return match ? Number(match[1]) : null;
}

/**
 * For a link's onClick: following the link the page is already at changes nothing, so it wouldn't
 * scroll; this scrolls to the card instead.
 */
export function showCommanderCard(clickEvent, commanderId) {
  const card = document.getElementById(`commander-card-${commanderId}`);
  if (card && window.location.hash === commanderCardHref(commanderId)) {
    clickEvent.preventDefault();
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

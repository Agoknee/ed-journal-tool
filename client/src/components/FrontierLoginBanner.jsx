import { useState } from 'react';
import { formatRelativeTime } from '../format.js';
import { FRONTIER_SETTINGS_HREF, isLoginEndingSoon, useFrontier } from '../hooks/use-frontier.js';
import { useNow } from '../hooks/use-now.js';

/**
 * Across the top of every page: a commander's Frontier login that has ended (EDJT stops asking
 * until they log in again), or that ends within 3 days (Frontier ends them after 25). Only for
 * commanders with the Frontier API on: turned off, a lost login doesn't matter. The "ends soon"
 * notice can be dismissed until the page is reloaded; the "ended" one stays until it's dealt with.
 */
export function FrontierLoginBanner() {
  const frontier = useFrontier().data;
  const now = useNow(60 * 1000);
  const [dismissedEndsAt, setDismissedEndsAt] = useState(() => new Set());
  if (!frontier) return null;

  const notices = [];
  for (const commander of frontier.commanders) {
    if (!commander.enabled || !commander.login) continue;
    if (commander.status === 'login-needed') {
      notices.push(
        <div key={`ended-${commander.id}`} className="notice notice-warning" role="status">
          CMDR {commander.name}’s Frontier login has ended, so EDJT has stopped asking Frontier’s API for them.{' '}
          <a href={FRONTIER_SETTINGS_HREF} title={commander.loginNeeded?.reason}>Log in again</a>
        </div>,
      );
    } else if (isLoginEndingSoon(commander, now) && !dismissedEndsAt.has(commander.login.endsAt)) {
      notices.push(
        <div key={`ending-${commander.id}`} className="notice notice-info frontier-callback-notice" role="status">
          <span>
            CMDR {commander.name}’s Frontier login ends {formatRelativeTime(commander.login.endsAt)} (Frontier ends logins after 25 days).{' '}
            <a href={FRONTIER_SETTINGS_HREF}>Log in again</a> to keep it going.
          </span>
          <button type="button" className="link-button" onClick={() => setDismissedEndsAt((previous) => new Set(previous).add(commander.login.endsAt))}>Dismiss</button>
        </div>,
      );
    }
  }
  return notices.length > 0 ? <>{notices}</> : null;
}

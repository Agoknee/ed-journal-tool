import { formatSystemName } from '../format.js';
import CopyableText from './CopyableText.jsx';

/**
 * A system name that copies the system's full name when clicked: that's what the galaxy map and
 * route planners search for, even when something else (a body, a station) is what's shown.
 * @param {{ starSystem: string | null, title?: string, children?: React.ReactNode }} props  children replace the shown name
 */
export default function CopyableSystem({ starSystem, title, children }) {
  const shown = children ?? formatSystemName(starSystem);
  if (!starSystem) return shown ?? '—';
  return <CopyableText copyText={starSystem} title={title}>{shown}</CopyableText>;
}

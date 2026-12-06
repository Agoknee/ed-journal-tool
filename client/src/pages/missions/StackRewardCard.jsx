import { useEffect, useState } from 'react';
import { copyToClipboard } from '../../clipboard.js';
import { StatCard } from '../../components/ui.jsx';
import { formatCredits, formatFullCredits } from '../../format.js';
import { getStationNames, renderWingReward } from './mission-display.jsx';

const COPIED_MESSAGE_MS = 1500;

/**
 * A stack's reward (massacre or mining). With wing missions in it, clicking copies the
 * wing-shareable amount and how many stations those missions came from, e.g. "286.17M cr (2 stations)".
 * @param {{ reward: number, wingReward: number, missions: object[] }} props
 */
export default function StackRewardCard({ reward, wingReward, missions }) {
  const [copyStatus, setCopyStatus] = useState(null); // null | 'copied' | 'failed'
  useEffect(() => {
    if (!copyStatus) return undefined;
    const resetTimer = setTimeout(() => setCopyStatus(null), COPIED_MESSAGE_MS);
    return () => clearTimeout(resetTimer);
  }, [copyStatus]);

  if (!wingReward) return <StatCard label="Reward" value={formatCredits(reward)} tone="accent" />;

  const wingStationCount = getStationNames(missions.filter((mission) => mission.is_wing)).length;
  const copyText = `${formatCredits(wingReward)} (${wingStationCount} ${wingStationCount === 1 ? 'station' : 'stations'})`;
  const copy = async () => setCopyStatus((await copyToClipboard(copyText)) ? 'copied' : 'failed');
  return (
    <button type="button" className="stat-card stat-card-accent stat-card-button" onClick={copy} title={`Click to copy the wing-shareable reward (${formatFullCredits(wingReward)}): ${copyText}`}>
      <div className="stat-label">Reward</div>
      <div className="stat-value">{formatCredits(reward)}</div>
      <div className="stat-detail">
        {copyStatus
          ? <span className={`copy-status-text-${copyStatus}`}>{copyStatus === 'copied' ? `Copied ${copyText}` : 'Copy failed'}</span>
          : renderWingReward(wingReward)}
      </div>
    </button>
  );
}

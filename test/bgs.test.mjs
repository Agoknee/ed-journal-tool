import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;

test('bgs: on-foot murders count against the faction in both CommitCrime formats', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Location', {
        StarSystem: 'Sol', SystemAddress: 10477373803,
        Factions: [{ Name: 'Old Format Faction' }, { Name: 'New Format Faction' }],
      }, T(1)),
      // Before 4.5: the faction is a top-level field.
      event('CommitCrime', { CrimeType: 'onFoot_murder', Faction: 'Old Format Faction', Victim: 'Someone', Bounty: 1000 }, T(2)),
      // From 4.5: the faction is a Jurisdictions entry, next to a Powerplay power's.
      event('CommitCrime', {
        CrimeType: 'onFoot_murder',
        Jurisdictions: [
          { Type: 'Faction', Name: 'New Format Faction', FactionID: 1, Bounty: 4000, Confirmed: true, Hostile: true },
          { Type: 'Power', Name: 'Nakato Kaine', PowerID: 200130, Bounty: 1000, Confirmed: true, Hostile: false },
        ],
      }, T(3)),
      // Other crimes aren't BGS activity.
      event('CommitCrime', {
        CrimeType: 'dockingMinorBlockingLandingPad',
        Jurisdictions: [{ Type: 'Faction', Name: 'New Format Faction', FactionID: 1, Fine: 800, Confirmed: true, Hostile: false }],
      }, T(4)),
      event('Shutdown', {}, T(5)),
    ]);
    await fixture.build();

    const { systems } = (await fixture.get(`/api/stats/bgs/activity?commander=${fixture.commanderId()}`)).body;
    assert.equal(systems.length, 1);
    const totalsByFaction = Object.fromEntries(systems[0].factions.map((faction) => [faction.name, faction.totals]));
    assert.deepEqual(totalsByFaction, {
      'Old Format Faction': { groundMurders: 1 },
      'New Format Faction': { groundMurders: 1 },
    });
  } finally {
    await fixture.close();
  }
});

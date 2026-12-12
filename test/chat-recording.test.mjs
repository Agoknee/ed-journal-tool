import assert from 'node:assert/strict';
import test from 'node:test';
import { getChatRecording, removeStoredChat, setChatRecording } from '../src/journals/chat-recording.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute, second = 0) => `2026-01-01T00:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
const ALL_SENDER_TYPES = 'player,npc,system,sent';

/** A session with chat of every kind, a pirate cargo scan, and a kill. */
function chatSession({ at = 10, text = 'o7' } = {}) {
  return [
    ...sessionStart({ at: T(at) }),
    event('ReceiveText', { From: 'Someone', Message: text, Channel: 'local' }, T(at, 1)),
    event('ReceiveText', { From: 'Another', Message: `${text} again`, Channel: 'local' }, T(at, 2)),
    event('ReceiveText', { From: '$npc_name_decorate:#name=Joe;', Message: '$Police_Chatter01;', Message_Localised: 'Move along.', Channel: 'npc' }, T(at, 3)),
    event('ReceiveText', { From: 'Pirate', Message: '$Pirate_OnStartScanCargo07;', Channel: 'npc' }, T(at, 4)),
    event('SendText', { To: 'local', Message: `${text} back` }, T(at, 5)),
    event('Bounty', { VictimFaction: 'Pirates', TotalReward: 1000 }, T(at, 6)),
  ];
}

async function chatMessages(fixture) {
  return (await fixture.get(`/api/stats/chat/messages?senderType=${ALL_SENDER_TYPES}`)).body;
}

function storedEvents(fixture, eventName) {
  return fixture.database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries WHERE event = ?').get(eventName).entryCount;
}

/** Each file's entry count and event counts against the entries actually stored. */
function assertFileCountsMatch(fixture) {
  for (const file of fixture.database.prepare('SELECT id, entry_count FROM journal_files').all()) {
    const stored = fixture.database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries WHERE journal_file_id = ?').get(file.id).entryCount;
    assert.equal(file.entry_count, stored, 'the file’s entry count is what’s stored');
  }
  const eventCounts = fixture.database.prepare(`
    SELECT counts.event, counts.entry_count AS counted, (SELECT COUNT(*) FROM journal_entries entries WHERE entries.journal_file_id = counts.journal_file_id AND entries.event = counts.event) AS stored
    FROM journal_file_events counts
  `).all();
  for (const row of eventCounts) assert.equal(row.counted, row.stored, `${row.event} count`);
}

test('chat recording: off, chat isn’t stored but pirate cargo scans are, and combat still counts them', async () => {
  const fixture = await createFixture();
  try {
    setChatRecording(fixture.database, false);
    fixture.writeJournal(chatSession());
    await fixture.build();

    assert.equal(storedEvents(fixture, 'SendText'), 0);
    assert.equal(storedEvents(fixture, 'ReceiveText'), 1, 'only the pirate scan');
    assert.equal(storedEvents(fixture, 'Bounty'), 1);
    assert.equal(fixture.database.prepare('SELECT line_count FROM journal_files').get().line_count, 9, 'every line is still read');
    assertFileCountsMatch(fixture);
    assert.equal((await chatMessages(fixture)).total, 0, 'the pirate scan isn’t shown as chat');
    const combat = (await fixture.get(`/api/stats/combat/status?commander=${fixture.commanderId()}`)).body.commanders[0];
    assert.equal(combat.scans.total, 1);
  } finally {
    await fixture.close();
  }
});

test('chat recording: turned off, the chat stored is removed, carrying on where it stopped', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(chatSession({ at: 10 }));
    fixture.writeJournal(chatSession({ at: 20, text: 'hello' }));
    await fixture.build();
    assert.equal((await chatMessages(fixture)).total, 10, 'pirate scans are NPC chat too, while chat is recorded');
    const combatStatus = async () => (await fixture.get(`/api/stats/combat/status?commander=${fixture.commanderId()}`)).body.commanders[0];
    const combatBefore = await combatStatus();

    assert.equal(setChatRecording(fixture.database, false), true);
    assert.equal(setChatRecording(fixture.database, false), false, 'already off');
    await fixture.statsEngine.emptyModuleTables('chat');
    assert.equal((await chatMessages(fixture)).total, 0, 'chat is emptied straight away');

    // Stopped after the first chunk (quitting, say): the rest is removed on the next run.
    let chunkCount = 0;
    const stopped = await removeStoredChat(fixture.database, { chunkSize: 2, onProgress: () => { chunkCount += 1; }, shouldStop: () => chunkCount >= 1 });
    assert.equal(stopped.isFinished, false);
    assert.equal(getChatRecording(fixture.database).isRemovalPending, true);
    assertFileCountsMatch(fixture);

    const finished = await removeStoredChat(fixture.database, { chunkSize: 2 });
    assert.equal(finished.isFinished, true);
    assert.equal(stopped.removedCount + finished.removedCount, 8, 'every chat entry but the 2 pirate scans');
    assert.equal(getChatRecording(fixture.database).isRemovalPending, false);
    assert.equal(storedEvents(fixture, 'SendText'), 0);
    assert.equal(storedEvents(fixture, 'ReceiveText'), 2, 'the pirate scans');
    assertFileCountsMatch(fixture);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS rowCount FROM journal_file_events WHERE event = 'SendText'").get().rowCount, 0, 'no empty counts left');

    // Stats built again from what's left: combat's scans and kills are as they were.
    await fixture.statsEngine.rebuild();
    const combatAfter = await combatStatus();
    assert.deepEqual(combatAfter.scans, combatBefore.scans);
    assert.deepEqual(combatAfter.kills, combatBefore.kills);
  } finally {
    await fixture.close();
  }
});

test('chat recording: turned back on, chat is recorded from then on, through a rebuild too', async () => {
  const fixture = await createFixture();
  try {
    setChatRecording(fixture.database, false);
    fixture.writeJournal(chatSession({ at: 10, text: 'while off' }));
    await fixture.build();

    assert.equal(setChatRecording(fixture.database, true), true);
    assert.equal(getChatRecording(fixture.database).isRemovalPending, false, 'turning it on stops the removal');
    fixture.writeJournal(chatSession({ at: 20, text: 'back on' }));
    await fixture.build();

    // The new session's pirate scan is chat again; the one kept while chat was off isn't.
    const expected = ['back on', 'back on again', 'Move along.', 'Pirate OnStartScanCargo07', 'back on back'];
    const messages = (await chatMessages(fixture)).rows.map((row) => row.message);
    assert.deepEqual([...messages].sort(), [...expected].sort());

    await fixture.statsEngine.rebuild('chat');
    const rebuilt = (await chatMessages(fixture)).rows.map((row) => row.message);
    assert.deepEqual([...rebuilt].sort(), [...expected].sort(), 'the pirate scan kept while off isn’t shown after a rebuild');
  } finally {
    await fixture.close();
  }
});

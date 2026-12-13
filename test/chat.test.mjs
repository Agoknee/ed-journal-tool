import assert from 'node:assert/strict';
import test from 'node:test';
import { statModules } from '../src/stats/index.mjs';
import { StatsEngine } from '../src/stats/stats-engine.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute, second = 0) => `2026-01-01T00:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
const ALL = 'senderType=player,npc,system,sent';

/** NPCs repeating themselves, players, a game notice, what the commander sent, and skipped notices. */
function chatter() {
  const police = ['Joe', 'Ann', 'Bob', 'Kim', 'Max'].map((name, index) => event('ReceiveText', {
    From: `$npc_name_decorate:#name=${name};`, Message: '$Police_Chatter01;', Message_Localised: 'Move along.', Channel: 'npc',
  }, T(1, index)));
  return [
    ...sessionStart(),
    ...police,
    event('ReceiveText', { From: 'Zoë', Message: 'o7 commander', Channel: 'local' }, T(2)),
    event('ReceiveText', { From: 'Xander', Message: 'o7 commander', Channel: 'starsystem' }, T(3)),
    event('ReceiveText', { From: '', Message: '$COMMS_entered:#name=Sol;', Channel: 'npc' }, T(4)),
    event('ReceiveText', { From: '', Message: '$STATION_docking_granted;', Message_Localised: 'Docking granted.', Channel: 'npc' }, T(5)),
    event('SendText', { To: 'Zoë', Message: 'move it' }, T(6)),
    event('SendText', { To: 'local', Message: 'o7 commander' }, T(7)),
  ];
}

async function messagesFor(fixture, query = '') {
  return (await fixture.get(`/api/stats/chat/messages?${ALL}${query}`)).body;
}

test('chat: each text is stored once, and filters, search and sorting work through it', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(chatter());
    await fixture.build();

    const all = await messagesFor(fixture);
    assert.equal(all.total, 10, 'the "Entered Channel" notice is skipped');
    assert.equal(all.rows[0].message, 'o7 commander', 'newest first');
    // "o7 commander" from two players and as sent shares one text; "Move along." from five NPCs too.
    const textCount = fixture.database.prepare('SELECT COUNT(*) AS n FROM chat_texts').get().n;
    assert.equal(textCount, 4, 'Move along., o7 commander (received and sent), Docking granted., move it');
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS n FROM chat_texts WHERE message = 'Move along.'").get().n, 1);

    const search = async (text) => (await messagesFor(fixture, `&search=${encodeURIComponent(text)}`)).rows.map((row) => `${row.sender_name ?? `to ${row.recipient}`}: ${row.message}`).sort();
    assert.deepEqual(await search('move'), ['Ann: Move along.', 'Bob: Move along.', 'Joe: Move along.', 'Kim: Move along.', 'Max: Move along.', 'to Zoë: move it'], 'texts, case-insensitively');
    assert.deepEqual(await search('Zoë'), ['Zoë: o7 commander', 'to Zoë: move it'], 'senders and recipients');
    assert.deepEqual(await search('100%'), [], 'LIKE wildcards are matched as text');

    const players = (await fixture.get('/api/stats/chat/messages?senderType=player')).body;
    assert.deepEqual(players.rows.map((row) => row.sender_name).sort(), ['Xander', 'Zoë']);
    const bySender = await fixture.get('/api/stats/chat/messages?senderType=npc&sort=sender&order=asc');
    assert.deepEqual(bySender.body.rows.map((row) => row.sender_name), ['Ann', 'Bob', 'Joe', 'Kim', 'Max']);
    assert.equal((await messagesFor(fixture, '&sender=Joe')).total, 1);

    const totals = (await fixture.get('/api/stats/chat/totals?search=move')).body;
    assert.deepEqual(Object.fromEntries(totals.bySenderType.map((row) => [row.sender_type, row.message_count])), { npc: 5, sent: 1 });

    // Stored as Unix seconds, answered and filtered in the journal's form.
    const stored = fixture.database.prepare('SELECT timestamp FROM chat_messages ORDER BY id DESC LIMIT 1').get().timestamp;
    assert.equal(stored, Date.parse(T(7)) / 1000);
    assert.equal(all.rows[0].timestamp, T(7));
    const inRange = await messagesFor(fixture, `&from=${encodeURIComponent(T(2))}&to=${encodeURIComponent(T(3))}`);
    assert.deepEqual(inRange.rows.map((row) => row.sender_name).sort(), ['Xander', 'Zoë'], 'both ends of the range included');
    assert.equal(inRange.total, 2, 'counted without the joins, with the same filters');
    assert.equal((await messagesFor(fixture, '&search=move&sort=timestamp&order=asc')).rows[0].timestamp, T(1, 0));

    // Several sender types in time order (planned through the time index), and every type (no condition).
    const playersAndSent = (await fixture.get('/api/stats/chat/messages?senderType=player,sent')).body;
    assert.deepEqual(playersAndSent.rows.map((row) => row.timestamp), [T(7), T(6), T(3), T(2)]);
    assert.equal(playersAndSent.total, 4);
    assert.equal((await fixture.get('/api/stats/chat/messages?senderType=npc,npc,player,system,sent')).body.total, 10, 'a type given twice');

    // Built again from the entries (the tables emptied under the same processor), the same.
    await fixture.statsEngine.rebuild('chat');
    assert.deepEqual(await messagesFor(fixture), all);
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM chat_texts').get().n, textCount);
  } finally {
    await fixture.close();
  }
});

test('chat: a database with an old chat table (one text per message, text times) is rebuilt in the new shape', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(chatter());
    await fixture.build();
    // As left by chat version 3.
    fixture.database.exec(`
      DROP TABLE chat_messages; DROP TABLE chat_texts;
      CREATE TABLE chat_messages (id INTEGER PRIMARY KEY, commander_id INTEGER, entry_id INTEGER, timestamp TEXT, sender_type TEXT,
        channel TEXT, sender_name TEXT, recipient TEXT, message TEXT, raw_message TEXT);
      INSERT INTO chat_messages (commander_id, entry_id, timestamp, sender_type, message) VALUES (1, 1, '2026-01-01T00:00:00Z', 'npc', 'old');
    `);
    fixture.database.prepare("UPDATE stat_modules SET version = version - 1, owned_objects = '[{\"type\":\"table\",\"name\":\"chat_messages\"}]' WHERE name = 'chat'").run();

    const engine = new StatsEngine({ database: fixture.database, statModules, eventHub: { publish() {} } });
    engine.initialize();
    await engine.processNewEntries();
    const messages = await messagesFor(fixture);
    assert.equal(messages.total, 10);
    assert.ok(!messages.rows.some((row) => row.message === 'old'));
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE typeof(timestamp) <> 'integer'").get().n, 0);
  } finally {
    await fixture.close();
  }
});

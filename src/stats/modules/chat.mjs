import { Router } from 'express';
import { getChatRecording } from '../../journals/chat-recording.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import { SqlFilter, addStandardFilters, getOrderByClause, getPagination, getSearchPattern, runPaginatedQuery, toUnixSeconds } from '../query-helpers.mjs';

/** Sender types: other players, NPCs (ships, stations, crew), system notices, or messages the commander sent. */
const SENDER_TYPES = ['player', 'npc', 'system', 'sent'];

/**
 * Routine game notices that aren't worth keeping:
 * "Entered Channel: <system>" (every jump) and "No fire zone entered/exited." (every station visit).
 */
const SKIPPED_MESSAGE_PREFIXES = ['$COMMS_entered', '$STATION_NoFireZone_'];

/** Unnamed npc-channel messages with these prefixes are game notices; other unnamed ones are NPC chatter. */
const SYSTEM_MESSAGE_PREFIXES = ['$COMMS_', '$STATION_'];

/**
 * Every chat message received (ReceiveText) or sent (SendText).
 *
 * Each text is stored once (chat_texts) and messages point to it: NPCs say the same few lines over
 * and over (a user's 5.4M messages had 182K different texts), so the table is a fraction of the
 * size, and searching reads the texts once rather than every message.
 *
 * Times are stored as Unix seconds: the timestamp is in the table and three of its indexes, and as
 * a number it takes 4 bytes there instead of the journal's 20 characters. The API still answers
 * with the journal's form.
 */
export default defineStatModule({
  name: 'chat',
  title: 'Chat',
  description: 'Chat messages received and sent, classified as player, NPC, system or sent (routine "Entered Channel" and "No fire zone" notices are skipped).',
  // 5: times as Unix seconds.
  version: 5,
  events: ['ReceiveText', 'SendText'],
  // No foreign key from messages to texts, so the two can be emptied or dropped in any order.
  ownedObjects: [{ type: 'table', name: 'chat_messages' }, { type: 'table', name: 'chat_texts' }],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS chat_texts (
      id            INTEGER PRIMARY KEY,
      message       TEXT NOT NULL,    -- localised text when available
      raw_message   TEXT NOT NULL,    -- as the game wrote it (a $token for game messages)
      UNIQUE (message, raw_message)
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id            INTEGER PRIMARY KEY,
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      entry_id      INTEGER NOT NULL,
      timestamp     INTEGER NOT NULL, -- Unix seconds (the journal's timestamp)
      sender_type   TEXT NOT NULL,    -- player | npc | system | sent
      channel       TEXT,             -- npc, local, starsystem, squadron, wing, player, squadleaders, ...
      sender_name   TEXT,             -- readable sender (NULL for sent messages)
      recipient     TEXT,             -- SendText "To" (channel or player name)
      text_id       INTEGER NOT NULL  -- chat_texts
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_time ON chat_messages(timestamp);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_commander_time ON chat_messages(commander_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_type_time ON chat_messages(sender_type, timestamp);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_sender ON chat_messages(sender_name);
  `,

  createProcessor(database) {
    // The text's id, adding it if it's new. Not cached here: a rebuild empties the table under the
    // same processor.
    const upsertText = database.prepare(`
      INSERT INTO chat_texts (message, raw_message) VALUES (?, ?)
      ON CONFLICT (message, raw_message) DO UPDATE SET message = excluded.message
      RETURNING id
    `);
    const insertChatMessage = database.prepare(`
      INSERT INTO chat_messages (commander_id, entry_id, timestamp, sender_type, channel, sender_name, recipient, text_id)
      VALUES (:commanderId, :entryId, :timestamp, :senderType, :channel, :senderName, :recipient, :textId)
    `);
    const insertMessage = ({ message, rawMessage, timestamp, ...fields }) => {
      const seconds = toUnixSeconds(timestamp);
      // Journal timestamps are always readable; one that isn't has no place in a list sorted by time.
      if (!Number.isFinite(seconds)) return;
      insertChatMessage.run({ ...fields, timestamp: seconds, textId: upsertText.get(message, rawMessage).id });
    };

    return ({ id: entryId, commanderId, event, timestamp, data }) => {
      // Off: nothing is recorded. Turned back on: only chat from then on (see chat-recording.mjs).
      const chatRecording = getChatRecording(database);
      if (!chatRecording.isRecorded || entryId <= chatRecording.recordedFromEntryId) return;
      const rawMessage = data.Message ?? '';
      if (SKIPPED_MESSAGE_PREFIXES.some((prefix) => rawMessage.startsWith(prefix))) return;
      const message = data.Message_Localised ?? cleanGameToken(rawMessage);

      if (event === 'SendText') {
        insertMessage({
          commanderId, entryId, timestamp,
          senderType: 'sent',
          channel: getSentChannel(data.To),
          senderName: null,
          recipient: data.To ?? null,
          message,
          rawMessage,
        });
        return;
      }

      const channel = data.Channel ?? null;
      const senderName = data.From_Localised ?? cleanGameToken(data.From ?? '');
      insertMessage({
        commanderId, entryId, timestamp,
        senderType: getSenderType(channel, data.From, rawMessage),
        channel,
        senderName: senderName || null,
        recipient: null,
        message,
        rawMessage,
      });
    };
  },

  createRouter(database) {
    const router = Router();

    const buildMessageFilter = (query, { includeSenderType = true, isSortedByTime = false } = {}) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), query, {
        commanderColumn: 'messages.commander_id',
        timestampColumn: 'messages.timestamp',
        isTimestampInSeconds: true,
      });
      // The message text is matched among the texts (each once), then their messages.
      const likePattern = getSearchPattern(query);
      if (likePattern) {
        sqlFilter.add(
          `(messages.text_id IN (SELECT id FROM chat_texts WHERE message LIKE ? ESCAPE '\\') OR messages.sender_name LIKE ? ESCAPE '\\' OR messages.recipient LIKE ? ESCAPE '\\')`,
          likePattern, likePattern, likePattern,
        );
      }

      // senderType accepts a comma-separated list, e.g. "player,sent".
      const senderTypes = [...new Set(String(query.senderType ?? '').split(',').filter((senderType) => SENDER_TYPES.includes(senderType)))];
      // Every type is no condition at all. Several, in time order: SQLite would take each type's
      // messages from the type index and sort them all to find a page (seconds for millions of
      // NPC lines), so the unary + keeps it off that index, and it walks the time index instead,
      // stopping after the page. One type is quick either way: its index is in time order.
      if (includeSenderType && senderTypes.length > 0 && senderTypes.length < SENDER_TYPES.length) {
        const column = isSortedByTime && senderTypes.length > 1 ? '+messages.sender_type' : 'messages.sender_type';
        sqlFilter.add(`${column} IN (${senderTypes.map(() => '?').join(', ')})`, ...senderTypes);
      }
      if (query.channel) sqlFilter.add('messages.channel = ?', String(query.channel));
      if (query.sender) sqlFilter.add('messages.sender_name = ?', String(query.sender));
      return sqlFilter;
    };

    // GET /api/stats/chat/messages?commander=&senderType=player,npc,system,sent&channel=&sender=&search=&period=&from=&to=&sort=&order=&limit=&offset=
    router.get('/messages', (request, response) => {
      const sortableColumns = { timestamp: 'messages.timestamp', sender: 'messages.sender_name', channel: 'messages.channel' };
      const sortColumn = sortableColumns[request.query.sort] ?? sortableColumns.timestamp;
      response.json(runPaginatedQuery(database, {
        selectSql: `
          SELECT messages.id, messages.commander_id, commanders.name AS commander_name,
            strftime('%Y-%m-%dT%H:%M:%SZ', messages.timestamp, 'unixepoch') AS timestamp,
            messages.sender_type, messages.channel, messages.sender_name, messages.recipient, texts.message
          FROM chat_messages AS messages
          JOIN commanders ON commanders.id = messages.commander_id
          JOIN chat_texts AS texts ON texts.id = messages.text_id
        `,
        // Every message has its commander and text, so the joins don't change the count.
        countFromSql: 'FROM chat_messages AS messages',
        sqlFilter: buildMessageFilter(request.query, { isSortedByTime: sortColumn === 'messages.timestamp' }),
        orderByClause: getOrderByClause(request.query, sortableColumns, 'timestamp'),
        pagination: getPagination(request.query),
      }));
    });

    // GET /api/stats/chat/totals (same filters, but counts every sender type so the filter chips can show counts)
    router.get('/totals', (request, response) => {
      const sqlFilter = buildMessageFilter(request.query, { includeSenderType: false });
      const fromClause = `FROM chat_messages AS messages ${sqlFilter.whereClause}`;

      response.json({
        bySenderType: database.prepare(`
          SELECT sender_type, COUNT(*) AS message_count ${fromClause} GROUP BY sender_type
        `).all(...sqlFilter.parameters),
        byChannel: database.prepare(`
          SELECT channel, COUNT(*) AS message_count ${fromClause} GROUP BY channel ORDER BY message_count DESC
        `).all(...sqlFilter.parameters),
      });
    });

    return router;
  },
});

/**
 * NPC chatter comes through the "npc" channel. Unnamed messages there are either game notices
 * (e.g. "No fire zone exited.") or unnamed NPCs (e.g. escort wingmen). Everything else is from another player.
 */
function getSenderType(channel, rawSender, rawMessage) {
  if (channel !== 'npc') return rawSender ? 'player' : 'system';
  if (rawSender) return 'npc';
  return SYSTEM_MESSAGE_PREFIXES.some((prefix) => rawMessage.startsWith(prefix)) ? 'system' : 'npc';
}

/** SendText "To" is either a channel name or a player's name (a direct message). */
function getSentChannel(recipient) {
  const knownChannels = new Set(['local', 'wing', 'squadron', 'starsystem', 'squadleaders', 'voicechat', 'friend']);
  return knownChannels.has(recipient) ? recipient : 'player';
}

/**
 * Turns unlocalised game tokens into readable text, e.g.
 *   "$npc_name_decorate:#name=Balveda;"  -> "Balveda"
 *   "$ShipName_Police_Independent;"      -> "ShipName Police Independent"
 */
function cleanGameToken(text) {
  if (!text.startsWith('$')) return text;
  const nameMatch = text.match(/#name=([^;]+);/);
  if (nameMatch) return nameMatch[1];
  return text.replace(/^\$/, '').replace(/;$/, '').replace(/_/g, ' ');
}

import { EventEmitter } from 'node:events';

/**
 * Broadcasts application updates (journal changes, stats changes, scan progress, stats build
 * progress, compression progress, chat recording, clock checks, update checks, notes, BGS ticks, BGS adjustments, live ship status)
 * to listeners such as the server-sent events endpoint. The dashboard only hears topics listed in
 * UPDATE_TOPICS (client/src/hooks/LiveUpdatesProvider.jsx): add a new one there too.
 */
export class EventHub extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }

  /**
   * @param {'journals' | 'stats' | 'scan' | 'statsBuild' | 'compression' | 'chat' | 'clock' | 'update' | 'reporting' | 'notes' | 'ticks' | 'adjustments' | 'hauling' | 'shipStatus' | 'carrierTarget' | 'afkMonitor' | 'frontier'} topic
   * @param {object} payload
   */
  publish(topic, payload = {}) {
    this.emit('update', { topic, payload, timestamp: new Date().toISOString() });
  }
}

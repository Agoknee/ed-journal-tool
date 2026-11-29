import { REPORTING_CATEGORIES } from './services.mjs';

/**
 * Reporting settings for each commander, kept in settings.json (SettingsStore.getReporting), under
 * the commander's key (their Frontier ID, or "name:<Name>" for a commander without one; see the
 * commanders table), so a renamed commander keeps their settings. Everything is off until turned on.
 *
 * {
 *   commanders: {
 *     "<commander key>": {
 *       services: { eddn: { enabled }, inara: { enabled, apiKey }, edsm: { enabled, serviceName, apiKey } },
 *       paused: ["exploration", "market", "other"],
 *       errors: { inara: "Inara refused the API key." }  // sending stopped until the user changes something
 *     }
 *   }
 * }
 *
 * API keys are stored encrypted (secret-store.mjs) and decrypted at most once per run.
 */
export class ReportingSettings {
  /**
   * @param {object} options
   * @param {import('../settings/settings-store.mjs').SettingsStore} options.settings
   * @param {import('../settings/secret-store.mjs').SecretStore} options.secrets
   */
  constructor({ settings, secrets }) {
    this.settings = settings;
    this.secrets = secrets;
    /** Decrypted API keys by "<commander key>/<service>"; a missing entry hasn't been decrypted yet. */
    this.decryptedKeys = new Map();
  }

  /** The stored settings for a commander (a copy; change them with the methods below). */
  getCommander(commanderKey) {
    const stored = this.settings.getReporting().commanders?.[commanderKey] ?? {};
    return structuredClone({ services: stored.services ?? {}, paused: stored.paused ?? [], errors: stored.errors ?? {} });
  }

  /** Every commander key with any reporting settings. */
  getCommanderKeys() {
    return Object.keys(this.settings.getReporting().commanders ?? {});
  }

  isEnabled(commanderKey, serviceName) {
    return this.getCommander(commanderKey).services[serviceName]?.enabled === true;
  }

  hasApiKey(commanderKey, serviceName) {
    return Boolean(this.getCommander(commanderKey).services[serviceName]?.apiKey);
  }

  /** Turns a service on or off for a commander; either way, a stopped service may try again. */
  setEnabled(commanderKey, serviceName, isEnabled) {
    this.update(commanderKey, (commander) => {
      commander.services[serviceName] = { ...commander.services[serviceName], enabled: isEnabled };
      delete commander.errors[serviceName];
    });
  }

  /** The name a service knows the commander by, besides their in-game one (EDSM's), or null. */
  getServiceName(commanderKey, serviceName) {
    return this.getCommander(commanderKey).services[serviceName]?.serviceName ?? null;
  }

  setServiceName(commanderKey, serviceName, name) {
    this.update(commanderKey, (commander) => {
      const service = { ...commander.services[serviceName] };
      if (name) service.serviceName = name;
      else delete service.serviceName;
      commander.services[serviceName] = service;
      delete commander.errors[serviceName];
    });
  }

  /** Encrypts and saves an API key (replacing any before it). */
  async setApiKey(commanderKey, serviceName, apiKey) {
    const encrypted = await this.secrets.encrypt(apiKey);
    this.update(commanderKey, (commander) => {
      commander.services[serviceName] = { ...commander.services[serviceName], apiKey: encrypted };
      delete commander.errors[serviceName];
    });
    this.decryptedKeys.set(`${commanderKey}/${serviceName}`, apiKey);
  }

  removeApiKey(commanderKey, serviceName) {
    this.update(commanderKey, (commander) => {
      const service = { ...commander.services[serviceName] };
      delete service.apiKey;
      commander.services[serviceName] = service;
    });
    this.decryptedKeys.delete(`${commanderKey}/${serviceName}`);
  }

  /**
   * The decrypted API key, or null when none is saved or it can't be decrypted here (the settings
   * copied from another computer, say).
   */
  async getApiKey(commanderKey, serviceName) {
    const cacheKey = `${commanderKey}/${serviceName}`;
    if (this.decryptedKeys.has(cacheKey)) return this.decryptedKeys.get(cacheKey);
    const stored = this.getCommander(commanderKey).services[serviceName]?.apiKey;
    const apiKey = stored ? await this.secrets.decrypt(stored) : null;
    this.decryptedKeys.set(cacheKey, apiKey);
    return apiKey;
  }

  getPaused(commanderKey) {
    return this.getCommander(commanderKey).paused;
  }

  /** Pauses (or, with isPaused false, resumes) the given categories. */
  setPaused(commanderKey, categories, isPaused) {
    this.update(commanderKey, (commander) => {
      const paused = new Set(commander.paused);
      for (const category of categories) {
        if (isPaused) paused.add(category);
        else paused.delete(category);
      }
      commander.paused = REPORTING_CATEGORIES.filter((category) => paused.has(category));
    });
  }

  getError(commanderKey, serviceName) {
    return this.getCommander(commanderKey).errors[serviceName] ?? null;
  }

  /** Stops sending to a service for a commander until they change its settings or key. */
  setError(commanderKey, serviceName, message) {
    this.update(commanderKey, (commander) => {
      commander.errors[serviceName] = message;
    });
  }

  update(commanderKey, change) {
    const reporting = structuredClone(this.settings.getReporting());
    reporting.commanders ??= {};
    const commander = this.getCommander(commanderKey);
    change(commander);
    reporting.commanders[commanderKey] = commander;
    this.settings.setReporting(reporting);
  }
}

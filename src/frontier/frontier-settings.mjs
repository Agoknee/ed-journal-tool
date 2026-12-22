/**
 * Frontier API settings for each commander, kept in settings.json (SettingsStore.getFrontierApi)
 * under the commander's key, as reporting's are. Off until turned on.
 *
 * {
 *   commanders: {
 *     "<commander key>": {
 *       enabled: true,
 *       login: { refreshToken: <encrypted>, customerId, platform, loggedInAt, refreshedAt },
 *       loginNeeded: { reason, at }   // the login stopped working; cleared by logging in again
 *     }
 *   }
 * }
 *
 * Only what EDJT needs from the login is kept: Frontier's account number (to match the journal's
 * FID) and the platform logged in with. The account's name and email address, which Frontier also
 * gives, never are. The refresh token is encrypted (secret-store.mjs) and decrypted at most once
 * per run; the access token is only ever kept in memory (frontier-api.mjs).
 */
export class FrontierSettings {
  /**
   * @param {object} options
   * @param {import('../settings/settings-store.mjs').SettingsStore} options.settings
   * @param {import('../settings/secret-store.mjs').SecretStore} options.secrets
   */
  constructor({ settings, secrets }) {
    this.settings = settings;
    this.secrets = secrets;
    /** Decrypted refresh tokens by commander key; a missing entry hasn't been decrypted yet. */
    this.decryptedTokens = new Map();
  }

  /** The stored settings for a commander (a copy; change them with the methods below). */
  getCommander(commanderKey) {
    const stored = this.settings.getFrontierApi().commanders?.[commanderKey] ?? {};
    return structuredClone({ enabled: stored.enabled === true, login: stored.login ?? null, loginNeeded: stored.loginNeeded ?? null });
  }

  setEnabled(commanderKey, isEnabled) {
    this.update(commanderKey, (commander) => {
      commander.enabled = isEnabled;
    });
  }

  /** Saves a new login (replacing any before it), which also clears a "login needed". */
  async saveLogin(commanderKey, { refreshToken, customerId, platform, loggedInAt }) {
    const encrypted = await this.secrets.encrypt(refreshToken);
    this.update(commanderKey, (commander) => {
      commander.login = { refreshToken: encrypted, customerId, platform, loggedInAt, refreshedAt: loggedInAt };
      commander.loginNeeded = null;
    });
    this.decryptedTokens.set(commanderKey, refreshToken);
  }

  /** Each refresh gives a new refresh token, which replaces the old one. */
  async saveRefreshToken(commanderKey, refreshToken, refreshedAt) {
    const encrypted = await this.secrets.encrypt(refreshToken);
    this.update(commanderKey, (commander) => {
      if (!commander.login) return;
      commander.login = { ...commander.login, refreshToken: encrypted, refreshedAt };
    });
    this.decryptedTokens.set(commanderKey, refreshToken);
  }

  /**
   * The decrypted refresh token, or null when there's no login or it can't be decrypted here (the
   * settings copied from another computer, say).
   */
  async getRefreshToken(commanderKey) {
    if (this.decryptedTokens.has(commanderKey)) return this.decryptedTokens.get(commanderKey);
    const stored = this.getCommander(commanderKey).login?.refreshToken;
    const refreshToken = stored ? await this.secrets.decrypt(stored) : null;
    this.decryptedTokens.set(commanderKey, refreshToken);
    return refreshToken;
  }

  /** The login stopped working: kept (so it's clear whose it was) but marked until a new one. */
  setLoginNeeded(commanderKey, reason, at) {
    this.update(commanderKey, (commander) => {
      commander.loginNeeded = { reason, at };
    });
  }

  /** Logging out: the login is forgotten. */
  removeLogin(commanderKey) {
    this.update(commanderKey, (commander) => {
      commander.login = null;
      commander.loginNeeded = null;
    });
    this.decryptedTokens.delete(commanderKey);
  }

  update(commanderKey, change) {
    const frontierApi = structuredClone(this.settings.getFrontierApi());
    frontierApi.commanders ??= {};
    const commander = this.getCommander(commanderKey);
    change(commander);
    frontierApi.commanders[commanderKey] = commander;
    this.settings.setFrontierApi(frontierApi);
  }
}

/**
 * The settings without any Frontier login: for the test copy (scripts/test-copy.mjs), whose
 * settings come from the real ones. Its EDJT talks to a stand-in, and refreshing the real login
 * from it would replace the installed EDJT's refresh token (each refresh makes a new one), logging
 * that one out.
 * @param {object} settingsData  settings.json's contents
 */
export function withoutFrontierLogins(settingsData) {
  if (!settingsData?.frontierApi) return settingsData;
  const { frontierApi, ...rest } = settingsData;
  const commanders = Object.fromEntries(Object.entries(frontierApi.commanders ?? {})
    .map(([commanderKey, commander]) => [commanderKey, { enabled: commander?.enabled === true, login: null, loginNeeded: null }]));
  return { ...rest, frontierApi: { ...frontierApi, commanders } };
}

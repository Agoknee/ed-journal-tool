import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// During development (npm run client:dev), API requests are proxied to the running server.
const apiServerUrl = process.env.API_SERVER_URL ?? 'http://localhost:4267';

// The app version comes from the server's package.json, shown in the sidebar.
const { version: appVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * Host names the dev server answers to besides localhost, for reaching it through a reverse proxy:
 * EDJT_ALLOWED_HOSTS, comma-separated, or "true" for any. Set per machine in client/.env.local
 * (ignored by git) or the environment, so a looser setting never gets committed.
 */
function allowedHostsFrom(value) {
  if (!value) return undefined;
  if (value.trim() === 'true') return true;
  return value.split(',').map((hostName) => hostName.trim()).filter(Boolean);
}

export default defineConfig(({ mode }) => {
  // The 'EDJT_' prefix reads these for the config only; the client still sees just VITE_ ones.
  const environment = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'EDJT_');
  return {
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(appVersion) },
    server: {
      proxy: {
        '/api': { target: apiServerUrl, changeOrigin: true },
      },
      allowedHosts: allowedHostsFrom(environment.EDJT_ALLOWED_HOSTS),
    },
  };
});

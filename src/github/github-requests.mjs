import { appVersion } from '../cli.mjs';

/**
 * Requests EDJT makes to GitHub on its own: the update check (update-check.mjs), and later the
 * reporting off-switch. They share the repository, the User-Agent GitHub asks API clients to send,
 * and a timeout, so a slow or unreachable GitHub never holds anything up.
 */
export const GITHUB_REPOSITORY = 'Agoknee/ed-journal-tool';
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPOSITORY}/releases`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/latest`;
const REQUEST_TIMEOUT_MS = 10 * 1000;

/**
 * GETs JSON from GitHub. Resolves with the parsed body, or null on 404; throws on anything else.
 * @param {string} url
 * @param {{ fetch?: typeof fetch }} [options]  (fetch for tests)
 */
export async function fetchGitHubJson(url, { fetch: fetchFunction = fetch } = {}) {
  const response = await fetchFunction(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `ED Journal Tool/${appVersion}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return response.json();
}

/**
 * The newest published release: GitHub's "latest" leaves out drafts (each merge into main makes one
 * until it's published) and prereleases. null when none has been published.
 * @returns {Promise<{ version: string, url: string, publishedAt: string | null } | null>}
 */
export async function fetchLatestRelease(options) {
  const release = await fetchGitHubJson(LATEST_RELEASE_API_URL, options);
  if (!release) return null;
  if (typeof release.tag_name !== 'string') throw new Error('GitHub\'s answer has no release tag');
  return {
    version: release.tag_name.replace(/^v/, ''),
    url: typeof release.html_url === 'string' ? release.html_url : RELEASES_PAGE_URL,
    publishedAt: release.published_at ?? null,
  };
}

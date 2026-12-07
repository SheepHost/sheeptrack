import { config } from '../config.js';

/**
 * owner/repo as GitHub (and GitHub Enterprise, whose logins may hold `_` or `.`) allows it, checked before it is put in a URL path:
 * the token goes wherever that path points, so `.` and `..` as a repo name (a path climbing out of /repos) are refused.
 */
export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

const TIMEOUT_MS = 15_000;
const MAX_ERROR_TEXT = 300;

/**
 * A failed GitHub call. `status` 0 = no answer (timeout, network). `rateLimited`: 429, or 403 with `x-ratelimit-remaining: 0` or
 * `retry-after` (GitHub's primary and secondary limits); `resetAt` is when to try again.
 */
export class GithubError extends Error {
  constructor(readonly status: number, message: string, readonly rateLimited = false, readonly resetAt?: Date) { super(message); }
}

export interface GithubRepo { id: number; full_name: string; html_url: string; private: boolean }
export interface GithubIssue { number: number; html_url: string; state: 'open' | 'closed'; body?: string | null; pull_request?: unknown }
export interface GithubRelease { id: number; tag_name: string; name?: string | null; draft: boolean; prerelease?: boolean; published_at: string | null; html_url?: string }

/** When to try again after a rate-limited answer: retry-after (seconds), else x-ratelimit-reset (UTC epoch seconds), else one minute. */
export function rateLimitReset(h: Headers, now = Date.now()): Date | undefined {
  const retry = Number(h.get('retry-after'));
  if (h.get('retry-after') !== null && Number.isFinite(retry) && retry >= 0) return new Date(now + retry * 1000);
  if (h.get('x-ratelimit-remaining') === '0') {
    const reset = Number(h.get('x-ratelimit-reset'));
    return new Date(Number.isFinite(reset) && reset > 0 ? reset * 1000 : now + 60_000);
  }
  return undefined;
}

/** Small REST client, one token per instance (a project's fine-grained token). Never logs the token. */
export class GithubClient {
  private readonly owner: string;
  private readonly name: string;

  constructor(private readonly token: string, readonly repo: string, private readonly base = config.githubApiUrl) {
    if (!REPO_RE.test(repo)) throw new GithubError(400, 'Repository must look like owner/repo');
    [this.owner, this.name] = repo.split('/');
  }

  private path(rest = '') { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.name)}${rest}`; }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: {
          accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'SheepTrack',
          authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new GithubError(0, `GitHub did not answer (${(e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message})`);
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      let msg = '';
      try { msg = String((JSON.parse(text) as { message?: unknown }).message ?? ''); } catch { /* not JSON */ }
      msg = (msg || `HTTP ${res.status}`).slice(0, MAX_ERROR_TEXT);
      const reset = rateLimitReset(res.headers);
      const limited = res.status === 429 || (res.status === 403 && reset !== undefined);
      throw new GithubError(res.status, msg, limited, limited ? reset ?? new Date(Date.now() + 60_000) : undefined);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  getRepo() { return this.call<GithubRepo>('GET', this.path()); }

  /** Creates the label; `false` when it already exists (422). */
  async ensureLabel(name: string, color: string, description: string): Promise<boolean> {
    try { await this.call('POST', this.path('/labels'), { name, color, description }); return true; } catch (e) {
      if (e instanceof GithubError && e.status === 422) return false;
      throw e;
    }
  }

  createIssue(d: { title: string; body: string; labels: string[] }) { return this.call<GithubIssue>('POST', this.path('/issues'), d); }

  updateIssue(n: number, d: { state: 'open' | 'closed'; state_reason?: 'completed' | 'not_planned' | 'reopened' }) {
    return this.call<GithubIssue>('PATCH', this.path(`/issues/${n}`), d);
  }

  comment(n: number, body: string) { return this.call<unknown>('POST', this.path(`/issues/${n}/comments`), { body }); }

  /** Most recent issues with `label` (open and closed), pull requests left out. */
  async listLabelled(label: string, perPage = 100): Promise<GithubIssue[]> {
    const q = new URLSearchParams({ labels: label, state: 'all', sort: 'created', direction: 'desc', per_page: String(perPage) });
    return (await this.call<GithubIssue[]>('GET', this.path(`/issues?${q}`))).filter((i) => !i.pull_request);
  }

  listReleases(perPage = 20) { return this.call<GithubRelease[]>('GET', this.path(`/releases?per_page=${perPage}`)); }
}

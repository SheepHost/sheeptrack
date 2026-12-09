// In-memory stand-in for the GitHub REST API (the calls of github.client.ts only), for github.e2e.ts and manual checks:
//   node dist/e2e/fake-github.js [port]   then GITHUB_API_URL=http://127.0.0.1:<port>; token "good-token", repos acme/shop and acme/other.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

export interface FakeIssue { number: number; title: string; body: string; state: 'open' | 'closed'; state_reason?: string | null; labels: string[]; html_url: string; deleted?: boolean }
/** One blame range of a file at a ref, as the GraphQL blame returns it (`login: null`: the commit author has no GitHub account). */
export interface FakeBlameRange { startingLine: number; endingLine: number; sha: string; message: string; date: string; login: string | null }
export interface FakeRepo {
  id: number; full_name: string; html_url: string; private: boolean; labels: Set<string>; issues: FakeIssue[]; releases: object[]; comments: { issue: number; body: string }[];
  /** Blame by "ref:path" (a ref that is not a key, or a path without blame, answers like GitHub does: no object, or an error). */
  blame: Map<string, FakeBlameRange[]>;
}
type Forced = { method?: string; path: RegExp; status?: number; headers?: Record<string, string>; drop?: boolean; once: boolean };

export interface FakeGithub {
  url: string;
  tokens: Set<string>;
  repos: Map<string, FakeRepo>;
  calls: { method: string; path: string }[];
  addRepo(fullName: string, opts?: { private?: boolean; releases?: object[] }): FakeRepo;
  /** Renames (or transfers) a repo: same id, new name and URL; the old name answers 404. */
  renameRepo(from: string, to: string): FakeRepo;
  /** Next matching request answers `status` (with `headers`); `drop`: the request is handled, then the socket is cut before any answer. */
  force(f: Omit<Forced, 'once'> & { once?: boolean }): void;
  clearForced(): void;
  /** The next GraphQL call answers 200 with an error of this type (RATE_LIMITED, FORBIDDEN, ...), as GitHub's GraphQL does. */
  failGraphql(type: string): void;
  close(): Promise<void>;
}

export async function startFakeGithub(port = 0, host = 'https://github.example.test'): Promise<FakeGithub> {
  const repos = new Map<string, FakeRepo>();
  const forced: Forced[] = [];
  const calls: { method: string; path: string }[] = [];
  const tokens = new Set(['good-token']);

  const send = (res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) => new Promise<any>((ok) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { ok({}); } });
  });

  // The blame query of github.client.ts only: repository(owner, name).object(expression).blame(path).ranges.
  const graphqlErrors: string[] = [];
  const graphql = (res: ServerResponse, body: any) => {
    const v = body?.variables ?? {};
    const failing = graphqlErrors.shift();
    if (failing) return send(res, 200, { data: null, errors: [{ type: failing, message: `forced ${failing}` }] });
    const repo = repos.get(`${v.owner}/${v.name}`.toLowerCase());
    if (!repo) return send(res, 200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }] });
    const ranges = repo.blame.get(`${v.expr}:${v.path}`);
    const refKnown = [...repo.blame.keys()].some((k) => k.startsWith(`${v.expr}:`));
    if (!refKnown) return send(res, 200, { data: { repository: { object: null } } });
    if (!ranges) return send(res, 200, { data: { repository: { object: { blame: null } } }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve file for path' }] });
    return send(res, 200, { data: { repository: { object: { blame: { ranges: ranges.map((r) => ({
      startingLine: r.startingLine, endingLine: r.endingLine,
      commit: { oid: r.sha, messageHeadline: r.message.split('\n')[0], committedDate: r.date, url: `${repo.html_url}/commit/${r.sha}`, author: { user: r.login ? { login: r.login } : null } },
    })) } } } } });
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const method = req.method ?? 'GET';
    calls.push({ method, path: u.pathname + u.search });
    const body = method === 'GET' ? {} : await readBody(req);
    const f = forced.find((x) => x.path.test(u.pathname) && (!x.method || x.method === method));
    if (f?.once) forced.splice(forced.indexOf(f), 1);
    if (f && !f.drop) return send(res, f.status ?? 500, { message: `forced ${f.status}` }, f.headers);
    if (!tokens.has((req.headers.authorization ?? '').replace(/^Bearer /, ''))) return send(res, 401, { message: 'Bad credentials' });
    if (method === 'POST' && u.pathname === '/graphql') return graphql(res, body);
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(u.pathname);
    const repo = m && repos.get(`${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`.toLowerCase());
    if (!m || !repo) return send(res, 404, { message: 'Not Found' });
    const rest = m[3] ?? '';
    const out = (status: number, b?: unknown) => (f?.drop ? res.destroy() : send(res, status, b));

    if (method === 'GET' && rest === '') return out(200, { id: repo.id, full_name: repo.full_name, html_url: repo.html_url, private: repo.private });
    if (method === 'POST' && rest === '/labels') {
      if (repo.labels.has(body.name)) return out(422, { message: 'Validation Failed', errors: [{ code: 'already_exists' }] });
      repo.labels.add(body.name);
      return out(201, { name: body.name });
    }
    if (method === 'GET' && rest === '/releases') return out(200, repo.releases.slice(0, Number(u.searchParams.get('per_page') ?? 30)));
    if (method === 'GET' && rest === '/issues') {
      const label = u.searchParams.get('labels');
      return out(200, repo.issues.filter((i) => !i.deleted && (!label || i.labels.includes(label))).slice().reverse().slice(0, Number(u.searchParams.get('per_page') ?? 30)));
    }
    if (method === 'POST' && rest === '/issues') {
      const n = repo.issues.length + 1;
      const issue: FakeIssue = { number: n, title: body.title, body: body.body, state: 'open', labels: body.labels ?? [], html_url: `${repo.html_url}/issues/${n}` };
      repo.issues.push(issue);
      return out(201, issue);
    }
    const im = /^\/issues\/(\d+)(\/comments)?$/.exec(rest);
    const issue = im && repo.issues.find((i) => i.number === Number(im[1]));
    if (im && issue?.deleted) return out(410, { message: 'This issue was deleted' });
    if (im && !issue) return out(404, { message: 'Not Found' });
    if (issue && method === 'PATCH' && !im![2]) {
      issue.state = body.state ?? issue.state;
      issue.state_reason = body.state_reason ?? null;
      return out(200, issue);
    }
    if (issue && method === 'POST' && im![2]) {
      repo.comments.push({ issue: issue.number, body: body.body });
      return out(201, { id: repo.comments.length });
    }
    return out(404, { message: 'Not Found' });
  };

  let repoIds = 1000; // a recreated repo (addRepo with a used name) gets a new id, as on GitHub
  const server: Server = createServer((req, res) => { handle(req, res).catch(() => send(res, 500, { message: 'fake crashed' })); });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  const fake: FakeGithub = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    tokens, repos, calls,
    addRepo(fullName, opts = {}) {
      const r: FakeRepo = { id: ++repoIds, full_name: fullName, html_url: `${host}/${fullName}`, private: opts.private ?? true, labels: new Set(), issues: [], releases: opts.releases ?? [], comments: [], blame: new Map() };
      repos.set(fullName.toLowerCase(), r);
      return r;
    },
    renameRepo(from, to) {
      const r = repos.get(from.toLowerCase())!;
      repos.delete(from.toLowerCase());
      Object.assign(r, { full_name: to, html_url: `${host}/${to}` });
      repos.set(to.toLowerCase(), r);
      return r;
    },
    force(f) { forced.push({ ...f, once: f.once ?? true }); },
    clearForced() { forced.length = 0; },
    failGraphql(type) { graphqlErrors.push(type); },
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
  return fake;
}

// Standalone: a fake GitHub for trying the integration by hand in the dashboard.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const fake = await startFakeGithub(Number(process.argv[2] ?? 4010));
  fake.addRepo('acme/shop', { private: false, releases: [{ id: 1, tag_name: 'v1.0.0', draft: false, published_at: new Date(Date.now() - 86_400_000).toISOString() }] });
  fake.addRepo('acme/other');
  console.log(`fake GitHub on ${fake.url} (token: good-token, repos: acme/shop, acme/other)`);
}

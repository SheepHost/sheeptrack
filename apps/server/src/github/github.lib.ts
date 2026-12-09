// Pure helpers of the GitHub integration (unit-tested in github.lib.test.ts): webhook signature and body, issue text, wanted state, releases.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { redact } from '../core/timeline.js';
import { parseFrame } from '../sourcemaps/sourcemaps.lib.js';
import type { GithubRelease } from './github.client.js';

/** GitHub caps an issue body at 65 536 characters: stay well under it. */
export const MAX_BODY = 60_000;
export const MAX_TITLE = 250;
export const LABEL = 'sheeptrack';
export type GithubState = 'pending' | 'open' | 'closed' | 'gone';

/** `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256(secret, raw body), compared in constant time. */
export function verifyGithubSignature(raw: Buffer, header: string | undefined, secret: string): boolean {
  if (!header?.startsWith('sha256=') || !secret) return false;
  const got = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(raw).digest();
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Test/helper counterpart of verifyGithubSignature. */
export const signGithubPayload = (raw: string | Buffer, secret: string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

/** Webhook body as GitHub sends it: JSON, or form-encoded with the JSON in `payload=` (content type chosen when the hook is set up). */
export function parseWebhookBody(raw: Buffer, contentType: string | undefined): unknown {
  const text = raw.toString('utf8');
  if (/application\/x-www-form-urlencoded/i.test(contentType ?? '')) {
    const p = new URLSearchParams(text).get('payload');
    if (p === null) throw new Error('form body without payload');
    return JSON.parse(p);
  }
  return JSON.parse(text);
}

/** Hidden in every created issue: after a crash between "created on GitHub" and "stored here", the next attempt finds it instead of creating a second one. */
export const issueMarker = (id: string) => `<!-- sheeptrack:issue:${id} -->`;

/** Runs of 4+ backticks shrunk to three, so the fence below stays at most four long whatever the client sent (size is counted before fencing). */
const tameTicks = (s: string) => s.replace(/`{4,}/g, '```');

/** A fence longer than any run of backticks in `s`, so the text cannot close it (and @mentions or #refs inside stay inert). */
function fenced(s: string): string {
  const longest = Math.max(2, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const f = '`'.repeat(longest + 1);
  return `${f}text\n${s}\n${f}`;
}

/** Version strings come from the clients: one line, no backticks, bounded, shown as code. */
const ver = (v: string) => `\`${v.replace(/[`\r\n]/g, '').slice(0, 100)}\``;

export interface IssueInput {
  id: string; orgId: string; projectId: string; title: string; count: number | bigint; firstSeen: Date; lastSeen: Date;
  lastVersion: string | null; message: string | null; stack: string | null;
}

/** Title and body of the GitHub issue. Only the error's own text goes through redact() (the marker and the link carry ids that must survive). */
export function buildIssue(i: IssueInput, publicUrl: string): { title: string; body: string } {
  const title = redact(i.title).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'Error';
  const message = i.message ? tameTicks(redact(i.message)).slice(0, 2000) : '';
  const link = `${publicUrl}/errors/${encodeURIComponent(i.id)}?org=${encodeURIComponent(i.orgId)}&project=${encodeURIComponent(i.projectId)}`;
  const head = [
    issueMarker(i.id),
    '**Error reported by SheepTrack**',
    '',
    ...(message ? [fenced(message), ''] : []),
    `- Occurrences: ${Number(i.count)}`,
    `- First seen: ${i.firstSeen.toISOString()}`,
    `- Last seen: ${i.lastSeen.toISOString()}`,
    ...(i.lastVersion ? [`- Latest version: ${ver(i.lastVersion)}`] : []),
    '',
    `[Open in SheepTrack](${link})`,
  ].join('\n');
  if (!i.stack) return { title, body: head };
  // Redact first, then cut: a cut could otherwise split an e-mail or a token in two and let half of it through.
  const open = '\n\n<details><summary>Stack trace</summary>\n\n', close = '\n\n</details>\n';
  let stack = tameTicks(redact(i.stack));
  const room = MAX_BODY - head.length - open.length - close.length - 40; // fence and "…" margin
  if (room < 200) return { title, body: head };
  if (stack.length > room) stack = `${stack.slice(0, room)}\n…`;
  return { title, body: head + open + fenced(stack) + close };
}

/** State the GitHub issue should be in for a SheepTrack status. */
export const wantedState = (status: string): 'open' | 'closed' => (status === 'open' || status === 'regressed' ? 'open' : 'closed');

/** Comment posted with an outgoing state change (R4, R5). */
export function stateComment(status: string, lastVersion: string | null, resolvedVersion: string | null): string {
  switch (status) {
    case 'regressed': return `Regressed in SheepTrack: the error happened again${lastVersion ? ` in version ${ver(lastVersion)}` : ''}.`;
    case 'resolved': return `Resolved in SheepTrack${resolvedVersion ? ` (fixed in version ${ver(resolvedVersion)})` : ''}.`;
    case 'ignored': return 'Ignored in SheepTrack.';
    default: return 'Reopened in SheepTrack.';
  }
}

/** Published release → chart annotation; drafts (and releases without a publication date) give nothing. */
export function releaseAnnotation(r: Pick<GithubRelease, 'id' | 'tag_name' | 'draft' | 'published_at'>): { ts: Date; text: string; externalId: string } | null {
  if (r.draft || !r.published_at || !r.tag_name) return null;
  const ts = new Date(r.published_at);
  if (Number.isNaN(ts.getTime())) return null;
  return { ts, text: `Release ${r.tag_name.replace(/\s+/g, ' ').slice(0, 200)}`, externalId: `github-release:${r.id}` };
}

/** '' or a relative folder ending with '/': '/web' and 'web' both give 'web/'. */
export function normalizeSourceRoot(s: string | undefined): string {
  const t = (s ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  return t ? `${t}/` : '';
}

// ---------- suspect commit ----------

/** A commit (short or full sha) is a ref as it is; anything else is a version, turned into its tag with the prefix (same rule as the dashboard's source links). */
const isSha = (r: string) => /^[0-9a-f]{40}$/i.test(r) || (/^[0-9a-f]{7,39}$/i.test(r) && /[a-f]/i.test(r));

/**
 * Source path of a resolved frame inside the repo, or null when it cannot be one: dependencies (node_modules), URLs, absolute paths,
 * `..` in the middle. `webpack://app/src/a.ts`, `webpack:///./src/a.ts` and `../../src/a.ts` give `src/a.ts`.
 */
export function repoPath(source: string): string | null {
  let s = source.trim().replace(/\\/g, '/');
  if (/(^|\/)node_modules\//.test(s)) return null;
  s = s.replace(/^webpack:\/\/[^/]*\//, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('/')) return null;
  s = s.replace(/^(\.\.?\/)+/, '');
  if (!s || s.split('/').some((x) => x === '..' || x === '.' || x === '')) return null;
  return s;
}

/** Characters a ref or a path may hold when sent to GitHub: no revision syntax (`~`, `^`, `:`, `@{`), no leading dash. */
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9._\-/+]{0,199}$/;
const SAFE_PATH = /^[^\x00-\x1f\x7f]{1,500}$/;

export interface SuspectTarget { ref: string; path: string; line: number }

/**
 * File and line to blame: the first frame of the (resolved) stack that lies inside the app (not a dependency, not a URL), at the ref of
 * the release (commit, or tag prefix + version). Null without such a frame or with a release that cannot be a ref.
 */
export function suspectTarget(stack: string, release: unknown, gh: { sourceRoot: string; tagPrefix: string }): SuspectTarget | null {
  const r = typeof release === 'string' ? release.trim() : '';
  if (!r) return null;
  const ref = isSha(r) ? r : `${gh.tagPrefix}${r}`;
  if (!SAFE_REF.test(ref) || ref.split('/').some((x) => x === '.' || x === '..' || x === '') || ref.endsWith('.lock')) return null;
  for (const text of stack.split('\n')) {
    const f = parseFrame(text);
    const p = f && repoPath(f.url);
    if (!f || !p) continue;
    const path = `${gh.sourceRoot}${p}`;
    if (!SAFE_PATH.test(path) || path.split('/').some((x) => x === '.' || x === '..' || x === '') || !Number.isSafeInteger(f.line) || f.line < 1) return null;
    return { ref, path, line: f.line };
  }
  return null;
}

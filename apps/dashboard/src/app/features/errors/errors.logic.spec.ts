import { describe, expect, it } from 'vitest';
import { Issue } from '../../core/api-observe';
import { groupOccurrences, canTransition, githubFrameLinks, GithubSource, isStatusFilter, parseIssueParams, repoPath, seenSentence, toIssuesQuery, withStatus } from './errors.logic';
import fr from '../../i18n/fr.json';

const b = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-02T00:00:00Z') };
const issue = { id: 'i', status: 'open', lastVersion: '1.5.0', resolvedVersion: null } as Issue;

describe('issues list', () => {
  it('maps the status filter and the global version to the API query', () => {
    const q = toIssuesQuery({ status: 'active', sort: 'count', q: null }, { version: '1.4.0' }, b, 'cur');
    expect(q).toMatchObject({ status: 'open,regressed', sort: 'count', version: '1.4.0', cursor: 'cur' });
    expect(q.q).toBeUndefined();
    expect(isStatusFilter('nope')).toBe(false);
  });
  it('resolving pins the latest version seen; reopening clears it', () => {
    const r = withStatus(issue, 'resolved');
    expect(r).toMatchObject({ status: 'resolved', resolvedVersion: '1.5.0' });
    expect(withStatus(r, 'open').resolvedVersion).toBeNull();
  });
  it('offers only meaningful transitions', () => {
    expect(canTransition('open', 'open')).toBe(false);
    expect(canTransition('regressed', 'open')).toBe(false);
    expect(canTransition('resolved', 'open')).toBe(true);
    expect(canTransition('ignored', 'resolved')).toBe(true);
  });
});

describe('status filter from the URL', () => {
  it('accepts its own keys only, not what the prototype chain offers', () => {
    for (const ok of ['active', 'resolved', 'ignored', 'all']) expect(isStatusFilter(ok)).toBe(true);
    for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', '', 1, null, undefined]) expect(isStatusFilter(bad)).toBe(false);
    expect(parseIssueParams({ status: 'constructor' }).status).toBe('active');
    expect(parseIssueParams({ status: '__proto__' }).status).toBe('active');
  });
});

describe('stack frames linked to GitHub (R11)', () => {
  const gh = { htmlUrl: 'https://github.com/acme/shop', sourceRoot: '', tagPrefix: '' };
  const links = (stack: string, release: string | null, g: GithubSource | null = gh) => githubFrameLinks(stack, release, g).filter((s) => s.href).map((s) => [s.text, s.href]);

  it('links a resolved frame to the file at the release tag, prefix and source root applied', () => {
    const s = 'TypeError: x\n    at f (webpack://app/src/a.ts:12:3)';
    expect(links(s, '1.4.0', { ...gh, tagPrefix: 'v', sourceRoot: 'web/' })).toEqual([['webpack://app/src/a.ts:12:3', 'https://github.com/acme/shop/blob/v1.4.0/web/src/a.ts#L12']]);
    expect(links(s, '1.4.0')).toEqual([['webpack://app/src/a.ts:12:3', 'https://github.com/acme/shop/blob/1.4.0/src/a.ts#L12']]);
  });
  it('uses a commit sha as the ref as is, without the tag prefix', () => {
    expect(links('    at src/a.ts:3:1', 'a1b2c3d', { ...gh, tagPrefix: 'v' })[0][1]).toBe('https://github.com/acme/shop/blob/a1b2c3d/src/a.ts#L3');
    expect(links('    at src/a.ts:3:1', 'A1B2C3D4E5F60718293a4b5c6d7e8f9012345678')[0][1]).toContain('/blob/A1B2C3D4E5F60718293a4b5c6d7e8f9012345678/');
  });
  it('reads V8 frames with and without a function, and Firefox/Safari frames', () => {
    const s = ['    at f (src/a.ts:1:2)', '    at src/b.ts:2:3', 'g@src/c.ts:3:4', '    at Object.<anonymous> (./src/d.ts:4:1)', '    at h (webpack:///./src/e.ts:5:1)', '    at i (../../src/f.ts:6)'].join('\n');
    expect(links(s, '1.0.0').map(([, h]) => h!.replace('https://github.com/acme/shop/blob/1.0.0/', ''))).toEqual(['src/a.ts#L1', 'src/b.ts#L2', 'src/c.ts#L3', 'src/d.ts#L4', 'src/e.ts#L5', 'src/f.ts#L6']);
  });
  it('keeps the whole stack text, segment by segment', () => {
    const s = 'Error: boom\n    at f (src/a.ts:12:3)  \n    at node_modules/x/y.js:1:1';
    expect(githubFrameLinks(s, '1.0.0', gh).map((x) => x.text).join('')).toBe(s);
  });
  it('leaves dependencies, URLs, absolute paths and odd paths as plain text', () => {
    for (const f of ['    at f (node_modules/react/index.js:1:1)', '    at f (webpack://app/node_modules/x/y.js:1:1)', '    at f (https://cdn.example.com/app.js:1:1)',
      '    at f (http://localhost:3000/main.js:1:1)', '    at f (/home/ci/app/src/a.ts:1:1)', '    at f (file:///app/src/a.ts:1:1)', '    at f (C:\\app\\a.ts:1:1)',
      '    at f (src/../../etc/passwd:1:1)', '    at f (<anonymous>)', 'Error: plain message', '']) {
      expect(links(f, '1.0.0')).toEqual([]);
    }
  });
  it('gives plain text without a release, a repo, or with a repo URL that is not http(s)', () => {
    const s = '    at f (src/a.ts:12:3)';
    expect(githubFrameLinks(s, null, gh)).toEqual([{ text: s }]);
    expect(githubFrameLinks(s, '  ', gh)).toEqual([{ text: s }]);
    expect(githubFrameLinks(s, '1.0.0', null)).toEqual([{ text: s }]);
    expect(links(s, '1.0.0', { ...gh, htmlUrl: 'javascript:alert(1)' })).toEqual([]);
  });
  it('encodes refs and paths', () => {
    expect(links('    at f (src/a b#c.ts:1:1)', 'release/1.0 (42)')[0][1]).toBe('https://github.com/acme/shop/blob/release/1.0%20(42)/src/a%20b%23c.ts#L1');
  });
  it('takes an all-digit release (CalVer, build number) as a version, not a sha', () => {
    const v = { ...gh, tagPrefix: 'v' };
    expect(links('    at src/a.ts:3:1', '20261206', v)[0][1]).toBe('https://github.com/acme/shop/blob/v20261206/src/a.ts#L3');
    expect(links('    at src/a.ts:3:1', '1234567', v)[0][1]).toContain('/blob/v1234567/');
    expect(links('    at src/a.ts:3:1', '1234567890123456789012345678901234567890', v)[0][1]).toContain('/blob/1234567890123456789012345678901234567890/');
    expect(links('    at src/a.ts:3:1', 'abc1234', v)[0][1]).toContain('/blob/abc1234/');
  });
  it('gives no link when the release would climb out of the repo', () => {
    for (const r of ['../../../evil/x/blob/main', '1.0/../../x', './1.0', 'a//b', '1.0/']) expect(links('    at f (src/a.ts:1:1)', r)).toEqual([]);
    expect(links('    at f (src/a.ts:1:1)', '1.0', { ...gh, sourceRoot: '../other/' })).toEqual([]);
  });
  it('never throws on a release or stack that is not a string (props keep their JSON types)', () => {
    const s = '    at f (src/a.ts:12:3)';
    expect(githubFrameLinks(s, 1, gh)).toEqual([{ text: s }]);
    expect(githubFrameLinks(s, { v: 1 }, gh)).toEqual([{ text: s }]);
    expect(githubFrameLinks({ frames: [] }, '1.0.0', gh)).toEqual([{ text: '{"frames":[]}' }]);
    expect(githubFrameLinks(42, '1.0.0', null)).toEqual([{ text: '42' }]);
    expect(githubFrameLinks(null, '1.0.0', gh).map((x) => x.text).join('')).toBe('');
  });
  it('repoPath', () => {
    expect(repoPath('webpack://app/./src/a.ts')).toBe('src/a.ts');
    expect(repoPath('src//a.ts')).toBeNull();
    expect(repoPath('data:text/js,1')).toBeNull();
  });
});

describe('groupOccurrences', () => {
  const occ = (id: string, stack: string | null, over: object = {}) => ({ id, ts: '2026-12-22T10:00:00Z', distinctId: null, sessionId: null, release: null, message: 'boom', stack, stackResolved: null, url: null, ...over });
  it('writes the same failure once and keeps the order', () => {
    const g = groupOccurrences([occ('1', 'a'), occ('2', 'b'), occ('3', 'a'), occ('4', 'a', { message: 'other' })]);
    expect(g.map((x) => [x.first.id, x.shown.length])).toEqual([['1', 2], ['2', 1], ['4', 1]]);
  });
  it('folds the rest after three rows, but never a single row', () => {
    const many = (n: number) => groupOccurrences(Array.from({ length: n }, (_, i) => occ(String(i), 'a')))[0];
    expect([many(4).shown.length, many(4).more.length]).toEqual([4, 0]);
    expect([many(5).shown.length, many(5).more.length]).toEqual([3, 2]);
  });
  it('groups by the readable stack when there is one, and takes a missing stack', () => {
    expect(groupOccurrences([occ('1', 'min:1', { stackResolved: 'src/a.ts:3' }), occ('2', 'min:9', { stackResolved: 'src/a.ts:3' })])).toHaveLength(1);
    expect(groupOccurrences([occ('1', null), occ('2', null)])).toHaveLength(1);
    expect(groupOccurrences([])).toEqual([]);
  });
});

describe('what the visitor saw', () => {
  it('accepts the sort by people from the URL', () => {
    expect(parseIssueParams({ sort: 'people' }).sort).toBe('people');
  });
  it('has a sentence for every case the server can send', () => {
    const cases = [
      ...(['blocked', 'repeated', 'click'] as const).flatMap((kind) => [{ kind, button: true }, { kind, button: false }]),
      { kind: 'request' as const, status: 500, path: '/pay', afterClick: false },
      { kind: 'request' as const, status: 404, path: '/pay', afterClick: true },
    ];
    for (const c of cases) expect((fr as Record<string, string>)[seenSentence(c).key], JSON.stringify(c)).toBeTruthy();
    expect(seenSentence(cases[6])).toEqual({ key: 'errors.seen.request', params: { status: 500, path: '/pay' } });
  });
});

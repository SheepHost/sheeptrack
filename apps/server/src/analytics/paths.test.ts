import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Run, Sql } from './sql/common.js';
import { PATHS_DEFAULT_LIMIT, PATHS_MAX_LIMIT, assemblePaths, paths, pathsLimit, pathsSteps, type PathsRow } from './sql/paths.js';

const scope = { orgId: 'o', projectId: 'p', tz: 'UTC' };
const filters = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') };

/** Runs paths() against a fake database: records every statement and answers `rows` to the main one. */
async function capture(q: Parameters<typeof paths>[2], rows: PathsRow[] = []) {
  const statements: Sql[] = [];
  let forks = 0;
  const run: Run = async <T>(s: Sql) => { statements.push(s); return (s.sql.includes('agg AS MATERIALIZED') ? rows : []) as T[]; };
  const res = await paths(async (fn) => { forks++; return fn(run); }, scope, q);
  return { res, forks, main: statements.find((s) => s.sql.includes('agg AS MATERIALIZED'))! };
}

test('paths: one statement on one connection, counts added up and cut in SQL', async () => {
  const { forks, main } = await capture({ filters, limit: 7, steps: 4 });
  assert.equal(forks, 1, 'one connection, not one per shard');
  assert.doesNotMatch(main.sql, /hashtext/, 'no session shards to add up outside the statement');
  assert.equal(main.sql.match(/lead\(path\)/g)?.length, 1, 'a single window pass');
  assert.equal(main.sql.match(/ LIMIT /g)?.length, 3, 'entries, exits and transitions are cut in SQL');
  assert.match(main.sql, /row_number\(\) OVER \(PARTITION BY pos/, 'links are cut per step in SQL');
  assert.ok(main.values.includes(7) && main.values.includes(4) && main.values.includes(5), 'limit, steps and the folded step after the last');
});

test('paths: limit and steps keep their defaults and bounds', () => {
  assert.equal(pathsLimit({ filters }), PATHS_DEFAULT_LIMIT);
  assert.equal(pathsLimit({ filters, limit: 10_000 }), PATHS_MAX_LIMIT);
  assert.equal(pathsLimit({ filters, limit: 0 }), 1);
  assert.equal(pathsSteps({ filters }), 5);
  assert.equal(pathsSteps({ filters, steps: 50 }), 10);
  assert.equal(pathsSteps({ filters, steps: 0 }), 1);
});

test('paths: an empty project gives zero sessions and empty lists', async () => {
  const empty = { sessions: 0, entries: [], exits: [], transitions: [], nodes: [], links: [] };
  assert.deepEqual(assemblePaths([]), empty);
  // the statement always answers its total row, 0 when no session matched
  assert.deepEqual((await capture({ filters }, [{ kind: 'total', pos: 0, path: '', nxt: null, n: 0 }])).res, empty);
});

test('assemblePaths: lists ordered by count then name, Sankey ids from (step, path), links by step', () => {
  const r = (kind: PathsRow['kind'], pos: number, path: string, nxt: string | null, n: number): PathsRow => ({ kind, pos, path, nxt, n });
  const res = assemblePaths([
    r('total', 0, '', null, 9),
    r('entry', 1, '/b', null, 3), r('entry', 1, '/a', null, 3), r('entry', 1, '/c', null, 5),
    r('exit', 0, '/z', null, 1), r('exit', 0, '/y', null, 4),
    r('transition', 0, '/a', '/c', 2), r('transition', 0, '/a', '/b', 2), r('transition', 0, '/c', '/a', 6),
    r('link', 2, '/b', '/c', 1), r('link', 1, '/a', '/b', 2), r('link', 1, '/c', '/a', 4),
    r('node', 2, '/b', null, 2), r('node', 1, '/a', null, 3), r('node', 1, '/c', null, 5), r('node', 2, '/a', null, 4), r('node', 3, '/c', null, 1),
  ]);
  assert.equal(res.sessions, 9);
  assert.deepEqual(res.entries, [{ path: '/c', sessions: 5 }, { path: '/a', sessions: 3 }, { path: '/b', sessions: 3 }]);
  assert.deepEqual(res.exits, [{ path: '/y', sessions: 4 }, { path: '/z', sessions: 1 }]);
  assert.deepEqual(res.transitions.map((t) => `${t.source}>${t.target}:${t.sessions}`), ['/c>/a:6', '/a>/b:2', '/a>/c:2']);
  assert.deepEqual(res.links, [
    { source: '1:/c', target: '2:/a', value: 4 }, { source: '1:/a', target: '2:/b', value: 2 }, { source: '2:/b', target: '3:/c', value: 1 },
  ]);
  assert.deepEqual(res.nodes.map((n) => n.id), ['1:/c', '1:/a', '2:/a', '2:/b', '3:/c']);
  assert.deepEqual(res.nodes[0], { id: '1:/c', step: 1, path: '/c', sessions: 5 });
});

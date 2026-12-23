import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { afterCursor, decodeCursor, encodeCursor, type IssueSort } from './issues.cursor.js';

const ID = '0b7f9f0e-1c2d-4e3f-8a4b-5c6d7e8f9a0b';
const row = { id: ID, lastSeen: new Date('2026-05-01T10:00:00.123Z'), firstSeen: new Date('2026-04-01T08:30:00.000Z'), count: 12n, people: 7 };
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

test('cursor: round trip for every sort, opaque and url-safe', () => {
  for (const sort of ['lastSeen', 'firstSeen', 'count', 'people'] as IssueSort[]) {
    const raw = encodeCursor(sort, row);
    assert.match(raw, /^[A-Za-z0-9_-]+$/);
    const c = decodeCursor(raw, sort);
    assert.equal(c.id, ID);
    assert.deepEqual(c.value, sort === 'count' ? 12n : sort === 'people' ? 7n : row[sort]);
  }
  assert.equal(decodeCursor(encodeCursor('lastSeen', { ...row, lastSeen: new Date('2026-05-01T10:00:00.000Z') }), 'lastSeen').value.valueOf(), new Date('2026-05-01T10:00:00.000Z').valueOf(), 'a round millisecond survives');
  assert.equal(decodeCursor(encodeCursor('count', { ...row, count: 123456789012345678n }), 'count').value, 123456789012345678n);
  assert.equal(decodeCursor(encodeCursor('count', { ...row, count: 0 }), 'count').value, 0n);
});

test('cursor: anything but what encodeCursor produces for this sort is a 400', () => {
  const good = encodeCursor('lastSeen', row);
  const bad: [string, string][] = [
    ['empty', ''], ['garbage', 'x'], ['not base64url', '!!!'], ['uuid (the former format)', ID], ['padding bits', `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`],
    ['trailing "="', `${good}=`], ['too long', 'A'.repeat(500)],
    ['not json', b64('nope')], ['json object', b64({ a: 1 })], ['two items', b64(['lastSeen', row.lastSeen.toISOString()])], ['four items', b64(['lastSeen', row.lastSeen.toISOString(), ID, 1])],
    ['other sort', encodeCursor('firstSeen', row)], ['sort not a string', b64([1, row.lastSeen.toISOString(), ID])],
    ['value not a string', b64(['lastSeen', 1, ID])], ['date without ms', b64(['lastSeen', '2026-05-01T10:00:00Z', ID])], ['date with offset', b64(['lastSeen', '2026-05-01T10:00:00.123+01:00', ID])],
    ['impossible date', b64(['lastSeen', '2026-02-31T10:00:00.000Z', ID])], ['date text', b64(['lastSeen', 'yesterday', ID])],
    ['id not a uuid', b64(['lastSeen', row.lastSeen.toISOString(), 'abc'])], ['id injection', b64(['lastSeen', row.lastSeen.toISOString(), `${ID}' OR 1=1`])], ['id not a string', b64(['lastSeen', row.lastSeen.toISOString(), 5])],
  ];
  for (const [name, raw] of bad) assert.throws(() => decodeCursor(raw, 'lastSeen'), BadRequestException, name);
  const countBad: [string, string][] = [['negative', '-1'], ['decimal', '1.5'], ['text', 'many'], ['empty', ''], ['too many digits', '1'.repeat(19)], ['exponent', '1e3']];
  for (const [name, v] of countBad) assert.throws(() => decodeCursor(b64(['count', v, ID]), 'count'), BadRequestException, `count ${name}`);
  assert.throws(() => decodeCursor(encodeCursor('count', row), 'lastSeen'), BadRequestException, 'a count cursor on a lastSeen list');
});

// ---------- keyset semantics against an in-memory table ----------
type R = { id: string; lastSeen: Date; firstSeen: Date; count: bigint; people: bigint };
/** Evaluates the Prisma clause produced by afterCursor on a row: the redundant `lte` bound AND the `OR`. */
const matches = (w: ReturnType<typeof afterCursor>, r: R, sort: IssueSort) => {
  const bound = (w as unknown as Record<string, { lte: Date | bigint }>)[sort].lte;
  if (r[sort] > bound) return false;
  return (w.OR as Record<string, unknown>[]).some((o) => {
    const cond = o[sort] as { lt: Date | bigint } | Date | bigint;
    const idCond = (o as { id?: { lt: string } }).id;
    if (idCond) return r[sort].valueOf() === (cond as Date | bigint).valueOf() && r.id < idCond.lt;
    return r[sort] < (cond as { lt: Date | bigint }).lt;
  });
};
const cmpDesc = (sort: IssueSort) => (a: R, b: R) => (a[sort] > b[sort] ? -1 : a[sort] < b[sort] ? 1 : a.id > b.id ? -1 : a.id < b.id ? 1 : 0);
const pageOf = (table: R[], sort: IssueSort, limit: number, raw?: string) => {
  const c = raw ? decodeCursor(raw, sort) : undefined;
  const rows = table.filter((r) => !c || matches(afterCursor(sort, c), r, sort)).sort(cmpDesc(sort)).slice(0, limit + 1);
  return { items: rows.slice(0, limit), next: rows.length > limit ? encodeCursor(sort, asRow(rows[limit - 1])) : null };
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mk = (n: number, t: number, count = 1n): R => ({ id: id(n), lastSeen: new Date(t), firstSeen: new Date(t - 1000), count, people: count });
const asRow = (r: R) => ({ ...r, people: Number(r.people) });

test('keyset pages: ties on the sort value, a single row, an exact page, no repeat and no gap', () => {
  for (const sort of ['lastSeen', 'firstSeen', 'count', 'people'] as IssueSort[]) {
    // 9 rows, three of them sharing each sort value: ties are broken by id.
    const table = Array.from({ length: 9 }, (_, i) => mk(i + 1, 1_000_000 + Math.floor(i / 3) * 1000, BigInt(Math.floor(i / 3))));
    for (const limit of [1, 2, 3, 4, 9, 10]) {
      const seen: string[] = [];
      let cur: string | undefined;
      let guard = 0;
      do { const p = pageOf(table, sort, limit, cur); seen.push(...p.items.map((r) => r.id)); cur = p.next ?? undefined; } while (cur && ++guard < 20);
      assert.deepEqual(seen, [...table].sort(cmpDesc(sort)).map((r) => r.id), `${sort} limit ${limit}`);
    }
    assert.equal(pageOf(table, sort, 9).next, null, 'exactly one full page: no next page');
    assert.equal(pageOf([table[0]], sort, 5).next, null);
    assert.deepEqual(pageOf([], sort, 5), { items: [], next: null });
  }
});

test('keyset pages: an issue that moves to the top between two pages is neither repeated nor does it hide another', () => {
  const table = Array.from({ length: 6 }, (_, i) => mk(i + 1, 1_000_000 - i * 1000)); // 1 is the most recent, 6 the oldest
  const first = pageOf(table, 'lastSeen', 2);
  assert.deepEqual(first.items.map((r) => r.id), [id(1), id(2)]);
  table[3].lastSeen = new Date(2_000_000); // issue 4 gets a new occurrence: it jumps ahead of page 1
  table[1].lastSeen = new Date(2_000_001); // and so does the last row of page 1 (the cursor row itself)
  const rest: string[] = [];
  let cur = first.next ?? undefined;
  while (cur) { const p = pageOf(table, 'lastSeen', 2, cur); rest.push(...p.items.map((r) => r.id)); cur = p.next ?? undefined; }
  assert.deepEqual(rest, [id(3), id(5), id(6)], 'every issue that stayed after the cursor shows up once; the movers are above it');
  assert.ok(![...first.items.map((r) => r.id), ...rest].filter((x, i, a) => a.indexOf(x) !== i).length, 'no duplicate');
});

test('afterCursor: the OR is doubled by a `<=` bound on the sort column, so the planner can start the index range at the cursor', () => {
  for (const sort of ['lastSeen', 'firstSeen', 'count', 'people'] as IssueSort[]) {
    const c = decodeCursor(encodeCursor(sort, row), sort);
    const w = afterCursor(sort, c) as unknown as Record<string, unknown>;
    assert.deepEqual(w[sort], { lte: c.value });
    assert.deepEqual(w.OR, [{ [sort]: { lt: c.value } }, { [sort]: c.value, id: { lt: ID } }]);
  }
});

test('afterCursor: the bound never removes a row the OR accepts (rows at, below and above the cursor value)', () => {
  const table = [mk(1, 3000), mk(2, 2000), mk(3, 2000), mk(4, 2000), mk(5, 1000)];
  const c = decodeCursor(encodeCursor('lastSeen', asRow(table[2])), 'lastSeen'); // the middle of the three rows tied at 2000
  const w = afterCursor('lastSeen', c);
  assert.deepEqual(table.filter((r) => matches(w, r, 'lastSeen')).map((r) => r.id), [id(2), id(5)]);
});

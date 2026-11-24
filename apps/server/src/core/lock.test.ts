import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withAdvisoryLock } from './lock.js';

type Query = (sql: string) => Promise<{ rows: Array<{ ok: boolean }> }>;

/** Replaces pg.Client for one test: `query` answers the lock statements, `end` can fail like a dead socket. */
function fakeClient(query: Query, end: () => Promise<void> = async () => undefined) {
  const proto = pg.Client.prototype as unknown as Record<string, unknown>;
  const saved = { connect: proto.connect, query: proto.query, end: proto.end, on: proto.on };
  proto.connect = async () => undefined;
  proto.query = query;
  proto.end = end;
  proto.on = function () { return this; };
  return () => Object.assign(proto, saved);
}

test('withAdvisoryLock: runs fn and returns true when the lock is free', async () => {
  const sql: string[] = [];
  const restore = fakeClient(async (q) => { sql.push(q); return { rows: [{ ok: true }] }; });
  try {
    let ran = false;
    assert.equal(await withAdvisoryLock('t', async () => { ran = true; }), true);
    assert.equal(ran, true);
    assert.match(sql[0], /pg_try_advisory_lock/);
    assert.match(sql[1], /pg_advisory_unlock/);
  } finally { restore(); }
});

test('withAdvisoryLock: another holder means fn is skipped and false is returned', async () => {
  const restore = fakeClient(async () => ({ rows: [{ ok: false }] }));
  try {
    let ran = false;
    assert.equal(await withAdvisoryLock('t', async () => { ran = true; }), false);
    assert.equal(ran, false);
  } finally { restore(); }
});

test('withAdvisoryLock: a connection lost during fn does not turn a successful run into an error', async () => {
  const restore = fakeClient(async (q) => {
    if (/pg_try_advisory_lock/.test(q)) return { rows: [{ ok: true }] };
    throw new Error('Connection terminated unexpectedly');
  }, async () => { throw new Error('socket closed'); });
  try {
    let ran = false;
    assert.equal(await withAdvisoryLock('t', async () => { ran = true; }), true);
    assert.equal(ran, true);
  } finally { restore(); }
});

test('withAdvisoryLock: an error of fn still propagates, even when the unlock fails too', async () => {
  const restore = fakeClient(async (q) => {
    if (/pg_try_advisory_lock/.test(q)) return { rows: [{ ok: true }] };
    throw new Error('Connection terminated unexpectedly');
  });
  try {
    await assert.rejects(withAdvisoryLock('t', async () => { throw new Error('export failed'); }), /export failed/);
  } finally { restore(); }
});

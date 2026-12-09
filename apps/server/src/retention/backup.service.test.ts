import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pgEnv } from './backup.service.js';

test('pgEnv: plain URL', () => {
  const e = pgEnv('postgresql://u:p@db:5433/sheeptrack?sslmode=require');
  assert.equal(e.PGHOST, 'db');
  assert.equal(e.PGPORT, '5433');
  assert.equal(e.PGUSER, 'u');
  assert.equal(e.PGPASSWORD, 'p');
  assert.equal(e.PGDATABASE, 'sheeptrack');
  assert.equal(e.PGSSLMODE, 'require');
});

test('pgEnv: IPv6 host loses its brackets, default port', () => {
  const e = pgEnv('postgresql://u:p@[::1]/db');
  assert.equal(e.PGHOST, '::1');
  assert.equal(e.PGPORT, '5432');
  assert.equal(pgEnv('postgresql://u:p@[2001:db8::5]:6000/db').PGHOST, '2001:db8::5');
});

test('pgEnv: database name, user and password are decoded', () => {
  const e = pgEnv('postgresql://us%40er:p%2Fw%3A@db:5432/my%20db');
  assert.equal(e.PGDATABASE, 'my db');
  assert.equal(e.PGUSER, 'us@er');
  assert.equal(e.PGPASSWORD, 'p/w:');
});

test('pgEnv: no sslmode leaves PGSSLMODE untouched', () => {
  const before = process.env.PGSSLMODE;
  delete process.env.PGSSLMODE;
  try {
    assert.equal(pgEnv('postgresql://u:p@db/x').PGSSLMODE, undefined);
  } finally {
    if (before !== undefined) process.env.PGSSLMODE = before;
  }
});

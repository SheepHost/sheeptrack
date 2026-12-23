import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { httpFromDbError, isInvalidUuid, isStatementTimeout, isTransactionTimeout, SLOW_DATABASE_MESSAGE, TIMEOUT_MESSAGE } from './db-errors.js';
import { decodeKeyset, encodeKeyset, keysetOf } from './keyset.js';
import { instantOf } from './iso.js';

const driver = (code: string, message = '') => Object.assign(new Error(message), { code: 'P2010', meta: { driverAdapterError: { cause: { code } } } });

test('httpFromDbError: invalid uuid is 404, timeouts are 503, anything else is left alone', () => {
  assert.ok(httpFromDbError(driver('22P02', 'invalid input syntax for type uuid: "x"')) instanceof NotFoundException);
  assert.ok(httpFromDbError(Object.assign(new Error('x'), { code: 'P2023' })) instanceof NotFoundException);
  const model = Object.assign(new Error('Invalid input value: invalid input syntax for type uuid: "x"'), { code: 'P2007', meta: { driverAdapterError: { cause: { originalCode: '22P02' } } } });
  assert.ok(httpFromDbError(model) instanceof NotFoundException, 'the shape the model API reports');
  assert.equal(httpFromDbError(Object.assign(new Error('Invalid input value: invalid input syntax for type integer: "x"'), { code: 'P2007', meta: { driverAdapterError: { cause: { originalCode: '22P02' } } } })), undefined);
  assert.ok(httpFromDbError(driver('57014', 'canceling statement due to statement timeout')) instanceof ServiceUnavailableException);
  assert.ok(httpFromDbError(Object.assign(new Error('Transaction already closed'), { code: 'P2028' })) instanceof ServiceUnavailableException);
  assert.equal(httpFromDbError(driver('57014'))?.message, TIMEOUT_MESSAGE);
  assert.equal(httpFromDbError(Object.assign(new Error('x'), { code: 'P2028' }))?.message, SLOW_DATABASE_MESSAGE, 'a sign-up is not told to narrow a period');
  assert.equal(httpFromDbError(driver('22P02', 'invalid input syntax for type integer: "x"')), undefined, 'another invalid text is not a uuid problem');
  assert.equal(httpFromDbError(driver('23505', 'duplicate key')), undefined);
  assert.equal(httpFromDbError(new Error('boom')), undefined);
  assert.equal(httpFromDbError(undefined), undefined);
  assert.equal(httpFromDbError(null), undefined);
  assert.equal(isStatementTimeout(driver('57014')), true);
  assert.equal(isTransactionTimeout(driver('57014')), false);
  assert.equal(isInvalidUuid(driver('57014')), false);
});

test('instantOf: real dates become one UTC instant, days that do not exist are 400', () => {
  assert.equal(instantOf('2026-02-28T00:00:00Z', 'from'), '2026-02-28T00:00:00.000Z');
  assert.equal(instantOf('2024-02-29', 'from'), '2024-02-29T00:00:00.000Z');
  assert.equal(instantOf('2025-03-01T10:00:00+02:00', 'from'), '2025-03-01T08:00:00.000Z');
  for (const bad of ['2026-02-31T00:00:00Z', '2026-02-31', '2025-02-29', '2026-04-31', '2026-13-01', '', 'garbage', '20260301', '2026-W10-1']) {
    assert.throws(() => instantOf(bad, 'from'), BadRequestException, bad);
  }
});

test('keyset cursor: round trip, microseconds kept, anything else is 400', () => {
  const k = { ts: '2026-12-01T10:00:00.123456Z', id: 'f3b8c1f0-0000-4000-8000-000000000001' };
  assert.deepEqual(decodeKeyset(encodeKeyset(k)), k);
  assert.deepEqual(keysetOf(new Date('2026-12-01T10:00:00.123Z'), k.id), { ts: '2026-12-01T10:00:00.123000Z', id: k.id });
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  for (const bad of ['', 'x', '!!!', enc([]), enc(['2026-02-31T10:00:00.000000Z', k.id]), enc(['2026-12-01T10:00:00.123Z', k.id]), enc([k.ts, 'nope']), enc([k.ts, k.id, 1]), enc({ ts: k.ts }), encodeKeyset(k) + '=', Buffer.from('[1').toString('base64url')]) {
    assert.throws(() => decodeKeyset(bad), BadRequestException, bad);
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryError, propFilterSql, type PropFilter } from './sql/common.js';

test('propFilterSql: a NUL or a lone surrogate in the key or the operand is a QueryError (400), not a database error (500)', () => {
  for (const f of [
    { key: 'a\u0000', op: 'eq', value: 'x' }, { key: 'a', op: 'eq', value: 'x\u0000' }, { key: 'a', op: 'in', value: ['ok', '\u0000'] },
    { key: 'a', op: 'contains', value: '\ud800' }, { key: '\udc00', op: 'set' },
  ] satisfies PropFilter[]) assert.throws(() => propFilterSql(f), QueryError, JSON.stringify(f));
  assert.doesNotThrow(() => propFilterSql({ key: 'emoji', op: 'eq', value: '😀' }));
});

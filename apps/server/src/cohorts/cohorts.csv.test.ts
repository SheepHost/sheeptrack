import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, parseIds } from './cohorts.service.js';

const exportCsv = (ids: string[]) => `distinct_id\n${ids.map(csvCell).join('\n')}\n`;

test('cohort CSV: export then import gives back the same ids (commas, quotes, formulas, semicolons)', () => {
  const ids = ['user_1', 'user,1', 'a"b', 'x;y', '=HYPERLINK("https://evil/","x")', '+1', '-2', '@me', 'two\nlines', ' padded '];
  assert.deepEqual(parseIds(exportCsv(ids)), ids);
});

test('cohort CSV: formula cells are neutralised in the export', () => {
  for (const id of ['=1+1', '+1', '-1', '@a', '\tx']) assert.ok(csvCell(id).startsWith(`"'`), id);
  assert.equal(csvCell('plain'), '"plain"');
});

test('parseIds: plain lists, Excel-FR semicolons, header, CRLF, blanks, duplicates', () => {
  assert.deepEqual(parseIds('a\nb\nc'), ['a', 'b', 'c']);
  assert.deepEqual(parseIds('distinct_id\r\na\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(parseIds('a;b;c'), ['a', 'b', 'c']);
  assert.deepEqual(parseIds('a, b ,\n\n,c,a'), ['a', 'b', 'c']);
  assert.deepEqual(parseIds(''), []);
  assert.deepEqual(parseIds('"unterminated,a\nb'), ['unterminated,a\nb']);
  assert.deepEqual(parseIds('""\n"x"'), ['x']);
});

test('parseIds: blanks between a closing quote and the separator are not part of the id', () => {
  assert.deepEqual(parseIds('"a" ,b'), ['a', 'b']); // was ['a ', 'b']
  assert.deepEqual(parseIds('"a"  ;"b"\t\n"c" '), ['a', 'b', 'c']);
  assert.deepEqual(parseIds('  "a",b'), ['a', 'b'], 'blanks before the opening quote still skipped');
  assert.deepEqual(parseIds('"a ",b'), ['a ', 'b'], 'blanks inside the quotes are the id');
  assert.deepEqual(parseIds('"a" b,c'), ['a b', 'c'], 'text after the quote is kept, whatever odd the file is');
  assert.deepEqual(parseIds('"a""b" ,c'), ['a"b', 'c']);
});

test('cohort CSV: an id that starts with an apostrophe before a formula character comes back as it was', () => {
  // "'=x" and "=x" were both exported as "'=x" and both imported as "=x".
  assert.equal(csvCell('=x'), `"'=x"`);
  assert.equal(csvCell("'=x"), `"''=x"`);
  assert.equal(csvCell("''=x"), `"'''=x"`);
  assert.equal(csvCell("'abc"), `"'abc"`, 'no formula character after the apostrophes: nothing to protect');
  const ids = ["'=x", '=x', "''=x", "'+1", "'-", "'@a", "'\tx", "'abc", "'", "''", "x'=", '=', "'="];
  assert.deepEqual(parseIds(exportCsv(ids)), ids);
  for (const id of ids) assert.deepEqual(parseIds(exportCsv([id])), [id], id);
});

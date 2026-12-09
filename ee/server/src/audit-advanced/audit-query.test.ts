import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { longAuditRetention } from '@sheeptrack/server/modules/audit-retention.js';
import { CSV_HEADER, csvCell, csvLine, decodeCursor, encodeCursor, filterSql, likeEscape, ndjsonLine, pageSql, parseDate, type AuditRow } from './audit-query.js';

const ID = '0b0b0b0b-1111-4222-8333-444444444444';
const row = (over: Partial<AuditRow> = {}): AuditRow => ({ id: ID, actor: 'user:1', action: 'member.role', target: 'x', metadata: { a: 1 }, ts: new Date('2026-12-01T10:00:00.123Z'), ts_raw: '2026-12-01 10:00:00.123456+00', ...over });

test('likeEscape: %, _ and the backslash lose their meaning', () => {
  assert.equal(likeEscape('50%_off\\'), '50\\%\\_off\\\\');
  assert.equal(likeEscape(''), '');
});

test('parseDate: ISO 8601 only, empty means unset', () => {
  assert.equal(parseDate('from', undefined), undefined);
  assert.equal(parseDate('from', ''), undefined);
  assert.equal(parseDate('from', '2026-12-01')?.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(parseDate('from', '2026-12-01T10:00:00+02:00')?.toISOString(), '2026-12-01T08:00:00.000Z');
  for (const bad of ['yesterday', '2026-13-45', '1', '2026-12-01 10:00', 'now()', '2026-12-01T25:00:00Z']) assert.throws(() => parseDate('from', bad), BadRequestException, bad);
});

test('filterSql: one condition per filter, none when empty, values never inlined', () => {
  assert.equal(filterSql({}).length, 0);
  const all = filterSql({ actor: "a'b", action: 'member.*', target: 't', q: '50%', from: new Date(0), to: new Date(1) });
  assert.equal(all.length, 6);
  const text = all.map((s) => s.sql).join(' | ');
  assert.ok(!text.includes("a'b") && !text.includes('50%'), text);
  assert.deepEqual(all[1].values, ['member.%']);
  assert.deepEqual(all[3].values, ['%50\\%%']);
  assert.match(all[0].sql, /actor = /);
  assert.deepEqual(filterSql({ action: 'x_y*' })[0].values, ['x\\_y%']); // a literal underscore, not "any character"
  assert.match(filterSql({ action: 'exact' })[0].sql, /action = /);
  assert.deepEqual(filterSql({ action: '*' })[0].values, ['%']);
});

test('pageSql: the cursor adds a (ts, id) comparison, the order is newest first', () => {
  const plain = pageSql('o', {}, undefined, 10);
  assert.ok(!plain.sql.includes('(ts, id) <'));
  assert.match(plain.sql, /ORDER BY ts DESC, audit_log\.id DESC/);
  assert.match(pageSql('o', {}, { ts: '2026-12-01 10:00:00+00', id: ID }, 10).sql, /\(ts, id\) < /);
});

test('cursor: round trip, and anything forged is a 400', () => {
  const c = encodeCursor(row());
  assert.deepEqual(decodeCursor(c), { ts: '2026-12-01 10:00:00.123456+00', id: ID });
  assert.equal(decodeCursor(undefined), undefined);
  assert.equal(decodeCursor(''), undefined);
  const enc = (s: string) => Buffer.from(s).toString('base64url');
  for (const bad of ['!!!', enc('only'), enc(`2026-12-01 10:00:00+00|${ID}|x`), enc(`2026-12-01'; drop table audit_log;--|${ID}`), enc('2026-12-01 10:00:00+00|not-a-uuid'), enc(`now()|${ID}`)]) {
    assert.throws(() => decodeCursor(bad), BadRequestException, bad);
  }
  assert.ok(decodeCursor(enc(`2026-12-01 10:00:00.5+01|${ID}`)), 'short offset and fraction as Postgres prints them');
});

test('csvCell: quotes, commas, newlines, formulas', () => {
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(''), '');
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('l1\nl2'), '"l1\nl2"');
  assert.equal(csvCell('l1\r\nl2'), '"l1\r\nl2"');
  for (const f of ['=1+1', '+1', '-1', '@sum']) assert.equal(csvCell(f), `'${f}`);
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('\rx'), '"\'\rx"');
  assert.equal(csvCell("=HYPERLINK(\"http://x\",\"y\")"), '"\'=HYPERLINK(""http://x"",""y"")"');
  assert.equal(csvCell('é€ 日本'), 'é€ 日本');
});

test('csvLine and ndjsonLine: one record per line, metadata kept as JSON', () => {
  assert.equal(CSV_HEADER, 'id,ts,actor,action,target,metadata\r\n');
  assert.equal(csvLine(row()), `${ID},2026-12-01T10:00:00.123Z,user:1,member.role,x,"{""a"":1}"\r\n`);
  assert.equal(csvLine(row({ target: null, metadata: null })), `${ID},2026-12-01T10:00:00.123Z,user:1,member.role,,{}\r\n`);
  const j = ndjsonLine(row({ target: 'multi\nline' }));
  assert.ok(j.endsWith('\n') && j.indexOf('\n') === j.length - 1, 'a newline inside a value is escaped, so one record stays on one line');
  assert.equal(JSON.parse(j).target, 'multi\nline');
});

test('longAuditRetention: the module never shortens the base duration; 0 means forever', () => {
  assert.equal(longAuditRetention(365, 1825), 1825);
  assert.equal(longAuditRetention(365, 100), 365);
  assert.equal(longAuditRetention(365, 365), 365);
  assert.equal(longAuditRetention(365, 0), 0);
  assert.equal(longAuditRetention(0, 1825), 0);
  assert.equal(longAuditRetention(0, 0), 0);
});

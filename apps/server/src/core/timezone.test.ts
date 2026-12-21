import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTimeZone, localDay, shiftDays, startOfDay } from './timezone.js';

test('isTimeZone: IANA names pass, unknown zones, offsets, junk and the empty string do not', () => {
  for (const ok of ['UTC', 'Europe/Paris', 'europe/paris', 'America/Argentina/Buenos_Aires', 'America/Port-au-Prince', 'Etc/GMT+5', 'Asia/Kolkata']) assert.ok(isTimeZone(ok), ok);
  for (const bad of ['Mars/Phobos', 'Europe/Pariss', '', ' ', 'UTC ', '+01:00', '-05:00', 'Europe/Paris/', '/Europe/Paris', 'Europe//Paris', "x'; DROP TABLE events;--", 'a'.repeat(65), 'Europe/Paris\u0000']) assert.ok(!isTimeZone(bad), JSON.stringify(bad));
  for (const nonString of [undefined, null, 0, {}, ['UTC']]) assert.ok(!isTimeZone(nonString));
});

test('days of a zone: midnight and same time of day across clock changes, and a midnight that does not exist', () => {
  const at = (s: string) => new Date(s);
  assert.equal(localDay(at('2026-12-20T23:30:00.000Z'), 'Europe/Paris'), '2026-12-21');
  assert.equal(startOfDay(at('2026-10-25T20:00:00.000Z'), 'Europe/Paris').toISOString(), '2026-10-24T22:00:00.000Z');
  assert.equal(shiftDays(at('2026-10-26T12:00:00.123Z'), -2, 'Europe/Paris').toISOString(), '2026-10-24T11:00:00.123Z');
  assert.equal(shiftDays(at('2026-03-30T00:30:00.000Z'), -1, 'Europe/Paris').toISOString(), '2026-03-29T01:30:00.000Z', '02:30 was skipped: just after the gap');
  assert.equal(startOfDay(at('2026-04-24T12:00:00.000Z'), 'Africa/Cairo').toISOString(), '2026-04-23T22:00:00.000Z', 'the clocks jump from 00:00 to 01:00 that day');
});

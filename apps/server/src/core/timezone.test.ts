import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTimeZone } from './timezone.js';

test('isTimeZone: IANA names pass, unknown zones, offsets, junk and the empty string do not', () => {
  for (const ok of ['UTC', 'Europe/Paris', 'europe/paris', 'America/Argentina/Buenos_Aires', 'America/Port-au-Prince', 'Etc/GMT+5', 'Asia/Kolkata']) assert.ok(isTimeZone(ok), ok);
  for (const bad of ['Mars/Phobos', 'Europe/Pariss', '', ' ', 'UTC ', '+01:00', '-05:00', 'Europe/Paris/', '/Europe/Paris', 'Europe//Paris', "x'; DROP TABLE events;--", 'a'.repeat(65), 'Europe/Paris\u0000']) assert.ok(!isTimeZone(bad), JSON.stringify(bad));
  for (const nonString of [undefined, null, 0, {}, ['UTC']]) assert.ok(!isTimeZone(nonString));
});

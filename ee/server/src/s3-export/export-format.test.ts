import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRACE_MS, MAX_DAYS_PER_RUN, addDays, erasureKey, eventLine, eventsKey, normalizePrefix, pendingDays, sameStore, sessionLine, sessionsKey, utcDay } from './export-format.js';

const at = (iso: string) => new Date(iso);

test('sameStore compares endpoint, region and bucket, with Amazon (null) as its own endpoint', () => {
  const s = { endpoint: 'https://s3.example.com', region: 'eu-west-1', bucket: 'b-one' };
  assert.equal(sameStore(s, { ...s }), true);
  assert.equal(sameStore(s, { ...s, endpoint: 'https://other.example.com' }), false);
  assert.equal(sameStore(s, { ...s, endpoint: null }), false);
  assert.equal(sameStore(s, { ...s, region: 'eu-west-2' }), false);
  assert.equal(sameStore(s, { ...s, bucket: 'b-two' }), false);
  assert.equal(sameStore({ ...s, endpoint: null }, { ...s, endpoint: null }), true);
  assert.equal(sameStore({ ...s, endpoint: null }, { ...s, endpoint: 'https://s3.example.com' }), false);
});

test('addDays crosses month, year and leap day boundaries', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(addDays('2026-12-08', 0), '2026-12-08');
});

test('pendingDays: a day is exported only GRACE_MS after it ended', () => {
  const start = '2026-12-05';
  assert.deepEqual(pendingDays(start, null, at('2026-12-06T00:09:59.999Z')), []); // day 5 ended 9 min 59 s ago
  assert.deepEqual(pendingDays(start, null, at('2026-12-06T00:10:00.000Z')), ['2026-12-05']);
  assert.equal(GRACE_MS, 600_000);
  assert.deepEqual(pendingDays(start, null, at('2026-12-05T12:00:00Z')), []); // the day of the start is still open
  assert.deepEqual(pendingDays(start, null, at('2026-12-04T12:00:00Z')), []); // start in the future
});

test('pendingDays resumes after the cursor and never repeats a day', () => {
  const now = at('2026-12-08T12:00:00Z');
  assert.deepEqual(pendingDays('2026-12-01', '2026-12-05', now), ['2026-12-06', '2026-12-07']);
  assert.deepEqual(pendingDays('2026-12-01', '2026-12-07', now), []); // up to date
  assert.deepEqual(pendingDays('2026-12-01', '2026-12-09', now), []); // cursor ahead of the clock: nothing, never backwards
});

test('pendingDays: one day, many days, and the per-run cap', () => {
  assert.deepEqual(pendingDays('2026-12-07', null, at('2026-12-08T01:00:00Z')), ['2026-12-07']);
  const many = pendingDays('2026-01-01', null, at('2026-12-08T12:00:00Z'));
  assert.equal(many.length, MAX_DAYS_PER_RUN);
  assert.equal(many[0], '2026-01-01');
  assert.equal(many.at(-1), '2026-01-31');
  assert.equal(pendingDays('2026-01-01', null, at('2026-12-08T12:00:00Z'), 1).length, 1);
  assert.deepEqual(pendingDays('2026-12-30', null, at('2027-01-02T00:30:00Z')), ['2026-12-30', '2026-12-31', '2027-01-01']); // across the year
});

test('normalizePrefix', () => {
  assert.equal(normalizePrefix(undefined), '');
  assert.equal(normalizePrefix(''), '');
  assert.equal(normalizePrefix('   '), '');
  assert.equal(normalizePrefix('/'), '');
  assert.equal(normalizePrefix('exports'), 'exports/');
  assert.equal(normalizePrefix('/a//b/'), 'a/b/');
  assert.equal(normalizePrefix('  sheeptrack/prod  '), 'sheeptrack/prod/');
  assert.equal(normalizePrefix('é/日本'), 'é/日本/');
  assert.throws(() => normalizePrefix('a/../b'), /\.\./);
  assert.throws(() => normalizePrefix('./a'), /\./);
  assert.throws(() => normalizePrefix('a\nb'), /forbidden/);
  assert.throws(() => normalizePrefix('a\\b'), /forbidden/);
  assert.equal(normalizePrefix('a'.repeat(200)), `${'a'.repeat(200)}/`); // exactly at the limit
  assert.throws(() => normalizePrefix('a'.repeat(201)), /longer/);
});

test('keys are partitioned by date under the prefix', () => {
  assert.equal(eventsKey('p/', '2026-12-07'), 'p/events/dt=2026-12-07/events.ndjson.gz');
  assert.equal(sessionsKey('', '2026-12-07'), 'sessions/dt=2026-12-07/sessions.ndjson.gz');
  assert.equal(erasureKey('p/', at('2026-12-07T10:11:12.345Z'), 'x'), 'p/erasures/2026-12-07T10-11-12-345Z-x.json');
  assert.equal(utcDay(at('2026-12-07T23:59:59.999Z')), '2026-12-07');
});

test('lines are single-line JSON even when the data holds newlines and separators', () => {
  const line = eventLine({
    project_id: 'p', id: 'i', ts_iso: '2026-12-07T10:00:00.123456Z', received_iso: '2026-12-07T10:00:01.000001Z', name: 'a\nb', distinct_id: 'u\u{2028}x',
    session_id: null, environment: 'prod', props: { text: 'line1\nline2', n: [1, 2] },
  });
  assert.ok(line.endsWith('\n'));
  assert.equal(line.slice(0, -1).includes('\n'), false);
  const o = JSON.parse(line);
  assert.equal(o.ts, '2026-12-07T10:00:00.123456Z');
  assert.equal(o.props.text, 'line1\nline2');
  assert.equal(o.session_id, null);
  const s = JSON.parse(sessionLine({
    project_id: 'p', id: 's', distinct_id: 'u', environment: 'prod', started_iso: 'a', ended_iso: 'b', duration_ms: 1, entry_url: null, platform: null, os: null,
    app_version: null, country: null, error_count: 0, has_replay: true, bytes: '9007199254740993', rage_clicks: 0, dead_clicks: 0, error_clicks: 0, frustration_score: 0,
  }));
  assert.equal(s.bytes, '9007199254740993'); // a BigInt stays exact as text
});

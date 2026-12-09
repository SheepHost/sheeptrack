import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXTENDED_REPLAY_GRACE_DAYS, BASE_REPLAY_MAX_DAYS, EXTENDED_REPLAY_MAX_DAYS, EXTENDED_REPLAY_MIN_DAYS, effectiveReplayDays } from './replay-retention.js';

test('bounds: the extended range starts right after the base maximum', () => {
  assert.equal(EXTENDED_REPLAY_MIN_DAYS, BASE_REPLAY_MAX_DAYS + 1);
  assert.ok(EXTENDED_REPLAY_MAX_DAYS > EXTENDED_REPLAY_MIN_DAYS);
});

test('effectiveReplayDays: extended only with the module, never shorter than the base duration', () => {
  const p = (base: number, ext: number | null) => ({ retentionReplayDays: base, retentionReplayExtendedDays: ext });
  assert.equal(effectiveReplayDays(p(30, null), true), 30, 'not set');
  assert.equal(effectiveReplayDays(p(30, 365), true), 365, 'module available');
  assert.equal(effectiveReplayDays(p(30, 365), false), 365, 'module missing, loss seen just now: inside the grace period');
  assert.equal(effectiveReplayDays(p(400, 365), true), 400, 'a legacy base longer than the extended value is kept');
  assert.equal(effectiveReplayDays(p(365, 365), true), 365, 'equal');
  assert.equal(effectiveReplayDays(p(90, 91), true), 91, 'one day beyond');
  assert.equal(effectiveReplayDays(p(90, 91), false, new Date()), 91, 'unrecorded loss is seen now: grace');
});

test('effectiveReplayDays: 30-day grace after the module was lost, then the base duration', () => {
  const now = new Date('2026-12-09T00:00:00Z');
  const lostAgo = (d: number, ms = 0) => ({ retentionReplayDays: 30, retentionReplayExtendedDays: 365, retentionReplayExtendedLostAt: new Date(now.getTime() - d * 86_400_000 + ms) });
  assert.equal(EXTENDED_REPLAY_GRACE_DAYS, 30);
  assert.equal(effectiveReplayDays(lostAgo(0), false, now), 365);
  assert.equal(effectiveReplayDays(lostAgo(30, 1), false, now), 365, 'one millisecond before the end');
  assert.equal(effectiveReplayDays(lostAgo(30), false, now), 30, 'exactly 30 days: purged');
  assert.equal(effectiveReplayDays(lostAgo(31), false, now), 30);
  assert.equal(effectiveReplayDays(lostAgo(200), true, now), 365, 'module back: extended again');
});

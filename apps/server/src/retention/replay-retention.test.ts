import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_REPLAY_MAX_DAYS, EXTENDED_REPLAY_MAX_DAYS, EXTENDED_REPLAY_MIN_DAYS, effectiveReplayDays } from './replay-retention.js';

test('bounds: the extended range starts right after the base maximum', () => {
  assert.equal(EXTENDED_REPLAY_MIN_DAYS, BASE_REPLAY_MAX_DAYS + 1);
  assert.ok(EXTENDED_REPLAY_MAX_DAYS > EXTENDED_REPLAY_MIN_DAYS);
});

test('effectiveReplayDays: extended only with the module, never shorter than the base duration', () => {
  const p = (base: number, ext: number | null) => ({ retentionReplayDays: base, retentionReplayExtendedDays: ext });
  assert.equal(effectiveReplayDays(p(30, null), true), 30, 'not set');
  assert.equal(effectiveReplayDays(p(30, 365), true), 365, 'module available');
  assert.equal(effectiveReplayDays(p(30, 365), false), 30, 'module missing: base applies');
  assert.equal(effectiveReplayDays(p(400, 365), true), 400, 'a legacy base longer than the extended value is kept');
  assert.equal(effectiveReplayDays(p(365, 365), true), 365, 'equal');
  assert.equal(effectiveReplayDays(p(90, 91), true), 91, 'one day beyond');
  assert.equal(effectiveReplayDays(p(90, 91), false), 90);
});

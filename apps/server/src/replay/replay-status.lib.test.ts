import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPLAY_STATES } from '@sheeptrack/protocol';
import { EDGE_TOLERANCE_MS, forShareLink, isActivity, isPartial, isReplayState, possibleCauses, replayInfo, type ProjectNow, type StatusChunk, type StatusSession } from './replay-status.lib.js';

const c = (seq: number, from: number, to: number, full = seq === 0): StatusChunk => ({ seq, firstTs: new Date(from), lastTs: new Date(to), hasFullSnapshot: full });
const act = (first: number, last: number) => ({ first: new Date(first), last: new Date(last) });
const NONE: StatusSession = { replayState: null, replayRefused: null, replayPurgedAt: null };
const PROJECT: ProjectNow = { replayEnabled: true, sampleRate: 1, triggers: false, banner: true, quotaFull: false, mobile: false };
const never = async (): Promise<ProjectNow> => { throw new Error('project read for a known cause'); };

test('isPartial: a whole, contiguous replay covering the activity is not partial', () => {
  assert.equal(isPartial([c(0, 0, 10_000), c(1, 10_000, 60_000)], act(0, 60_000)), false);
  assert.equal(isPartial([c(1, 10_000, 60_000), c(0, 0, 10_000)], act(0, 60_000)), false, 'order of the rows does not matter');
  assert.equal(isPartial([c(0, 0, 10_000)], null), false, 'no activity event: nothing to compare with');
  assert.equal(isPartial([], act(0, 1)), false, 'no chunk is not partial (no replay at all)');
});

test('isPartial: a hole in the sequence, a missing start or no starting snapshot is partial', () => {
  assert.equal(isPartial([c(0, 0, 1), c(2, 2, 3)], null), true);
  assert.equal(isPartial([c(1, 0, 1, true)], null), true, 'seq 0 missing');
  assert.equal(isPartial([c(0, 0, 1, false)], null), true, 'no full snapshot in the first chunk');
});

test('isPartial: the coverage tolerance is exact at its edge', () => {
  const chunks = [c(0, 100_000, 200_000)];
  assert.equal(isPartial(chunks, act(100_000 - EDGE_TOLERANCE_MS, 200_000)), false, 'exactly the tolerance before the recording');
  assert.equal(isPartial(chunks, act(100_000, 200_000 + EDGE_TOLERANCE_MS)), false, 'exactly the tolerance after it');
  assert.equal(isPartial(chunks, act(100_000 - EDGE_TOLERANCE_MS / 2, 200_000 + EDGE_TOLERANCE_MS / 2)), false, 'half on each side');
  assert.equal(isPartial(chunks, act(100_000 - EDGE_TOLERANCE_MS - 1, 200_000)), true, 'one ms more at the start');
  assert.equal(isPartial(chunks, act(100_000, 200_000 + EDGE_TOLERANCE_MS + 1)), true, 'one ms more at the end');
});

test('isPartial: a device clock offset between events and chunks does not make a whole replay partial', () => {
  // events shifted by the sent_at correction, chunks clamped to the upload time: 90 s apart, same length
  assert.equal(isPartial([c(0, 100_000, 400_000)], act(190_000, 490_000)), false);
  assert.equal(isPartial([c(0, 100_000, 400_000)], act(190_000, 490_000 + EDGE_TOLERANCE_MS + 1)), true, 'a recording shorter than the activity still is');
});

test('isActivity: only page/screen views and clicks count; what a hidden or idle tab can still send does not', () => {
  for (const n of ['$web_vitals', '$scroll_depth', '$network', '$console', '$identify', '$feature_flag_called', '$session_end', '$error', '$exception', 'add_to_cart', 'poll_tick'])
    assert.equal(isActivity(n), false, n);
  for (const n of ['$pageview', '$screen', '$autocapture', '$rageclick', '$deadclick', '$errorclick']) assert.equal(isActivity(n), true, n);
});

test('a complete replay stays available when errors and custom events keep coming from a hidden tab long after the last chunk', async () => {
  // watched 60 s, then the tab is hidden (the recorder pauses); a background fetch error and a timer event 10 minutes later
  const events = [
    { name: '$pageview', ts: 0 }, { name: '$autocapture', ts: 30_000 }, { name: '$autocapture', ts: 59_000 },
    { name: '$error', ts: 600_000 }, { name: 'poll_tick', ts: 610_000 }, { name: '$exception', ts: 620_000 },
  ];
  const acts = events.filter((e) => isActivity(e.name));
  const activity = act(acts[0].ts, acts[acts.length - 1].ts);
  const chunks = [c(0, 1_000, 30_000), c(1, 30_000, 60_000)];
  assert.equal(isPartial(chunks, activity), false);
  assert.deepEqual(await replayInfo({ ...NONE, replayState: 'on' }, chunks, activity, never), { status: 'available', reason: null, possible: [] });
  // a recording that really stopped while the visitor kept clicking is still partial
  const clicking = act(0, 200_000);
  assert.equal(isPartial(chunks, clicking), true);
});

test('isReplayState accepts exactly the protocol values', () => {
  for (const s of REPLAY_STATES) assert.equal(isReplayState(s), true, s);
  for (const v of ['', 'ON', 'quota', 'expired', null, undefined, 1, {}]) assert.equal(isReplayState(v), false, String(v));
});

test('replayInfo: chunks give available or partial; partial takes the server refusal, then the SDK state', async () => {
  assert.deepEqual(await replayInfo({ ...NONE, replayState: 'on' }, [c(0, 0, 1)], null, never), { status: 'available', reason: null, possible: [] });
  assert.deepEqual(await replayInfo({ ...NONE, replayRefused: 'quota' }, [c(0, 0, 1)], null, never), { status: 'partial', reason: 'quota', possible: [] });
  assert.deepEqual(await replayInfo({ ...NONE, replayRefused: 'storage_missing' }, [c(0, 0, 1), c(3, 3, 4)], null, never), { status: 'partial', reason: 'storage_missing', possible: [] });
  assert.deepEqual(await replayInfo({ ...NONE, replayState: 'paused' }, [c(0, 0, 1), c(2, 2, 3)], null, never), { status: 'partial', reason: 'paused', possible: [] });
  assert.deepEqual(await replayInfo({ ...NONE, replayState: 'on' }, [c(0, 0, 1), c(2, 2, 3)], null, never), { status: 'partial', reason: null, possible: [] }, "'on' is never a reason");
});

test('replayInfo: without chunks, the purge wins, then the server refusal, then the SDK state', async () => {
  const at = new Date();
  assert.deepEqual(await replayInfo({ replayState: 'on', replayRefused: 'quota', replayPurgedAt: at }, [], null, never), { status: 'expired', reason: 'expired', possible: [] });
  assert.deepEqual(await replayInfo({ ...NONE, replayState: 'not_sampled', replayRefused: 'too_large' }, [], null, never), { status: 'not_recorded', reason: 'too_large', possible: [] });
  for (const st of REPLAY_STATES.filter((s) => s !== 'on')) {
    assert.deepEqual(await replayInfo({ ...NONE, replayState: st }, [], null, never), { status: 'not_recorded', reason: st, possible: [] }, st);
  }
  for (const r of ['quota', 'too_large', 'no_consent', 'disabled', 'storage_missing'] as const) {
    assert.deepEqual(await replayInfo({ ...NONE, replayRefused: r }, [], null, never), { status: 'not_recorded', reason: r, possible: [] }, r);
  }
});

test("replayInfo: no chunk and no known reason ('on', nothing, or a value this version does not know) is unknown with the likely causes", async () => {
  for (const s of [NONE, { ...NONE, replayState: 'on' }, { ...NONE, replayState: 'later_value', replayRefused: 'other' }]) {
    const r = await replayInfo(s, [], null, async () => PROJECT);
    assert.deepEqual(r, { status: 'unknown', reason: null, possible: ['no_consent', 'script_blocked'] }, JSON.stringify(s));
  }
});

test('possibleCauses: from the current settings, most likely first', () => {
  assert.deepEqual(possibleCauses({ replayEnabled: false, sampleRate: 0.1, triggers: true, banner: false, quotaFull: true, mobile: false }),
    ['disabled', 'no_banner', 'quota', 'trigger_not_met', 'not_sampled', 'script_blocked']);
  assert.deepEqual(possibleCauses(PROJECT), ['no_consent', 'script_blocked']);
  assert.deepEqual(possibleCauses({ ...PROJECT, banner: false, mobile: true }), ['no_consent'], 'mobile: no banner rule, no lazily loaded script');
  assert.deepEqual(possibleCauses({ ...PROJECT, sampleRate: 0.99 }), ['not_sampled', 'no_consent', 'script_blocked']);
});

test('share links: replayInfo without the project lists no cause, and forShareLink keeps the status only', async () => {
  assert.deepEqual(await replayInfo(NONE, [], null, null), { status: 'unknown', reason: null, possible: [] });
  assert.deepEqual(forShareLink({ status: 'not_recorded', reason: 'quota', possible: [] }), { status: 'not_recorded', reason: null, possible: [] });
  assert.deepEqual(forShareLink({ status: 'unknown', reason: null, possible: ['disabled', 'not_sampled'] }), { status: 'unknown', reason: null, possible: [] });
  assert.deepEqual(forShareLink({ status: 'partial', reason: 'storage_missing', possible: [] }), { status: 'partial', reason: null, possible: [] });
});

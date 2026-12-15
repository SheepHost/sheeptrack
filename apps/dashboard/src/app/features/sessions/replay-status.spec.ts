import { describe, expect, it } from 'vitest';
import { GENERIC_CAUSES, missingView, replayInfo } from './replay-status';

describe('replay status from the session detail', () => {
  it('reads the contract field and drops anything it does not know', () => {
    expect(replayInfo({ replay: { status: 'not_recorded', reason: 'quota', possible: [] } })).toEqual({ status: 'not_recorded', reason: 'quota', possible: [] });
    expect(replayInfo({ replay: { status: 'unknown', reason: null, possible: ['quota', 'evil', 'quota', 3, 'disabled'] } })).toEqual({ status: 'unknown', reason: null, possible: ['quota', 'disabled'] });
    expect(replayInfo({ replay: { status: 'nope', reason: 'nope' } })).toEqual({ status: 'unknown', reason: null, possible: [] });
    expect(replayInfo({ replay: { status: 'expired', reason: null, possible: [] } })?.reason).toBe('expired');
    for (const d of [undefined, null, {}, { replay: null }, { replay: 'x' }]) expect(replayInfo(d)).toBeNull();
  });

  it('missing view: the reason and its action, else the inferred causes, else the generic list', () => {
    expect(missingView({ status: 'not_recorded', reason: 'no_banner', possible: [] })).toEqual({ reason: 'no_banner', action: '/settings/consent', others: [...GENERIC_CAUSES], inferred: false });
    expect(missingView({ status: 'not_recorded', reason: 'no_consent', possible: [] })).toMatchObject({ reason: 'no_consent', action: null });
    expect(missingView({ status: 'not_recorded', reason: 'no_consent', possible: [] }).others).not.toContain('no_consent');
    expect(missingView({ status: 'unknown', reason: null, possible: ['quota'] })).toEqual({ reason: null, action: null, others: ['quota'], inferred: true });
    expect(missingView(null)).toEqual({ reason: null, action: null, others: [...GENERIC_CAUSES], inferred: false });
  });
});

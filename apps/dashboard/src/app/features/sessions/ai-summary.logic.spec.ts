import { describe, expect, it } from 'vitest';
import { AiSummary, AiSummaryState, AiUsage } from '../../core/api-observe';
import { capReached, generateError, otherLanguage, outcomeTone, summaryUiState } from './ai-summary.logic';

const usage: AiUsage = { used: 3, cap: 500, period: '2026-12', resetsAt: '2027-01-01T00:00:00.000Z' };
const summary: AiSummary = {
  sessionId: 's', summary: 'x', intent: 'y', outcome: 'failure', frictions: [], reproSteps: [], segments: [], model: 'm', lang: 'en', createdAt: '2026-12-17T10:00:00Z',
};
const ready: AiSummaryState = { status: 'ready', summary, usage };

describe('AI summary block', () => {
  it('derives the UI state', () => {
    expect(summaryUiState(undefined, false)).toBe('loading');
    expect(summaryUiState(undefined, true)).toBe('error');
    expect(summaryUiState(ready, true)).toBe('error');
    expect(summaryUiState({ status: 'not_configured', usage }, false)).toBe('not_configured');
    expect(summaryUiState({ status: 'none', usage }, false)).toBe('none');
    expect(summaryUiState(ready, false)).toBe('ready');
  });

  it('maps outcomes to badge tones', () => {
    expect(outcomeTone('success')).toBe('success');
    expect(outcomeTone('failure')).toBe('danger');
    expect(outcomeTone('unclear')).toBe('neutral');
  });

  it('knows when the monthly allowance is used up: at the cap, past it, and a cap of 0', () => {
    expect(capReached(null)).toBe(false);
    expect(capReached({ ...usage, used: 499 })).toBe(false);
    expect(capReached({ ...usage, used: 500 })).toBe(true);
    expect(capReached({ ...usage, used: 501 })).toBe(true);
    expect(capReached({ ...usage, used: 0, cap: 0 })).toBe(true);
  });

  it('offers a regeneration only when the stored summary is in the other language', () => {
    expect(otherLanguage(summary, 'fr')).toBe(true);
    expect(otherLanguage(summary, 'en')).toBe(false);
    expect(otherLanguage({ ...summary, lang: null }, 'fr')).toBe(false); // older rows have no language
    expect(otherLanguage(null, 'fr')).toBe(false);
  });

  it('maps refusals and failures to a readable message', () => {
    const limit = generateError(429, { statusCode: 429, error: 'ai_summary_limit', used: 500, cap: 500, period: '2026-12', resetsAt: '2027-01-01T00:00:00.000Z' });
    expect(limit).toEqual({ key: 'sessions.ai.limitReached', usage: { used: 500, cap: 500, period: '2026-12', resetsAt: '2027-01-01T00:00:00.000Z' } });
    expect(generateError(429, { error: 'ai_summary_limit' })).toEqual({ key: 'sessions.ai.limitReached', usage: undefined });
    expect(generateError(429, { message: 'Too Many Requests' }).key).toBe('sessions.ai.tooFast');
    expect(generateError(503, { error: 'ai_unavailable', reason: 'key_rejected' }).key).toBe('sessions.ai.keyRejected');
    expect(generateError(503, { error: 'ai_unavailable', reason: 'unavailable' }).key).toBe('sessions.ai.failed');
    expect(generateError(503, 'Service Unavailable').key).toBe('sessions.ai.failed');
    expect(generateError(422, { error: 'nothing_to_summarize' }).key).toBe('sessions.ai.nothing');
    expect(generateError(403, null).key).toBe('sessions.ai.forbidden');
    expect(generateError(500, null).key).toBe('observe.error');
    expect(generateError(undefined, null).key).toBe('observe.error');
  });
});

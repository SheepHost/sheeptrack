import { describe, expect, it } from 'vitest';
import { AiSummaryState } from '../../core/api-observe';
import { generateErrorKey, outcomeTone, summaryUiState, toPlayerSegments } from './ai-summary.logic';

const ready: AiSummaryState = {
  status: 'ready',
  summary: {
    sessionId: 's', summary: 'x', intent: 'y', outcome: 'failure', frictions: [], reproSteps: [], model: 'm', createdAt: '2026-11-18T10:00:00Z',
    segments: [{ startMs: 0, endMs: 1000, tone: 'good', label: 'Panier' }, { startMs: 1000, endMs: 1000, tone: 'bad', label: '' }, { startMs: 1000, endMs: 3000, tone: 'bad', label: '' }],
  },
};

describe('AI summary block', () => {
  it('derives the UI state', () => {
    expect(summaryUiState(undefined, false)).toBe('loading');
    expect(summaryUiState(undefined, true)).toBe('error');
    expect(summaryUiState({ status: 'not_configured' }, false)).toBe('not_configured');
    expect(summaryUiState(ready, false)).toBe('ready');
  });
  it('sends only valid segments to the player', () => {
    expect(toPlayerSegments(ready)).toEqual([{ startMs: 0, endMs: 1000, tone: 'good', label: 'Panier' }, { startMs: 1000, endMs: 3000, tone: 'bad', label: undefined }]);
    expect(toPlayerSegments({ status: 'none' })).toEqual([]);
    expect(toPlayerSegments(undefined)).toEqual([]);
  });
  it('maps outcomes and generation errors', () => {
    expect(outcomeTone('success')).toBe('success');
    expect(outcomeTone('failure')).toBe('danger');
    expect(outcomeTone('unclear')).toBe('neutral');
    expect(generateErrorKey(429)).toBe('sessions.ai.rateLimited');
    expect(generateErrorKey(503)).toBe('sessions.ai.failed');
    expect(generateErrorKey(500)).toBe('observe.error');
  });
});

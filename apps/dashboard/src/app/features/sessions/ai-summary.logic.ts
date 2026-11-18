import { AiSummary, AiSummaryState } from '../../core/api-observe';
import { Segment } from './player-protocol';

export type SummaryUiState = 'loading' | 'error' | 'not_configured' | 'none' | 'ready';

export const summaryUiState = (s: AiSummaryState | undefined, failed: boolean): SummaryUiState => (failed ? 'error' : s ? s.status : 'loading');

/** Badge tone of the outcome. */
export const outcomeTone = (o: AiSummary['outcome']) => (o === 'success' ? 'success' : o === 'failure' ? 'danger' : 'neutral') as 'success' | 'danger' | 'neutral';

/** Segments forwarded to the player: valid, ordered ones only. */
export const toPlayerSegments = (s: AiSummaryState | undefined): Segment[] =>
  s?.status === 'ready'
    ? s.summary.segments.filter((x) => Number.isFinite(x.startMs) && Number.isFinite(x.endMs) && x.endMs > x.startMs).map((x) => ({ startMs: x.startMs, endMs: x.endMs, tone: x.tone, label: x.label || undefined }))
    : [];

/** i18n key of a failed generation: rate limit (429), model failure (503), anything else. */
export const generateErrorKey = (status: number | undefined) => (status === 429 ? 'sessions.ai.rateLimited' : status === 503 ? 'sessions.ai.failed' : 'observe.error');

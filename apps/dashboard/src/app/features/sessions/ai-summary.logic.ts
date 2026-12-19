import { AiSummary, AiSummaryState, AiUsage } from '../../core/api-observe';

export type SummaryUiState = 'loading' | 'error' | 'not_configured' | 'none' | 'ready';

export function summaryUiState(s: AiSummaryState | undefined, failed: boolean): SummaryUiState {
  if (failed) return 'error';
  return s ? s.status : 'loading';
}

/** Badge tone of the outcome. */
export function outcomeTone(o: AiSummary['outcome']): 'success' | 'danger' | 'neutral' {
  if (o === 'success') return 'success';
  return o === 'failure' ? 'danger' : 'neutral';
}

/** The monthly allowance is used up: generating would be refused. */
export const capReached = (u: AiUsage | null | undefined): boolean => !!u && u.used >= u.cap;

/** The stored summary is in another language than the viewer's: offer to regenerate it. Older summaries have no language. */
export const otherLanguage = (s: AiSummary | null, lang: 'fr' | 'en'): boolean => !!s?.lang && s.lang !== lang;

/** What a refused or failed generation says: an i18n key, and the usage when the server sent it (429 ai_summary_limit). */
export interface GenerateError { key: string; usage?: AiUsage }

function readUsage(b: Record<string, unknown>): AiUsage | undefined {
  const { used, cap, resetsAt, period } = b;
  if (typeof used !== 'number' || typeof cap !== 'number' || typeof resetsAt !== 'string') return undefined;
  return { used, cap, period: typeof period === 'string' ? period : '', resetsAt };
}

export function generateError(status: number | undefined, body: unknown): GenerateError {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status === 429 && b['error'] === 'ai_summary_limit') {
    return { key: 'sessions.ai.limitReached', usage: readUsage(b) };
  }
  if (status === 429) return { key: 'sessions.ai.tooFast' };
  if (status === 503) return { key: b['reason'] === 'key_rejected' ? 'sessions.ai.keyRejected' : 'sessions.ai.failed' };
  if (status === 422) return { key: 'sessions.ai.nothing' };
  if (status === 403) return { key: 'sessions.ai.forbidden' };
  return { key: 'observe.error' };
}

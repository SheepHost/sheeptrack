/**
 * What the core knows of the AI session summaries, which live in ee/ (`ai_replay`). The MCP tool `summarize_session` asks for
 * this token and is not offered when nothing provides it, so the core never imports ee/.
 */
export const SESSION_SUMMARIZER = Symbol.for('sheeptrack.session-summarizer');

export interface SummaryRecord {
  summary: string; intent: string; outcome: string; frictions: unknown; reproSteps: unknown; segments: unknown; lang: string | null; createdAt: Date;
}
export type SummarizerState = { status: 'not_configured' } | { status: 'none' } | { status: 'ready'; summary: SummaryRecord };

export interface SessionSummarizer {
  get(orgId: string, projectId: string, sessionId: string): Promise<SummarizerState>;
  /** Throws 404 (unknown session), 422 (nothing to summarize), 429 (monthly cap reached) or 503 (model call failed). */
  generate(orgId: string, projectId: string, sessionId: string, lang?: 'fr' | 'en'): Promise<SummarizerState>;
}

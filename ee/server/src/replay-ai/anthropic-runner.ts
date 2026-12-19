import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { SummarySchema, SYSTEM_PROMPT, type SummaryOutput } from './summary.js';

/**
 * Claude Haiku 5.5: the summary is a short structured extraction over a few kB of text, so the fast, low-cost tier is enough.
 * Effort "low" keeps the adaptive thinking short (it is on by default on this model and cannot take a manual budget).
 */
export const SUMMARY_MODEL = 'claude-haiku-5-5';
/** US dollars per million tokens, prompts up to 100K tokens (a summary prompt is a few thousand). Used for the cost column only. */
const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = { 'claude-haiku-5-5': { input: 0.10, output: 0.50 } };
/** Room for the adaptive thinking plus the JSON (a summary is well under 2 000 tokens). */
const MAX_TOKENS = 8000;
/** Per attempt, in ms; the SDK retries once on a connection error, a 408/409/429 or a 5xx, so a run waits at most twice this. */
const TIMEOUT_MS = 45_000;
const MAX_RETRIES = 1;

export interface RunResult { output: SummaryOutput; model: string; inputTokens: number; outputTokens: number; costUsd: number }
export interface AiRunner { readonly model: string; run(prompt: string, signal?: AbortSignal): Promise<RunResult> }

/** Why a run failed, for the answer the dashboard shows. `key_rejected`: the instance key is wrong or revoked (operator action). */
export type AiFailure = 'key_rejected' | 'unavailable' | 'invalid_output';
export class AiRunError extends Error {
  constructor(readonly reason: AiFailure, message: string) { super(message); }
}

export interface AnthropicRunnerOptions {
  apiKey: string;
  baseURL?: string;
  /** Tests: shorter waits. */
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * One Messages API call per summary, with a structured output. Only the instance key given here is used: the SDK's other credential
 * sources (ANTHROPIC_AUTH_TOKEN, `ant` profiles) are switched off, so "not configured" means exactly "no ANTHROPIC_API_KEY".
 * Nothing that identifies a person, a session or an organization is sent: no metadata, only the anonymized chronology.
 */
export class AnthropicRunner implements AiRunner {
  readonly model = SUMMARY_MODEL;
  private readonly client: Anthropic;

  constructor(opts: AnthropicRunnerOptions) {
    this.client = new Anthropic({
      apiKey: opts.apiKey, authToken: null, credentials: null, profile: null,
      baseURL: opts.baseURL ?? null,
      timeout: opts.timeoutMs ?? TIMEOUT_MS, maxRetries: opts.maxRetries ?? MAX_RETRIES,
    });
  }

  async run(prompt: string, signal?: AbortSignal): Promise<RunResult> {
    let res;
    try {
      res = await this.client.messages.parse({
        model: this.model,
        max_tokens: MAX_TOKENS,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }],
        output_config: { effort: 'low', format: zodOutputFormat(SummarySchema) },
      }, { signal });
    } catch (e) {
      throw classify(e);
    }
    if (res.stop_reason === 'refusal') throw new AiRunError('invalid_output', `model declined (${res.stop_details?.category ?? 'no category'})`);
    if (res.stop_reason !== 'end_turn') throw new AiRunError('invalid_output', `model stopped early (${res.stop_reason})`);
    const parsed = SummarySchema.safeParse(res.parsed_output);
    if (!parsed.success) throw new AiRunError('invalid_output', 'the model output does not match the summary schema');
    const inputTokens = (res.usage.input_tokens ?? 0) + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
    const outputTokens = res.usage.output_tokens ?? 0;
    return { output: parsed.data, model: res.model || this.model, inputTokens, outputTokens, costUsd: costUsd(this.model, inputTokens, outputTokens) };
  }
}

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = PRICE_PER_MTOK[model];
  return p ? (inputTokens * p.input + outputTokens * p.output) / 1_000_000 : 0;
}

/** SDK errors to a reason; the message never carries the key (the SDK does not echo it). */
function classify(e: unknown): AiRunError {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new AiRunError('key_rejected', `Anthropic refused the instance key (${e.status})`);
  if (e instanceof Anthropic.APIError) return new AiRunError('unavailable', `Anthropic API error ${e.status ?? 'network'}: ${e.message}`);
  // The parse helper throws a plain AnthropicError when the text is not valid JSON for the schema.
  if (e instanceof Anthropic.AnthropicError) return new AiRunError('invalid_output', e.message);
  return new AiRunError('unavailable', (e as Error)?.message ?? String(e));
}

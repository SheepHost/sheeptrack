import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { SUMMARY_JSON_SCHEMA, SummarySchema, SYSTEM_PROMPT, type SummaryOutput } from './summary.js';

export interface RunResult { output: SummaryOutput; inputTokens: number; outputTokens: number; costUsd: number }
export interface AiRunner { run(prompt: string, signal?: AbortSignal): Promise<RunResult> }

/** The SDK's query(), injectable so tests never spawn Claude Code. */
export type QueryFn = (args: { prompt: string; options?: Options }) => AsyncIterable<SDKMessage>;

export interface RunnerConfig {
  model: string;
  effort: 'low' | 'medium' | 'high';
  maxTurns: number;
  timeoutMs: number;
  /** Credentials: exactly what the Claude Code subprocess receives, nothing else of the server's environment. */
  apiKey?: string;
  oauthToken?: string;
}

export class AiRunError extends Error {}

/**
 * Locked-down Agent SDK options: no built-in tool, nothing pre-approved, every tool request denied except the
 * StructuredOutput call the SDK adds for outputFormat, no settings/MCP/CLAUDE.md from disk, no session on disk, and an
 * environment reduced to the credentials (the server's DATABASE_URL, S3 keys… never reach the subprocess).
 */
export function agentOptions(cfg: RunnerConfig, abortController: AbortController): Options {
  const home = join(tmpdir(), 'sheeptrack-claude');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home, TMPDIR: tmpdir(),
    CLAUDE_AGENT_SDK_CLIENT_APP: 'sheeptrack-server',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1',
  };
  if (cfg.apiKey) env.ANTHROPIC_API_KEY = cfg.apiKey;
  else if (cfg.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = cfg.oauthToken;
  return {
    model: cfg.model,
    effort: cfg.effort,
    systemPrompt: SYSTEM_PROMPT,
    tools: [],
    allowedTools: [],
    disallowedTools: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit', 'TodoWrite'],
    permissionMode: 'default',
    canUseTool: async (name, input) => (name === 'StructuredOutput' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'No tool is available here' }),
    maxTurns: cfg.maxTurns,
    outputFormat: { type: 'json_schema', schema: SUMMARY_JSON_SCHEMA },
    settingSources: [],
    mcpServers: {},
    strictMcpConfig: true,
    persistSession: false,
    cwd: home,
    env,
    abortController,
  };
}

/** Reads the result of one query(): structured_output of the success result, else the last StructuredOutput call (maxTurns reached after it). */
export async function collect(messages: AsyncIterable<SDKMessage>): Promise<RunResult> {
  let fromTool: unknown, result: unknown, usage = { input: 0, output: 0 }, cost = 0, failure: string | undefined;
  try {
    for await (const m of messages) {
      if (m.type === 'assistant') {
        for (const b of (m.message?.content ?? []) as { type: string; name?: string; input?: unknown }[]) {
          if (b.type === 'tool_use' && b.name === 'StructuredOutput') fromTool = b.input;
        }
      } else if (m.type === 'result') {
        const r = m as { subtype: string; structured_output?: unknown; total_cost_usd?: number; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
        cost = r.total_cost_usd ?? 0;
        usage = {
          input: (r.usage?.input_tokens ?? 0) + (r.usage?.cache_read_input_tokens ?? 0) + (r.usage?.cache_creation_input_tokens ?? 0),
          output: r.usage?.output_tokens ?? 0,
        };
        if (r.subtype === 'success' && r.structured_output !== undefined) result = r.structured_output;
        else failure = r.subtype;
      }
    }
  } catch (e) {
    // A single-shot query() throws after an error result; keep what was produced before.
    if (result === undefined && fromTool === undefined) throw new AiRunError(`Agent run failed: ${(e as Error).message}`);
  }
  const parsed = SummarySchema.safeParse(result ?? fromTool);
  if (!parsed.success) throw new AiRunError(`No valid structured output (${failure ?? 'invalid'})`);
  return { output: parsed.data, inputTokens: usage.input, outputTokens: usage.output, costUsd: cost };
}

/** Production runner: Claude Agent SDK (Claude Code harness) with the options above. The SDK is loaded on first use only. */
export class AgentSdkRunner implements AiRunner {
  constructor(private readonly cfg: RunnerConfig, private readonly queryFn?: QueryFn) {}

  async run(prompt: string, signal?: AbortSignal): Promise<RunResult> {
    const q: QueryFn = this.queryFn ?? (await import('@anthropic-ai/claude-agent-sdk')).query;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await collect(q({ prompt, options: agentOptions(this.cfg, ac) }));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

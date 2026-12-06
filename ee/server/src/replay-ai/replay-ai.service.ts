import { Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { decrypt } from '@sheeptrack/server/core/crypto.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { RateLimiter } from '@sheeptrack/server/core/rate-limiter.js';
import { TooManyRequestsException } from '@sheeptrack/server/core/too-many-requests.js';
import { ReplayService } from '@sheeptrack/server/replay/replay.service.js';
import { AiRunError, type AiRunner } from './agent-runner.js';
import { normalize, userPrompt, type SummaryOutput } from './summary.js';
import { buildTimeline } from '@sheeptrack/server/core/timeline.js';

export const AI_RUNNER = Symbol('AI_RUNNER');
/** Builds a runner for an organization's own Anthropic API key. */
export const AI_RUNNER_FACTORY = Symbol('AI_RUNNER_FACTORY');
export type RunnerFactory = (apiKey: string) => AiRunner;

export type SummaryView = SummaryOutput & { sessionId: string; model: string; createdAt: Date };
export type SummaryState =
  | { status: 'not_configured' }
  | { status: 'none' }
  | { status: 'ready'; summary: SummaryView };

/** A session without any meaningful event is not worth a model call. */
const MIN_LINES = 1;

/** AI summaries of sessions from their timestamped events (cheap: a few kB of text, no video). */
@Injectable()
export class ReplayAiService {
  private readonly log = new Logger('ReplayAi');
  private readonly limiter = new RateLimiter();
  /** One generation at a time per session: a double click or two viewers asking for the same language share the run;
   *  another language waits for it, since both write the same summary row. */
  private readonly inflight = new Map<string, { lang: 'fr' | 'en'; p: Promise<SummaryView> }>();

  constructor(
    private readonly prisma: PrismaService, private readonly replay: ReplayService,
    /** Instance credential (ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN), null when unset. */
    @Inject(AI_RUNNER) private readonly runner: AiRunner | null,
    @Optional() @Inject(AI_RUNNER_FACTORY) private readonly makeRunner?: RunnerFactory,
  ) {}

  /** The organization's own key (set in the dashboard) wins over the instance credential. */
  async runnerFor(orgId: string): Promise<AiRunner | null> {
    if (this.makeRunner) {
      const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { aiApiKey: true } });
      if (org?.aiApiKey) return this.makeRunner(decrypt(org.aiApiKey));
    }
    return this.runner;
  }

  /** Whether this instance has a key of its own (the dashboard says where summaries are billed). */
  get instanceConfigured(): boolean { return this.runner !== null; }

  async get(orgId: string, projectId: string, sessionId: string): Promise<SummaryState> {
    const row = await this.prisma.withOrg(orgId, (tx) => tx.replayAiSummary.findUnique({ where: { projectId_sessionId: { projectId, sessionId } } }));
    if (row) return { status: 'ready', summary: view(row) };
    await this.assertSession(orgId, projectId, sessionId);
    return (await this.runnerFor(orgId)) ? { status: 'none' } : { status: 'not_configured' };
  }

  /** 404 for a session that does not exist or belongs to another organization, like the other session routes. */
  private async assertSession(orgId: string, projectId: string, sessionId: string): Promise<void> {
    const exists = await this.prisma.withOrg(orgId, (tx) => tx.session.findUnique({ where: { projectId_id: { projectId, id: sessionId } }, select: { id: true } }));
    if (!exists) throw new NotFoundException('Session not found');
  }

  /** Generates (or regenerates) the summary. Rate-limited per project; concurrent calls for one session share the run. */
  async generate(orgId: string, projectId: string, sessionId: string, lang: 'fr' | 'en' = 'en'): Promise<SummaryState> {
    // Access first (RLS-scoped lookup), so neither the shared run nor the project budget is reachable for a session the
    // caller cannot see, and an unknown session is a 404 even without a credential.
    await this.assertSession(orgId, projectId, sessionId);
    const key = `${orgId}:${projectId}:${sessionId}`;
    let runner: AiRunner | null;
    for (;;) {
      const running = this.inflight.get(key);
      if (running) {
        if (running.lang === lang) return { status: 'ready', summary: await running.p };
        await running.p.catch(() => undefined);
        continue;
      }
      // Credential resolved after any wait: a key removed or rotated meanwhile is not used.
      runner = await this.runnerFor(orgId);
      if (!runner) return { status: 'not_configured' };
      if (!this.inflight.get(key)) break; // another waiter started a run during the lookup: go round again
    }
    const perHour = config.replayAi.ratePerHour;
    const wait = this.limiter.take(`ai:${projectId}`, perHour / 3600, perHour);
    if (wait) throw new TooManyRequestsException(wait, 'AI summary limit reached for this project, try again later');
    const p = this.run(runner, orgId, projectId, sessionId, lang).finally(() => this.inflight.delete(key));
    this.inflight.set(key, { lang, p });
    return { status: 'ready', summary: await p };
  }

  private async run(runner: AiRunner, orgId: string, projectId: string, sessionId: string, lang: 'fr' | 'en'): Promise<SummaryView> {
    const [{ session, events, omitted }, chunks] = await Promise.all([this.replay.detail(orgId, projectId, sessionId), this.replay.chunks(orgId, projectId, sessionId)]);
    const origin = chunks.length ? chunks[0].firstTs.getTime() : new Date(session.startedAt).getTime();
    const durationMs = chunks.length ? Math.max(0, chunks[chunks.length - 1].lastTs.getTime() - origin) : session.durationMs;
    const timeline = buildTimeline({ origin, durationMs, platform: session.platform, events, omitted });
    if (timeline.lines < MIN_LINES) throw new NotFoundException('This session has no event to summarize');
    let res;
    try {
      res = await runner.run(userPrompt(timeline.text, lang));
    } catch (e) {
      this.log.error(`Summary of session ${sessionId} failed: ${(e as Error).message}`);
      throw new ServiceUnavailableException(e instanceof AiRunError ? 'The AI summary could not be generated, try again' : 'AI service unavailable');
    }
    const out = normalize(res.output, durationMs);
    const data = {
      summary: out.summary, intent: out.intent, outcome: out.outcome, frictions: out.frictions, reproSteps: out.reproSteps, segments: out.segments,
      model: config.replayAi.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd, createdAt: new Date(),
    };
    const row = await this.prisma.withOrg(orgId, (tx) => tx.replayAiSummary.upsert({
      where: { projectId_sessionId: { projectId, sessionId } },
      create: { projectId, organizationId: orgId, sessionId, ...data },
      update: data,
    }));
    this.log.log(`Summary of session ${sessionId}: ${res.inputTokens} in / ${res.outputTokens} out tokens, $${res.costUsd.toFixed(4)}`);
    return view(row);
  }
}

function view(r: { sessionId: string; summary: string; intent: string; outcome: string; frictions: unknown; reproSteps: unknown; segments: unknown; model: string; createdAt: Date }): SummaryView {
  return {
    sessionId: r.sessionId, summary: r.summary, intent: r.intent, outcome: r.outcome as SummaryView['outcome'],
    frictions: (r.frictions ?? []) as SummaryView['frictions'], reproSteps: (r.reproSteps ?? []) as string[], segments: (r.segments ?? []) as SummaryView['segments'],
    model: r.model, createdAt: r.createdAt,
  };
}

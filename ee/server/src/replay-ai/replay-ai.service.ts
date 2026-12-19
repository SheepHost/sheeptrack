import { HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { TooManyRequestsException } from '@sheeptrack/server/core/too-many-requests.js';
import { usagePeriod } from '@sheeptrack/server/core/usage.service.js';
import { buildTimeline } from '@sheeptrack/server/core/timeline.js';
import { ReplayService } from '@sheeptrack/server/replay/replay.service.js';
import type { SessionSummarizer } from '@sheeptrack/server/modules/session-summarizer.js';
import { AiRunError, type AiRunner } from './anthropic-runner.js';
import { normalize, userPrompt, type SummaryLang, type SummaryOutput } from './summary.js';

/** Instance runner (ANTHROPIC_API_KEY), null when the key is not set. */
export const AI_RUNNER = Symbol('AI_RUNNER');
/** The org_usage metric that counts the summaries of the month. */
export const USAGE_METRIC = 'ai_summaries';
/** Cap used when the settings row is missing (it is created by the migration). */
export const DEFAULT_MONTHLY_CAP = 500;
export const MAX_MONTHLY_CAP = 1_000_000;

export type SummaryView = SummaryOutput & { sessionId: string; model: string; lang: SummaryLang | null; createdAt: Date };
export interface AiUsage { used: number; cap: number; period: string; resetsAt: string }
export type SummaryState =
  | { status: 'not_configured'; usage: AiUsage }
  | { status: 'none'; usage: AiUsage }
  | { status: 'ready'; summary: SummaryView; usage: AiUsage };

/** First instant of the next UTC month. */
export const nextMonth = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));

/** 429 when the organization used its monthly summaries: a stable code and the numbers, so the dashboard can say when it resets. */
export class AiSummaryLimitException extends TooManyRequestsException {
  constructor(private readonly usage: AiUsage) {
    super(Math.max(1, Math.ceil((Date.parse(usage.resetsAt) - Date.now()) / 1000)), 'Monthly AI summary limit reached for this organization');
  }
  override getResponse() {
    return { statusCode: 429, error: 'ai_summary_limit', message: this.message, retryAfter: this.retryAfter, ...this.usage };
  }
}

/** 503 with the reason (`key_rejected`, `unavailable`, `invalid_output`). Nothing is stored and the summary is not counted. */
export class AiUnavailableException extends HttpException {
  constructor(reason: AiRunError['reason']) {
    super({ statusCode: 503, error: 'ai_unavailable', reason, message: reason === 'key_rejected' ? 'The AI provider refused this instance\'s API key' : 'The AI summary could not be generated, try again' }, HttpStatus.SERVICE_UNAVAILABLE);
  }
}

/**
 * AI summaries of sessions from their anonymized events (a few kB of text, no video). One model call per summary on the instance key,
 * counted per organization and per UTC month against the operator's cap. Concurrent requests for one session share the run.
 */
@Injectable()
export class ReplayAiService implements SessionSummarizer {
  private readonly log = new Logger('ReplayAi');
  /** One generation at a time per session (in this process): a double click or two viewers asking for the same language share the run;
   *  another language waits for it, since both write the same summary row. */
  private readonly inflight = new Map<string, { lang: SummaryLang; p: Promise<SummaryView> }>();

  constructor(
    private readonly prisma: PrismaService, private readonly replay: ReplayService,
    @Inject(AI_RUNNER) public runner: AiRunner | null,
  ) {}

  get configured(): boolean { return this.runner !== null; }

  async monthlyCap(): Promise<number> {
    const s = await this.prisma.aiReplaySettings.findUnique({ where: { id: 'default' }, select: { summariesPerMonth: true } });
    return s?.summariesPerMonth ?? DEFAULT_MONTHLY_CAP;
  }

  async usage(orgId: string, now = new Date()): Promise<AiUsage> {
    const period = usagePeriod(now);
    const [cap, row] = await Promise.all([
      this.monthlyCap(),
      this.prisma.withOrg(orgId, (tx) => tx.orgUsage.findUnique({ where: { organizationId_period_metric: { organizationId: orgId, period, metric: USAGE_METRIC } }, select: { value: true } })),
    ]);
    return { used: Number(row?.value ?? 0), cap, period, resetsAt: nextMonth(now).toISOString() };
  }

  async get(orgId: string, projectId: string, sessionId: string): Promise<SummaryState> {
    const row = await this.prisma.withOrg(orgId, (tx) => tx.replayAiSummary.findUnique({ where: { projectId_sessionId: { projectId, sessionId } } }));
    if (!row) await this.assertSession(orgId, projectId, sessionId);
    const usage = await this.usage(orgId);
    // A stored summary stays readable when the key is removed later: it costs nothing to show.
    if (row) return { status: 'ready', summary: view(row), usage };
    return { status: this.runner ? 'none' : 'not_configured', usage };
  }

  /** 404 for a session that does not exist or belongs to another organization, like the other session routes. */
  private async assertSession(orgId: string, projectId: string, sessionId: string): Promise<void> {
    const exists = await this.prisma.withOrg(orgId, (tx) => tx.session.findUnique({ where: { projectId_id: { projectId, id: sessionId } }, select: { id: true } }));
    if (!exists) throw new NotFoundException('Session not found');
  }

  /** Generates (or regenerates) the summary. Counted against the organization's monthly cap; concurrent calls for one session share the run. */
  async generate(orgId: string, projectId: string, sessionId: string, lang: SummaryLang = 'en'): Promise<SummaryState> {
    // Access first (RLS-scoped lookup): neither the shared run nor the organization's allowance is reachable for a session the caller
    // cannot see, and an unknown session is a 404 even without a key.
    await this.assertSession(orgId, projectId, sessionId);
    const key = `${orgId}:${projectId}:${sessionId}`;
    let runner: AiRunner | null;
    for (;;) {
      const running = this.inflight.get(key);
      if (running) {
        if (running.lang === lang) {
          const summary = await running.p;
          return { status: 'ready', summary, usage: await this.usage(orgId) };
        }
        await running.p.catch(() => undefined);
        continue;
      }
      runner = this.runner; // read after any wait: a runner swapped meanwhile (tests) is the one used
      if (!runner) return { status: 'not_configured', usage: await this.usage(orgId) };
      break;
    }
    const p = this.run(runner, orgId, projectId, sessionId, lang).finally(() => this.inflight.delete(key));
    this.inflight.set(key, { lang, p });
    const summary = await p;
    return { status: 'ready', summary, usage: await this.usage(orgId) };
  }

  private async run(runner: AiRunner, orgId: string, projectId: string, sessionId: string, lang: SummaryLang): Promise<SummaryView> {
    const [{ session, events, omitted }, chunks] = await Promise.all([this.replay.detail(orgId, projectId, sessionId), this.replay.chunks(orgId, projectId, sessionId)]);
    const origin = chunks.length ? chunks[0].firstTs.getTime() : new Date(session.startedAt).getTime();
    const last = chunks.at(-1);
    const durationMs = last ? Math.max(0, last.lastTs.getTime() - origin) : session.durationMs;
    const timeline = buildTimeline({ origin, durationMs, platform: session.platform, events, omitted });
    // Checked before the allowance is touched: a session with nothing in it is not worth a model call nor a slot of the month.
    if (timeline.lines < 1) throw new UnprocessableEntityException({ statusCode: 422, error: 'nothing_to_summarize', message: 'This session has no event to summarize' });

    const period = await this.reserve(orgId);
    let res;
    try {
      res = await runner.run(userPrompt(timeline.text, lang));
    } catch (e) {
      await this.release(orgId, period);
      const reason = e instanceof AiRunError ? e.reason : 'unavailable';
      this.log.error(`Summary of session ${sessionId} failed (${reason}): ${String((e as Error).message).slice(0, 300)}`);
      throw new AiUnavailableException(reason);
    }
    const out = normalize(res.output, durationMs);
    const data = {
      summary: out.summary, intent: out.intent, outcome: out.outcome, frictions: out.frictions, reproSteps: out.reproSteps, segments: out.segments,
      model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd, lang, createdAt: new Date(),
    };
    try {
      const row = await this.prisma.withOrg(orgId, (tx) => tx.replayAiSummary.upsert({
        where: { projectId_sessionId: { projectId, sessionId } },
        create: { projectId, organizationId: orgId, sessionId, ...data },
        update: data,
      }));
      this.log.log(`Summary of session ${sessionId}: ${res.inputTokens} in / ${res.outputTokens} out tokens, $${res.costUsd.toFixed(5)}`);
      return view(row);
    } catch (e) {
      // The session was deleted during the call (foreign key), or the database failed: nothing stored, nothing counted.
      await this.release(orgId, period);
      throw e;
    }
  }

  /** Takes one summary of the month, atomically: two requests at cap - 1 cannot both pass. Returns the period it was counted in. */
  private async reserve(orgId: string): Promise<string> {
    const now = new Date();
    const period = usagePeriod(now);
    const cap = await this.monthlyCap();
    const taken = cap > 0 && (await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ value: bigint }[]>`
      INSERT INTO org_usage (organization_id, period, metric, value) VALUES (${orgId}::uuid, ${period}, ${USAGE_METRIC}, 1)
      ON CONFLICT (organization_id, period, metric) DO UPDATE SET value = org_usage.value + 1 WHERE org_usage.value < ${cap}::bigint
      RETURNING value`)).length > 0;
    if (!taken) throw new AiSummaryLimitException(await this.usage(orgId, now));
    return period;
  }

  /** Gives back the summary taken by a run that failed (in the period it was taken in, even if the month changed meanwhile). */
  private async release(orgId: string, period: string): Promise<void> {
    await this.prisma.withOrg(orgId, (tx) => tx.$executeRaw`
      UPDATE org_usage SET value = value - 1 WHERE organization_id = ${orgId}::uuid AND period = ${period} AND metric = ${USAGE_METRIC} AND value > 0`)
      .catch((e: Error) => this.log.error(`Could not give back an AI summary to organization ${orgId}: ${e.message}`));
  }
}

function view(r: { sessionId: string; summary: string; intent: string; outcome: string; frictions: unknown; reproSteps: unknown; segments: unknown; model: string; lang: string | null; createdAt: Date }): SummaryView {
  return {
    sessionId: r.sessionId, summary: r.summary, intent: r.intent, outcome: r.outcome as SummaryView['outcome'],
    frictions: (r.frictions ?? []) as SummaryView['frictions'], reproSteps: (r.reproSteps ?? []) as string[], segments: (r.segments ?? []) as SummaryView['segments'],
    model: r.model, lang: r.lang === 'fr' || r.lang === 'en' ? r.lang : null, createdAt: r.createdAt,
  };
}

// Typed calls for flags, experiments, consent, support banner and the two post-auth screens. Hand-written from /api/docs-json (camelCase).
import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { apiUrl, seg } from './api';
import type { RevenueSetting } from './api-analytics';
import { Me } from './models';

export type Env = 'prod' | 'dev';

// ---------- flags ----------
export interface RuleCondition { property: string; operator: string; value?: unknown }
export interface RuleGroup { conditions: RuleCondition[]; rollout_percent?: number; variant?: string }
export interface FlagVariant { key: string; weight: number }
/** What the server stores in feature_flag_history.before / after. */
export interface FlagSnapshot {
  name: string; description: string; active: boolean; filters: RuleGroup[]; rolloutPercent: number;
  variants: FlagVariant[] | null; payloads: Record<string, unknown> | null; serverOnly: boolean;
  scheduleOn: string | null; scheduleOff: string | null; dependsOn: string | null;
}
export interface FlagRow extends FlagSnapshot {
  id: string; projectId: string; key: string; environment: Env; version: number; updatedAt: string; updatedBy: string | null; effectiveActive: boolean;
}
export interface FlagHistoryRow { id: string; flagId: string; version: number; changedBy: string | null; changedAt: string; before: FlagSnapshot | null; after: FlagSnapshot | null }
export interface FlagWrite {
  name?: string; description?: string; active?: boolean; filters?: RuleGroup[]; rolloutPercent?: number; variants?: FlagVariant[] | null;
  payloads?: Record<string, unknown> | null; scheduleOn?: string | null; scheduleOff?: string | null; dependsOn?: string | null;
  /** Update only: the version the change was made on; the server answers 409 when the flag has changed since. */
  expectedVersion?: number;
}
/** Pages of 500 flags listAll reads before giving up (10 000 flags). */
export const FLAG_PAGES = 20;
export interface FlagListQuery { environment?: Env; active?: boolean; q?: string; updatedAfter?: string }
export interface FlagResult { enabled: boolean; variant?: string; payload?: unknown }
export interface CohortLite { id: string; name: string; memberCount?: number }

@Injectable({ providedIn: 'root' })
export class FlagsApi {
  private readonly http = inject(HttpClient);
  private url = (p: string, s = '') => apiUrl(`/projects/${seg(p)}/flags${s}`);
  list(p: string, q: FlagListQuery) {
    let params = new HttpParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params = params.set(k, String(v));
    return this.http.get<FlagRow[]>(this.url(p), { params });
  }
  /**
   * Every flag of the project. The server answers 500 at most per request and gives the next cursor in X-Next-Cursor;
   * pages are chained here. `truncated` only when FLAG_PAGES pages were not enough: the screen must say so.
   */
  async listAll(p: string, q: FlagListQuery): Promise<{ rows: FlagRow[]; truncated: boolean }> {
    const rows: FlagRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < FLAG_PAGES; page++) {
      let params = new HttpParams();
      for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params = params.set(k, String(v));
      if (cursor) params = params.set('cursor', cursor);
      const res = await firstValueFrom(this.http.get<FlagRow[]>(this.url(p), { params, observe: 'response' }));
      rows.push(...(res.body ?? []));
      cursor = res.headers.get('X-Next-Cursor');
      if (!cursor) return { rows, truncated: false };
    }
    return { rows, truncated: true };
  }
  get(p: string, id: string) { return this.http.get<FlagRow>(this.url(p, `/${seg(id)}`)); }
  create(p: string, b: FlagWrite & { key: string; environment: Env }) { return this.http.post<FlagRow>(this.url(p), b); }
  update(p: string, id: string, b: FlagWrite) { return this.http.patch<FlagRow>(this.url(p, `/${seg(id)}`), b); }
  toggle(p: string, id: string, active: boolean) { return this.http.post<FlagRow>(this.url(p, `/${seg(id)}/toggle`), { active }); }
  rollback(p: string, id: string, version: number) { return this.http.post<FlagRow>(this.url(p, `/${seg(id)}/rollback`), { version }); }
  history(p: string, id: string) { return this.http.get<FlagHistoryRow[]>(this.url(p, `/${seg(id)}/history`)); }
  evaluate(p: string, id: string, distinctId: string, properties: Record<string, unknown>) { return this.http.post<FlagResult>(this.url(p, `/${seg(id)}/evaluate`), { distinctId, properties }); }
  remove(p: string, id: string) { return this.http.delete<void>(this.url(p, `/${seg(id)}`)); }
  cohorts(p: string) { return this.http.get<CohortLite[]>(apiUrl(`/projects/${seg(p)}/cohorts`)); }
}

// ---------- experiments ----------
export interface ExperimentGoal { kind: 'event' | 'funnel' | 'revenue'; event?: string; /** `revenue` goal: the project's setting when the experiment was created, in the one currency it compares. */ revenue?: RevenueSetting & { currency: string }; steps?: { event: string }[]; windowSeconds?: number; alpha?: number; mde?: number; hypothesis?: string; durationDays?: number }
export interface Experiment {
  id: string; projectId: string; flagId: string | null; name: string; goal: ExperimentGoal; status: 'draft' | 'running' | 'stopped';
  startedAt: string | null; endedAt: string | null; createdAt: string; flag?: { id: string; key: string; environment: Env; variants?: FlagVariant[] | null } | null;
}
export interface Comparison { rateControl: number; rateTest: number; diff: number; relativeLift: number | null; z: number; pValue: number; ci: [number, number]; relativeCi: [number, number] | null; /** False: too few conversions for the test, never significant. */ reliable?: boolean; significant: boolean }
export interface VariantResult { variant: string; exposed: number; converted: number; rate: number; frequentist: Comparison | null; bayesian: { probBest: number } & Record<string, number> }
export interface ExperimentAnalysis {
  control: string; alpha: number; /** Level of each comparison with the control (alpha divided by their number). */ alphaPerComparison?: number; variants: VariantResult[]; chiSquare: { chi2: number; df: number; pValue: number };
  minSampleSizePerVariant: number | null; mde: number; sampleSizeReached: boolean; significant: boolean; leader: string | null;
  /** `mismatch`: the exposures do not follow the weights of the flag, the results cannot be trusted. */
  sampleRatio?: { expected: Record<string, number>; mismatch: boolean } | null;
}
/** Welch's t-test on the revenue per exposed person; `ci` is the interval of `diff`. */
export interface RevenueComparison {
  diff: number; relativeLift: number | null; t: number; df: number; pValue: number; ci: [number, number]; relativeCi: [number, number] | null;
  /** False: fewer than `minBuyersPerVariant` buyers on one side, never significant. */ reliable: boolean; significant: boolean;
}
export interface RevenueVariantResult { variant: string; exposed: number; buyers: number; revenue: number; perUser: number; stdDev: number; comparison: RevenueComparison | null }
export interface RevenueAnalysis {
  currency: string; control: string; alpha: number; alphaPerComparison: number; variants: RevenueVariantResult[]; mde: number; minSampleSizePerVariant: number | null; sampleSizeReached: boolean;
  minBuyersPerVariant: number; significant: boolean; reliable: boolean; sampleRatio: { expected: Record<string, number>; mismatch: boolean } | null; leader: string | null;
  otherCurrencies: { currency: string | null; purchases: number }[];
}
export interface ExperimentResults { status: string; frozen: boolean; analysis: ExperimentAnalysis | null; /** Set in place of `analysis` when the goal is revenue. */ revenue?: RevenueAnalysis | null; flagKey?: string; from?: string; to?: string; winner?: string | null; shipped?: boolean; note?: string }
export interface NewExperiment { name: string; flagId: string; goal: { kind: 'event' | 'funnel' | 'revenue'; event?: string; steps?: { event: string }[]; currency?: string }; hypothesis?: string; durationDays?: number; mde?: number; alpha?: number }
export interface ExperimentEstimateRequest { flagId: string; goal: NewExperiment['goal']; mde?: number; alpha?: number; baseline?: number }
/** `measured`: rate seen over the last `days` days (null without history). `baseline`: the one used for the sample. */
export interface ExperimentEstimate {
  measured: number | null; baseline: number | null; people: number; days: number; share: number; targeted: boolean;
  perVariant: number | null; daysNeeded: number | null; perDay: number; problem: 'no_split' | 'zero_rollout' | 'no_history' | 'too_high' | 'no_traffic' | null;
}

@Injectable({ providedIn: 'root' })
export class ExperimentsApi {
  private readonly http = inject(HttpClient);
  private url = (p: string, s = '') => apiUrl(`/projects/${seg(p)}/experiments${s}`);
  list(p: string) { return this.http.get<Experiment[]>(this.url(p)); }
  create(p: string, b: NewExperiment) { return this.http.post<Experiment>(this.url(p), b); }
  estimate(p: string, b: ExperimentEstimateRequest) { return this.http.post<ExperimentEstimate>(this.url(p, '/estimate'), b); }
  start(p: string, id: string) { return this.http.post<Experiment>(this.url(p, `/${seg(id)}/start`), {}); }
  stop(p: string, id: string, winner?: string) { return this.http.post<Experiment>(this.url(p, `/${seg(id)}/stop`), winner ? { winner, ship: true } : {}); }
  results(p: string, id: string) { return this.http.get<ExperimentResults>(this.url(p, `/${seg(id)}/results`)); }
  remove(p: string, id: string) { return this.http.delete<void>(this.url(p, `/${seg(id)}`)); }
}

// ---------- consent ----------
export type ConsentCategory = 'necessary' | 'analytics' | 'replay' | 'personalization' | 'marketing';
export interface BannerText {
  title: string; body: string; accept_all: string; reject_all: string; customize: string; save: string; manage: string;
  /** Label of the banner's own "refuse audience measurement too" control, shown with exempt measurement on (a default is served when empty). */
  refuse_measurement?: string;
  /** Fingerprint of the French and English texts this language was written from (absent: unknown). */
  based_on?: string;
  categories: Partial<Record<ConsentCategory, { label: string; description: string }>>;
}
export interface ConsentSettings {
  enabled: boolean; exempt_analytics: boolean; respect_gpc: boolean; validity_days: number; regions: 'eu' | 'always';
  style: { primary?: string; background?: string; text?: string; font?: string; position?: 'bottom' | 'bottom-left' | 'center'; logo_url?: string };
}
export interface ConsentContent { categories: { key: ConsentCategory; required: boolean }[]; texts: Record<string, BannerText>; settings: ConsentSettings }
export interface ConsentState {
  draft: { version: number } | null; published: { version: number; publishedAt: string; settings?: Partial<ConsentSettings> } | null;
  working: ConsentContent & { version: number }; /** Ready-made texts by language (French, English and those that can be added). */ templates?: Record<string, BannerText>; /** Published ones, with the categories their banner offered. */ versions: { version: number; publishedAt: string; categories?: string[] }[];
}
export interface ConsentLogRow { id: string; consentId: string; ts: string; policyVersion: number; choices: Record<string, boolean>; country: string | null; source: string }
export interface ConsentLogQuery { from?: string; to?: string; consentId?: string; source?: string; country?: string; policyVersion?: number; limit?: number; cursor?: string }

@Injectable({ providedIn: 'root' })
export class ConsentApi {
  private readonly http = inject(HttpClient);
  private url = (p: string, s = '') => apiUrl(`/projects/${seg(p)}/consent${s}`);
  get(p: string) { return this.http.get<ConsentState>(this.url(p)); }
  save(p: string, c: ConsentContent) { return this.http.put<unknown>(this.url(p), c); }
  publish(p: string) { return this.http.post<unknown>(this.url(p, '/publish'), {}); }
  logs(p: string, q: ConsentLogQuery) { return this.http.get<{ items: ConsentLogRow[]; nextCursor: string | null }>(this.url(p, '/logs'), { params: toParams(q) }); }
  exportCsv(p: string, q: ConsentLogQuery) { return this.http.get(this.url(p, '/logs/export'), { params: toParams(q), responseType: 'blob' }); }
}
const toParams = (q: object) => Object.entries(q).reduce((hp, [k, v]) => (v === undefined || v === '' ? hp : hp.set(k, String(v))), new HttpParams());

// ---------- support banner + auth extras ----------
export type MeWithSupport = Me & { support: { expiresAt: string } | null };

@Injectable({ providedIn: 'root' })
export class ProductAuthApi {
  private readonly http = inject(HttpClient);
  me() { return this.http.get<MeWithSupport>(apiUrl('/me')); }
  verifyEmail(token: string) { return this.http.post<{ verified: true }>(apiUrl('/auth/verify-email'), { token }); }
  resendVerification(email: string) { return this.http.post<void>(apiUrl('/auth/resend-verification'), { email }); }
  forgotPassword(email: string) { return this.http.post<void>(apiUrl('/auth/forgot-password'), { email }); }
  resetPassword(token: string, password: string) { return this.http.post<void>(apiUrl('/auth/reset-password'), { token, password }); }
  oidcTotp(code: string) { return this.http.post<Me>(apiUrl('/auth/oidc/totp'), { code }); }
}

import { fmtDuration } from '../observe/format';
import { JUMP_LEAD_MS } from './player.logic';
import { FailedRequest, ProblemRow, Source, StoryRow, Target, Visit } from './story.logic';

// Plain sentences for the story, the problems and the journey. Every word comes from fr.json / en.json; the values put in
// (labels, paths, error messages) are recorded data, always shown through interpolation, never as HTML.

type T = (key: string, params?: Record<string, string | number>) => string;

/** Name of a page in the journey: "Home" for "/" (and "/#/" in a hash-routed app), the path otherwise (the screen name on mobile). */
export function pageName(t: T, v: Pick<Visit, 'path'>): string {
  return !v.path || v.path === '/' || v.path === '/#/' ? t('sessions.journey.home') : v.path;
}

/** 'the button "Pay"', 'a link'... `label` (read by the player in the recorded page) wins over the one guessed from the selector. */
export function targetText(t: T, target: Target, label?: string | null): string {
  const text = label || target.label;
  return text ? t(`sessions.target.${target.kind}`, { label: text }) : t(`sessions.target.${target.kind}None`);
}

/** 'Click on the button "Pay"', 'Click in the field "promo"'. */
export function clickText(t: T, target: Target, label?: string | null): string {
  return t(target.kind === 'field' ? 'sessions.story.clickIn' : 'sessions.story.clickOn', { target: targetText(t, target, label) });
}

export function requestText(t: T, r: FailedRequest): string {
  const text = r.status ? t('sessions.story.requestStatus', { method: r.method, path: r.path, status: r.status }) : t('sessions.story.requestNoAnswer', { method: r.method, path: r.path });
  return r.count ? t('sessions.story.times', { text, n: r.count }) : text;
}

export function eventsText(t: T, names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return t('sessions.story.events', { names: [...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(', ') });
}

/** Main sentence of a story row (page rows are headers, see pageName). */
export function rowText(t: T, r: StoryRow, label?: string | null): string {
  switch (r.type) {
    case 'page': return '';
    case 'click': return r.request ? t('sessions.story.clickFailed', { click: clickText(t, r.target, label) }) : clickText(t, r.target, label);
    case 'burst': return burstText(t, r, label);
    case 'request': return t('sessions.story.requestFailed');
    case 'error': return r.count > 1 ? t('sessions.story.errorN', { n: r.count }) : t('sessions.story.error');
    case 'event': return t('sessions.story.event', { name: r.name });
    case 'idle': return t('sessions.story.idle', { d: duration(t, r.ms) });
  }
}

function burstText(t: T, r: Extract<StoryRow, { type: 'burst' }>, label?: string | null): string {
  const target = targetText(t, r.target, label), n = Math.max(1, r.clicks.length);
  if (r.errors) {
    if (n === 1) return t('sessions.story.clickError', { target });
    return r.errors >= n ? t('sessions.story.clicksAllError', { n, target }) : t('sessions.story.clicksSomeError', { n, target, errors: r.errors });
  }
  if (r.rage) return t('sessions.story.rage', { n: Math.max(3, n), target });
  return n > 1 ? t('sessions.story.deadN', { n, target }) : t('sessions.story.dead', { target });
}

/**
 * Secondary line of a row: what went wrong, the events it fired.
 * `plain` (public share link): only plain facts, no technical detail (error message, request method and URL, event names).
 */
export function rowDetail(t: T, r: StoryRow, plain = false): string {
  const parts: string[] = [];
  if (r.type === 'burst') {
    if (r.error && !plain) parts.push(r.error);
    if (r.rage && r.errors) parts.push(t('sessions.story.rageToo'));
    if (r.dead && r.errors) parts.push(t('sessions.story.deadToo'));
    if (plain) return parts.join(' · ');
    if (r.request) parts.push(requestText(t, r.request));
    if (r.events.length) parts.push(eventsText(t, r.events));
  } else if (plain) return '';
  else if (r.type === 'click') {
    if (r.request) parts.push(requestText(t, r.request));
    if (r.events.length) parts.push(eventsText(t, r.events));
  } else if (r.type === 'request') parts.push(requestText(t, r.request));
  else if (r.type === 'error') parts.push(r.message);
  return parts.join(' · ');
}

/** One sentence per problem, for the card above the player (same words as the story row). `plain`: see rowDetail. */
export function problemText(t: T, r: ProblemRow, label?: string | null, plain = false): string {
  if (r.type === 'request') return plain ? t('sessions.story.requestFailed') : requestText(t, r.request);
  return r.type === 'error' ? (r.count > 1 ? t('sessions.problem.errorN', { n: r.count }) : t('sessions.problem.error')) : rowText(t, r, label);
}
export function problemDetail(t: T, r: ProblemRow, plain = false): string {
  return r.type === 'request' ? '' : rowDetail(t, r, plain);
}
/** Problems in a page that cannot be explained (an error) are danger; a request or a click that did nothing, a warning. */
export const problemTone = (r: ProblemRow): 'danger' | 'warning' =>
  r.type === 'error' || (r.type === 'burst' && (r.errors > 0 || r.rage)) ? 'danger' : 'warning';

export function sourceText(t: T, s: Source | null): string {
  if (!s) return '';
  switch (s.kind) {
    case 'campaign': return s.source ? t('sessions.source.campaignFrom', { campaign: s.campaign, source: s.source }) : t('sessions.source.campaign', { campaign: s.campaign });
    case 'utm': return t('sessions.source.utm', { source: s.source });
    case 'referrer': return t('sessions.source.referrer', { host: s.host });
    case 'direct': return t('sessions.source.direct');
  }
}

/** "9 s", "1 min 13 s", "1 h 02 min": durations in sentences (the clock format m:ss stays for positions). */
export function duration(t: T, ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h) return t('sessions.span.hm', { h, m: String(m).padStart(2, '0') });
  if (m) return r ? t('sessions.span.ms', { m, s: String(r).padStart(2, '0') }) : t('sessions.span.m', { m });
  return t('sessions.span.s', { s });
}

/** How much of a page the visitor saw, from the deepest scroll the SDK reported. */
export function seenText(t: T, pct: number | null): string {
  if (pct === null) return '';
  return pct >= 95 ? t('sessions.journey.seenAll') : t('sessions.journey.seenTo', { pct });
}

/** A position in the visit, m:ss, whole seconds rounded down like the player's clock and progress bar (so a moment reads the same everywhere). */
export const clock = (ms: number): string => fmtDuration(Math.floor(Math.max(0, ms) / 1000) * 1000);

/** What a support ticket needs to know about a shared replay. `problem.t` is ms from the start of the replay. */
export interface TicketFacts { url: string; date: string; page: string | null; problem: { text: string; t: number } | null; hasPassword: boolean }

/**
 * Short text to paste in a support ticket: page, date, first problem found, link. Never the password: when the link has one, the text
 * says it is sent separately. Recorded values (page, problem) come in through interpolation only.
 */
export function ticketText(t: T, f: TicketFacts): string {
  const lines = [
    t('sessions.ticket.title'),
    t('sessions.ticket.page', { page: f.page || t('sessions.ticket.unknown') }),
    t('sessions.ticket.date', { date: f.date }),
    f.problem ? t('sessions.ticket.problem', { problem: f.problem.text, time: clock(f.problem.t) }) : t('sessions.ticket.noProblem'),
    t('sessions.ticket.link', { url: f.url }),
  ];
  if (f.hasPassword) lines.push(t('sessions.ticket.password'));
  return lines.join('\n');
}

/**
 * The share URL, opening at `atMs` (whole seconds, player time) when set and past the first second. A `?at=` jump starts JUMP_LEAD_MS
 * before the moment it names, so the link names the moment that much later: the other person lands on the very second shown here.
 */
export function shareUrl(url: string, atMs: number | null): string {
  if (atMs === null || atMs < 1000) return url;
  return `${url}${url.includes('?') ? '&' : '?'}at=${Math.floor(atMs / 1000) * 1000 + JUMP_LEAD_MS}`;
}

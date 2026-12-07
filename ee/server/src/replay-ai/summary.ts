import * as z from 'zod';
import { redact } from '@sheeptrack/server/core/timeline.js';

/** What the model must return (validated by the Agent SDK against the JSON Schema, then again here). */
export const SummarySchema = z.object({
  summary: z.string().describe('2 to 4 sentences: what the user did and how it went'),
  intent: z.string().describe('What the user was most likely trying to achieve, one sentence'),
  outcome: z.enum(['success', 'failure', 'unclear']).describe('Did the user reach that goal?'),
  frictions: z.array(z.object({
    t: z.number().describe('Offset in ms of the moment (from the timeline clock)'),
    text: z.string().describe('What went wrong or slowed the user down'),
  })).describe('Friction points, empty when none'),
  reproSteps: z.array(z.string()).describe('Steps to reproduce, only when a bug (error, failed request, broken click) was seen; else empty'),
  segments: z.array(z.object({
    startMs: z.number(), endMs: z.number(),
    tone: z.enum(['good', 'bad', 'neutral']).describe('good = progressing, bad = stuck/error/frustration, neutral = browsing or idle'),
    label: z.string().describe('2 to 5 words'),
  })).describe('Consecutive phases covering the session, in order'),
});
export type SummaryOutput = z.infer<typeof SummarySchema>;

/** JSON Schema draft-07, the dialect the Agent SDK validates against. */
export const SUMMARY_JSON_SCHEMA = z.toJSONSchema(SummarySchema, { target: 'draft-7' }) as Record<string, unknown>;

const MAX_SEGMENTS = 24;
const MAX_FRICTIONS = 12;
const MAX_STEPS = 12;
// Model text goes through redact() too: whatever the chronology let through, an identifier shape (e-mail, id, token,
// long number, IP) the model writes back is never stored nor returned to an agent.
const cut = (s: string, n: number) => redact(s).replace(/\s+/g, ' ').trim().slice(0, n);

/** Bounds and orders what the model returned: segments clamped to the session and non-overlapping, texts capped. */
export function normalize(o: SummaryOutput, durationMs: number): SummaryOutput {
  const end = Math.max(0, durationMs);
  const clamp = (v: number) => Math.round(Math.min(end, Math.max(0, v)));
  const sorted = o.segments
    .map((s) => ({ startMs: clamp(Math.min(s.startMs, s.endMs)), endMs: clamp(Math.max(s.startMs, s.endMs)), tone: s.tone, label: cut(s.label, 60) }))
    .sort((a, b) => a.startMs - b.startMs);
  // Each segment starts at the end of the last one kept (not of the previous input, which may have been dropped).
  const segments: typeof sorted = [];
  for (const s of sorted) {
    const prevEnd = segments.at(-1)?.endMs ?? 0;
    if (s.startMs < prevEnd) s.startMs = prevEnd;
    if (s.endMs > s.startMs && segments.length < MAX_SEGMENTS) segments.push(s);
  }
  return {
    summary: cut(o.summary, 1200),
    intent: cut(o.intent, 300),
    outcome: o.outcome,
    frictions: o.frictions.slice(0, MAX_FRICTIONS).map((f) => ({ t: clamp(f.t), text: cut(f.text, 300) })).sort((a, b) => a.t - b.t),
    reproSteps: o.reproSteps.slice(0, MAX_STEPS).map((s) => cut(s, 300)).filter(Boolean),
    segments,
  };
}

export const SYSTEM_PROMPT = `You analyse one recorded user session of a website or app, given as a chronology of events.
Each line starts with a clock (mm:ss.s from the start of the replay). Values typed by the user are never included, and placeholders such as [email], [id], [number] or :param stand for removed personal data: never guess them.
Describe the behaviour, not the person. Do not invent events that are not in the chronology. A 'note:' line or a '... events omitted here ...' line means a part of a very long session is missing: say nothing about that period, never read it as inactivity, and do not conclude on the outcome from what happens before it only.
Return the structured output only:
- summary: 2 to 4 plain sentences.
- intent: the most likely goal.
- outcome: success when the goal looks reached, failure when the user hit an error or gave up, unclear otherwise.
- frictions: errors, failed requests, rage/dead clicks, error clicks, long hesitations; t is the offset in milliseconds (convert the clock: 01:02.5 = 62500).
- reproSteps: only when a bug was seen, the minimal steps to reproduce it, else an empty array.
- segments: consecutive phases in milliseconds covering the session from 0 to its duration, tone good (progressing), bad (errors, frustration, stuck) or neutral (browsing, idle).`;

/** Event and screen names come from the visited site's own visitors: no `<` may close </chronology> and add instructions after it (`->` arrows in the lines are kept). */
const defang = (t: string) => t.replaceAll('<', ' ');

export const userPrompt = (timeline: string, lang: 'fr' | 'en') =>
  `Write every text field in ${lang === 'fr' ? 'French (with correct accents)' : 'English'}.\n\n<chronology>\n${defang(timeline)}\n</chronology>`;

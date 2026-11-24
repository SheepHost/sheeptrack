import { Guide } from './guide.model';

export interface Segment { text: string; hit: boolean }
export interface SearchHit {
  guide: Guide;
  score: number;
  title: Segment[];
  summary: Segment[];
  /** Highlighted extract of the best matching section, when the match is not only in the title or summary. */
  excerpt: Segment[] | null;
  sectionId: string | null;
}

/** Lower-case and strip accents, one UTF-16 unit in and one out, so an index in the folded text maps back to the original. */
export const fold = (s: string): string => s.replace(/[\s\S]/g, (c) => (c.normalize('NFD')[0] ?? c).toLowerCase()[0] ?? c);

/** Offset of the earliest term in a section body, 0 when the terms only matched its title (Math.min of nothing is Infinity: the excerpt would be the tail of the text). */
function firstHit(terms: string[], folded: string): number {
  const at = terms.map((t) => folded.indexOf(t)).filter((i) => i >= 0);
  return at.length ? Math.max(0, Math.min(...at)) : 0;
}

/** Markdown reduced to the text a reader sees (search and extracts). */
export function plain(md: string): string {
  return md.replace(/^\s*```.*$/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').replace(/^\s*(?:[-*]|\d+[.)]) +/gm, '').replace(/\s+/g, ' ').trim();
}

export const searchTerms = (q: string): string[] => [...new Set(fold(q).split(/\s+/).filter(Boolean))];

export function highlight(text: string, terms: string[]): Segment[] {
  const f = fold(text);
  const hit = new Array<boolean>(text.length).fill(false);
  for (const t of terms) for (let at = f.indexOf(t); at >= 0; at = f.indexOf(t, at + t.length)) hit.fill(true, at, at + t.length);
  const out: Segment[] = [];
  for (let i = 0, start = 0; i <= text.length; i++) {
    if (i === text.length || hit[i] !== hit[start]) { if (i > start) out.push({ text: text.slice(start, i), hit: hit[start] }); start = i; }
  }
  return out;
}

const count = (hay: string, t: string): number => { let n = 0; for (let at = hay.indexOf(t); at >= 0; at = hay.indexOf(t, at + t.length)) n++; return n; };
const WINDOW = 150;

/** Local full-text search: every term must match somewhere (title, summary, section titles or bodies). Ranked by where it matched. */
export function searchGuides(guides: Guide[], query: string): SearchHit[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const hits: SearchHit[] = [];
  for (const guide of guides) {
    const title = fold(guide.title), summary = fold(guide.summary);
    const sections = guide.sections.map((s) => { const body = plain(s.body); return { id: s.id, title: fold(s.title), body, folded: fold(body) }; });
    let score = 0;
    const matched = terms.every((t) => {
      let s = 0;
      if (title.includes(t)) s += 10 + (title.startsWith(t) ? 5 : 0);
      if (summary.includes(t)) s += 5;
      for (const x of sections) s += (x.title.includes(t) ? 4 : 0) + Math.min(count(x.folded, t), 3);
      score += s;
      return s > 0;
    });
    if (!matched) continue;

    // Best section = the one containing the most distinct terms; the extract opens just before the first one.
    let best: { id: string; body: string; at: number; n: number } | null = null;
    for (const x of sections) {
      const n = terms.filter((t) => x.folded.includes(t) || x.title.includes(t)).length;
      if (n && (!best || n > best.n)) best = { id: x.id, body: x.body, at: firstHit(terms, x.folded), n };
    }
    let excerpt: Segment[] | null = null;
    if (best && !terms.every((t) => title.includes(t) || summary.includes(t))) {
      const from = best.at > 40 ? best.body.lastIndexOf(' ', best.at - 40) + 1 : 0;
      const end = Math.min(best.body.length, from + WINDOW);
      excerpt = highlight((from > 0 ? '… ' : '') + best.body.slice(from, end) + (end < best.body.length ? ' …' : ''), terms);
    }
    hits.push({ guide, score, title: highlight(guide.title, terms), summary: highlight(guide.summary, terms), excerpt, sectionId: excerpt && best ? best.id : null });
  }
  return hits.sort((a, b) => b.score - a.score);
}

/** Section to mark in the table of contents: the first visible one in document order, else the previous choice. */
export function pickActive(ids: string[], visible: ReadonlySet<string>, current: string): string {
  return ids.find((id) => visible.has(id)) ?? (current || ids[0] || '');
}

/**
 * Minimal markdown for help guides and the contract texts: `#` headings, paragraphs, `- ` and `1. ` lists, `|` tables, **bold**, `code`, fenced blocks, [text](/route | https://...).
 * It produces a typed tree that the view renders with Angular templates: no HTML string is ever built, so there is nothing to escape
 * and `<script>` or `onerror=` in a guide is just text. Links other than internal routes and https URLs degrade to plain text.
 */
export type Inline =
  | { k: 'text'; v: string }
  | { k: 'code'; v: string }
  | { k: 'b'; c: Inline[] }
  | { k: 'a'; href: string; internal: boolean; v: string };

export type Block =
  | { k: 'p'; c: Inline[] }
  | { k: 'h'; level: 1 | 2 | 3; c: Inline[] }
  | { k: 'ul' | 'ol'; items: Inline[][]; start?: number }
  | { k: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { k: 'pre'; lang: string; v: string };

const CONTROL = /[\u0000- \u007f-\u009f\\]/;

/** Internal route (`/x`, not protocol-relative) or absolute https URL; anything else (javascript:, data:, http:, //host) is rejected. */
export function safeLink(href: string): { href: string; internal: boolean } | null {
  if (CONTROL.test(href)) return null;
  if (href.startsWith('/')) return href.startsWith('//') ? null : { href, internal: true };
  if (!href.startsWith('https://')) return null;
  try { return new URL(href).protocol === 'https:' ? { href, internal: false } : null; } catch { return null; }
}

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    if (m.index > last) out.push({ k: 'text', v: src.slice(last, m.index) });
    last = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ k: 'code', v: m[1] });
    else if (m[2] !== undefined) out.push({ k: 'b', c: parseInline(m[2]) });
    else {
      const link = safeLink(m[4]);
      out.push(link ? { k: 'a', ...link, v: m[3] } : { k: 'text', v: m[3] });
    }
  }
  if (last < src.length) out.push({ k: 'text', v: src.slice(last) });
  return out;
}

const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const UL = /^\s*[-*] +(.*)$/;
const OL = /^\s*(\d+)[.)] +(.*)$/;
const HEADING = /^(#{1,3}) +(.+?)\s*$/;
const ROW = /^\s*\|(.*)\|\s*$/;
const TABLE_RULE = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/;
const cells = (line: string): Inline[][] => ROW.exec(line)![1].split('|').map((c) => parseInline(c.trim()));

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let para: string[] = [];
  let list = null as { k: 'ul' | 'ol'; items: string[]; start: number } | null;
  const flush = (): void => {
    if (para.length) out.push({ k: 'p', c: parseInline(para.join(' ')) });
    // a numbered list cut by a code block goes on at its typed number ("4." after the block, not "1.")
    if (list) out.push(list.start !== 1 ? { k: list.k, items: list.items.map(parseInline), start: list.start } : { k: list.k, items: list.items.map(parseInline) });
    para = []; list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      out.push({ k: 'pre', lang: fence[1], v: code.join('\n') });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = HEADING.exec(line);
    if (heading) { flush(); out.push({ k: 'h', level: heading[1].length as 1 | 2 | 3, c: parseInline(heading[2]) }); continue; }
    // a table is a row followed by its |---| rule; anything else with a bar stays text
    if (ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      flush();
      const head = cells(line), rows: Inline[][][] = [];
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) { const r = cells(lines[i]); rows.push(head.map((_, c) => r[c] ?? [])); }
      i--;
      out.push({ k: 'table', head, rows });
      continue;
    }
    // "- 1. step" is a numbered step written as a bullet: an ordered item, not a bullet followed by a typed number
    const bullet = UL.exec(line), ol = bullet ? OL.exec(bullet[1]) : OL.exec(line);
    if (ol || bullet) {
      const k = ol ? 'ol' : 'ul';
      if (list?.k !== k) { flush(); list = { k, items: [], start: ol ? Number(ol[1]) : 1 }; }
      list!.items.push(ol ? ol[2] : bullet![1]);
    } else if (list && /^\s/.test(line)) list.items[list.items.length - 1] += ' ' + line.trim(); // continuation of a list item
    else { if (list) flush(); para.push(line.trim()); }
  }
  flush();
  return out;
}

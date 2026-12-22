import { LABEL_MAX, LABELS_BATCH, type ClickLabel } from './messages.js';

// Click labels read in the recorded page (SEC-07: computed inside the sandbox, only plain text leaves it).
// The recording already holds the page as rrweb serialized nodes (full snapshot + mutations), with masked text masked at record
// time. This index keeps, for each node id, its tag, a few attributes and its children, so the text of a clicked element is known
// as soon as its chunk is loaded, without waiting for playback to reach it. Nothing new is collected by the SDK.

// rrweb: EventType.FullSnapshot=2, IncrementalSnapshot=3; IncrementalSource.Mutation=0, MouseInteraction=2; MouseInteractions.Click=2.
// Serialized NodeType: Document=0, DocumentType=1, Element=2, Text=3, CDATA=4, Comment=5.
type SNode = { type?: number; id?: number; tagName?: string; attributes?: Record<string, unknown>; childNodes?: SNode[]; textContent?: string; isStyle?: boolean };
interface N { tag?: string; text?: string; attrs?: Record<string, string>; children: number[]; parent?: number }

/** Attributes worth reading for a label; never `value` (what the visitor typed) except on input buttons, where it is the button text. */
const KEEP = ['aria-label', 'aria-labelledby', 'title', 'alt', 'placeholder', 'role', 'type', 'value', 'id', 'for'];
const INTERACTIVE = new Set(['a', 'button', 'label', 'summary', 'option', 'select', 'input', 'textarea']);
const ROLES = new Set(['button', 'link', 'menuitem', 'tab', 'option', 'checkbox', 'radio', 'switch']);
const SKIP = new Set(['script', 'style', 'noscript', 'template']);
const INPUT_BUTTONS = new Set(['submit', 'button', 'reset']);
/** What a form control holds is the visitor's (an answer, a choice): left out when a field is named after the label around it. */
const CONTROLS = new Set(['input', 'textarea', 'select', 'option']);
/** Text longer than this on an element that is not a control means a container was clicked (a card, the page): no label. */
const CONTAINER_TEXT = 120;
const MAX_NODES = 400;
/** Elements that start a new line when rendered: their text never runs into the text around them. */
const BLOCKS = new Set(['div', 'p', 'br', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th', 'tr', 'section', 'article', 'header', 'footer', 'nav', 'label', 'option', 'dt', 'dd']);
const BREAK = -1;

/** Whitespace collapsed, control characters dropped, at most LABEL_MAX whole characters. Masked text (only `*`) gives no label. */
export function plain(s: string): string {
  const flat = s.slice(0, 4 * LABEL_MAX).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^[*•\s]*$/.test(flat)) return '';
  const chars = Array.from(flat);
  return chars.length > LABEL_MAX ? chars.slice(0, LABEL_MAX - 1).join('').trimEnd() + '…' : flat;
}

/** Labels split into messages of at most `size` (the dashboard keeps at most 5000 per message; a long session can have more). */
export function labelBatches(items: readonly ClickLabel[], size = LABELS_BATCH): ClickLabel[][] {
  const out: ClickLabel[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The first candidate that is still a label once made plain. */
const first = (xs: (string | undefined)[]): string => { for (const x of xs) { const p = plain(x ?? ''); if (p) return p; } return ''; };

export class LabelIndex {
  private nodes = new Map<number, N>();
  private out: ClickLabel[] = [];

  /** Feeds rrweb events in order; `origin` makes the label times relative to the replay origin. */
  apply(events: readonly unknown[], origin: number): void {
    for (const e of events as { type?: number; timestamp?: number; data?: any }[]) {
      if (!e || typeof e.timestamp !== 'number') continue;
      if (e.type === 2 && e.data?.node) { this.nodes.clear(); this.add(e.data.node as SNode, undefined); continue; }
      if (e.type !== 3 || !e.data) continue;
      const d = e.data;
      if (d.source === 0) this.mutate(d);
      else if (d.source === 2 && d.type === 2 && typeof d.id === 'number') {
        this.out.push({ t: e.timestamp - origin, text: this.labelOf(d.id) }); // '' too: the click is known, it has no label
      }
    }
  }

  /** Labels found since the last call. */
  take(): ClickLabel[] { const l = this.out; this.out = []; return l; }

  private add(n: SNode, parent: number | undefined, before?: number): void {
    // Iterative: a deep page must not overflow the stack.
    const stack: { n: SNode; parent: number | undefined; before?: number }[] = [{ n, parent, before }];
    while (stack.length) {
      const { n: s, parent: p, before: b } = stack.pop()!;
      if (!s || typeof s.id !== 'number') continue;
      const old = this.nodes.get(s.id);
      if (old) this.drop(s.id); // a node added again moves
      const node: N = { children: [], parent: p };
      if (s.type === 2 && typeof s.tagName === 'string') {
        node.tag = s.tagName.toLowerCase();
        const a = s.attributes ?? {};
        for (const k of KEEP) if (typeof a[k] === 'string') (node.attrs ??= {})[k] = (a[k] as string).slice(0, 500);
      } else if (s.type === 3 && typeof s.textContent === 'string' && !s.isStyle) node.text = s.textContent.slice(0, 1000);
      this.nodes.set(s.id, node);
      if (p !== undefined) {
        const parentNode = this.nodes.get(p);
        if (parentNode) {
          const i = b === undefined ? -1 : parentNode.children.indexOf(b);
          if (i >= 0) parentNode.children.splice(i, 0, s.id); else parentNode.children.push(s.id);
        }
      }
      const kids = Array.isArray(s.childNodes) ? s.childNodes : [];
      for (let k = kids.length - 1; k >= 0; k--) stack.push({ n: kids[k], parent: s.id });
    }
  }

  /** Removes a node and everything under it. */
  private drop(id: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    if (n.parent !== undefined) { const p = this.nodes.get(n.parent); if (p) p.children = p.children.filter((c) => c !== id); }
    const stack = [id];
    while (stack.length) {
      const x = stack.pop()!;
      const node = this.nodes.get(x);
      if (!node) continue;
      this.nodes.delete(x);
      for (const c of node.children) stack.push(c);
    }
  }

  private mutate(d: { adds?: unknown; removes?: unknown; texts?: unknown; attributes?: unknown }): void {
    if (Array.isArray(d.removes)) for (const r of d.removes as { id?: unknown }[]) if (typeof r?.id === 'number') this.drop(r.id);
    if (Array.isArray(d.adds)) {
      for (const a of d.adds as { parentId?: unknown; nextId?: unknown; node?: SNode }[]) {
        if (typeof a?.parentId === 'number' && a.node) this.add(a.node, a.parentId, typeof a.nextId === 'number' ? a.nextId : undefined);
      }
    }
    if (Array.isArray(d.texts)) {
      for (const x of d.texts as { id?: unknown; value?: unknown }[]) {
        const n = typeof x?.id === 'number' ? this.nodes.get(x.id) : undefined;
        if (n && n.tag === undefined) n.text = typeof x.value === 'string' ? x.value.slice(0, 1000) : '';
      }
    }
    if (Array.isArray(d.attributes)) {
      for (const x of d.attributes as { id?: unknown; attributes?: Record<string, unknown> }[]) {
        const n = typeof x?.id === 'number' ? this.nodes.get(x.id) : undefined;
        if (!n?.tag || !x.attributes) continue;
        for (const k of KEEP) {
          if (!(k in x.attributes)) continue;
          const v = x.attributes[k];
          if (typeof v === 'string') (n.attrs ??= {})[k] = v.slice(0, 500); else if (n.attrs) delete n.attrs[k];
        }
      }
    }
  }

  /** Visible text under a node (scripts and styles skipped), stopping once it is long enough to be a container. */
  private textOf(id: number, skip: ReadonlySet<string> = SKIP): string {
    let out = '', seen = 0;
    const stack = [id];
    while (stack.length && seen < MAX_NODES && out.length <= CONTAINER_TEXT * 2) {
      const x = stack.pop()!;
      if (x === BREAK) { out += ' '; continue; }
      const n = this.nodes.get(x);
      seen++;
      if (!n || (n.tag && (SKIP.has(n.tag) || skip.has(n.tag)))) continue;
      // Like the rendered text: adjacent inline text joins as is ("Cart (" + "2" + ")"), a block or an image stands apart.
      if (n.text !== undefined) out += n.text;
      else if (n.tag === 'img' && n.attrs?.['alt']) out += ' ' + n.attrs['alt'] + ' ';
      const block = !!n.tag && BLOCKS.has(n.tag);
      if (block) { out += ' '; stack.push(BREAK); }
      for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]);
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  /** Name of a field on the page: `aria-labelledby`, the `<label for>` that points at it, or the `<label>` around it. */
  private fieldName(id: number, a: Record<string, string>): string {
    const said = (x: number | undefined) => (x === undefined ? '' : plain(this.textOf(x, CONTROLS)).replace(/[\s*:]+$/, '')); // "Card number *" is the card number
    const find = (test: (n: N) => boolean): number | undefined => { for (const [k, n] of this.nodes) if (test(n)) return k; return undefined; };
    const by = (a['aria-labelledby'] ?? '').split(/\s+/).filter(Boolean).slice(0, 5).map((ref) => said(find((n) => n.attrs?.['id'] === ref))).filter(Boolean).join(' ');
    if (by) return by;
    const own = a['id'] ? said(find((n) => n.tag === 'label' && n.attrs?.['for'] === a['id'])) : '';
    if (own) return own;
    for (let up = 0, x = this.nodes.get(id)?.parent; up < 6 && x !== undefined; up++) {
      const m = this.nodes.get(x);
      if (m?.tag === 'label') return said(x);
      x = m?.parent;
    }
    return '';
  }

  /** Label of the element clicked: its nearest control (button, link, field...) or the element itself when its text is short. */
  labelOf(id: number): string {
    let n = this.nodes.get(id), cur = id;
    if (n && n.tag === undefined && n.parent !== undefined) { cur = n.parent; n = this.nodes.get(cur); }
    if (!n) return '';
    let el = cur, control = false;
    for (let up = 0, x: number | undefined = cur; up < 6 && x !== undefined; up++) {
      const m = this.nodes.get(x);
      if (!m) break;
      if (m.tag && (INTERACTIVE.has(m.tag) || ROLES.has(m.attrs?.['role'] ?? ''))) { el = x; control = true; break; }
      x = m.parent;
    }
    const node = this.nodes.get(el)!;
    const a = node.attrs ?? {};
    if (node.tag === 'input' || node.tag === 'textarea' || node.tag === 'select') {
      // Fields: what the page says about them, never what the visitor typed.
      const v = node.tag === 'input' && INPUT_BUTTONS.has((a['type'] ?? '').toLowerCase()) ? a['value'] : undefined;
      return first([a['aria-label'], v, this.fieldName(el, a), a['placeholder'], a['title']]);
    }
    const text = this.textOf(el);
    if (!control && text.length > CONTAINER_TEXT) return plain(a['aria-label'] ?? ''); // a container: only its own label
    // Each candidate is made plain before choosing: a masked one ('****', what the SDK records for any input value and for masked
    // text) gives nothing, and the next one is tried.
    return first([a['aria-label'], text, a['title'], a['alt']]);
  }
}

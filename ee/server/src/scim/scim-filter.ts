import { ScimError } from './scim-protocol.js';

/** One `attribute eq value` test. `path` is lower case, sub-attributes joined by a dot (`emails.value`, `members.value`). */
export interface EqClause { path: string; value: string | boolean | null }

const CORE_PREFIX = /^urn:ietf:params:scim:schemas:core:2\.0:(user|group):/i;

/**
 * The part of the SCIM filter language (RFC 7644 §3.4.2.2) that identity providers send: `eq` tests joined by `and`, a value filter on a
 * multi-valued attribute (`members[value eq "id"]`, `emails[type eq "work"]` is read as its own test), quoted strings with escapes,
 * true/false/null. Okta looks users up by `userName eq`, Entra by `userName eq` or `externalId eq`, and groups by `displayName eq`;
 * Entra checks a membership with `id eq "g" and members[value eq "u"]`. Anything else (or, not, co, sw, gt...) is a 400 invalidFilter.
 */
export function parseFilter(input: string): EqClause[] {
  if (input.length > 1000) throw invalid('the filter is too long');
  const toks = tokenize(input);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const expectWord = (w: string) => {
    const t = next();
    if (t?.kind !== 'word' || t.text.toLowerCase() !== w) throw invalid(`expected "${w}"`);
  };
  const value = (): EqClause['value'] => {
    const t = next();
    if (!t) throw invalid('a value is missing');
    if (t.kind === 'string') return t.text;
    if (t.kind === 'word') {
      const w = t.text.toLowerCase();
      if (w === 'true') return true;
      if (w === 'false') return false;
      if (w === 'null') return null;
    }
    throw invalid('values must be quoted strings, true, false or null');
  };
  const out: EqClause[] = [];
  const clause = () => {
    const a = next();
    if (a?.kind !== 'word') throw invalid('an attribute name is expected');
    const attr = a.text.replace(CORE_PREFIX, '').toLowerCase();
    if (peek()?.kind === '[') {
      next();
      const sub = next();
      if (sub?.kind !== 'word') throw invalid('an attribute name is expected inside [ ]');
      expectWord('eq');
      const v = value();
      if (next()?.kind !== ']') throw invalid('"]" is missing');
      out.push({ path: `${attr}.${sub.text.toLowerCase()}`, value: v });
      return;
    }
    expectWord('eq');
    out.push({ path: attr, value: value() });
  };
  clause();
  while (i < toks.length) {
    expectWord('and');
    clause();
  }
  return out;
}

const invalid = (why: string) => new ScimError(400, `Unsupported filter: ${why}. This server supports "attribute eq value" tests joined by "and".`, 'invalidFilter');

type Tok = { kind: 'word' | 'string'; text: string } | { kind: '[' | ']'; text: string };

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '[' || c === ']') {
      out.push({ kind: c, text: c });
      i++;
    } else if (c === '"') {
      const q = readQuoted(s, i + 1);
      out.push({ kind: 'string', text: q.text });
      i = q.end;
    } else {
      const end = wordEnd(s, i);
      if (end === i) throw invalid(`unexpected character "${c}"`);
      out.push({ kind: 'word', text: s.slice(i, end) });
      i = end;
    }
  }
  if (!out.length) throw invalid('the filter is empty');
  return out;
}

/** A quoted value whose content starts at `start` (just after the opening quote): its unescaped text and the index after the closing quote. */
function readQuoted(s: string, start: number): { text: string; end: number } {
  let v = '';
  let i = start;
  for (;;) {
    if (i >= s.length) throw invalid('a quoted value is not closed');
    const d = s[i++];
    if (d === '"') return { text: v, end: i };
    if (d === '\\') {
      if (i >= s.length) throw invalid('a quoted value is not closed');
      v += unescape(s[i++]);
    } else {
      v += d;
    }
  }
}

/** `\n` and `\t` are a newline and a tab; any other escaped character stands for itself (`\"`, `\\`). */
function unescape(e: string): string {
  if (e === 'n') return '\n';
  if (e === 't') return '\t';
  return e;
}

const WORD_CHAR = /[\w.:$-]/;

/** The index after the attribute name, keyword or literal starting at `start` (letters, digits and `_ . : $ -`). */
function wordEnd(s: string, start: number): number {
  let i = start;
  while (i < s.length && WORD_CHAR.test(s[i])) i++;
  return i;
}

import { registerDecorator } from 'class-validator';

/**
 * Cheap syntax check of a CSS selector list (there is no DOM here): refuses an empty part and brackets or quotes that do not close.
 * The replay recorder ignores what the browser cannot parse, so such a value would leave elements visible that someone meant to hide.
 */
export function isSelectorList(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const open: string[] = [];
  let quote = '', part = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\') { i++; part = true; } // escaped character
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') { open.push(c === '(' ? ')' : ']'); part = true; }
    else if (c === ')' || c === ']') { if (open.pop() !== c) return false; }
    else if (c === '{' || c === '}' || c === ';') return false; // a rule, not a selector
    else if (c === ',' && !open.length) { if (!part) return false; part = false; }
    else if (c.trim() && c !== ',') part = true;
  }
  return part && !quote && !open.length;
}

const FIELDS = ['block_selector', 'text_selector'] as const;
/** The selectors of `settings.replay.mask`. Empty or absent = none. */
export function badMaskSelector(settings: unknown): string | null {
  const mask = (settings as { replay?: { mask?: Record<string, unknown> } | null } | null)?.replay?.mask;
  return FIELDS.find((f) => mask?.[f] != null && !(typeof mask[f] === 'string' && !mask[f].trim()) && !isSelectorList(mask[f])) ?? null;
}

export const HasValidMaskSelectors = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'hasValidMaskSelectors', target: target.constructor, propertyName,
    options: { message: (a) => `settings.replay.mask.${badMaskSelector(a.value)} must be a valid CSS selector list, for example .card, [data-private]` },
    validator: { validate: (v: unknown) => badMaskSelector(v) === null },
  });

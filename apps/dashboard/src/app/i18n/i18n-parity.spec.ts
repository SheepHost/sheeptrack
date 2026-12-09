import { describe, expect, it } from 'vitest';
import en from './en.json';
import fr from './fr.json';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const E = en as Record<string, string>, F = fr as Record<string, string>;

describe('dictionaries', () => {
  it('fr and en have exactly the same keys', () => {
    const missingInFr = Object.keys(E).filter((k) => !(k in F));
    const missingInEn = Object.keys(F).filter((k) => !(k in E));
    expect({ missingInFr, missingInEn }).toEqual({ missingInFr: [], missingInEn: [] });
  });

  it('every key has the same {placeholders} in both languages (a renamed one would show "{n}" to the user)', () => {
    const diff = Object.keys(E).filter((k) => k in F && JSON.stringify(placeholders(E[k])) !== JSON.stringify(placeholders(F[k])))
      .map((k) => ({ k, en: placeholders(E[k]), fr: placeholders(F[k]) }));
    expect(diff).toEqual([]);
  });

  it('every Stripe subscription status the server can store has a label (the admin billing badge builds the key from it)', () => {
    const statuses = ['none', 'active', 'trialing', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused'];
    for (const s of statuses) { expect(E[`admin.billing.${s}`], s).toBeTruthy(); expect(E[`org.billing.status.${s}`], s).toBeTruthy(); }
  });

  it('no value is empty or a bare copy of its own key', () => {
    const bad = (d: Record<string, string>) => Object.entries(d).filter(([k, v]) => typeof v !== 'string' || !v.trim() || v === k).map(([k]) => k);
    expect(bad(E)).toEqual([]);
    expect(bad(F)).toEqual([]);
  });
});

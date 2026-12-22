import { describe, expect, it } from 'vitest';
import { score } from './command-palette';

describe('command palette search', () => {
  it('ignores case and accents, in the text and in the query', () => {
    expect(score('Vue d’ensemble Aperçu', 'apercu')).toBeGreaterThan(10);
    expect(score('Événements', 'evenements')).toBe(100);
    expect(score('Evenements', 'Événe')).toBe(100);
    expect(score('Alertes', 'zz')).toBe(-1);
    expect(score('Alertes', ' ')).toBe(0);
  });
});

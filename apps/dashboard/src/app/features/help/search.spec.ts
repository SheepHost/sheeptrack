import { describe, expect, it } from 'vitest';
import { Guide } from './guide.model';
import { fold, highlight, pickActive, plain, searchGuides } from './search';

const guide = (slug: string, title: string, summary: string, bodies: string[]): Guide => ({
  slug, category: 'analytics', title, summary, sections: bodies.map((body, i) => ({ id: `s${i}`, title: `Section ${i}`, body })),
});
const G = [
  guide('a', 'Entonnoirs', 'Mesurer les abandons.', ['Créez un **entonnoir** avec des étapes.', 'La rétention se calcule par cohorte.']),
  guide('b', 'Rétention', 'Voir qui revient.', ['Choisissez un événement de départ.']),
  guide('c', 'Installation', 'Ajouter le SDK.', ['Collez le snippet : `sheeptrack.init()`.\n\n```ts\nconst retention = 1;\n```']),
];

describe('search', () => {
  it('ignores case and accents in both directions', () => {
    expect(fold('Rétention ÉVÉNEMENT')).toBe('retention evenement');
    expect(searchGuides(G, 'RETENTION').map((h) => h.guide.slug)).toEqual(['b', 'a', 'c']);
    expect(searchGuides(G, 'événement').map((h) => h.guide.slug)).toEqual(['b']);
  });

  it('ranks title over summary over body, and requires every term', () => {
    expect(searchGuides(G, 'retention')[0].guide.slug).toBe('b');
    expect(searchGuides(G, 'entonnoir etapes').map((h) => h.guide.slug)).toEqual(['a']);
    expect(searchGuides(G, 'entonnoir snippet')).toEqual([]);
    expect(searchGuides(G, '   ')).toEqual([]);
  });

  it('a term found only in a section title opens the excerpt at the start of that section, not at its tail', () => {
    const body = 'Premier paragraphe de la section. '.repeat(40) + 'FIN-DE-SECTION';
    const g: Guide = { slug: 'd', category: 'analytics', title: 'Guide', summary: 'Résumé.', sections: [{ id: 'x', title: 'Parcours', body }] };
    const [h] = searchGuides([g], 'parcours');
    expect(h.sectionId).toBe('x');
    const text = (h.excerpt ?? []).map((seg) => seg.text).join('');
    expect(text.startsWith('Premier paragraphe')).toBe(true);
    expect(text).not.toContain('FIN-DE-SECTION');
  });

  it('returns a highlighted excerpt pointing at the matching section', () => {
    const [h] = searchGuides(G, 'cohorte');
    expect(h.sectionId).toBe('s1');
    expect(h.excerpt?.filter((s) => s.hit).map((s) => s.text)).toEqual(['cohorte']);
    expect(h.excerpt?.map((s) => s.text).join('')).toContain('La rétention se calcule par cohorte.');
    expect(searchGuides(G, 'revient')[0].excerpt).toBeNull(); // matched in the summary only
  });

  it('highlights without changing the text', () => {
    const seg = highlight('Événement et événements', ['evenement']);
    expect(seg.map((s) => s.text).join('')).toBe('Événement et événements');
    expect(seg.filter((s) => s.hit)).toHaveLength(2);
    expect(plain('**a** [b](/x) `c`\n- d')).toBe('a b c d');
  });

  it('keeps the previous section active when none is visible', () => {
    const ids = ['x', 'y', 'z'];
    expect(pickActive(ids, new Set(['z', 'y']), 'x')).toBe('y');
    expect(pickActive(ids, new Set(), 'z')).toBe('z');
    expect(pickActive(ids, new Set(), '')).toBe('x');
  });
});

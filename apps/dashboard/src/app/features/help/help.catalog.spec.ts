import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT } from './content';
import { GUIDE_SLUGS } from './guide.model';
import { HelpCatalog } from './help.catalog';

const saved = { fr: { ...CONTENT.fr }, en: { ...CONTENT.en } };
afterEach(() => { Object.assign(CONTENT.fr, saved.fr); Object.assign(CONTENT.en, saved.en); });

describe('HelpCatalog', () => {
  it('loads only the guides asked for', async () => {
    const asked: string[] = [];
    for (const s of GUIDE_SLUGS) { const f = CONTENT.fr[s]; CONTENT.fr[s] = () => { asked.push(s); return f(); }; }
    const r = await new HelpCatalog().load(['concepts', 'prise-en-main'], 'fr');
    expect(r.guides.map((l) => l.guide.slug)).toEqual(['concepts', 'prise-en-main']);
    expect(r.failed).toEqual([]);
    expect(asked.sort()).toEqual(['concepts', 'prise-en-main']);
  });

  it('reports a guide that fails to load instead of dropping it silently, and keeps the others', async () => {
    CONTENT.fr.concepts = () => Promise.reject(new Error('chunk failed'));
    CONTENT.en.concepts = () => Promise.reject(new Error('chunk failed'));
    const c = new HelpCatalog();
    const r = await c.load(['prise-en-main', 'concepts'], 'en');
    expect(r.guides.map((l) => l.guide.slug)).toEqual(['prise-en-main']);
    expect(r.failed).toEqual(['concepts']);
    // a failed load is not cached: the retry succeeds once the chunk is back
    Object.assign(CONTENT.fr, { concepts: saved.fr.concepts }); Object.assign(CONTENT.en, { concepts: saved.en.concepts });
    expect((await c.load(['concepts'], 'en')).failed).toEqual([]);
  });

  it('loadAll covers every slug in reading order; an empty request is fine', async () => {
    const c = new HelpCatalog();
    expect((await c.load([], 'fr'))).toEqual({ guides: [], failed: [] });
    const all = await c.loadAll('fr');
    expect(all.guides.map((l) => l.guide.slug)).toEqual([...GUIDE_SLUGS]);
    expect(all.failed).toEqual([]);
  }, 30_000);
});

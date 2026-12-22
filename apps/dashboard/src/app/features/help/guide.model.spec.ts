import { describe, expect, it } from 'vitest';
import { CONTENT } from './content';
import { GUIDE_CATEGORY, GUIDE_SLUGS, slugsOf } from './guide.model';

describe('guide model', () => {
  it('keeps the static category table in step with every guide module (prev/next rely on it without loading the content)', async () => {
    expect(Object.keys(GUIDE_CATEGORY).sort()).toEqual([...GUIDE_SLUGS].sort());
    for (const lang of ['fr', 'en'] as const) {
      for (const slug of GUIDE_SLUGS) {
        const g = (await CONTENT[lang][slug]()).default;
        expect([lang, slug, g.slug, g.category]).toEqual([lang, slug, slug, GUIDE_CATEGORY[slug]]);
      }
    }
  }, 30_000);

  it('gives a section the same id in every language, so a link to it survives a language change', async () => {
    for (const slug of GUIDE_SLUGS) {
      const [fr, en] = await Promise.all((['fr', 'en'] as const).map(async (l) => (await CONTENT[l][slug]()).default.sections.map((s) => s.id)));
      expect([slug, en]).toEqual([slug, fr]);
    }
  }, 30_000);

  it('lists the guides of a category in reading order', () => {
    expect(slugsOf('start')).toEqual(['prise-en-main', 'concepts']);
    expect(slugsOf('flags')).toEqual(['feature-flags', 'experiences']);
    expect(GUIDE_SLUGS.every((s) => slugsOf(GUIDE_CATEGORY[s]).includes(s))).toBe(true);
  });
});

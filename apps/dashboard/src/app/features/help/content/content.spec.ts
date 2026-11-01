import { describe, expect, it } from 'vitest';
import { GUIDE_SLUGS } from '../guide.model';
import { VIEW_GUIDE, guideForUrl } from '../help.links';
import { CONTENT, loadGuide } from './index';

describe('content table', () => {
  it('has a loader for every slug in both languages', () => {
    for (const lang of ['fr', 'en'] as const) expect(Object.keys(CONTENT[lang]).sort()).toEqual([...GUIDE_SLUGS].sort());
  });

  it('serves the requested language and falls back to French when the translation fails', async () => {
    const r = await loadGuide('concepts', 'fr');
    expect(r.lang).toBe('fr');
    const en = CONTENT.en.concepts;
    CONTENT.en.concepts = () => Promise.reject(new Error('missing'));
    try { expect((await loadGuide('concepts', 'en')).lang).toBe('fr'); } finally { CONTENT.en.concepts = en; }
    expect((await loadGuide('concepts', 'en')).lang).toBe('en');
  });

  it('only maps views to existing guides, longest route first', () => {
    for (const slug of Object.values(VIEW_GUIDE)) expect(GUIDE_SLUGS).toContain(slug);
    expect(guideForUrl('/settings/install?project=1')).toBe('installer-sdk-web');
    expect(guideForUrl('/settings')).toBe('projets-et-cles');
    expect(guideForUrl('/funnels#x')).toBe('entonnoirs');
    expect(guideForUrl('/dashboards/abc')).toBe('tableaux-de-bord');
    expect(guideForUrl('/help')).toBeNull();
  });
});

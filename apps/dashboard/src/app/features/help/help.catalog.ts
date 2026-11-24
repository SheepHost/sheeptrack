import { Injectable } from '@angular/core';
import { LoadedGuide, loadGuide } from './content';
import { GUIDE_SLUGS, GuideSlug, HelpLang } from './guide.model';

/** Loads guides on demand (one chunk each) and remembers them. */
@Injectable({ providedIn: 'root' })
export class HelpCatalog {
  private readonly cache = new Map<string, Promise<LoadedGuide>>();

  guide(slug: GuideSlug, lang: HelpLang): Promise<LoadedGuide> {
    const key = `${lang}/${slug}`;
    let p = this.cache.get(key);
    if (!p) {
      p = loadGuide(slug, lang);
      p.catch(() => this.cache.delete(key)); // a failed load can be retried
      this.cache.set(key, p);
    }
    return p;
  }

  /** The given guides, in the order asked. Those that fail to load are returned in `failed` (never dropped silently). */
  async load(slugs: readonly GuideSlug[], lang: HelpLang): Promise<{ guides: LoadedGuide[]; failed: GuideSlug[] }> {
    const r = await Promise.allSettled(slugs.map((s) => this.guide(s, lang)));
    const guides: LoadedGuide[] = [], failed: GuideSlug[] = [];
    r.forEach((x, i) => (x.status === 'fulfilled' ? guides.push(x.value) : failed.push(slugs[i])));
    return { guides, failed };
  }

  /**
   * Every guide, in GUIDE_SLUGS order (which is also the reading order inside a category), plus the slugs that failed to load.
   * Only for views that really need the whole content (index and its search, command palette): a guide page loads just its neighbours.
   */
  loadAll(lang: HelpLang): Promise<{ guides: LoadedGuide[]; failed: GuideSlug[] }> { return this.load(GUIDE_SLUGS, lang); }

  /** Like loadAll, without the failures (palette: a missing entry is better than no palette). */
  async all(lang: HelpLang): Promise<LoadedGuide[]> { return (await this.loadAll(lang)).guides; }
}

export const isSlug = (s: string | null | undefined): s is GuideSlug => !!s && (GUIDE_SLUGS as readonly string[]).includes(s);

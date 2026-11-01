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

  /** Every guide, in GUIDE_SLUGS order (which is also the reading order inside a category). Guides that fail to load are left out. */
  async all(lang: HelpLang): Promise<LoadedGuide[]> {
    const r = await Promise.allSettled(GUIDE_SLUGS.map((s) => this.guide(s, lang)));
    return r.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []));
  }
}

export const isSlug = (s: string | null | undefined): s is GuideSlug => !!s && (GUIDE_SLUGS as readonly string[]).includes(s);

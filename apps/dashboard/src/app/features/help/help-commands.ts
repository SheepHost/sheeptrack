import { Injector } from '@angular/core';
import { BookOpen } from 'lucide-angular';
import { Command } from '../../ui/command-palette';
import { HelpLang } from './guide.model';
import { HelpCatalog } from './help.catalog';

/** Palette entries for every guide. Imported dynamically on first palette use, so the guides stay out of the initial bundle. */
export async function guideCommands(injector: Injector, lang: HelpLang, group: (category: string) => string, open: (slug: string) => void): Promise<Command[]> {
  const all = await injector.get(HelpCatalog).all(lang);
  return all.map(({ guide }) => ({ id: `help-${guide.slug}`, label: guide.title, group: group(guide.category), icon: BookOpen, run: () => open(guide.slug) }));
}

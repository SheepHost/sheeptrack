import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Facebook, Github, Globe, Instagram, Linkedin, LucideIconData, Mail, MessageCircle, Megaphone, MousePointerClick, Newspaper, Play, Search, Twitch, Twitter, Youtube } from 'lucide-angular';
import { Icon } from './icon';
import { SOURCE_TONE, SourceKey, sourceKey } from './source-icon.logic';

const ICONS: Record<SourceKey, LucideIconData> = {
  facebook: Facebook, instagram: Instagram, linkedin: Linkedin, youtube: Youtube, x: Twitter, reddit: MessageCircle, tiktok: Play, twitch: Twitch, github: Github,
  google: Search, search: Search, mail: Mail, news: Newspaper, direct: MousePointerClick, other: Globe,
};

/**
 * A traffic source (utm_source or referrer host) or a campaign, with a tinted icon chip. The text stays next to the icon,
 * so colour and shape are never the only signal. `campaign` swaps the network lookup for a megaphone.
 */
@Component({
  selector: 'st-source-icon',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="glyph" [style.--tone]="tone()"><st-icon [icon]="glyph()" [size]="14" /></span><span class="txt" [title]="label()">{{ label() }}</span>`,
  styles: `
    :host { display: inline-flex; align-items: center; gap: var(--sp-2); min-width: 0; max-width: 100%; }
    .glyph { display: inline-grid; place-items: center; flex: none; width: 24px; height: 24px; border-radius: var(--r-pill);
      color: color-mix(in srgb, var(--tone) 75%, var(--text)); background: color-mix(in srgb, var(--tone) 16%, transparent); }
    .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  `,
})
export class SourceIcon {
  readonly label = input.required<string>();
  readonly campaign = input(false);
  private readonly key = computed<SourceKey>(() => sourceKey(this.label()));
  protected readonly glyph = computed(() => (this.campaign() ? Megaphone : ICONS[this.key()]));
  protected readonly tone = computed(() => (this.campaign() ? 'var(--series-3)' : SOURCE_TONE[this.key()]));
}

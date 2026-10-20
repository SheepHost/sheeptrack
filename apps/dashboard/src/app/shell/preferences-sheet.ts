import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { I18n } from '../core/i18n';
import { Lang, Pref, Settings, Theme } from '../core/settings';
import { SegmentedControl } from '../ui/segmented-control';
import { Sheet } from '../ui/sheet';

/** User preferences. "Reduce animations" / "Reduce transparency" here win over the OS settings. */
@Component({
  selector: 'st-preferences-sheet',
  imports: [Sheet, SegmentedControl],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-sheet [(open)]="open" [title]="t('prefs.title')">
      <div class="rows">
        <div class="r"><span>{{ t('prefs.theme') }}</span>
          <st-segmented [label]="t('prefs.theme')" [options]="themes()" [value]="s.value().theme" (valueChange)="s.set({ theme: $any($event) })" /></div>
        <div class="r"><span>{{ t('prefs.motion') }}</span>
          <st-segmented [label]="t('prefs.motion')" [options]="prefs()" [value]="s.value().motion" (valueChange)="s.set({ motion: $any($event) })" /></div>
        <div class="r"><span>{{ t('prefs.transparency') }}</span>
          <st-segmented [label]="t('prefs.transparency')" [options]="prefs()" [value]="s.value().transparency" (valueChange)="s.set({ transparency: $any($event) })" /></div>
        <div class="r"><span>{{ t('prefs.language') }}</span>
          <st-segmented [label]="t('prefs.language')" [options]="langs" [value]="s.value().lang" (valueChange)="s.set({ lang: $any($event) })" /></div>
      </div>
    </st-sheet>
  `,
  styles: `.rows { display: grid; gap: var(--sp-4); } .r { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }`,
})
export class PreferencesSheet {
  readonly open = model(false);
  protected readonly s = inject(Settings);
  protected readonly t = inject(I18n).t;
  protected readonly langs: { value: Lang; label: string }[] = [{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }];
  protected readonly themes = computed(() => (['system', 'light', 'dark'] as Theme[]).map((v) => ({ value: v, label: this.t(`prefs.theme.${v}`) })));
  // "full" = animations / transparency forced on, whatever the OS says.
  protected readonly prefs = computed(() => (['system', 'reduce', 'full'] as Pref[]).map((v) => ({ value: v, label: this.t(`prefs.pref.${v}`) })));
}

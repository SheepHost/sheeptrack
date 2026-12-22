import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BannerText, ConsentApi, ConsentCategory, ConsentContent, ConsentSettings, ConsentState } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { focusFirstError, parseDecimal } from '../../core/forms';
import { warnOnUnsaved } from '../../core/unsaved';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Workspace } from '../../core/workspace';
import { Badge, Button, ConfirmSheet, EmptyState, Input, SegmentedControl, Skeleton, Toasts, Toggle } from '../../ui';
import { Sheet } from '../../ui/sheet';
import { ConsentPreview } from './consent-preview';
import { CATEGORY_KEYS, EXEMPT_MAX_EVENTS_DAYS, contrast, fixedDuration, isHex6, normalized, validateContent, withCategory } from './consent.model';
import { errorMessage } from '../analytics-shared/analysis';

const BUTTONS = ['accept_all', 'reject_all', 'customize', 'save', 'manage'] as const;
// Light defaults of the banner, as drawn by st-consent-preview (6-digit hex: <input type=color> and isHex6 need it).
const FALLBACK = { primary: '#007c80', background: '#ffffff', text: '#000000' };

@Component({
  selector: 'st-consent-editor',
  imports: [Badge, Button, ConfirmSheet, ConsentPreview, EmptyState, Input, NgTemplateOutlet, RouterLink, SegmentedControl, Sheet, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-skeleton [loading]="loading()" [lines]="8">
      @if (failed() || !c()) {
        <st-empty-state [title]="t('consent.loadError')" [description]="forbidden() ? t('consent.adminOnly') : ''">
          <button st-button type="button" (click)="load()">{{ t('consent.retry') }}</button></st-empty-state>
      } @else {
        @let cc = c()!;
        <div class="layout">
          <div class="stack form">
            <div class="card row bar">
              <st-badge [tone]="state()?.draft ? 'neutral' : 'success'">{{ status() }}</st-badge>
              <span class="small muted">{{ state()?.versions?.length === 1 ? t('consent.versions.one') : t('consent.versions', { n: state()?.versions?.length ?? 0 }) }}</span>
              <span class="grow"></span>
              <!-- one column (tablet, phone): the preview sits after a long form, so the sticky bar opens it in a sheet -->
              <button st-button class="peek" type="button" aria-haspopup="dialog" (click)="peek.set(true)">{{ t('consent.preview') }}</button>
              <button st-button type="button" [loading]="saving()" [disabled]="!dirty()" (click)="saveDraft()">{{ t('consent.saveDraft') }}</button>
              <button st-button variant="primary" type="button" [disabled]="!canPublish()" (click)="askPublish()">{{ t('consent.publish') }}</button>
            </div>
            @if (serverError(); as e) { <p class="err" role="alert">{{ e }}</p> }
            @if (unprotected()) {
              <section class="card stack notice-box" role="status" data-testid="no-banner">
                <h2>{{ t('consent.noBanner.title') }}</h2>
                <p class="small">{{ t('consent.noBanner.body') }}</p>
                <div class="row wrap">
                  <button st-button variant="primary" type="button" [disabled]="saving()" (click)="fix('banner')">{{ t('consent.noBanner.publish') }}</button>
                  <button st-button type="button" [disabled]="saving()" (click)="fix('strict')">{{ t('consent.noBanner.strict') }}</button>
                </div>
              </section>
            }

            <section class="card stack"><h2>{{ t('consent.section.behavior') }}</h2>
              <div class="row"><st-toggle [label]="t('consent.enabled')" [checked]="cc.settings.enabled" (checkedChange)="setSettings({ enabled: $event })" /> <span>{{ t('consent.enabled') }}</span></div>
              <st-segmented [label]="t('consent.regions')" [options]="regionOptions()" [value]="cc.settings.regions" (valueChange)="setSettings({ regions: $any($event) })" />
              <p class="small muted">{{ t('consent.regionsHint') }}</p>
              @if (cc.settings.enabled && cc.settings.regions === 'eu') { <p class="warn small" role="status">{{ t('consent.regionsNoReplay') }}</p> }
              <div class="row"><st-toggle [label]="t('consent.gpc')" [checked]="cc.settings.respect_gpc" (checkedChange)="setSettings({ respect_gpc: $event })" /> <span>{{ t('consent.gpc') }}</span></div>
              <p class="small muted">{{ t('consent.gpcHint') }}</p>
              <div class="row"><st-toggle [label]="t('consent.exempt')" [checked]="cc.settings.exempt_analytics" (checkedChange)="setSettings({ exempt_analytics: $event })" /> <span>{{ t('consent.exempt') }}</span></div>
              <p class="small muted">{{ t('consent.exemptHint') }}</p>
              <details class="exempt small"><summary>{{ t('consent.exempt.more') }}</summary>
                <ul><li>{{ t('consent.exempt.measured') }}</li><li>{{ t('consent.exempt.waits') }}</li><li>{{ t('consent.exempt.stops') }}</li><li>{{ t('consent.exempt.duties') }}</li></ul></details>
              @if (!cc.settings.enabled && !cc.settings.exempt_analytics) { <p class="warn small" role="status">{{ t('consent.offNoExempt') }}</p> }
              @if (cc.settings.exempt_analytics && longRetention(); as days) {
                <p class="warn small" role="status" data-testid="exempt-retention">{{ t('consent.exemptRetention', { days, max: exemptMax }) }}
                  <a [routerLink]="['/settings/project']">{{ t('consent.exemptRetentionLink') }}</a></p>
              }
              <st-input [label]="t('consent.validity')" inputmode="numeric" [value]="validity()" [error]="err('validity')" (valueChange)="setValidity($event)" />
            </section>

            <section class="card stack"><h2>{{ t('consent.section.categories') }}</h2>
              <p class="small muted">{{ t('consent.categoriesHint') }}</p>
              @for (k of keys; track k) {
                <div class="row cat">
                  <st-toggle [label]="t('consent.cat.' + k)" [checked]="has(k)" [disabled]="k === 'necessary'" (checkedChange)="toggleCat(k, $event)" />
                  <span class="grow">{{ t('consent.cat.' + k) }}</span>
                  @if (has(k) && k !== 'necessary') {
                    <label class="row small"><st-toggle [label]="t('consent.required')" [checked]="isRequired(k)" (checkedChange)="setRequired(k, $event)" /> {{ t('consent.required') }}</label>
                  }
                </div>
              }
            </section>

            <section class="card stack"><h2>{{ t('consent.section.texts') }}</h2>
              <st-segmented [label]="t('consent.language')" [options]="langs" [(value)]="lang" />
              @let tx = text();
              @for (f of fields; track f) {
                @if (f === 'body') {
                  <label class="stack"><span class="small">{{ t('consent.text.' + f) }}</span>
                    <textarea class="f" rows="5" [value]="tx[f]" (input)="setText({ body: $any($event.target).value })"></textarea></label>
                  @if (err('texts.' + lang() + '.' + f); as e) { <p class="err small" role="alert">{{ e }}</p> }
                  <p class="small muted">{{ t('consent.bodyHint') }}</p>
                  @if (fixedDuration(tx.body)) { <p class="warn small" role="status" data-testid="fixed-duration">{{ t('consent.bodyFixedDuration') }}</p> }
                } @else {
                  <st-input [label]="t('consent.text.' + f)" [value]="tx[f]" [error]="err('texts.' + lang() + '.' + f)" (valueChange)="setField(f, $event)" />
                }
              }
              @for (b of buttons; track b) { <st-input [label]="t('consent.text.' + b)" [value]="tx[b]" [error]="err('texts.' + lang() + '.' + b)" (valueChange)="setField(b, $event)" /> }
              @if (cc.settings.exempt_analytics) {
                <st-input [label]="t('consent.text.refuse_measurement')" [value]="tx.refuse_measurement ?? ''" [placeholder]="t('consent.text.refuseDefault')"
                  [error]="err('texts.' + lang() + '.refuse_measurement')" (valueChange)="setText({ refuse_measurement: $event || undefined })" />
              }
              <h3>{{ t('consent.text.categories') }}</h3>
              @for (cat of cc.categories; track cat.key) {
                <div class="stack">
                  <st-input [label]="t('consent.cat.' + cat.key)" [value]="tx.categories[cat.key]?.label ?? ''" (valueChange)="setCatText(cat.key, { label: $event })" />
                  <st-input [label]="t('consent.catDescription', { c: t('consent.cat.' + cat.key) })" [value]="tx.categories[cat.key]?.description ?? ''"
                    [error]="err('texts.' + lang() + '.categories.' + cat.key)" (valueChange)="setCatText(cat.key, { description: $event })" />
                </div>
              }
            </section>

            <section class="card stack"><h2>{{ t('consent.section.style') }}</h2>
              <p class="muted small">{{ t('consent.styleAuto') }}</p>
              <div class="grid-cards">
                @for (k of colorKeys; track k) {
                  <div class="color">
                    <st-input [label]="t('consent.color.' + k)" [value]="cc.settings.style[k] ?? ''" [placeholder]="fallback[k]" [error]="err('style.' + k)" (valueChange)="setColor(k, $event)" />
                    <input type="color" [attr.aria-label]="t('consent.color.' + k)" [value]="hex(cc.settings.style[k], fallback[k])" (input)="setColor(k, $any($event.target).value)" />
                  </div>
                }
              </div>
              @if (lowContrast()) { <p class="warn small" role="status">{{ t('consent.contrast', { r: lowContrast()! }) }}</p> }
              <st-input [label]="t('consent.font')" [value]="cc.settings.style.font ?? ''" [error]="err('style.font')" (valueChange)="setStyle({ font: $event || undefined })" placeholder="system-ui, sans-serif" />
              <st-input [label]="t('consent.logo')" type="url" [value]="cc.settings.style.logo_url ?? ''" [error]="err('style.logo')" (valueChange)="setStyle({ logo_url: $event || undefined })" placeholder="https://" />
              <st-segmented [label]="t('consent.position')" [options]="positions()" [value]="cc.settings.style.position ?? 'bottom'" (valueChange)="setStyle({ position: $any($event) })" />
            </section>
          </div>

          <aside class="preview card stack" [attr.aria-label]="t('consent.preview')">
            <h2>{{ t('consent.preview') }}</h2>
            <!-- one preview in the page at a time: its checkboxes carry ids -->
            @if (!peek()) { <ng-container [ngTemplateOutlet]="pv" [ngTemplateOutletContext]="{ $implicit: cc }" /> }
          </aside>
        </div>
        <st-sheet [(open)]="peek" [title]="t('consent.preview')">
          @if (peek()) { <div class="stack"><ng-container [ngTemplateOutlet]="pv" [ngTemplateOutletContext]="{ $implicit: cc }" /></div> }
        </st-sheet>
      }
      <ng-template #pv let-cc>
        <div class="row">
          <st-segmented [label]="t('consent.language')" [options]="langs" [(value)]="lang" />
          <st-segmented [label]="t('consent.theme')" [options]="themes()" [(value)]="theme" />
          <st-segmented [label]="t('consent.step')" [options]="steps()" [(value)]="step" />
        </div>
        <st-consent-preview [content]="cc" [lang]="lang()" [dark]="theme() === 'dark'" [expanded]="step() === 'prefs'" />
      </ng-template>
    </st-skeleton>
    <st-confirm-sheet [(open)]="confirmPublish" [title]="t('consent.publishTitle')" [message]="t('consent.publishMsg', { v: state()?.working?.version ?? 0 })" [confirmLabel]="t('consent.publish')" (confirmed)="publish()" />
  `,
  styles: `
    .exempt summary { cursor: pointer; display: flex; align-items: center; min-height: var(--hit); font-weight: 560; } .exempt ul { margin: 0; padding-left: 1.2em; display: grid; gap: var(--sp-2); color: var(--text-2); max-width: 70ch; }
    /* Two columns follow the width the editor really has (sidebar included), not the viewport */
    :host { display: block; container-type: inline-size; } :host([hidden]) { display: none; }
    .layout { display: grid; gap: var(--sp-5); grid-template-columns: minmax(0, 1fr); align-items: start; }
    @container (min-width: 880px) {
      .layout { grid-template-columns: minmax(0, 1fr) minmax(320px, 400px); }
      .preview { position: sticky; top: calc(var(--toolbar-h) + var(--sp-4)); }
      .peek { display: none; }
    }
    .bar { position: sticky; top: calc(var(--toolbar-h) + var(--sp-2)); z-index: 5; } .grow { flex: 1; }
    .err { color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); } .warn { color: var(--warning-text); }
    /* the swatch lines up with the box of its field (label line + gap), an error under the field moves nothing */
    .color { display: flex; gap: var(--sp-2); align-items: start; } .color input[type=color] { margin-top: calc(var(--fs-13) * var(--lh-13) + var(--sp-2)); } .color st-input { flex: 1; min-width: 0; }
    .color input[type=color] { width: var(--hit); height: var(--hit); padding: 2px; border: 1px solid var(--border-strong); border-radius: var(--r-control); background: var(--control-bg); cursor: pointer; }
    .cat { padding: var(--sp-1) 0; border-bottom: 1px solid var(--border); }
    .notice-box { border-color: var(--warning-text); } .wrap { flex-wrap: wrap; gap: var(--sp-2); }
  `,
})
export class ConsentEditor {
  readonly projectId = input.required<string>();
  private readonly api = inject(ConsentApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  private readonly ws = inject(Workspace);
  protected readonly exemptMax = EXEMPT_MAX_EVENTS_DAYS;
  protected readonly fixedDuration = fixedDuration;
  protected readonly t = this.i18n.t;
  protected readonly keys = CATEGORY_KEYS;
  protected readonly fields = ['title', 'body'] as const;
  protected readonly buttons = BUTTONS;
  protected readonly colorKeys = ['primary', 'background', 'text'] as const;
  protected readonly fallback = FALLBACK;
  protected readonly langs = [{ value: 'en', label: 'EN' }, { value: 'fr', label: 'FR' }];
  protected readonly state = signal<ConsentState | null>(null);
  protected readonly c = signal<ConsentContent | null>(null);
  private baseline = '';
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly forbidden = signal(false);
  protected readonly saving = signal(false);
  protected readonly serverError = signal('');
  protected readonly confirmPublish = signal(false);
  /** Language of the texts being edited and previewed: starts on the one of the interface. */
  protected readonly lang = signal<string>(this.i18n.lang());
  /** The validity as typed: an emptied field stays empty instead of turning into 0. */
  protected readonly validity = signal('');
  protected readonly theme = signal('light');
  protected readonly step = signal('first');
  /** The preview sheet, for the one-column layout. */
  protected readonly peek = signal(false);

  protected readonly dirty = computed(() => !!this.c() && normalized(this.c()!) !== this.baseline);
  protected readonly errors = computed(() => (this.c() ? validateContent(this.c()!) : {}));
  protected readonly canPublish = computed(() => !Object.keys(this.errors()).length && (this.dirty() || !!this.state()?.draft) && !this.saving());
  protected readonly regionOptions = computed(() => [{ value: 'eu', label: this.t('consent.region.eu') }, { value: 'always', label: this.t('consent.region.always') }]);
  protected readonly positions = computed(() => ['bottom', 'bottom-left', 'center'].map((v) => ({ value: v, label: this.t('consent.pos.' + v) })));
  protected readonly themes = computed(() => [{ value: 'light', label: this.t('consent.theme.light') }, { value: 'dark', label: this.t('consent.theme.dark') }]);
  protected readonly steps = computed(() => [{ value: 'first', label: this.t('consent.step.first') }, { value: 'prefs', label: this.t('consent.step.prefs') }]);
  protected readonly status = computed(() => {
    const s = this.state();
    return s?.draft ? this.t('consent.status.draft', { v: s.draft.version }) : s?.published ? this.t('consent.status.published', { v: s.published.version }) : this.t('consent.status.none');
  });
  protected readonly text = computed<BannerText>(() => this.c()?.texts[this.lang()] ?? { title: '', body: '', accept_all: '', reject_all: '', customize: '', save: '', manage: '', categories: {} });
  /**
   * What visitors get today (the published config, not the form): no banner, and no strict measurement either, so visitors in the EU
   * are measured without having consented. Nothing published at all counts too.
   */
  protected readonly unprotected = computed(() => {
    const s = this.state();
    if (!s) return false;
    const st = s.published?.settings;
    return !s.published || (st?.enabled === false && st.exempt_analytics !== true);
  });
  /** The project's event retention when it is above what exempt measurement allows (it is not shortened: said, with the way out). */
  protected readonly longRetention = computed(() => {
    const p = this.ws.project();
    return p && p.id === this.projectId() && p.retentionEventsDays > EXEMPT_MAX_EVENTS_DAYS ? p.retentionEventsDays : null;
  });
  protected readonly lowContrast = computed(() => {
    const st = this.c()?.settings.style, r = contrast(st?.text, st?.background);
    return r !== null && r < 4.5 ? r.toFixed(1) : null;
  });

  constructor() {
    warnOnUnsaved(() => this.dirty());
    effect(() => { this.projectId(); untracked(() => void this.load()); });
  }

  protected async load(): Promise<void> {
    const id = this.projectId(), stale = () => id !== this.projectId(); // a late answer for project A must never be saved into B
    this.loading.set(true); this.failed.set(false); this.forbidden.set(false); this.serverError.set('');
    try { const s = await firstValueFrom(this.api.get(id)); if (!stale()) this.adopt(s); }
    catch (e) { if (!stale()) { this.failed.set(true); this.forbidden.set(e instanceof HttpErrorResponse && e.status === 403); } } finally { if (!stale()) this.loading.set(false); }
  }

  private adopt(s: ConsentState): void {
    this.state.set(s);
    const { version: _v, ...content } = s.working;
    this.c.set(structuredClone(content)); this.baseline = normalized(content); this.validity.set(String(content.settings.validity_days));
  }

  private edit(fn: (c: ConsentContent) => ConsentContent): void { this.c.update((c) => (c ? fn(c) : c)); }
  protected setSettings(p: Partial<ConsentSettings>) { this.edit((c) => ({ ...c, settings: { ...c.settings, ...p } })); }
  protected setValidity(v: string) { this.validity.set(v); this.setSettings({ validity_days: parseDecimal(v) }); }
  protected setStyle(p: Partial<ConsentSettings['style']>) { this.edit((c) => ({ ...c, settings: { ...c.settings, style: pruned({ ...c.settings.style, ...p }) } })); }
  protected setText(p: Partial<BannerText>) { this.edit((c) => ({ ...c, texts: { ...c.texts, [this.lang()]: { ...this.text(), ...p } } })); }
  protected setField(f: string, v: string) { this.setText({ [f]: v }); }
  protected setColor(k: 'primary' | 'background' | 'text', v: string) { this.setStyle({ [k]: v || undefined }); }
  protected setCatText(k: ConsentCategory, p: Partial<{ label: string; description: string }>) {
    const cur = this.text().categories[k] ?? { label: '', description: '' };
    this.setText({ categories: { ...this.text().categories, [k]: { ...cur, ...p } } });
  }
  protected has(k: ConsentCategory): boolean { return !!this.c()?.categories.some((x) => x.key === k); }
  protected isRequired(k: ConsentCategory): boolean { return !!this.c()?.categories.find((x) => x.key === k)?.required; }
  protected toggleCat(k: ConsentCategory, on: boolean) { this.edit((c) => withCategory(c, k, on)); }
  protected setRequired(k: ConsentCategory, required: boolean) { this.edit((c) => ({ ...c, categories: c.categories.map((x) => (x.key === k ? { ...x, required } : x)) })); }
  protected hex(v: string | undefined, fb: string): string { return isHex6(v) ? v! : fb; }
  protected err(path: string): string { const e = this.errors()[path]; return e ? this.t('consent.err.' + e) : ''; }

  protected async saveDraft(): Promise<boolean> {
    if (Object.keys(this.errors()).length) { this.toasts.show(this.t('consent.invalid'), 'error'); this.showError(); return false; }
    this.saving.set(true); this.serverError.set('');
    try {
      await firstValueFrom(this.api.save(this.projectId(), this.c()!));
      this.adopt(await firstValueFrom(this.api.get(this.projectId())));
      this.toasts.show(this.t('consent.draftSaved'), 'success');
      return true;
    } catch (e) { this.serverError.set(errorMessage(e, this.t('consent.saveFailed'))); return false; } finally { this.saving.set(false); }
  }

  /** The form is several screens long: goes to the first field in error, in the other language if only its texts are wrong. */
  private showError(): void {
    const langs = Object.keys(this.errors()).map((k) => /^texts\.(\w+)/.exec(k)?.[1]);
    if (langs.every((l) => l && l !== this.lang())) this.lang.set(langs[0]!);
    afterNextRender(() => focusFirstError(this.host), { injector: this.injector });
  }

  /** The two ways out of "no banner, no strict measurement": both are published at once (after the confirmation). */
  protected fix(way: 'banner' | 'strict'): void {
    this.setSettings(way === 'banner' ? { enabled: true } : { exempt_analytics: true });
    this.askPublish();
  }

  protected askPublish(): void {
    if (Object.keys(this.errors()).length) this.toasts.show(this.t('consent.invalid'), 'error'); else this.confirmPublish.set(true);
  }

  protected async publish(): Promise<void> {
    if (this.dirty() && !(await this.saveDraft())) return;
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.publish(this.projectId()));
      this.adopt(await firstValueFrom(this.api.get(this.projectId())));
      this.toasts.show(this.t('consent.published'), 'success');
    } catch (e) { this.serverError.set(errorMessage(e, this.t('consent.saveFailed'))); } finally { this.saving.set(false); }
  }
}

const pruned = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T;

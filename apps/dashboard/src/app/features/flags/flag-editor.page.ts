import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, Injector, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Plus, Trash2 } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { CohortLite, FlagResult, FlagRow, FlagsApi } from '../../core/api-product';
import { focusFirstError } from '../../core/forms';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { warnOnUnsaved } from '../../core/unsaved';
import { Workspace } from '../../core/workspace';
import { Gone } from '../analytics-shared/gone';
import { deniedText } from '../observe/denied';
import { BackLink, Badge, Button, ConfirmSheet, DetailHead, EmptyState, Icon, Input, SegmentedControl, Select, Skeleton, Toasts, Toggle } from '../../ui';
import { FlagHistory } from './flag-history';
import { FlagRules } from './flag-rules';
import { FlagForm, FormErrors, canWriteFlag, emptyForm, formToWrite, reachPreview, rowToForm, serverErrorField, inUseDetails } from './flag.model';
import { patchAt, removeAt } from '../../core/list';

@Component({
  selector: 'st-flag-editor-page',
  imports: [BackLink, Badge, Button, ConfirmSheet, DetailHead, EmptyState, FlagHistory, FlagRules, Gone, Icon, Input, SegmentedControl, Select, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <st-back-link link="/flags" [query]="filters.params()" [label]="t('flags.title')" />
      @if (missing()) { <st-gone link="/flags" [query]="filters.params()" /> } @else {
      <st-detail-head>
        <h1>{{ isNew() ? t('flags.new') : form().key }}</h1>
        @if (!isNew()) { <div dh-actions><st-segmented [label]="t('flags.title')" [options]="tabs()" [(value)]="tab" /></div> }
        @if (row(); as r) {
          <p dh-meta>
            <st-badge>{{ r.environment }}</st-badge>
            @if (r.serverOnly) { <st-badge [title]="t('flags.serverOnlyHint')">server_only</st-badge> }
            @if (r.name) { <span>{{ r.name }}</span> }
          </p>
        }
      </st-detail-head>

      <st-skeleton [loading]="loading()" [lines]="8">
        @if (failed()) {
          <st-empty-state [title]="t('flags.loadError')"><button st-button type="button" (click)="load()">{{ t('flags.retry') }}</button></st-empty-state>
        } @else if (tab() === 'history' && row()) {
          <st-flag-history [projectId]="project()!" [flag]="row()!" [cohorts]="cohorts()" [canWrite]="canWrite()" (rolledBack)="applyRow($event)" />
        } @else {
          <!-- st-skeleton is display:block, so the page gap does not reach these blocks: this wrapper spaces them -->
          <div class="stack body">
          @if (!canWrite()) { <p class="notice small" role="status">{{ readOnlyText() }}</p> }
          @if (errors()['']; as g) { <p class="err" role="alert">{{ g }}</p> }
          <form class="stack" (submit)="$event.preventDefault(); save()" novalidate>
            <!-- read-only for this role: every field, not only Save -->
            <fieldset class="stack bare" [disabled]="!canWrite()">
            <section class="card stack"><h2>{{ t('flags.section.general') }}</h2>
              <div class="grid-cards">
                <!-- the key is what the SDKs ask for: it cannot change once the flag exists -->
                <fieldset class="bare" [disabled]="!isNew()"><st-input [label]="t('flags.key')" [value]="form().key" [error]="err('key')" (valueChange)="set({ key: $event })" [required]="true" autocomplete="off" /></fieldset>
                <st-input [label]="t('flags.name')" [value]="form().name" (valueChange)="set({ name: $event })" />
                @if (isNew()) { <st-select [label]="t('flags.env')" [options]="envOptions" [value]="form().environment" (valueChange)="set({ environment: $any($event) })" /> }
              </div>
              <st-input [label]="t('flags.description')" [value]="form().description" (valueChange)="set({ description: $event })" />
              <div class="row"><st-toggle [label]="t('flags.active')" [checked]="form().active" (checkedChange)="set({ active: $event })" [disabled]="!canWrite()" /> <span>{{ t('flags.active') }}</span></div>
            </section>

            <section class="card stack"><h2>{{ t('flags.section.rollout') }}</h2>
              <label class="range"><span class="small">{{ t('flags.rollout') }}</span>
                <span class="row"><input type="range" min="0" max="100" step="1" [value]="form().rollout" (input)="set({ rollout: +$any($event.target).value })" [attr.aria-label]="t('flags.rollout')" />
                  <output class="num mono">{{ form().rollout }}{{ i18n.pctSign() }}</output></span></label>
              @if (err('rollout'); as e) { <p class="err small" role="alert">{{ e }}</p> }
              <p class="small muted">{{ t('flags.rolloutHint') }}</p>
            </section>

            <section class="card stack"><h2>{{ t('flags.section.rules') }}</h2>
              <p class="small muted">{{ t('flags.rulesHint') }}</p>
              <st-flag-rules [groups]="form().groups" (groupsChange)="set({ groups: $event })" [variants]="form().variants" [cohorts]="cohorts()" [errors]="errors()" />
            </section>

            <section class="card stack"><h2>{{ t('flags.section.variants') }}</h2>
              <p class="small muted">{{ t('flags.variantsHint') }}</p>
              @for (v of form().variants; track $index; let i = $index) {
                <div class="vrow">
                  <st-input [label]="t('flags.variantKey')" [value]="v.key" (valueChange)="setVariant(i, { key: $event })" />
                  <st-input [label]="t('flags.weight')" inputmode="decimal" [value]="v.weight" (valueChange)="setVariant(i, { weight: $event })" />
                  <button st-button variant="ghost" size="sm" type="button" [attr.aria-label]="t('flags.removeVariant')" (click)="removeVariant(i)"><st-icon [icon]="trash" [size]="16" /></button>
                </div>
              }
              @if (err('variants'); as e) { <p class="err small" role="alert">{{ e }}</p> }
              <div class="row">
                <button st-button size="sm" type="button" (click)="addVariant()"><st-icon [icon]="plus" [size]="16" /> {{ t('flags.addVariant') }}</button>
                @if (form().variants.length > 1) { <button st-button size="sm" variant="ghost" type="button" (click)="equalize()">{{ t('flags.equalize') }}</button> }
              </div>
              <h3>{{ t('flags.payloads') }}</h3>
              @for (p of form().payloads; track $index; let i = $index) {
                <div class="stack">
                  <div class="prow">
                    <st-input [label]="t('flags.payloadKey')" [value]="p.key" (valueChange)="setPayload(i, { key: $event })" />
                    <button st-button variant="ghost" size="sm" type="button" [attr.aria-label]="t('flags.removePayload')" (click)="removePayload(i)"><st-icon [icon]="trash" [size]="16" /></button>
                  </div>
                  <label class="stack"><span class="small">{{ t('flags.payloadJson') }}</span>
                    <textarea class="f mono" rows="4" spellcheck="false" [value]="p.json" (input)="setPayload(i, { json: $any($event.target).value })"></textarea></label>
                  @if (err('payloads.' + i); as e) { <p class="err small" role="alert">{{ e }}</p> }
                </div>
              }
              <div><button st-button size="sm" type="button" (click)="addPayload()"><st-icon [icon]="plus" [size]="16" /> {{ t('flags.addPayload') }}</button></div>
            </section>

            <section class="card stack"><h2>{{ t('flags.section.schedule') }}</h2>
              <div class="grid-cards">
                <label class="stack"><span class="small">{{ t('flags.scheduleOn') }}</span><input class="f" type="datetime-local" [value]="form().scheduleOn" (input)="set({ scheduleOn: $any($event.target).value })" /></label>
                <label class="stack"><span class="small">{{ t('flags.scheduleOff') }}</span><input class="f" type="datetime-local" [value]="form().scheduleOff" (input)="set({ scheduleOff: $any($event.target).value })" /></label>
                <st-select [label]="t('flags.dependsOn')" [options]="depOptions()" [value]="form().dependsOn" (valueChange)="set({ dependsOn: $event })" />
              </div>
              @if (err('scheduleOff') || err('dependsOn'); as e) { <p class="err small" role="alert">{{ e }}</p> }
            </section>
            </fieldset>

            <div class="actions row">
              <button st-button variant="primary" type="submit" [loading]="saving()" [disabled]="!canWrite() || (!dirty() && !isNew())">{{ t('flags.save') }}</button>
              @if (!isNew() && canWrite()) { <button st-button variant="danger" type="button" (click)="del.set(true)">{{ t('flags.delete') }}</button> }
            </div>
          </form>

          <!-- the preview calls POST /evaluate, which needs a member that can manage flags -->
          @if (!isNew() && ws.can('manage_flags')) {
            <section class="card stack"><h2>{{ t('flags.section.preview') }}</h2>
              <p class="small muted">{{ t('flags.previewHint') }} @if (dirty()) { <strong>{{ t('flags.previewDirty') }}</strong> }</p>
              <div class="grid-cards">
                <st-input [label]="t('flags.distinctId')" [(value)]="distinctId" />
                <label class="stack"><span class="small">{{ t('flags.properties') }}</span><textarea class="f mono" rows="3" spellcheck="false" [value]="props()" (input)="props.set($any($event.target).value)"></textarea></label>
              </div>
              <div class="row">
                <button st-button type="button" [loading]="evaluating()" (click)="evaluate()">{{ t('flags.evaluate') }}</button>
                @if (evalError(); as e) { <span class="err small" role="alert">{{ e }}</span> }
                @if (result(); as r) {
                  <st-badge [tone]="r.enabled ? 'success' : 'neutral'">{{ r.enabled ? t('flags.included') : t('flags.excluded') }}</st-badge>
                  @if (r.variant) { <st-badge tone="primary">{{ r.variant }}</st-badge> }
                  @if (r.payload !== undefined) { <code>{{ json(r.payload) }}</code> }
                }
              </div>
              <ul class="reach">
                @for (r of reach(); track $index) {
                  <li><span class="small">{{ t('flags.reach', { n: $index + 1, p: r.percent }) }}</span>
                    <span class="bar" aria-hidden="true"><i [style.transform]="'scaleX(' + r.percent / 100 + ')'"></i></span>
                    @if (r.variants.length) { <span class="small muted mono">@for (v of r.variants; track v.key) { {{ v.key }} {{ v.percent }}{{ i18n.pctSign() }} · }</span> }</li>
                }
              </ul>
            </section>
          }
          </div>
        }
      </st-skeleton>
      }
    </div>
    <st-confirm-sheet [(open)]="confirmSave" [title]="t('flags.prodSaveTitle')" [message]="t('flags.prodSaveMsg', { key: form().key })" [confirmLabel]="t('flags.save')" [requireText]="form().key" (confirmed)="submit()" />
    <st-confirm-sheet [(open)]="del" [title]="t('flags.deleteTitle')" [message]="t('flags.deleteMsg', { key: form().key })" [danger]="true" [confirmLabel]="t('flags.delete')" [requireText]="form().key" (confirmed)="remove()" />
  `,
  styles: `
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .err { color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }
    .range input { flex: 1; accent-color: var(--primary); min-height: var(--hit); } .range .row { flex-wrap: nowrap; } output { min-width: 5ch; text-align: right; }
    .actions { justify-content: flex-start; }
    .body { gap: var(--sp-5); }
    .bare { border: 0; padding: 0; margin: 0; min-width: 0; }
    .bare:disabled { --control-bg: transparent; --border-strong: var(--border); } /* fields that cannot be edited lose their box, the text keeps its contrast */
    /* key, weight and remove stay on one line, even on a phone (a weight is at most 3 digits) */
    .vrow, .prow { display: grid; grid-template-columns: minmax(0, 24rem) 6.5rem auto; gap: var(--sp-2); align-items: end; justify-content: start; }
    .prow { grid-template-columns: minmax(0, 24rem) auto; }
    @media (max-width: 480px) {
      .vrow, .prow { grid-template-columns: minmax(0, 1fr) 5.5rem auto; justify-content: stretch; }
      .prow { grid-template-columns: minmax(0, 1fr) auto; }
      .vrow + .vrow { border-top: 1px solid var(--border); padding-top: var(--sp-3); }
    }
    .reach { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); }
    .reach li { display: grid; gap: var(--sp-1); }
    .bar { display: block; height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
    .bar i { display: block; height: 100%; background: var(--primary); transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
    code { background: var(--surface-2); padding: 2px var(--sp-2); border-radius: 6px; overflow-wrap: anywhere; }
  `,
})
export class FlagEditorPage {
  /** Route param: a flag id or `new`. */
  readonly id = input.required<string>();
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(FlagsApi);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly plus = Plus;
  protected readonly trash = Trash2;
  protected readonly envOptions = [{ value: 'dev', label: 'dev' }, { value: 'prod', label: 'prod' }];

  protected readonly project = computed(() => this.filters.value().project);
  protected readonly isNew = computed(() => this.id() === 'new');
  protected readonly form = signal<FlagForm>(emptyForm());
  private baseline = JSON.stringify(emptyForm());
  protected readonly row = signal<FlagRow | null>(null);
  protected readonly errors = signal<FormErrors>({});
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  /** The flag does not exist (any more). */
  protected readonly missing = signal(false);
  protected readonly saving = signal(false);
  protected readonly tab = signal('edit');
  protected readonly cohorts = signal<CohortLite[]>([]);
  protected readonly siblings = signal<FlagRow[]>([]);
  protected readonly confirmSave = signal(false);
  protected readonly del = signal(false);
  protected readonly distinctId = signal('user-1');
  protected readonly props = signal('{\n  "country": "FR"\n}');
  protected readonly result = signal<FlagResult | null>(null);
  protected readonly evalError = signal('');
  protected readonly evaluating = signal(false);

  protected readonly dirty = computed(() => JSON.stringify(this.form()) !== this.baseline);
  protected readonly canWrite = computed(() => canWriteFlag(this.ws.role(), this.form().environment) && this.ws.can('manage_flags'));
  /** Read-only because the custom role took manage_flags away (not because of the environment). */
  protected readonly readOnlyText = computed(() => canWriteFlag(this.ws.role(), 'dev') && !this.ws.can('manage_flags') ? deniedText(this.t, this.ws.restriction(), 'manage_flags') : this.t('flags.readOnly'));
  protected readonly reach = computed(() => reachPreview(this.form()));
  protected readonly tabs = computed(() => [{ value: 'edit', label: this.t('flags.tab.edit') }, { value: 'history', label: this.t('flags.tab.history') }]);
  protected readonly depOptions = computed(() => [
    { value: '', label: '-' },
    ...this.siblings().filter((f) => f.environment === this.form().environment && f.key !== this.form().key).map((f) => ({ value: f.key, label: f.key })),
  ]);

  constructor() {
    warnOnUnsaved(() => JSON.stringify(this.form()) !== this.baseline);
    effect(() => { this.id(); const p = this.project(); if (p) untracked(() => void this.load()); });
  }

  /** Bumped on every load (flag or project change): an answer for a flag that is no longer the one on screen is dropped, never written into the form. */
  private gen = 0;

  protected async load(): Promise<void> {
    const p = this.project();
    if (!p) return;
    const gen = ++this.gen, id = this.id();
    this.loading.set(true); this.failed.set(false); this.missing.set(false); this.errors.set({}); this.result.set(null);
    try {
      const [siblings, cohorts] = await Promise.all([this.api.listAll(p, {}).then((r) => r.rows), firstValueFrom(this.api.cohorts(p)).catch(() => [] as CohortLite[])]);
      if (gen !== this.gen) return;
      this.siblings.set(siblings); this.cohorts.set(cohorts);
      if (id === 'new') this.reset(emptyForm(this.filters.value().env === 'prod' ? 'prod' : 'dev'), null);
      else { const r = await firstValueFrom(this.api.get(p, id)); if (gen !== this.gen) return; this.reset(rowToForm(r), r); }
    } catch (e) { if (gen === this.gen) (e instanceof HttpErrorResponse && e.status === 404 ? this.missing : this.failed).set(true); } finally { if (gen === this.gen) this.loading.set(false); }
  }

  private reset(f: FlagForm, r: FlagRow | null): void { this.form.set(f); this.baseline = JSON.stringify(f); this.row.set(r); }
  protected applyRow(r: FlagRow): void { this.reset(rowToForm(r), r); this.tab.set('edit'); this.errors.set({}); }

  protected set(p: Partial<FlagForm>): void { this.form.update((f) => ({ ...f, ...p })); }
  protected setVariant(i: number, p: Partial<{ key: string; weight: string }>) { this.form.update((f) => ({ ...f, variants: patchAt(f.variants, i, p) })); }
  protected addVariant() { this.form.update((f) => ({ ...f, variants: [...f.variants, { key: f.variants.length ? '' : 'control', weight: '0' }] })); }
  protected removeVariant(i: number) {
    // Groups forced onto the removed variant (and its payload) would be refused by the server with an error the form cannot show: clean them here.
    this.form.update((f) => {
      const gone = f.variants[i]?.key;
      return { ...f, variants: removeAt(f.variants, i),
        groups: gone ? f.groups.map((g) => (g.variant === gone ? { ...g, variant: '' } : g)) : f.groups,
        payloads: gone ? f.payloads.filter((p) => p.key.trim() !== gone) : f.payloads };
    });
  }
  protected equalize() {
    this.form.update((f) => {
      const n = f.variants.length, base = Math.floor((100 / n) * 100) / 100;
      return { ...f, variants: f.variants.map((v, i) => ({ ...v, weight: String(i === n - 1 ? Math.round((100 - base * (n - 1)) * 100) / 100 : base) })) };
    });
  }
  protected setPayload(i: number, p: Partial<{ key: string; json: string }>) { this.form.update((f) => ({ ...f, payloads: patchAt(f.payloads, i, p) })); }
  protected addPayload() { this.form.update((f) => ({ ...f, payloads: [...f.payloads, { key: f.variants[0]?.key || 'true', json: '{}' }] })); }
  protected removePayload(i: number) { this.form.update((f) => ({ ...f, payloads: removeAt(f.payloads, i) })); }

  protected err(path: string): string {
    const e = this.errors()[path];
    if (!e) return '';
    const k = this.t('flags.err.' + e);
    return k === 'flags.err.' + e ? e : k;
  }
  protected json(v: unknown): string { return JSON.stringify(v); }

  protected save(): void {
    const { errors } = formToWrite(this.form());
    this.errors.set(errors);
    if (Object.keys(errors).length) { this.toasts.show(this.t('flags.invalid'), 'error'); this.showError(); return; }
    if (this.form().environment === 'prod') this.confirmSave.set(true); else void this.submit();
  }

  protected async submit(): Promise<void> {
    const p = this.project(), f = this.form();
    if (!p || this.saving() || this.loading()) return;
    const { write } = formToWrite(f);
    const gen = this.gen, id = this.id();
    this.saving.set(true); this.errors.set({});
    try {
      if (id === 'new') {
        const r = await firstValueFrom(this.api.create(p, { ...write, key: f.key, environment: f.environment }));
        this.toasts.show(this.t('flags.created'), 'success');
        if (gen !== this.gen) return; // the user went to another flag meanwhile: the created one is not the one on screen
        this.baseline = JSON.stringify(f);
        await this.router.navigate(['/flags', r.id], { queryParams: this.filters.params(), replaceUrl: true });
      } else {
        const r = await firstValueFrom(this.api.update(p, id, { ...write, expectedVersion: this.row()?.version }));
        this.toasts.show(this.t('flags.saved'), 'success');
        if (gen === this.gen) this.reset(rowToForm(r), r);
      }
    } catch (e) { if (gen === this.gen) this.failure(e); } finally { this.saving.set(false); }
  }

  /** The form is several screens long: the first field in error (or the message at the top) is brought into view. */
  private showError(): void { afterNextRender(() => focusFirstError(this.host), { injector: this.injector }); }

  private failure(e: unknown): void {
    if (e instanceof HttpErrorResponse && e.status === 400) {
      const raw = e.error?.message, msgs: string[] = Array.isArray(raw) ? raw : [String(raw ?? '')];
      const out: FormErrors = {};
      for (const m of msgs) { const { path, text } = serverErrorField(m); out[path] = text; }
      // Whatever field the message maps to, the user must see that the save was refused (some paths have no input to show it).
      out[''] ||= msgs.join(' · ');
      this.errors.set(out); this.showError();
    } else if (e instanceof HttpErrorResponse && e.status === 409) { this.errors.set({ '': this.t('flags.conflict') }); this.showError(); }
    else this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'flags.forbidden' : 'flags.saveFailed'), 'error');
  }

  protected async remove(): Promise<void> {
    const p = this.project();
    if (!p) return;
    this.errors.set({}); // a refusal of a previous attempt must not stay on screen next to the new outcome
    try {
      await firstValueFrom(this.api.remove(p, this.id()));
      this.toasts.show(this.t('flags.deleted'), 'success');
      await this.router.navigate(['/flags'], { queryParams: this.filters.params() });
    } catch (e) {
      const inUse = e instanceof HttpErrorResponse && e.status === 409 ? inUseDetails(e.error) : null;
      if (inUse) {
        // Still referenced: say by what, so the user can fix it (the editor stays open, the message is at the top of the form).
        const parts = [
          inUse.flags.length ? this.t('flags.inUseFlags', { list: inUse.flags.join(', ') }) : '',
          inUse.experiments.length ? this.t('flags.inUseExperiments', { list: inUse.experiments.join(', ') }) : '',
        ].filter(Boolean);
        this.errors.set({ '': `${this.t('flags.inUse', { key: this.form().key })} ${parts.join(' ')}` });
        window.scrollTo({ top: 0 });
      } else this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'flags.forbidden' : 'flags.saveFailed'), 'error');
    }
  }

  protected async evaluate(): Promise<void> {
    const p = this.project();
    if (!p) return;
    let properties: unknown;
    try { properties = JSON.parse(this.props().trim() || '{}'); } catch { properties = null; }
    // The server wants an object: a number, a list or null would come back as a 400 about something the user did not type.
    if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) { this.result.set(null); this.evalError.set(this.t('flags.err.json')); return; }
    if (!this.distinctId() || this.distinctId().length > 200) { this.result.set(null); this.evalError.set(this.t('flags.err.distinctId')); return; }
    this.evalError.set(''); this.result.set(null); this.evaluating.set(true);
    try { this.result.set(await firstValueFrom(this.api.evaluate(p, this.id(), this.distinctId(), properties as Record<string, unknown>))); }
    catch (e) {
      // The preview is throttled per user id: say when to retry (the server's own text is in English). Any other failure
      // must not look like a result ("excluded"): nothing is shown but the error.
      const wait = e instanceof HttpErrorResponse && e.status === 429 ? Number(e.error?.retryAfter) : 0;
      this.evalError.set(wait > 0 ? this.t('flags.evalThrottled', { n: Math.ceil(wait) }) : this.t('flags.evalFailed'));
    } finally { this.evaluating.set(false); }
  }
}

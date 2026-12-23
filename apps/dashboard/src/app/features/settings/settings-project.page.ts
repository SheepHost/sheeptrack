import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { warnOnUnsaved } from '../../core/unsaved';
import { LOG_LEVELS, LogLevel, Project, ProjectPatch } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Button, ConfirmSheet, Input, SegmentedControl, Skeleton, Toasts, Toggle } from '../../ui';
import { Select } from '../../ui/select';
import { SettingsApi } from './settings.api';
import { diffPatch, fromPercent, isSelectorList, nameProblem, parseLines, parseOrigins, parseParentOrigins, toPercent } from './settings.logic';
import { Textarea } from './textarea';
import { SettingsNoProject } from './no-project';
import { SettingsRetention } from './settings-retention';
import { SettingsGithub } from './settings-github';
import { SettingsRevenue } from './settings-revenue';

const DEFAULT_LEVELS: LogLevel[] = ['warn', 'error'];
/** Stored value for the console levels: left absent while it matches the SDK default, so an untouched project stays untouched. */
function consoleSetting(saved: LogLevel[] | false | undefined, on: LogLevel[]): LogLevel[] | false | undefined {
  if (saved === undefined && on.join() === DEFAULT_LEVELS.join()) return undefined;
  return on.length ? on : false;
}

/** Stored value: left absent while nothing is saved and the value equals the default (same rule as the console levels). */
function optionalSetting<T>(saved: T | undefined, value: T, fallback: T): T | undefined {
  return saved === undefined && JSON.stringify(value) === JSON.stringify(fallback) ? undefined : value;
}

const ZONES = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC', 'Europe/Paris'];

@Component({
  selector: 'st-settings-project-page',
  imports: [SettingsNoProject, SettingsRetention, SettingsRevenue, SettingsGithub, Button, ConfirmSheet, Input, SegmentedControl, Select, Skeleton, Textarea, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!project() && !ws.loading()) {
        <st-settings-no-project />
      } @else {
        <st-skeleton [loading]="ws.loading() && !project()" [lines]="8">
          <div class="sections">
          <form class="sections" (submit)="save($event)" novalidate>
            @if (!canEdit()) { <p class="muted" role="status">{{ t('settings.readOnly') }}</p> }
            <fieldset class="sections all" [disabled]="!canEdit()">
            <section class="card stack">
              <h2>{{ t('settings.general') }}</h2>
              <st-input [label]="t('projects.name')" [required]="true" [(value)]="name" [error]="nameError()" />
              <st-textarea [label]="t('projects.origins')" [(value)]="origins" [rows]="3" placeholder="https://www.example.com&#10;https://*.example.com"
                [hint]="t('settings.originsHint')" [error]="originsError()" />
              <st-textarea [label]="t('settings.appIds')" [(value)]="appIds" [rows]="2" placeholder="com.example.app" [hint]="t('settings.appIdsHint')" />
              <div class="grid2">
                <st-select [label]="t('settings.timezone')" [options]="zones" [(value)]="timezone" />
                <div class="stack"><span class="lbl">{{ t('settings.envDefault') }}</span><st-segmented [label]="t('settings.envDefault')" [options]="envs" [(value)]="env" /></div>
              </div>
            </section>

            <section class="card stack">
              <h2>{{ t('settings.sampling') }}</h2>
              <div class="grid2">
                <st-input [label]="t('settings.eventRate')" inputmode="decimal" [(value)]="eventRate" [error]="rateError(eventRate())" />
                <st-input [label]="t('settings.sessionRate')" inputmode="decimal" [(value)]="sessionRate" [error]="rateError(sessionRate())" />
              </div>
            </section>

            <section class="card stack">
              <h2>{{ t('settings.replay') }}</h2>
              <label class="row"><st-toggle [label]="t('settings.replayEnabled')" [(checked)]="replayOn" /> {{ t('settings.replayEnabled') }}</label>
              <div class="stack" [class.off]="!replayOn()">
                <label class="row"><st-toggle [label]="t('settings.replayLive')" [(checked)]="replayLive" /> {{ t('settings.replayLive') }}</label>
                <p class="muted small">{{ t('settings.replayLiveHint') }}</p>
                <st-input [label]="t('settings.replayRate')" inputmode="decimal" [(value)]="replayRate" [error]="rateError(replayRate())" />
                <label class="row"><st-toggle [label]="t('settings.maskInputs')" [(checked)]="maskInputs" /> {{ t('settings.maskInputs') }}</label>
                <st-input [label]="t('settings.blockSelector')" [(value)]="blockSelector" [error]="selectorError()" />
                <p class="muted small">{{ t('settings.maskHint') }}</p>
                <fieldset class="levels">
                  <legend class="lbl">{{ t('settings.consoleLevels') }}</legend>
                  @for (l of levels; track l) {
                    <label class="row"><st-toggle [label]="l" [checked]="consoleOn().includes(l)" (checkedChange)="setLevel(l, $event)" /> <code>console.{{ l }}</code></label>
                  }
                  <p class="muted small">{{ t('settings.consoleHint') }}</p>
                </fieldset>
                <label class="row"><st-toggle [label]="t('settings.replayCanvas')" [(checked)]="replayCanvas" /> {{ t('settings.replayCanvas') }}</label>
                <p class="muted small">{{ t('settings.replayCanvasHint') }}</p>
                <label class="row"><st-toggle [label]="t('settings.replayIframes')" [(checked)]="replayIframes" /> {{ t('settings.replayIframes') }}</label>
                <p class="muted small">{{ t('settings.replayIframesHint') }}</p>
                @if (replayIframes()) { <st-input [label]="t('settings.iframeParents')" placeholder="https://www.example.com" [(value)]="iframeParents" [error]="parentsError()" /> }
              </div>
            </section>

            </fieldset>
            @if (canEdit()) { <div class="row bar">
              <button st-button type="button" [disabled]="!changed() || busy()" (click)="reset()">{{ t('settings.reset') }}</button>
              <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!dirty()">{{ t('settings.save') }}</button>
            </div> }
          </form>

          <st-settings-retention />

          @if (canEdit()) {
            <st-settings-revenue />
            <st-settings-github />
            <section class="card stack">
              <h2>{{ t('settings.danger') }}</h2>
              <p class="muted small">{{ t('settings.deleteHint') }}</p>
              <div class="row"><button st-button variant="danger" type="button" (click)="deleting.set(true)">{{ t('settings.delete') }}</button></div>
            </section>
          }
          </div>
        </st-skeleton>
      }
    </div>
    <st-confirm-sheet [(open)]="deleting" [title]="t('settings.delete')" [message]="t('settings.deleteConfirm', { name: project()?.name ?? '' })"
      [requireText]="project()?.name ?? ''" [danger]="true" [confirmLabel]="t('settings.delete')" (confirmed)="remove()" />
  `,
  styles: `
    .grid2 { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: start; }
    .lbl { font-size: var(--fs-13); font-weight: 560; }
    .off { opacity: .5; pointer-events: none; transition: opacity var(--dur-fast) var(--ease); }
    .bar { justify-content: flex-end; }
    .all { border: 0; margin: 0; padding: 0; min-width: 0; }
    .levels { border: 0; margin: 0; padding: 0; display: grid; gap: var(--sp-2); } legend { padding: 0; }
    .sections { display: grid; gap: var(--sp-5); grid-template-columns: minmax(0, 1fr); } /* the cards sit inside the skeleton, outside the page grid */
  `,
})
export class SettingsProjectPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly settingsApi = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  private readonly filters = inject(GlobalFilters);
  protected readonly t = inject(I18n).t;
  protected readonly zones = ZONES.map((z) => ({ value: z, label: z }));
  protected readonly envs = [{ value: 'prod', label: 'prod' }, { value: 'dev', label: 'dev' }];
  protected readonly project = this.ws.project;
  /** Admin whose custom role (if any) kept manage_project. */
  protected readonly canEdit = computed(() => this.ws.isAdmin() && this.ws.can('manage_project'));

  protected readonly name = signal('');
  protected readonly origins = signal('');
  protected readonly appIds = signal('');
  protected readonly timezone = signal('UTC');
  protected readonly env = signal('prod');
  protected readonly eventRate = signal('100');
  protected readonly sessionRate = signal('100');
  protected readonly replayOn = signal(true);
  protected readonly replayLive = signal(true);
  protected readonly replayRate = signal('100');
  protected readonly maskInputs = signal(true);
  protected readonly blockSelector = signal('');
  protected readonly levels = LOG_LEVELS;
  /** Console levels captured by the web SDK (project setting, FR: replay debugging). */
  protected readonly consoleOn = signal<LogLevel[]>(DEFAULT_LEVELS);
  protected readonly replayCanvas = signal(false);
  protected readonly replayIframes = signal(false);
  protected readonly iframeParents = signal('');
  protected readonly busy = signal(false);
  protected readonly deleting = signal(false);

  protected readonly nameError = computed(() => nameProblem(this.t, this.name()));
  protected readonly originsError = computed(() => {
    const { invalid } = parseOrigins(this.origins());
    return invalid.length ? this.t('settings.originsInvalid', { list: invalid.join(', ') }) : '';
  });
  /** Only while the field is shown: a hidden field must not block the save. */
  protected readonly parentsError = computed(() => {
    const { invalid } = parseParentOrigins(this.iframeParents());
    return this.replayIframes() && invalid.length ? this.t('settings.iframeParentsInvalid', { list: invalid.join(', ') }) : '';
  });
  protected readonly selectorError = computed(() => { const s = this.blockSelector().trim(); return s && !isSelectorList(s) ? this.t('settings.blockSelectorInvalid') : ''; });
  protected rateError(v: string): string { return fromPercent(v) === null ? this.t('settings.percentInvalid') : ''; }

  /** The PATCH body the form currently describes, or null when a field is invalid. */
  private readonly next = computed<ProjectPatch | null>(() => {
    const p = this.project();
    if (!p || this.nameError() || this.originsError() || this.parentsError() || this.selectorError()) return null;
    const rates = [fromPercent(this.eventRate()), fromPercent(this.sessionRate()), fromPercent(this.replayRate())];
    if (rates.includes(null)) return null;
    const saved = p.settings.replay, parents = parseParentOrigins(this.iframeParents()).origins;
    const savedMask = p.settings.replay?.mask;
    const mask = { ...savedMask, all_inputs: optionalSetting(savedMask?.all_inputs, this.maskInputs(), true), block_selector: this.blockSelector().trim() || undefined };
    // Nothing saved and everything at its default: leave the keys out, so an untouched form is not seen as a change.
    const maskEmpty = savedMask === undefined && Object.values(mask).every((v) => v === undefined);
    const replay = { ...saved, enabled: optionalSetting(saved?.enabled, this.replayOn(), true), live: optionalSetting(saved?.live, this.replayLive(), true), canvas: optionalSetting(saved?.canvas, this.replayCanvas(), false), cross_origin_iframes: optionalSetting(saved?.cross_origin_iframes, this.replayIframes(), false), iframe_parent_origins: optionalSetting(saved?.iframe_parent_origins, parents, []), mask: maskEmpty ? undefined : mask, console: consoleSetting(p.settings.replay?.console, this.consoleOn()) };
    const replayEmpty = saved === undefined && Object.values(replay).every((v) => v === undefined);
    return {
      name: this.name().trim(), allowedOrigins: parseOrigins(this.origins()).origins, allowedAppIds: parseLines(this.appIds()), timezone: this.timezone(),
      environmentDefault: this.env() as 'prod' | 'dev', eventSampleRate: rates[0]!, sessionSampleRate: rates[1]!, replaySampleRate: rates[2]!,
      settings: replayEmpty ? p.settings : { ...p.settings, replay },
    };
  });
  protected readonly patch = computed(() => { const p = this.project(), n = this.next(); return p && n ? diffPatch(p, n) : null; });
  protected readonly dirty = computed(() => !!this.patch() && Object.keys(this.patch()!).length > 0);
  /** The fields as typed, and as they were loaded: with an invalid field there is no patch to compare. */
  private readonly typed = computed(() => JSON.stringify([this.name(), this.origins(), this.appIds(), this.timezone(), this.env(), this.eventRate(), this.sessionRate(), this.replayRate(),
    this.replayOn(), this.replayLive(), this.maskInputs(), this.blockSelector(), this.replayCanvas(), this.replayIframes(), this.iframeParents(), this.consoleOn()]));
  private readonly loaded = signal('');
  /** Something to lose: a valid change, or an edit that is not valid yet. */
  protected readonly changed = computed(() => !!this.project() && (this.patch() ? this.dirty() : this.typed() !== this.loaded()));

  constructor() {
    warnOnUnsaved(() => this.changed());
    // Both sections of the page refresh the project on save: keep the other section's unsaved edits.
    let shown = '';
    effect(() => { const p = this.project(); if (p) untracked(() => { if (p.id !== shown || !this.changed()) this.load(p); shown = p.id; }); });
  }

  private load(p: Project): void {
    this.name.set(p.name); this.origins.set(p.allowedOrigins.join('\n')); this.appIds.set(p.allowedAppIds.join('\n'));
    this.timezone.set(p.timezone); this.env.set(p.environmentDefault);
    this.eventRate.set(toPercent(p.eventSampleRate)); this.sessionRate.set(toPercent(p.sessionSampleRate)); this.replayRate.set(toPercent(p.replaySampleRate));
    this.replayOn.set(p.settings.replay?.enabled !== false); this.replayLive.set(p.settings.replay?.live !== false); this.maskInputs.set(p.settings.replay?.mask?.all_inputs !== false);
    this.blockSelector.set(p.settings.replay?.mask?.block_selector ?? '');
    this.replayCanvas.set(p.settings.replay?.canvas === true); this.replayIframes.set(p.settings.replay?.cross_origin_iframes === true);
    this.iframeParents.set((p.settings.replay?.iframe_parent_origins ?? []).join(', '));
    const c = p.settings.replay?.console;
    this.consoleOn.set(c === false ? [] : c ?? DEFAULT_LEVELS);
    this.loaded.set(this.typed());
  }

  protected setLevel(l: LogLevel, on: boolean): void {
    this.consoleOn.update((v) => LOG_LEVELS.filter((x) => (x === l ? on : v.includes(x))));
  }

  protected reset(): void { const p = this.project(); if (p) this.load(p); }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.project(), patch = this.patch();
    if (!p || !patch || !this.dirty() || this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.update(p.id, patch));
      await this.ws.refresh({ silent: true });
      this.toasts.show(this.t('settings.saved'), 'success');
    } catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); } finally { this.busy.set(false); }
  }

  protected async remove(): Promise<void> {
    const p = this.project();
    if (!p) return;
    try {
      await firstValueFrom(this.settingsApi.deleteProject(p.id));
    } catch { this.toasts.show(this.t('settings.deleteFailed'), 'error'); return; }
    // The project is gone: a failure of the follow-up steps must not read as "could not delete".
    this.toasts.show(this.t('settings.deleted'), 'success');
    await this.ws.dropProject(p.id).catch(() => undefined);
    await this.router.navigate(['/projects'], { queryParams: this.filters.params() }).catch(() => undefined);
  }
}

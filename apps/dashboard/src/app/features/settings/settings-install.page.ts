import { DestroyRef, ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { RouterLink } from '@angular/router';
import { ProjectsApi } from '../../core/api';
import { Badge, Button, Input, Skeleton, Toasts } from '../../ui';
import { Select } from '../../ui/select';
import { SettingsApi } from './settings.api';
import { FRAMEWORKS, FirstEvent, Framework, NO_CODE_STEPS, agentPrompts, firstEvent, hasEvents, siteOrigin, snippetFor } from './settings.logic';
import { HelpLink } from '../help/help-link';
import { SettingsNoProject } from './no-project';
import { SettingsCustomDomain } from './settings-custom-domain';

type Probe = 'waiting' | 'received' | 'unavailable' | 'gaveUp';
const POLL_MS = 3000, GIVE_UP_MS = 15 * 60_000;

/** UC1: copy the snippet for your stack, then watch "first events received" flip live (light poll, paused when the tab is hidden). */
@Component({
  selector: 'st-settings-install-page',
  imports: [HelpLink, SettingsNoProject, SettingsCustomDomain, Badge, Button, Input, RouterLink, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!project()) {
        <st-settings-no-project />
      } @else {
        <section class="card stack" aria-labelledby="step-origins">
          <h2 id="step-origins" class="step"><span class="n" [class.done]="origins().length > 0" aria-hidden="true">1</span>{{ t('install.origins.title') }}</h2>
          @if (origins().length) {
            <p class="muted small">{{ t('install.origins.ok') }}</p>
            <ul class="chips" role="list">@for (o of origins(); track o) { <li><code>{{ o }}</code></li> }</ul>
          } @else {
            <p class="warn small" role="status">{{ t('install.origins.none') }}</p>
          }
          @if (ws.isAdmin() && ws.can('manage_project')) {
            <form class="row add" (submit)="addOrigin($event)" novalidate>
              <st-input class="grow" [label]="t('install.origins.add')" inputmode="url" placeholder="www.example.com" [(value)]="site" [error]="siteError()" />
              <button st-button type="submit" [loading]="saving()" [disabled]="!site().trim()">{{ t('install.origins.addBtn') }}</button>
            </form>
          } @else if (!origins().length) {
            <p class="muted small">{{ t('install.origins.askAdmin') }}</p>
          }
        </section>

        <section class="card stack" aria-labelledby="step-install">
          <div class="row tight"><h2 id="step-install" class="step"><span class="n" [class.done]="probe() === 'received'" aria-hidden="true">2</span>{{ t('install.title') }}</h2><st-help-link view="settings/install" /></div>
          <p class="muted small">{{ t('install.hint') }}</p>
          <st-select class="stack-pick" [label]="t('install.stack')" [options]="options()" [(value)]="fw" />
          <st-skeleton [loading]="!host()" [lines]="4">
            <pre class="code snippet" tabindex="0"><code>{{ code() }}</code></pre>
          </st-skeleton>
          <div class="row">
            <button st-button variant="primary" type="button" [disabled]="!host()" (click)="toasts.copy(code(), 'projects.copied')">{{ t('install.copy') }}</button>
            @if (!steps().length) { <button st-button type="button" [disabled]="!host()" (click)="toasts.copy(prompts()[0].text, 'install.promptCopied')">{{ t('install.copyPrompt') }}</button> }
            <button st-button type="button" [disabled]="!host()" (click)="toasts.copy(message(), 'install.messageCopied')">{{ t('install.copyMessage') }}</button>
          </div>
          <p class="muted small">{{ t(steps().length ? 'install.copyHintNoCode' : 'install.copyHint') }}</p>
          @if (steps().length) {
            <h3 id="install-steps">{{ t('install.where') }}</h3>
            <ol class="steps small" aria-labelledby="install-steps">@for (s of steps(); track $index) { <li>{{ s }}</li> }</ol>
            <p class="small note">{{ t('install.note.' + fw()) }}</p>
          }
        </section>

        <section class="card stack" aria-labelledby="step-verify" aria-live="polite">
          <h2 id="step-verify" class="step"><span class="n" [class.done]="probe() === 'received'" aria-hidden="true">3</span>{{ t('install.verify') }}</h2>
          @switch (probe()) {
            @case ('received') {
              <div class="row"><st-badge tone="success">{{ t('install.received') }}</st-badge><span class="muted small">{{ t('install.receivedHint') }}</span></div>
              @if (first(); as e) {
                <dl class="first">
                  <dt>{{ t('install.first.name') }}</dt><dd><code>{{ e.name }}</code></dd>
                  @if (e.url) { <dt>{{ t('install.first.url') }}</dt><dd class="wrap">{{ e.url }}</dd> }
                  @if (e.ts) { <dt>{{ t('install.first.time') }}</dt><dd>{{ i18n.date(e.ts) }}</dd> }
                  @if (e.device) { <dt>{{ t('install.first.device') }}</dt><dd>{{ e.device }}</dd> }
                </dl>
              }
              <div class="row"><a st-button variant="primary" routerLink="/overview" queryParamsHandling="merge">{{ t('install.next.overview') }}</a></div>
              <h3>{{ t('install.next.title') }}</h3>
              <ul class="next" role="list">
                @for (n of next; track n.key) {
                  <li><a [routerLink]="n.link" queryParamsHandling="merge"><strong>{{ t('install.next.' + n.key) }}</strong><span class="muted small">{{ t('install.next.' + n.key + 'Hint') }}</span></a></li>
                }
              </ul>
            }
            @case ('unavailable') { <p class="muted small">{{ t('install.unavailable') }}</p> }
            @default {
              @if (probe() === 'gaveUp') {
                <p class="warn small" role="status">{{ t('install.gaveUp') }}</p>
                <div class="row"><button st-button type="button" (click)="recheck()">{{ t('install.recheck') }}</button></div>
              } @else {
                <div class="row"><span class="pulse" aria-hidden="true"></span><span>{{ t('install.waiting') }}</span></div>
                <p class="muted small">{{ t('install.waitingHint') }}</p>
              }
              <details class="trouble" [open]="probe() === 'gaveUp'">
                <summary>{{ t('install.trouble.title') }}</summary>
                <ul class="small">
                  <li>{{ t('install.trouble.consent') }}</li>
                  <li>{{ t('install.trouble.origin') }}</li>
                  <li>{{ t('install.trouble.network') }}</li>
                  <li>{{ t('install.trouble.blocker') }}</li>
                  <li>{{ t('install.trouble.doctor') }} <code class="wrap">{{ doctorCmd() }}</code></li>
                </ul>
              </details>
            }
          }
        </section>

        <section class="card stack" aria-labelledby="agent-prompts">
          <div class="row tight">
            <h2 id="agent-prompts">{{ t('install.agent.title') }}</h2>
            @if (host()) { <a class="small" [href]="docsHost() + '/llms.txt'" target="_blank" rel="noopener">llms.txt</a> }
          </div>
          <p class="muted small">{{ t('install.agent.hint') }}</p>
          <ul class="prompts" role="list">
            @for (pr of prompts().slice(1); track pr.id) {
              <li class="stack">
                <div class="row between">
                  <div><strong>{{ t('install.agent.' + pr.id) }}</strong><p class="muted small">{{ t('install.agent.' + pr.id + 'Hint') }}</p></div>
                  <button st-button type="button" [disabled]="!host()" (click)="toasts.copy(pr.text, 'projects.copied')">{{ t('install.agent.copy') }}</button>
                </div>
                <details><summary class="small">{{ t('install.agent.show') }}</summary><pre class="code" tabindex="0"><code>{{ pr.text }}</code></pre></details>
              </li>
            }
          </ul>
        </section>

        <st-settings-custom-domain [projectId]="project()!.id" [admin]="ws.isAdmin() && ws.can('manage_project')" (changed)="reloadSnippet()" />
      }
    </div>
  `,
  styles: `
    .card { min-width: 0; grid-template-columns: minmax(0, 1fr); } .stack-pick { justify-self: start; min-width: min(100%, 18rem); }
    .steps { margin: 0; padding-left: 1.4em; display: grid; gap: var(--sp-2); overflow-wrap: anywhere; } .note { margin: 0; padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-control); }
    .step { display: flex; align-items: center; gap: var(--sp-2); }
    .n { display: inline-grid; place-items: center; flex: none; width: 1.5rem; height: 1.5rem; border-radius: 50%; border: 1px solid var(--border-strong); font-size: var(--fs-13); font-variant-numeric: tabular-nums; }
    .n.done { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    .chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sp-2); }
    .chips code { padding: 2px var(--sp-2); border-radius: var(--r-control); background: var(--surface-2); }
    .warn { color: var(--warning); font-weight: 560; }
    /* the button lines up with the field, under the label, whether or not an error shows below */
    .add { align-items: start; flex-wrap: nowrap; } .add .grow { flex: 1 1 16rem; min-width: 0; } .add button { flex: none; margin-top: calc(var(--fs-14) * var(--lh-14) + var(--sp-2)); }
    .prompts { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .prompts > li { padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-control); min-width: 0; }
    /* the copy button always stays on the right of the text, whatever its length */
    .prompts .between { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-3); align-items: start; } .prompts p { margin: 0; }
    /* prompts and the one-line tag wrap: read whole, without a sideways scroll */
    .prompts .code, .snippet.code { white-space: pre-wrap; overflow-wrap: anywhere; }
    .prompts summary { cursor: pointer; display: flex; align-items: center; min-height: var(--hit); }
    .next { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr)); }
    .next a { display: grid; gap: var(--sp-1); padding: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-control); text-decoration: none; color: var(--text); }
    .next a:hover { background: var(--surface-2); }
    .first { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--sp-1) var(--sp-4); margin: 0; font-size: var(--fs-13); }
    .first dt { color: var(--text-2); } .first dd { margin: 0; min-width: 0; }
    .trouble summary { cursor: pointer; display: flex; align-items: center; min-height: var(--hit); font-weight: 560; }
    .trouble ul { margin: 0; padding-left: 1.2em; display: grid; gap: var(--sp-2); } .wrap { overflow-wrap: anywhere; }
    .code { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; white-space: pre; }
    .pulse { width: 10px; height: 10px; border-radius: 50%; background: var(--primary-text); animation: st-pulse 1.6s ease-in-out infinite; }
    @keyframes st-pulse { 50% { opacity: .25; transform: scale(.7); } }
    /* Reduced motion: a still dot (the keyframes are scoped to this component, so the global motion tokens cannot switch them off). */
    :host-context(:root[data-motion='reduce']) .pulse { animation: none; }
    @media (prefers-reduced-motion: reduce) { :host-context(:root:not([data-motion='full'])) .pulse { animation: none; } }
  `,
})
export class SettingsInstallPage {
  protected readonly ws = inject(Workspace);
  private readonly projects = inject(ProjectsApi);
  private readonly api = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly project = this.ws.project;
  /** The first event received, shown as proof that the install works. */
  protected readonly first = signal<FirstEvent | null>(null);
  private readonly attempt = signal(0); // "Check again" after giving up restarts the poll
  protected readonly fw = signal<string>('html');
  /** Where the SDK sends: the instance, or the project's active custom tracking domain. */
  protected readonly host = signal('');
  /** The instance itself (llms.txt, the dashboard), whatever the SDK host is. */
  protected readonly docsHost = signal('');
  protected readonly probe = signal<Probe>('waiting');
  protected readonly options = computed(() => FRAMEWORKS.map((f) => ({ value: f, label: this.t('install.fw.' + f) })));
  /** The numbered steps of a no-code choice, empty for the others. */
  protected readonly steps = computed(() => Array.from({ length: NO_CODE_STEPS[this.fw() as Framework] ?? 0 }, (_, i) => this.t(`install.steps.${this.fw()}.${i + 1}`)));
  protected readonly code = computed(() => snippetFor(this.fw() as Framework, this.project()?.publicKey ?? '', this.host()));
  protected readonly origins = computed(() => this.project()?.allowedOrigins ?? []);
  protected readonly site = signal('');
  protected readonly saving = signal(false);
  protected readonly siteError = computed(() => (this.site().trim() && !siteOrigin(this.site()) ? this.t('projects.siteInvalid') : ''));
  protected readonly doctorCmd = computed(() => `curl "${this.host()}/i/v1/doctor?key=${this.project()?.publicKey ?? ''}&origin=${this.origins()[0] ?? 'https://www.example.com'}"`);
  /** After the first event: where most people go next, each with its own guide or screen. */
  protected readonly next = [
    { key: 'events', link: '/help/evenements-personnalises' }, { key: 'funnels', link: '/funnels' }, { key: 'consent', link: '/settings/consent' },
  ];
  /** For the person who has access to the site's code, when that is someone else. */
  protected readonly message = computed(() => {
    const guide = `${this.docsHost() || this.host()}/llms.txt`;
    // A mobile app has no web address, security header or web diagnosis.
    if (this.fw() === 'android') return this.t('install.messageApp', { app: this.project()?.name ?? '', code: this.code(), guide });
    const steps = this.steps().map((s, i) => `${i + 1}. ${s}`);
    const where = steps.length ? `\n\n${this.t('install.where')}\n${steps.join('\n')}\n\n${this.t('install.note.' + this.fw())}` : '';
    return this.t('install.message', { site: this.origins()[0] ?? this.project()?.name ?? '', code: this.code() + where, host: this.host(), doctor: this.doctorCmd(), guide });
  });
  protected readonly prompts = computed(() => agentPrompts(this.project()?.publicKey ?? '', this.host(), this.docsHost() || this.host()));

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;
    inject(DestroyRef).onDestroy(() => { run++; clearTimeout(timer); });
    effect(() => {
      const p = this.project();
      this.attempt();
      if (!p) return;
      const id = ++run, started = Date.now(), personal = this.ws.can('view_personal_data');
      untracked(() => {
        this.probe.set('waiting'); this.host.set(''); this.docsHost.set(''); this.first.set(null);
        this.loadSnippet(p.id, () => id === run);
        const tick = async () => {
          if (id !== run) return;
          if (!document.hidden) {
            try {
              const body = await firstValueFrom(personal ? this.api.events(p.id) : this.api.eventNames(p.id));
              if (hasEvents(body)) { if (id === run) { this.first.set(personal ? firstEvent(body) : null); this.probe.set('received'); } return; }
            } catch (e) { if ((e as { status?: number }).status === 404) { if (id === run) this.probe.set('unavailable'); return; } }
          }
          if (Date.now() - started < GIVE_UP_MS) timer = setTimeout(tick, POLL_MS);
          else if (id === run) this.probe.set('gaveUp');
        };
        clearTimeout(timer); void tick();
      });
    });
  }

  protected recheck(): void { this.attempt.update((n) => n + 1); }

  /** The instance's public URL (and the custom domain, when active) come from the server, so the snippet is right behind a proxy. */
  private loadSnippet(projectId: string, current: () => boolean): void {
    firstValueFrom(this.api.snippet(projectId)).then(
      (s) => { if (current()) { this.host.set(s.host); this.docsHost.set(s.instanceHost ?? s.host); } },
      () => { if (current()) { this.host.set(location.origin); this.docsHost.set(location.origin); } },
    );
  }

  /** A custom domain turned active or went away: the snippet changes host. */
  protected reloadSnippet(): void {
    const p = this.project();
    if (p) this.loadSnippet(p.id, () => this.project()?.id === p.id);
  }

  /** Step 1 inline: the most common reason nothing arrives is a missing allowed origin. */
  protected async addOrigin(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.project(), o = siteOrigin(this.site());
    if (!p || !o || this.saving()) return;
    this.saving.set(true);
    try {
      await firstValueFrom(this.projects.update(p.id, { allowedOrigins: [...new Set([...p.allowedOrigins, o])] }));
      await this.ws.refresh({ silent: true });
      this.site.set('');
      this.toasts.show(this.t('install.origins.added', { origin: o }), 'success');
    } catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); } finally { this.saving.set(false); }
  }

}

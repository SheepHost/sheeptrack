import { DestroyRef, ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, SegmentedControl, Skeleton, Toasts } from '../../ui';
import { SettingsApi } from './settings.api';
import { FRAMEWORKS, Framework, agentPrompt, hasEvents, snippetFor } from './settings.logic';
import { HelpLink } from '../help/help-link';
import { SettingsNoProject } from './no-project';

type Probe = 'waiting' | 'received' | 'unavailable';
const POLL_MS = 3000, GIVE_UP_MS = 15 * 60_000;

/** UC1: copy the snippet for your stack, then watch "first events received" flip live (light poll, paused when the tab is hidden). */
@Component({
  selector: 'st-settings-install-page',
  imports: [HelpLink, SettingsNoProject, Badge, Button, SegmentedControl, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!project()) {
        <st-settings-no-project />
      } @else {
        <section class="card stack">
          <div class="row tight"><h2>{{ t('install.title') }}</h2><st-help-link view="settings/install" /></div>
          <p class="muted small">{{ t('install.hint') }}</p>
          <div class="scroll"><st-segmented [label]="t('install.stack')" [options]="options()" [(value)]="fw" /></div>
          <st-skeleton [loading]="!host()" [lines]="4">
            <pre class="code" tabindex="0"><code>{{ code() }}</code></pre>
          </st-skeleton>
          <div class="row"><button st-button variant="primary" type="button" [disabled]="!host()" (click)="copy(code())">{{ t('install.copy') }}</button></div>
        </section>

        <section class="card stack">
          <h2>{{ t('install.agent.title') }}</h2>
          <p class="muted small">{{ t('install.agent.hint') }}</p>
          <div class="row">
            <button st-button type="button" [disabled]="!host()" (click)="copy(prompt())">{{ t('install.agent.copy') }}</button>
            @if (host()) { <a class="small" [href]="host() + '/llms.txt'" target="_blank" rel="noopener">llms.txt</a> }
          </div>
        </section>

        <section class="card stack" aria-live="polite">
          <h2>{{ t('install.verify') }}</h2>
          @switch (probe()) {
            @case ('received') { <div class="row"><st-badge tone="success">{{ t('install.received') }}</st-badge><span class="muted small">{{ t('install.receivedHint') }}</span></div> }
            @case ('unavailable') { <p class="muted small">{{ t('install.unavailable') }}</p> }
            @default { <div class="row"><span class="pulse" aria-hidden="true"></span><span>{{ t('install.waiting') }}</span></div><p class="muted small">{{ t('install.waitingHint') }}</p> }
          }
        </section>
      }
    </div>
  `,
  styles: `
    .card { min-width: 0; grid-template-columns: minmax(0, 1fr); } .scroll { overflow-x: auto; }
    .code { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; white-space: pre; }
    .pulse { width: 10px; height: 10px; border-radius: 50%; background: var(--primary-text); animation: st-pulse 1.6s ease-in-out infinite; }
    @keyframes st-pulse { 50% { opacity: .25; transform: scale(.7); } }
  `,
})
export class SettingsInstallPage {
  private readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly project = this.ws.project;
  protected readonly fw = signal<string>('html');
  protected readonly host = signal('');
  protected readonly probe = signal<Probe>('waiting');
  protected readonly options = computed(() => FRAMEWORKS.map((f) => ({ value: f, label: this.t('install.fw.' + f) })));
  protected readonly code = computed(() => snippetFor(this.fw() as Framework, this.project()?.publicKey ?? '', this.host()));
  protected readonly prompt = computed(() => agentPrompt(this.project()?.publicKey ?? '', this.host()));

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;
    inject(DestroyRef).onDestroy(() => { run++; clearTimeout(timer); });
    effect(() => {
      const p = this.project();
      if (!p) return;
      const id = ++run, started = Date.now();
      untracked(() => {
        this.probe.set('waiting'); this.host.set('');
        // The instance's public URL comes from the server so the snippet is right behind a proxy.
        firstValueFrom(this.api.snippet(p.id)).then((s) => id === run && this.host.set(s.host), () => id === run && this.host.set(location.origin));
        const tick = async () => {
          if (id !== run) return;
          if (!document.hidden) {
            try {
              if (hasEvents(await firstValueFrom(this.api.events(p.id)))) { if (id === run) this.probe.set('received'); return; }
            } catch (e) { if ((e as { status?: number }).status === 404) { if (id === run) this.probe.set('unavailable'); return; } }
          }
          if (Date.now() - started < GIVE_UP_MS) timer = setTimeout(tick, POLL_MS);
        };
        clearTimeout(timer); void tick();
      });
    });
  }

  protected async copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); this.toasts.show(this.t('projects.copied'), 'success'); } catch { this.toasts.show(this.t('projects.copyFailed'), 'error'); }
  }
}

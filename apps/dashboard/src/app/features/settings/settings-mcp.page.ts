import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, EmptyState, SegmentedControl, Sheet, Skeleton, Toasts, Toggle } from '../../ui';
import { HelpLink } from '../help/help-link';
import { SettingsNoProject } from './no-project';
import { McpPatch, McpSettings, NewApiKey, SettingsApi } from './settings.api';
import { MCP_CLIENTS, McpClient, mcpSnippet } from './settings.logic';

/** Hosted MCP server of the project: switch, tool allow-list, a dedicated private key and client configs. */
@Component({
  selector: 'st-settings-mcp-page',
  imports: [HelpLink, SettingsNoProject, Badge, Button, EmptyState, SegmentedControl, Sheet, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!ws.project() && !ws.loading()) {
        <st-settings-no-project />
      } @else if (error()) {
        <p class="err" role="alert">{{ t('mcp.loadFailed') }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p>
      } @else {
        <st-skeleton [loading]="!s()" [lines]="6">
          @if (s(); as s) {
            @if (!s.mcpEnabled) {
              <section class="card">
                <st-empty-state [title]="t('mcp.emptyTitle')" [description]="t('mcp.emptyText')" [help]="'connecter-un-assistant-ia'">
                  @if (canEdit()) { <button st-button variant="primary" type="button" [loading]="busy()" (click)="save({ mcpEnabled: true })">{{ t('mcp.enable') }}</button> }
                  @else { <p class="muted small">{{ t('settings.readOnly') }}</p> }
                </st-empty-state>
              </section>
            } @else {
              <div class="sections">
              <section class="card stack">
                <header class="card-head">
                  <div><div class="row tight"><h2>{{ t('settings.mcp') }}</h2><st-help-link view="settings/mcp" /></div><p class="muted small">{{ t('mcp.hint') }}</p></div>
                  <label class="row tight"><span class="small">{{ t('mcp.enabled') }}</span>
                    <st-toggle [label]="t('mcp.enabled')" [checked]="true" [disabled]="!canEdit() || busy()" [intercept]="true" (requested)="save({ mcpEnabled: $event })" /></label>
                </header>
                @if (!canEdit()) { <p class="muted small">{{ t('settings.readOnly') }}</p> }
              </section>

              <section class="card stack">
                <h2>{{ t('mcp.tools') }}</h2>
                <p class="muted small">{{ t('mcp.toolsHint') }}</p>
                <fieldset class="stack">
                  <legend class="small">{{ t('mcp.readTools') }}</legend>
                  @for (tool of readTools(); track tool) {
                    <label class="row tool chk"><input type="checkbox" [checked]="s.mcpTools.includes(tool)" [disabled]="!canEdit() || busy()" (change)="toggleTool(tool)" />
                      <code>{{ tool }}</code> <span class="muted small">{{ t('mcp.tool.' + tool) }}</span>
                      @if (optIn().has(tool)) { <st-badge tone="primary">{{ t('mcp.optIn') }}</st-badge> }</label>
                  }
                </fieldset>
                <div class="writes stack">
                  <label class="row tight"><st-toggle [label]="t('mcp.allowWrites')" [checked]="s.mcpWrite" [disabled]="!canEdit() || busy()" [intercept]="true" (requested)="save({ mcpWrite: $event })" />
                    <strong>{{ t('mcp.allowWrites') }}</strong></label>
                  <p class="warn small">{{ t('mcp.writeWarning') }}</p>
                  <fieldset class="stack">
                    <legend class="small">{{ t('mcp.writeTools') }}</legend>
                    @for (tool of writeTools(); track tool) {
                      <label class="row tool chk"><input type="checkbox" [checked]="s.mcpTools.includes(tool)" [disabled]="!canEdit() || busy() || !s.mcpWrite" (change)="toggleTool(tool)" />
                        <code>{{ tool }}</code> <span class="muted small">{{ t('mcp.tool.' + tool) }}</span></label>
                    }
                  </fieldset>
                </div>
              </section>

              <section class="card stack">
                <h2>{{ t('mcp.connect') }}</h2>
                <h3 class="step"><span class="n" [class.done]="!!secret()" aria-hidden="true">1</span>{{ t('mcp.keyTitle') }}</h3>
                <p class="muted small">{{ t(s.mcpWrite ? 'mcp.keyHintWrite' : 'mcp.keyHint') }}</p>
                @if (canEdit()) { <div class="row"><button st-button type="button" [loading]="creating()" (click)="createKey()">{{ t('mcp.createKey') }}</button></div> }
                <h3 class="step"><span class="n" aria-hidden="true">2</span>{{ t('mcp.urlTitle') }}</h3>
                <div class="url"><pre class="code wrap" tabindex="0"><code>{{ s.url }}</code></pre>
                  <button st-button type="button" (click)="toasts.copy(s.url, 'mcp.urlCopied')">{{ t('install.agent.copy') }}</button></div>
                <h3 class="step"><span class="n" aria-hidden="true">3</span>{{ t('mcp.clientTitle') }}</h3>
                <div class="scroll"><st-segmented [label]="t('mcp.client')" [options]="clients()" [(value)]="client" /></div>
                <pre class="code" tabindex="0"><code>{{ snippet() }}</code></pre>
                <div class="row"><button st-button variant="primary" type="button" (click)="toasts.copy(snippet(), 'projects.copied')">{{ t('install.copy') }}</button></div>
                @if (!secret()) { <p class="muted small">{{ t('mcp.placeholderHint') }}</p> }
              </section>
              </div>
            }
          }
        </st-skeleton>
      }
    </div>

    <st-sheet [open]="sheet()" (openChange)="sheet.set($event)" [title]="t('keys.secretTitle')">
      @if (secret(); as k) {
        <p class="small">{{ t('keys.secretHint') }}</p>
        <pre class="code" tabindex="0">{{ k.secret }}</pre>
      }
      <ng-container sheet-actions><button st-button variant="primary" type="button" (click)="toasts.copy(secret()?.secret ?? '', 'keys.copied')">{{ t('keys.copy') }}</button></ng-container>
    </st-sheet>
  `,
  styles: `
    .tight { gap: var(--sp-2); flex-wrap: nowrap; } .err { color: var(--danger-text); } .warn { color: var(--warning); font-weight: 560; }
    .card { min-width: 0; grid-template-columns: minmax(0, 1fr); } .scroll { overflow-x: auto; }
    .sections { display: grid; gap: var(--sp-5); grid-template-columns: minmax(0, 1fr); } /* the cards sit inside the skeleton, outside the page grid */
    fieldset { border: 0; padding: 0; margin: 0; } .tool { flex-wrap: wrap; gap: var(--sp-2); }
    .writes { border-top: 1px solid var(--border); padding-top: var(--sp-4); }
    .step { display: flex; align-items: center; gap: var(--sp-2); }
    .n { display: inline-grid; place-items: center; flex: none; width: 1.5rem; height: 1.5rem; border-radius: 50%; border: 1px solid var(--border-strong); font-size: var(--fs-13); font-variant-numeric: tabular-nums; }
    .n.done { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    .code { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; white-space: pre; user-select: all; }
    /* the server address wraps instead of hiding its end in a sideways scroll, with its own copy button */
    .code.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
    .url { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; } .url pre { flex: 1 1 16rem; min-width: 0; }
  `,
})
export class SettingsMcpPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  /** Admin whose custom role (if any) kept manage_project. */
  protected readonly canEdit = computed(() => this.ws.isAdmin() && this.ws.can('manage_project'));
  protected readonly s = signal<McpSettings | null>(null);
  protected readonly error = signal(false);
  protected readonly busy = signal(false);
  protected readonly creating = signal(false);
  protected readonly sheet = signal(false);
  protected readonly secret = signal<NewApiKey | null>(null);
  protected readonly client = signal<string>('claude-code');
  protected readonly clients = computed(() => MCP_CLIENTS.map((c) => ({ value: c, label: this.t('mcp.client.' + c) })));
  protected readonly readTools = computed(() => this.s()?.catalog.filter((x) => !x.write).map((x) => x.name) ?? []);
  /** Tools off by default (none today; kept for tools with a cost or a side effect). */
  protected readonly optIn = computed(() => new Set(this.s()?.catalog.filter((x) => x.optIn).map((x) => x.name) ?? []));
  protected readonly writeTools = computed(() => this.s()?.catalog.filter((x) => x.write).map((x) => x.name) ?? []);
  protected readonly snippet = computed(() => mcpSnippet(this.client() as McpClient, this.s()?.url ?? '', this.secret()?.secret ?? 'sk_…'));

  constructor() { effect(() => { if (this.ws.project()) untracked(() => void this.load()); }); }

  protected async load(): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    this.s.set(null); this.error.set(false); this.secret.set(null);
    const stale = () => this.ws.project()?.id !== p.id; // an answer for the previous project must never be shown (or edited) under the new one
    try { const s = await firstValueFrom(this.api.mcp(p.id)); if (!stale()) this.s.set(s); } catch { if (!stale()) this.error.set(true); }
  }

  protected async save(patch: McpPatch): Promise<void> {
    const p = this.ws.project();
    if (!p || this.busy()) return;
    this.busy.set(true);
    try { const s = await firstValueFrom(this.api.setMcp(p.id, patch)); if (this.ws.project()?.id === p.id) this.s.set(s); this.toasts.show(this.t('settings.saved'), 'success'); }
    catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); }
    finally { this.busy.set(false); }
  }

  protected toggleTool(tool: string): void {
    const cur = this.s()?.mcpTools ?? [];
    void this.save({ mcpTools: cur.includes(tool) ? cur.filter((x) => x !== tool) : [...cur, tool] });
  }

  /** A dedicated key: revoke it in Settings > Keys to cut the agent off. Write scope only when writes are allowed. */
  protected async createKey(): Promise<void> {
    const p = this.ws.project();
    if (!p || this.creating()) return;
    this.creating.set(true);
    try {
      this.secret.set(await firstValueFrom(this.api.createKey(p.id, this.t('mcp.keyName'), this.s()?.mcpWrite ? ['read', 'write'] : ['read'])));
      this.sheet.set(true);
    } catch { this.toasts.show(this.t('keys.failed'), 'error'); } finally { this.creating.set(false); }
  }

}

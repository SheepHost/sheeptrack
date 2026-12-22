import { firstValueFrom } from 'rxjs';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthApi, apiUrl, seg } from '../../core/api';
import { EventRow } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, EmptyState, Input } from '../../ui';
import { AnimationGate, mergeLive, parseLiveEvent, propsSummary } from './events.logic';
import { ProjectGate } from '../observe/project-gate';

interface Row { id: string; ts: string; e: EventRow; fresh: boolean }

/**
 * Live feed (FR-ANA-02) over Server-Sent Events. A new row slides in over 150 ms and is highlighted for 1.2 s,
 * but only while arrivals stay under 5 per second and the tab is visible (otherwise rows just appear).
 */
@Component({
  selector: 'st-events-live-page',
  imports: [ProjectGate, Badge, Button, EmptyState, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate capability="view_personal_data">@if (ws.can('view_personal_data')) {<div class="page">
      <div class="page-head">
        <div class="stack">
          <h1>{{ t('events.live') }}</h1>
          <p class="small muted" role="status" aria-live="polite"><st-badge [tone]="status() === 'live' ? 'success' : status() === 'paused' ? 'neutral' : status() === 'error' ? 'danger' : 'neutral'">{{ t('events.status.' + status()) }}</st-badge></p>
        </div>
        <div class="row">
          <st-input [label]="t('events.filterLive')" [(value)]="filter" type="search" />
          <button st-button type="button" (click)="toggle()">{{ status() === 'paused' || status() === 'error' ? t('events.resume') : t('events.pause') }}</button>
          <a st-button variant="ghost" routerLink="/events" [queryParams]="global.params()">{{ t('nav.events') }}</a>
        </div>
      </div>

      @if (!visible().length) {
        @if (rows().length) {
          <!-- events did arrive: it is the filter that hides them, not a missing installation -->
          <st-empty-state [title]="t('events.liveNoMatch')" [description]="t('events.liveNoMatchHint', { n: rows().length, q: filter().trim() })" />
        } @else {
          <st-empty-state [title]="t('events.liveEmpty')" [description]="t('events.liveEmptyHint')" [help]="'installer-sdk-web'" />
        }
      } @else {
        <ul class="feed card" [attr.aria-label]="t('events.live')">
          @for (r of visible(); track r.e.id) {
            <li [class.fresh]="r.fresh">
              <span class="time num muted">{{ time(r.e.ts) }}</span>
              <st-badge [tone]="r.e.name === '$error' ? 'danger' : r.e.name.startsWith('$') ? 'neutral' : 'primary'">{{ r.e.name }}</st-badge>
              @if (r.e.sessionId) { <a class="user" routerLink="/sessions/{{ r.e.sessionId }}" [queryParams]="params(r.e)"><code>{{ r.e.distinctId }}</code></a> } @else { <code class="user">{{ r.e.distinctId }}</code> }
              <span class="props muted">{{ summary(r.e) }}</span>
            </li>
          }
        </ul>
      }
    </div>}</st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    /* the rows share the columns of the list (subgrid), so the names and users line up whatever their length */
    .feed { list-style: none; margin: 0; padding: 0; overflow: hidden; display: grid; grid-template-columns: auto fit-content(18rem) 14ch minmax(0, 1fr); }
    li { position: relative; display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; column-gap: var(--sp-3); align-items: center; padding: var(--sp-2) var(--sp-4); min-height: var(--hit); border-bottom: 1px solid var(--border); font-size: var(--fs-13); }
    li:last-child { border-bottom: 0; }
    li.fresh { animation: slide-in var(--dur-fast) var(--ease) backwards; }
    /* the highlight is an overlay whose opacity fades out: only opacity and transform ever animate */
    li.fresh::before { content: ''; position: absolute; inset: 0; background: var(--primary-tint); opacity: 0; pointer-events: none; animation: flash var(--dur-flash) var(--ease) both; }
    .user { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .props { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @keyframes slide-in { from { opacity: 0; transform: translateY(calc(var(--shift-sm) * -1)); } }
    @keyframes flash { from { opacity: 1; } to { opacity: 0; } }
    li > st-badge { justify-self: start; min-width: 0; }
    @media (max-width: 720px) { .feed { display: block; } li { grid-template-columns: auto minmax(0, 1fr); gap: var(--sp-3); } .time, .props { grid-column: 1 / -1; } }
  `,
})
export class EventsLivePage {
  protected readonly ws = inject(Workspace);
  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  protected readonly global = inject(GlobalFilters);
  protected readonly filter = signal('');
  protected readonly status = signal<'live' | 'connecting' | 'reconnecting' | 'paused' | 'error'>('connecting');
  protected readonly rows = signal<Row[]>([]);
  protected readonly visible = computed(() => { const q = this.filter().trim().toLowerCase(); return q ? this.rows().filter((r) => r.e.name.toLowerCase().includes(q) || r.e.distinctId.toLowerCase().includes(q)) : this.rows(); });
  private readonly gate = new AnimationGate();
  private readonly authApi = inject(AuthApi);
  private source: EventSource | null = null;
  private paused = false;
  private openedAt = Infinity;

  constructor() {
    effect(() => {
      const g = this.global.value(), allowed = this.ws.can('view_personal_data');
      untracked(() => { this.rows.set([]); this.close(); if (g.project && allowed && !this.paused) this.open(g.project, g.env); });
    });
    inject(DestroyRef).onDestroy(() => this.close());
  }

  private open(project: string, env: string | null): void {
    this.status.set('connecting');
    const es = new EventSource(apiUrl(`/projects/${seg(project)}/live${env ? `?environment=${encodeURIComponent(env)}` : ''}`), { withCredentials: true });
    this.source = es;
    es.onopen = () => { this.openedAt = performance.now(); this.status.set('live'); };
    es.addEventListener('event', (m) => {
      const e = parseLiveEvent((m as MessageEvent).data);
      if (!e) return;
      // the backlog sent on connection (30 events) just appears; only what arrives afterwards animates
      const now = performance.now(), fresh = this.gate.allow(now, document.hidden) && now - this.openedAt > 1500;
      this.rows.update((r) => mergeLive(r, { id: e.id, ts: e.ts, e, fresh }));
      this.status.set('live');
    });
    // The browser reconnects by itself unless the server answered with an error status (e.g. 401): then readyState is CLOSED.
    // That is a failure, not a pause the user asked for: it is shown as one, and the session is checked (a 401 on /me, seen by the interceptor, signs the user out).
    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED) { this.status.set('reconnecting'); return; }
      this.status.set('error');
      if (this.source === es) { this.close(); void firstValueFrom(this.authApi.me()).catch(() => undefined); }
    };
  }

  private close(): void { this.source?.close(); this.source = null; }

  protected toggle(): void {
    const g = this.global.value();
    if ((this.status() === 'paused' || this.status() === 'error') && g.project) { this.paused = false; this.open(g.project, g.env); } else { this.paused = true; this.close(); this.status.set('paused'); }
  }

  protected time = (ts: string) => new Date(ts).toLocaleTimeString(this.i18n.lang());
  protected summary = (e: EventRow) => propsSummary(e.props, 4);
  protected params = (e: EventRow) => ({ ...this.global.params(), at: e.ts });
}

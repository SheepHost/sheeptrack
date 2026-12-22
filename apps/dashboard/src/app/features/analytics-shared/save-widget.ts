import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Dashboard, WidgetType } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, Select, Sheet, Toasts } from '../../ui';
import { failureText } from './analysis';


const NEW = '__new__';

/** "Add to dashboard": saves the current query as a widget of an existing or new dashboard (FR-ADV dashboards). */
@Component({
  selector: 'st-save-widget',
  imports: [Sheet, Select, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-sheet [(open)]="open" [title]="t('dashboards.addWidget')">
      <div class="form">
        <label class="field"><span>{{ t('dashboards.widgetTitle') }}</span><input class="f" maxlength="200" [value]="title()" (input)="title.set($any($event.target).value)" /></label>
        <st-select [options]="options()" [value]="target()" [label]="t('dashboards.target')" (valueChange)="target.set($event)" />
        @if (target() === NEW) { <label class="field"><span>{{ t('dashboards.newName') }}</span><input class="f" maxlength="100" [value]="newName()" (input)="newName.set($any($event.target).value)" /></label> }
        @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
      </div>
      <ng-container sheet-actions>
        <button st-button variant="ghost" type="button" (click)="open.set(false)">{{ t('ana.cancel') }}</button>
        <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!title().trim() || (target() === NEW && !newName().trim())" (click)="save()">{{ t('ana.save') }}</button>
      </ng-container>
    </st-sheet>
  `,
  styles: [`.form { display: grid; gap: var(--sp-3); } .err { color: var(--danger-text); margin: 0; }`],
})
export class SaveWidget {
  readonly open = model(false);
  readonly type = input.required<WidgetType>();
  readonly params = input.required<object | null>();
  readonly defaultTitle = input('');
  protected readonly NEW = NEW;
  protected readonly t = inject(I18n).t;
  private readonly api = inject(AnalyticsApi);
  private readonly ws = inject(Workspace);
  private readonly toasts = inject(Toasts);
  protected readonly dashboards = signal<Dashboard[]>([]);
  protected readonly title = signal('');
  protected readonly target = signal(NEW);
  protected readonly newName = signal('');
  protected readonly busy = signal(false);
  protected readonly err = signal('');
  protected readonly options = computed(() => [...this.dashboards().map((d) => ({ value: d.id, label: d.name })), { value: NEW, label: this.t('dashboards.new') }]);

  constructor() {
    effect(() => {
      const p = this.ws.project()?.id;
      if (!this.open() || !p) return;
      this.title.set(this.defaultTitle().slice(0, 200)); this.err.set('');
      void firstValueFrom(this.api.dashboards(p)).then((d) => { this.dashboards.set(d); this.target.set(d[0]?.id ?? NEW); }).catch(() => this.target.set(NEW));
    });
  }

  protected async save(): Promise<void> {
    const p = this.ws.project()?.id, params = this.params();
    if (!p || !params) return;
    this.busy.set(true); this.err.set('');
    const widget = { title: this.title().trim(), type: this.type(), params: params as Record<string, unknown> };
    try {
      if (this.target() === NEW) await firstValueFrom(this.api.createDashboard(p, { name: this.newName().trim(), widgets: [widget] }));
      else {
        // Read again just before adding: the list loaded with the sheet may miss a widget added since (another tab, a colleague), and would remove it.
        const d = await firstValueFrom(this.api.dashboard(p, this.target()));
        await firstValueFrom(this.api.updateDashboard(p, d.id, { widgets: [...d.widgets, widget], updatedAt: d.updatedAt }));
      }
      this.toasts.show(this.t('dashboards.widgetAdded'), 'success');
      this.open.set(false);
    } catch (e) { this.err.set(failureText(this.t, e)); } finally { this.busy.set(false); }
  }
}

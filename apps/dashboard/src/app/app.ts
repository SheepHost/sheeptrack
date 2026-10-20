import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Auth } from './core/auth';
import { store } from './core/storage';
import { LaunchScreen } from './shell/launch-screen';
import { OfflineBanner } from './ui/offline-banner';
import { ToastRegion } from './ui/toast';

const LAUNCH_THRESHOLD_MS = 400;

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, ToastRegion, OfflineBanner, LaunchScreen],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <router-outlet />
    <st-toast-region />
    <st-offline-banner />
    @if (launching()) { <st-launch-screen [ready]="ready()" (done)="launching.set(false)" /> }
  `,
})
export class App {
  protected readonly ready = signal(false);
  protected readonly launching = signal(false);

  constructor() {
    // Brand screen: only if the first load takes > 400ms, and once per session.
    const timer = store.session('st.launched') ? 0 : setTimeout(() => {
      if (!this.ready()) { this.launching.set(true); store.setSession('st.launched', '1'); }
    }, LAUNCH_THRESHOLD_MS);
    void inject(Auth).ensure().finally(() => { this.ready.set(true); clearTimeout(timer); });
  }
}

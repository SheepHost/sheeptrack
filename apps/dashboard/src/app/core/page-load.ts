import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { NavigationError } from '@angular/router';
import { store } from './storage';

const KEY = 'st.reloaded';
/** A second failure this soon after a reload means that reloading does not help. */
const AGAIN_MS = 30_000;

/** Chrome and Edge, Firefox, Safari (two wordings: the file is missing, or the server answered with a page instead of a script). */
const CHUNK_ERROR = /dynamically imported module|importing a module script failed|not a valid javascript mime type/i;

/**
 * A page of the dashboard is a separate file, loaded when it is opened. After an update of the server, a tab left open asks for
 * files that no longer exist: the click did nothing, or the window stayed blank. The page is loaded again once, at the address
 * asked for; if that fails too, a message offers to try again.
 */
@Injectable({ providedIn: 'root' })
export class PageLoad {
  private readonly window = inject(DOCUMENT).defaultView!;
  readonly failed = signal(false);
  private url = '/';

  handle(e: NavigationError): void {
    if (!CHUNK_ERROR.test(String((e.error as Error | undefined)?.message ?? e.error))) return;
    this.url = e.url;
    const last = Number(store.session(KEY) ?? 0);
    const now = Date.now();
    store.setSession(KEY, String(now));
    // Without session storage nothing would stop a reload loop. Offline, a reload would replace the page with the browser's error.
    const canReload = store.session(KEY) === String(now) && this.window.navigator.onLine !== false && now - last > AGAIN_MS;
    if (canReload) this.open(e.url);
    else this.failed.set(true);
  }

  retry(): void { this.open(this.url); }

  /** Not `location.assign`: it does not reload when only the fragment differs. */
  protected open(url: string): void {
    const { pathname, search, hash } = this.window.location;
    if (url !== pathname + search + hash) this.window.history.pushState(null, '', url);
    this.window.location.reload();
  }
}

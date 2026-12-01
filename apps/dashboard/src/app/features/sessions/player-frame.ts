import { DomSanitizer } from '@angular/platform-browser';
import { Injectable, computed, inject, resource } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { playerEmbed } from './player.logic';

/** Where and how to embed the player iframe, from the public server config (PLAYER_ORIGIN). */
@Injectable({ providedIn: 'root' })
export class PlayerFrame {
  private readonly api = inject(AuthApi);
  private readonly sanitizer = inject(DomSanitizer);
  // A failure is not swallowed: it used to fall back to the internal player for good, whatever PLAYER_ORIGIN says. It is shown, and `retry()` asks again.
  private readonly cfg = resource({ loader: () => firstValueFrom(this.api.config()) });
  /** The public config could not be read: no player is embedded until `retry()` succeeds. */
  readonly failed = computed(() => !!this.cfg.error());
  readonly retry = (): void => { this.cfg.reload(); };
  /**
   * Undefined until the config is known: do not render the iframe before. A computed (not a method): callers keep a
   * detached reference (`inject(PlayerFrame).embed`), and the same SafeResourceUrl must be returned or the iframe reloads.
   */
  readonly embed = computed(() => {
    if (this.cfg.isLoading() || this.cfg.error()) return undefined;
    const e = playerEmbed(this.cfg.value()?.playerOrigin, location.origin);
    // origin validated by playerEmbed (Angular forbids a bound iframe src otherwise). target: postMessage target origin; the internal
    // player is sandboxed without allow-same-origin (opaque origin), so '*' is the only possible target there.
    return { external: e.external, url: this.sanitizer.bypassSecurityTrustResourceUrl(e.src), target: e.external ? new URL(e.src).origin : '*' };
  });
}

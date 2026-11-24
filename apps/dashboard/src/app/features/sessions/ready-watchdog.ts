/** How long the player iframe may stay silent before we call it unreachable (PLAYER_ORIGIN down, /player/index.html missing). */
export const PLAYER_READY_TIMEOUT_MS = 15_000;

/**
 * Watches for the player's `ready` message. `arm()` starts (or restarts) the countdown; `ready()` / `disarm()` stop it;
 * if it runs out, `onTimeout` fires once. The embedding component re-arms it after each (re)load of the iframe.
 */
export class ReadyWatchdog {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onTimeout: () => void, private readonly ms = PLAYER_READY_TIMEOUT_MS) {}

  arm(): void {
    this.disarm();
    this.timer = setTimeout(() => { this.timer = null; this.onTimeout(); }, this.ms);
  }

  /** The player answered. */
  ready(): void { this.disarm(); }

  disarm(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
  }

  get armed(): boolean { return this.timer !== null; }
}

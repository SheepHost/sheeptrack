import type { ConsentCategory, ConsentState, RemoteConfig } from '@sheeptrack/protocol';

export type Choices = Partial<Record<ConsentCategory, boolean>>;
export type ConsentCfg = NonNullable<RemoteConfig['consent']>;

/** What the lazy replay module receives from the core (it never imports the core). */
export interface ReplayCtx {
  cfg: RemoteConfig['replay'];
  sessionId(): string;
  distinctId(): string;
  consent(): ConsentState;
  nextSeq(): number;
  dropParams: string[];
  /** Resolves with the final HTTP status (0 = gave up). body: JSON, or a Blob already packed (gzip). */
  post(sid: string, seq: number, body: string | Blob): Promise<number>;
  /** false when the browser refused it (size limit): the chunk is kept for a later POST. */
  beacon(sid: string, seq: number, body: string | Blob): boolean;
}
export interface ReplayHandle { stop(): void; pause(): void; resume(): void; beacon(): void }

export interface BannerArgs {
  cfg: ConsentCfg;
  /** Current choices when reopened through consent.open(). */
  current: Choices | null;
  /** x: the visitor also refused the exempt measurement (the banner's own control). */
  onChoice(c: Choices, x?: boolean): void;
  /** Banner removed, with or without a choice (Escape = no choice recorded). */
  onClose(): void;
}

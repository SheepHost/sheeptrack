import type { DokploySettings } from '@sheeptrack/server/config.js';

/** A failed call to Dokploy, with the reason code stored on the domain (`dokploy_unreachable` or `dokploy_rejected`) and a short detail. */
export class DokployError extends Error {
  constructor(readonly reason: 'dokploy_unreachable' | 'dokploy_rejected', readonly detail: string) { super(`Dokploy: ${reason} (${detail})`); }
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 10_000;

/** The `message` of a Dokploy error body, cut to 80 characters; empty when the body is not JSON or has no text message. */
export function errorMessageOf(text: string): string {
  let message: unknown;
  try { message = (JSON.parse(text) as { message?: unknown } | null)?.message; } catch { return ''; }
  return typeof message === 'string' || typeof message === 'number' ? String(message).slice(0, 80) : '';
}

/**
 * Registers customer host names in Dokploy's Domains tab through its API (x-api-key), so Traefik routes them to the app and gets a
 * Let's Encrypt certificate. DOKPLOY_URL is the operator's own server, often on a private network: plain fetch with a deadline, not the
 * SSRF-guarded client used for customer URLs. Never follows redirects (the key must not travel elsewhere).
 * Domain ids are found by listing the target's domains and matching the host, which makes `ensure` idempotent (a retry or a second
 * replica never creates a duplicate) and lets `remove` delete an entry the operator added by hand.
 */
export class DokployClient {
  constructor(private readonly s: DokploySettings, private readonly doFetch: Fetch = fetch) {}

  get needsRedeploy(): boolean { return this.s.target.kind === 'compose'; }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(`${this.s.url}/api/${path}`, {
        method, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'x-api-key': this.s.apiKey, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const name = (e as Error).name;
      throw new DokployError('dokploy_unreachable', name === 'TimeoutError' || name === 'AbortError' ? `no answer within ${TIMEOUT_MS / 1000} s` : (((e as { cause?: { code?: string; message?: string } }).cause?.code ?? (e as { cause?: { message?: string } }).cause?.message) || (e as Error).message).slice(0, 80));
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const code = errorMessageOf(text);
      throw new DokployError('dokploy_rejected', code ? `HTTP ${res.status}: ${code}` : `HTTP ${res.status}`);
    }
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { throw new DokployError('dokploy_rejected', 'answer is not JSON'); }
  }

  /** The target's domain entries. */
  async list(): Promise<{ domainId: string; host: string }[]> {
    const t = this.s.target;
    const q = t.kind === 'application' ? `domain.byApplicationId?applicationId=${encodeURIComponent(t.applicationId)}` : `domain.byComposeId?composeId=${encodeURIComponent(t.composeId)}`;
    const rows = await this.call<unknown>('GET', q);
    if (!Array.isArray(rows)) throw new DokployError('dokploy_rejected', 'domain list is not an array');
    return rows.filter((r): r is { domainId: string; host: string } => typeof r?.domainId === 'string' && typeof r?.host === 'string');
  }

  private async find(hostname: string): Promise<string | undefined> {
    return (await this.list()).find((d) => d.host.toLowerCase() === hostname)?.domainId;
  }

  /** The id of the entry for this host, created (HTTPS, Let's Encrypt) when missing. */
  async ensure(hostname: string): Promise<string> {
    const existing = await this.find(hostname);
    if (existing) return existing;
    const t = this.s.target;
    const created = await this.call<{ domainId?: unknown } | undefined>('POST', 'domain.create', {
      host: hostname, path: '/', port: this.s.port, https: true, certificateType: 'letsencrypt',
      ...(t.kind === 'application' ? { applicationId: t.applicationId, domainType: 'application' } : { composeId: t.composeId, serviceName: t.serviceName, domainType: 'compose' }),
    });
    if (typeof created?.domainId === 'string') return created.domainId;
    const id = await this.find(hostname);
    if (!id) throw new DokployError('dokploy_rejected', 'domain created but not listed');
    return id;
  }

  /** Deletes the entry by its stored id (else, without one, the entry of this host); an entry already gone is fine. */
  async remove(hostname: string, knownId?: string | null): Promise<void> {
    const id = knownId ?? (await this.find(hostname));
    if (!id) return;
    try {
      await this.call('POST', 'domain.delete', { domainId: id });
    } catch (e) {
      // Deleted meanwhile (another replica, the operator): Dokploy answers 404, which is the state wanted.
      if (e instanceof DokployError && e.detail.startsWith('HTTP 404')) return;
      throw e;
    }
  }

  /** Compose targets only: Traefik reads the labels at deployment, so a domain change applies after a redeploy (it rebuilds and restarts the app). */
  async redeploy(): Promise<void> {
    if (this.s.target.kind !== 'compose') return;
    await this.call('POST', 'compose.redeploy', { composeId: this.s.target.composeId, title: 'SheepTrack: custom domains changed' });
  }
}

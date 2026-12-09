// @vitest-environment jsdom
// The consent receipts the web SDK sends must be the ones in packages/protocol/test-vectors/consent-receipts.json, which the server
// tests run against its validation rules (apps/server ingest.lib.test.ts): a withdrawal is always recorded.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseCfg, consentCfg, isolateListeners, load, mockFetch, tick, until, useTimers } from './helpers.js';

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../protocol/test-vectors/consent-receipts.json'), 'utf8')) as {
  cases: { name: string; sdk: string[]; receipt: Record<string, unknown>; previous: Record<string, boolean> | null }[];
};
const web = (part: string) => fixture.cases.find((c) => c.sdk.includes('web') && c.name.includes(part))!;
const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
isolateListeners();
beforeEach(() => { useTimers(); localStorage.clear(); document.body.innerHTML = ''; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const cfg = () => baseCfg({ consent: consentCfg() });
const seed = (c: Record<string, boolean>) => localStorage.setItem('pt_consent', JSON.stringify({ id: 'c1', v: 1, t: Date.now(), c }));
async function receipts(act: (sdk: Awaited<ReturnType<typeof load>>) => void) {
  const be = mockFetch(cfg());
  const sdk = await load();
  sdk.init('pk', opts);
  await tick(10);
  act(sdk);
  await until(() => be.calls.some((x) => x.url.endsWith('/i/v1/consent')));
  return be.calls.filter((x) => x.url.endsWith('/i/v1/consent')).map((x) => x.body);
}

describe('consent receipts match the shared fixture', () => {
  it('optOut() sends a withdrawal with only "necessary" on', async () => {
    const c = web('optOut');
    seed(c.previous!);
    expect(await receipts((sdk) => sdk.optOut())).toEqual([c.receipt]);
  });
  it('turning one category off while keeping another sends a withdrawal that keeps the other', async () => {
    const c = web('partial');
    seed(c.previous!);
    expect(await receipts((sdk) => sdk.optIn(['analytics']))).toEqual([c.receipt]);
  });
  it('a first choice is not a withdrawal', async () => {
    const c = web('optIn');
    const [r] = await receipts((sdk) => sdk.optIn(['analytics']));
    expect(r.consent_id).toMatch(/^[0-9a-f-]{36}$/); // a new id
    expect({ ...r, consent_id: 'c1' }).toEqual(c.receipt);
  });
});

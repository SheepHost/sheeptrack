// @vitest-environment node
import { build } from 'esbuild';
// @ts-expect-error no types installed
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error build script, no types
import { iife } from '../scripts/iife.mjs';

const CONFIG = {
  project_id: 'p', environment_default: 'prod', sampling: { events: 1, sessions: 1 }, replay: { enabled: true, sample_rate: 1, mask: {} },
  consent: { enabled: true, version: 1, regions: 'always', validity_days: 180, categories: [], texts: {} },
};

describe('classic script tag', () => {
  it('loads the banner by absolute URL: a relative import() is refused in a script from another origin', async () => {
    const out = await build({ ...iife, bundle: true, target: 'es2020', write: false, absWorkingDir: new URL('..', import.meta.url).pathname });
    const code = out.outputFiles![0]!.text;
    expect(code).not.toMatch(/import\(["']/); // every lazy file goes through lazy()
    const { window } = new JSDOM('<!doctype html><body></body>', { url: 'https://shop.example/', runScripts: 'outside-only' });
    const asked: string[] = [];
    const tag = window.document.createElement('script');
    tag.src = 'https://track.example/sdk/sheeptrack.js';
    tag.dataset.key = 'pk_x';
    tag.dataset.host = 'https://track.example';
    Object.defineProperty(window.document, 'currentScript', { value: tag });
    Object.assign(window, { fetch: async () => new Response(JSON.stringify(CONFIG)), __import: async (u: string) => { asked.push(u); return { show() {}, manage() {} }; } });
    window.eval(code.replace(/\bimport\(/g, '__import('));
    await vi.waitFor(() => expect(asked).toEqual(['https://track.example/sdk/consent.js']));
    window.close();
  });
});

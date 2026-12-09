import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '@sheeptrack/protocol';
import * as sdk from '../src/index.js';

// The SDK reference pages in docs/ must keep up with the code: a public export, an init option, a reserved event or an HTML attribute
// that is added to the code without a line in the page fails here. The tables and headings are matched on purpose: keep their shape.

// vitest runs from packages/sdk-web (the happy-dom environment makes import.meta.url unusable for files).
const root = resolve(process.cwd(), '../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const web = read('docs/sdk-web.md');
const android = read('docs/sdk-android.md');
const protocol = read('docs/ingestion-protocol.md');
const indexSrc = read('packages/sdk-web/src/index.ts');
const srcDir = join(root, 'packages/sdk-web/src');
const sources = readdirSync(srcDir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join(srcDir, f), 'utf8'));

const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const section = (md: string, heading: string) => {
  const i = md.indexOf('\n## ' + heading + '\n');
  if (i < 0) throw new Error('missing section: ' + heading);
  const j = md.indexOf('\n## ', i + 4);
  return md.slice(i, j < 0 ? undefined : j);
};

describe('docs/sdk-web.md', () => {
  it('documents every public export of index.ts', () => {
    const paths: string[] = [];
    for (const [name, v] of Object.entries(sdk)) {
      if (typeof v === 'function') paths.push(name);
      else for (const k of Object.keys(v as object)) paths.push(name + '.' + k);
    }
    // Guards the guard: the runtime exports must be the ones listed in the source.
    expect(paths.length).toBe(16);
    const methods = section(web, 'Methods');
    for (const p of paths) expect(methods, 'method ' + p).toContain('### `' + p + '(');
  });

  it('documents the exported types', () => {
    const types = [...indexSrc.matchAll(/^export (?:type|interface) (\w+)/gm)].map((m) => m[1]);
    expect(types.length).toBeGreaterThanOrEqual(3);
    for (const t of types) expect(web, 'type ' + t).toContain('`' + t + '`');
  });

  it('documents every init option, with its default', () => {
    const body = /export interface InitOptions \{([\s\S]*?)\n\}/.exec(indexSrc)?.[1] ?? '';
    const names = [...noComments(body).matchAll(/(\w+)\??:/g)].map((m) => m[1]);
    expect(names).toEqual(expect.arrayContaining(['host', 'environment', 'release', 'autocapture', 'console', 'sensitiveParams', 'flagsPollMs']));
    const options = section(web, 'Init options');
    for (const n of names) expect(options, 'option ' + n).toContain('| `' + n + '` |');
    const d = (re: RegExp) => /(\d+)/.exec(re.exec(indexSrc)?.[0] ?? '')?.[1];
    expect(options).toMatch(new RegExp('`batchInterval`[^\\n]*`' + d(/batchInterval: \d+/) + '`'));
    expect(options).toMatch(new RegExp('`batchSize`[^\\n]*`' + d(/batchSize: \d+/) + '`'));
    expect(options).toMatch(new RegExp('`flagsPollMs`[^\\n]*`' + d(/flagsPollMs \?\? \d+/) + '`'));
  });

  it('documents every reserved event the SDK can send', () => {
    const found = new Set<string>();
    for (const s of sources) for (const m of s.matchAll(/capture\(\s*['"](\$[a-z][a-z_]*)['"]/g)) found.add(m[1]);
    expect([...found]).toEqual(expect.arrayContaining(['$pageview', '$autocapture', '$rageclick', '$deadclick', '$errorclick', '$error', '$identify', '$scroll_depth', '$web_vitals', '$network', '$console', '$feature_flag_called']));
    const events = section(web, 'Reserved events');
    for (const e of found) expect(events, 'event ' + e).toContain('| `' + e + '` |');
  });

  it('documents every data-pt-* attribute and storage key', () => {
    const attrs = new Set<string>();
    for (const s of sources) for (const m of s.matchAll(/data-pt-[a-z]+(?:-[a-z]+)*/g)) attrs.add(m[0]);
    expect(attrs.size).toBeGreaterThanOrEqual(6);
    for (const a of attrs) expect(section(web, 'HTML attributes'), 'attribute ' + a).toContain('`' + a);
    const keys = new Set([...indexSrc.matchAll(/['"`](pt_[a-z]+)['"`]/g)].map((m) => m[1]));
    for (const k of keys) expect(web, 'storage key ' + k).toContain('`' + k + '`');
  });

  it('documents the consent categories and the main caps', () => {
    for (const c of ['necessary', 'analytics', 'replay', 'personalization', 'marketing']) expect(section(web, 'Consent')).toContain('| `' + c + '` |');
    const n = (name: string) => Number(new RegExp(name + ' = ([\\d.e]+)').exec(indexSrc)?.[1]);
    expect(web).toContain(String(n('QUEUE_MAX')));
    expect(web).toContain(String(n('PRE_MAX')));
    expect(web).toContain(String(n('QUEUE_BYTES') / 1e6) + ' MB');
  });
});

describe('docs/sdk-android.md', () => {
  const kt = read('sdks/android/sheeptrack/src/main/kotlin/io/sheeptrack/SheepTrack.kt');
  const lines = kt.split('\n');

  it('documents every public method of the SheepTrack object', () => {
    const paths: string[] = [];
    let nested = '';
    let inObject = false;
    for (const l of lines) {
      if (/^object SheepTrack/.test(l)) inObject = true;
      if (!inObject) continue;
      const cls = /^ {4}class (\w+)/.exec(l);
      if (cls) nested = cls[1].toLowerCase();
      const m = /^ {4}(?:@\w+(?:\([^)]*\))? )*(fun|val) (\w+)/.exec(l);
      const n = /^ {8}(?:@\w+(?:\([^)]*\))? )*(fun|val) (\w+)/.exec(l);
      if (m && !/private|internal/.test(l)) paths.push(m[2]);
      else if (n && nested && !/private|internal/.test(l)) paths.push(nested + '.' + n[2]);
    }
    expect(paths.length).toBeGreaterThanOrEqual(19);
    const methods = section(android, 'Methods');
    for (const p of paths) expect(methods, 'method ' + p).toContain('### `SheepTrack.' + p);
  });

  it('documents every option of Options and ReplayOptions', () => {
    for (const cls of ['Options', 'ReplayOptions']) {
      const body = new RegExp('^class ' + cls + '\\(([\\s\\S]*?)^\\)', 'm').exec(kt)?.[1] ?? '';
      const names = [...noComments(body).matchAll(/val (\w+):/g)].map((m) => m[1]);
      expect(names.length, cls).toBeGreaterThanOrEqual(5);
      for (const n of names) expect(android, cls + '.' + n).toContain('| `' + n + '` |');
    }
  });

  it('documents the Compose modifier', () => {
    expect(read('sdks/android/sheeptrack-compose/src/main/kotlin/io/sheeptrack/compose/Mask.kt')).toContain('fun Modifier.sheepMask');
    expect(android).toContain('sheepMask');
  });
});

describe('docs/ingestion-protocol.md', () => {
  const controller = read('apps/server/src/ingest/ingest.controller.ts');

  it('lists every route of the ingestion controller', () => {
    const routes = [...controller.matchAll(/@(Get|Post)\('([^']+)'\)/g)].map((m) => ({ method: m[1].toUpperCase(), path: '/i/v1/' + m[2].replace(/:(\w+)/g, '{$1}') }));
    expect(routes.length).toBe(8);
    for (const r of routes) expect(protocol, r.method + ' ' + r.path).toContain('| `' + r.path + '` | ' + r.method + ' |');
  });

  it('states the limits of the code', () => {
    const lib = read('apps/server/src/ingest/ingest.lib.ts');
    const num = (n: number) => n.toLocaleString('en-US');
    expect(protocol).toContain(num(LIMITS.eventBatchBytes));
    expect(protocol).toContain(num(LIMITS.replayChunkBytes));
    expect(protocol).toContain(num(Number(/MAX_BATCH_EVENTS = (\d+)/.exec(lib)?.[1])) .replace(',', '') + ' events per batch');
    expect(protocol).toContain(num(Number(/MAX_SEQ = ([\d_]+)/.exec(lib)?.[1].replaceAll('_', ''))));
    for (const name of ['eventBatchBytes', 'replayChunkBytes', 'MAX_BATCH_EVENTS', 'MAX_SEQ']) expect(protocol).toContain('`' + name + '`');
    const svc = read('apps/server/src/ingest/ingest.service.ts');
    expect(Number(/const IP_RPS = (\d+)/.exec(svc)?.[1])).toBe(200);
    expect(protocol).toContain('200 per second sustained');
    expect(Number(/const ANON_RPS = (\d+)/.exec(svc)?.[1])).toBe(20);
    expect(Number(/const ANON_BURST = (\d+)/.exec(svc)?.[1])).toBe(50);
    expect(Number(/const FLAGS_IP_RPS = (\d+)/.exec(svc)?.[1])).toBe(3);
    expect(Number(/const FLAGS_KEY_RPS = (\d+)/.exec(svc)?.[1])).toBe(100);
    expect(LIMITS.requestsPerSecondPerKey).toBe(100);
  });
});

describe('links', () => {
  it('the README and the install pages link to the references, and the pages link to each other', () => {
    for (const f of ['sdk-web.md', 'sdk-android.md', 'ingestion-protocol.md']) expect(read('README.md'), f).toContain('docs/' + f);
    expect(read('packages/sdk-web/README.md')).toContain('sdk-web.md');
    expect(read('sdks/android/README.md')).toContain('sdk-android.md');
    expect(web).toContain('ingestion-protocol.md');
    expect(android).toContain('ingestion-protocol.md');
    expect(protocol).toContain('sdk-web.md');
  });
  it('every relative link of the three pages points to an existing file', () => {
    for (const [name, md] of [['sdk-web.md', web], ['sdk-android.md', android], ['ingestion-protocol.md', protocol]]) {
      for (const m of md.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g)) {
        expect(() => readFileSync(join(root, 'docs', m[1])), name + ' -> ' + m[1]).not.toThrow();
      }
    }
  });
});

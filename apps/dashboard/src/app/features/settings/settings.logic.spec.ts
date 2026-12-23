import { describe, expect, it } from 'vitest';
import { Project } from '../../core/models';
import fr from '../../i18n/fr.json';
import { FRAMEWORKS, NO_CODE_STEPS, agentPrompt, agentPrompts, siteOrigin, diffPatch, firstEvent, fromPercent, githubError, hasEvents, isSelectorList, mcpSnippet, nameProblem, parseNumber, parseOrigins, parseRepo, parseParentOrigins, snippetFor, toPercent } from './settings.logic';

describe('parseOrigins', () => {
  it('accepts hosts, wildcards and ports, drops trailing slashes and duplicates', () => {
    expect(parseOrigins('https://a.com/\nhttps://*.b.com, http://localhost:4200\nhttps://a.com').origins)
      .toEqual(['https://a.com', 'https://*.b.com', 'http://localhost:4200']);
  });
  it('reports invalid entries', () => {
    expect(parseOrigins('example.com\nhttps://ok.io\nhttps://a.com/path').invalid).toEqual(['example.com', 'https://a.com/path']);
  });
});

describe('nameProblem', () => {
  it('asks for 1 to 100 characters, spaces around ignored, as the server does', () => {
    const t = (k: string) => k;
    expect(nameProblem(t, '  ')).toBe('auth.required');
    expect(nameProblem(t, ` ${'x'.repeat(100)} `)).toBe('');
    expect(nameProblem(t, 'x'.repeat(101))).toBe('common.nameTooLong');
  });
});

describe('githubError', () => {
  it('translates the known refusals and keeps an unknown sentence as it is', () => {
    const t = (k: string) => k;
    expect(githubError(t, 'GitHub refused the token: it is invalid, expired or revoked')).toBe('github.err.token');
    expect(githubError(t, 'The token lacks a permission on this repository (needs Issues: read and write, Contents: read): x')).toBe('github.err.permission');
    expect(githubError(t, 'Repository not found, or not visible to this token')).toBe('github.err.notFound');
    expect(githubError(t, 'GitHub rate limit reached: retrying after a minute')).toBe('github.err.rateLimit');
    expect(githubError(t, 'GitHub could not be reached: GitHub did not answer (timeout)')).toBe('github.err.unreachable');
    expect(githubError(t, 'token must be longer than or equal to 8 characters')).toBe('github.err.tokenShape');
    expect(githubError(t, 'GitHub answered 418: teapot')).toBe('GitHub answered 418: teapot');
  });
});

describe('isSelectorList', () => {
  it('accepts what a browser parses and refuses typos, an empty part and an open bracket', () => {
    for (const s of ['.card', '#a > .b, [data-x="1,2"]', ':is(.a, .b)']) expect(isSelectorList(s), s).toBe(true);
    for (const s of ['.a[', '.a, , .b', '.a,', '[foo', '.a{', '<div>']) expect(isSelectorList(s), s).toBe(false);
  });
});

describe('parseParentOrigins', () => {
  it('keeps the origin of full URLs and reports the entries without a scheme', () => {
    expect(parseParentOrigins('https://a.example.com/page, b.example.com\nhttp://localhost:3000 https://a.example.com')).toEqual({
      origins: ['https://a.example.com', 'http://localhost:3000'], invalid: ['b.example.com'],
    });
    expect(parseParentOrigins('  ')).toEqual({ origins: [], invalid: [] });
    expect(parseParentOrigins('javascript:alert(1)').invalid).toEqual(['javascript:alert(1)']);
  });
});

describe('numbers', () => {
  it('parses with bounds and comma decimals', () => {
    expect(parseNumber('12,5', 0, 100)).toBe(12.5);
    expect(parseNumber('101', 0, 100)).toBeNull();
    expect(parseNumber('1.5', 1, 10, true)).toBeNull();
    expect(parseNumber('', 0, 1)).toBeNull();
  });
  it('round-trips percentages', () => { expect(toPercent(0.125)).toBe('12.5'); expect(fromPercent('12.5')).toBe(0.125); });
  it('percentages below 0.1 % and float noise survive the round trip', () => {
    for (const rate of [0.0005, 0.00005, 0.07, 0.29, 0.1, 1, 0]) expect(fromPercent(toPercent(rate))).toBeCloseTo(rate, 10);
    expect(toPercent(0.0005)).toBe('0.05');
    expect(toPercent(0.07)).toBe('7');
  });
});

describe('diffPatch', () => {
  const p = { name: 'a', allowedOrigins: ['https://a.com'], replaySampleRate: 1 } as unknown as Project;
  it('keeps only changed fields', () => {
    expect(diffPatch(p, { name: 'a', allowedOrigins: ['https://a.com', 'https://b.com'], replaySampleRate: 1 })).toEqual({ allowedOrigins: ['https://a.com', 'https://b.com'] });
  });
});

describe('install', () => {
  it('builds snippets with key and host', () => {
    expect(snippetFor('html', 'pk_1', 'https://h')).toContain('data-key="pk_1"');
    expect(snippetFor('android', 'pk_1', 'https://h')).toContain('Options(host = "https://h")');
  });
  it('every snippet that imports a package says how to install it', () => {
    for (const fw of FRAMEWORKS) expect(snippetFor(fw, 'pk_1', 'https://h'), fw).toContain('pk_1');
    for (const fw of ['wordpress', 'shopify', 'webflow'] as const) expect(snippetFor(fw, 'pk_1', 'https://h')).toBe(snippetFor('html', 'pk_1', 'https://h'));
    // Google Tag Manager strips data-* from tags: they are set in ES5, on an element built by the script.
    const gtm = snippetFor('gtm', 'pk_1', 'https://h');
    expect(gtm).not.toMatch(/<script[^>]+data-|=>|\b(const|let) /);
    expect(gtm).toContain("setAttribute('data-key', 'pk_1')");
    for (const [fw, n] of Object.entries(NO_CODE_STEPS)) for (let i = 1; i <= n!; i++) expect(Object.keys(fr), `${fw} step ${i}`).toContain(`install.steps.${fw}.${i}`);
    for (const fw of ['npm', 'vue', 'nuxt', 'astro', 'angular', 'react'] as const) expect(snippetFor(fw, 'pk_1', 'https://h'), fw).toMatch(/^npm install @sheeptrack\/web\n/);
    expect(snippetFor('android', 'pk_1', 'https://h')).toMatch(/jitpack\.io[^]*implementation\("com\.github\.SheepHost\.sheeptrack:sheeptrack:/);
  });
  it('detects received events in the tolerated shapes', () => {
    expect(hasEvents([{ id: 1 }])).toBe(true);
    expect(hasEvents({ rows: [{}] })).toBe(true);
    expect(hasEvents({ total: 0, rows: [] })).toBe(false);
    expect(hasEvents(null)).toBe(false);
  });
});

describe('agentPrompt', () => {
  it('carries the key, the host, the guide URL and a ready-to-run doctor command', () => {
    const p = agentPrompt('pk_1', 'https://t.example');
    expect(p).toContain('Public key: pk_1');
    expect(p).toContain('https://t.example/llms.txt');
    expect(p).toContain('https://t.example/i/v1/doctor?key=pk_1&origin=');
  });
  it('gives every follow-up prompt the guide URL and a diff review, install first', () => {
    const ps = agentPrompts('pk_1', 'https://t.example');
    expect(ps.map((p) => p.id)).toEqual(['install', 'events', 'identify', 'flags', 'privacy', 'consent']);
    for (const p of ps) { expect(p.text).toContain('https://t.example/llms.txt'); expect(p.text).toContain('diff before committing'); }
  });
  it('with a custom tracking domain: the SDK host and the doctor go there, the guide and the dashboard stay on the instance', () => {
    const ps = agentPrompts('pk_1', 'https://stats.acme.com', 'https://t.example');
    const install = ps[0].text;
    expect(install).toContain('Host: https://stats.acme.com');
    expect(install).toContain('https://stats.acme.com/i/v1/doctor?key=pk_1');
    for (const p of ps) { expect(p.text).toContain('https://t.example/llms.txt'); expect(p.text).not.toContain('https://stats.acme.com/llms.txt'); }
    expect(ps.find((p) => p.id === 'flags')!.text).toContain('https://t.example/flags');
  });
});

describe('siteOrigin', () => {
  it('turns what people type into the origin the server checks', () => {
    expect(siteOrigin('markapage.fr')).toBe('https://markapage.fr');
    expect(siteOrigin(' https://www.markapage.fr/tarifs?x=1 ')).toBe('https://www.markapage.fr');
    expect(siteOrigin('localhost:5173')).toBe('http://localhost:5173');
    expect(siteOrigin('http://127.0.0.1:8080/app')).toBe('http://127.0.0.1:8080');
    expect(siteOrigin('HTTPS://Shop.Example.com:8443/')).toBe('https://shop.example.com:8443');
  });
  it('refuses what cannot be a web origin', () => {
    for (const v of ['', 'my site', 'intranet', 'ftp://x.fr', 'javascript:alert(1)', 'https://']) expect(siteOrigin(v)).toBeNull();
  });
});

describe('mcpSnippet', () => {
  const url = 'https://st.example.com/mcp';
  it('fills the URL and key for each client', () => {
    expect(mcpSnippet('claude-code', url, 'sk_1')).toBe('claude mcp add --transport http sheeptrack https://st.example.com/mcp --header "Authorization: Bearer sk_1"');
    expect(JSON.parse(mcpSnippet('json', url, 'sk_1'))).toEqual({ mcpServers: { sheeptrack: { url, headers: { Authorization: 'Bearer sk_1' } } } });
    expect(JSON.parse(mcpSnippet('desktop', url, 'sk_1')).mcpServers.sheeptrack.args).toEqual(['-y', 'mcp-remote', url, '--header', 'Authorization: Bearer sk_1']);
  });
});

describe('firstEvent', () => {
  it('reads name, page, time and device from the events body', () => {
    const e = { name: '$pageview', ts: '2026-11-08T10:00:00Z', props: { url: 'https://shop.example.com/', browser: 'Firefox', os: 'Linux' } };
    expect(firstEvent({ events: [e] })).toEqual({ name: '$pageview', ts: '2026-11-08T10:00:00Z', url: 'https://shop.example.com/', device: 'Firefox · Linux' });
    expect(firstEvent([{ name: 'app_open', ts: 't', props: { screen: 'Home', platform: 'android' } }])).toMatchObject({ url: 'Home', device: 'android' });
  });
  it('is null when there is no event or the shape is unknown', () => {
    expect(firstEvent({ events: [] })).toBeNull();
    expect(firstEvent({ total: 3 })).toBeNull();
    expect(firstEvent(null)).toBeNull();
  });
});

describe('parseNumber strictness', () => {
  it('refuses what Number() would accept by surprise', () => {
    for (const bad of ['1e2', '0x10', '1e', 'Infinity', '-1', '+5', '1,000,000', '1.2.3', '1,', ',5', '.5', ' ', '12abc', '1 000']) expect(parseNumber(bad, 0, 1e9), bad).toBeNull();
    expect(parseNumber(' 12,5 ', 0, 100)).toBe(12.5);
    expect(parseNumber('0', 0, 100)).toBe(0);
    expect(parseNumber('100', 0, 100)).toBe(100);
    expect(parseNumber('0,125', 0, 100)).toBe(0.125);
  });
  it('a count is digits only: "1,000" is not read as 1', () => {
    expect(parseNumber('1,000', 1, 3650, true)).toBeNull();
    expect(parseNumber('1.000', 1, 3650, true)).toBeNull();
    expect(parseNumber('12.0', 1, 3650, true)).toBeNull();
    expect(parseNumber('365', 1, 3650, true)).toBe(365);
    expect(parseNumber('3651', 1, 3650, true)).toBeNull();
    expect(parseNumber('0', 1, 3650, true)).toBeNull();
  });
  it('the percentage fields follow', () => { expect(fromPercent('1e2')).toBeNull(); expect(fromPercent('50')).toBe(0.5); expect(fromPercent('101')).toBeNull(); });
});

describe('parseRepo', () => {
  it('accepts owner/repo and the URLs an admin pastes', () => {
    expect(parseRepo('acme/shop')).toBe('acme/shop');
    expect(parseRepo('  https://github.com/acme/shop/ ')).toBe('acme/shop');
    expect(parseRepo('https://ghe.example.com/acme/shop.git')).toBe('acme/shop');
    expect(parseRepo('git@github.com:acme/shop.git')).toBe('acme/shop');
  });
  it('refuses anything else', () => {
    for (const bad of ['', 'acme', 'acme/shop/issues', 'a/..', 'https://github.com/acme', 'a b/c', '../x']) expect(parseRepo(bad)).toBeNull();
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { I18n } from '../../core/i18n';
import { parseInline, parseMarkdown, safeLink } from './markdown';
import { Markdown } from './markdown-view';

describe('markdown parser', () => {
  it('parses paragraphs, lists, bold, code and fences', () => {
    const b = parseMarkdown('Hello **world** and `x`.\nSecond line.\n\n- a\n- b\n  more\n\n1. one\n2. two\n\n```ts\nconst a = 1;\n\nlet b;\n```\nafter');
    expect(b.map((x) => x.k)).toEqual(['p', 'ul', 'ol', 'pre', 'p']);
    expect(b[0]).toEqual({ k: 'p', c: [{ k: 'text', v: 'Hello ' }, { k: 'b', c: [{ k: 'text', v: 'world' }] }, { k: 'text', v: ' and ' }, { k: 'code', v: 'x' }, { k: 'text', v: '.' + ' Second line.' }] });
    expect(b[1]).toMatchObject({ k: 'ul', items: [[{ v: 'a' }], [{ v: 'b more' }]] });
    expect(b[3]).toEqual({ k: 'pre', lang: 'ts', v: 'const a = 1;\n\nlet b;' });
  });

  it('reads "- 1. step" as an ordered item, not a bullet with a typed number', () => {
    const b = parseMarkdown('- 1. **Save**\n- 2. Publish\n  now\n\n- plain\n- 3) also numbered');
    expect(b.map((x) => x.k)).toEqual(['ol', 'ul', 'ol']);
    expect(b[0]).toMatchObject({ k: 'ol', items: [[{ k: 'b', c: [{ v: 'Save' }] }], [{ v: 'Publish now' }]] });
    expect(b[1]).toMatchObject({ k: 'ul', items: [[{ v: 'plain' }]] });
    expect(b[2]).toMatchObject({ k: 'ol', items: [[{ v: 'also numbered' }]] });
    expect(parseMarkdown('- 2024 was a year')).toMatchObject([{ k: 'ul', items: [[{ v: '2024 was a year' }]] }]); // a number without "." stays a bullet
    // a list cut by a code block goes on at its typed number; one that starts at 1 carries no start
    const cut = parseMarkdown('- 1. a\n- 2. b\n\n```\nx\n```\n\n- 3. c');
    expect(cut.map((x) => x.k)).toEqual(['ol', 'pre', 'ol']);
    expect(cut[0]).not.toHaveProperty('start');
    expect(cut[2]).toMatchObject({ k: 'ol', start: 3, items: [[{ v: 'c' }]] });
  });

  it('keeps links to internal routes and https only', () => {
    expect(parseInline('[a](/funnels) [b](https://example.com/x)')).toEqual([
      { k: 'a', href: '/funnels', internal: true, v: 'a' }, { k: 'text', v: ' ' }, { k: 'a', href: 'https://example.com/x', internal: false, v: 'b' },
    ]);
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'http://example.com', '//evil.com', '/\\evil.com', 'https:evil.com', ' javascript:1', 'vbscript:x'])
      expect(safeLink(bad), bad).toBeNull();
    expect(parseInline('[click](javascript:alert(1))')).toEqual([{ k: 'text', v: 'click' }, { k: 'text', v: ')' }]); // the unsafe URL is dropped, only text remains
  });
});

describe('markdown rendering', () => {
  async function render(source: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(Markdown);
    f.componentRef.setInput('source', source);
    f.detectChanges();
    await f.whenStable();
    return f.nativeElement;
  }

  it('escapes raw HTML and never creates script or event-handler nodes', async () => {
    const el = await render('<script>alert(1)</script> <img src=x onerror=alert(1)> **<b onclick=x>y</b>** [z](javascript:alert(1)) [w](  ) `<i>`');
    expect(el.querySelector('script, img, b, i')).toBeNull();
    expect([...el.querySelectorAll('*')].some((n) => [...n.attributes].some((a) => a.name.startsWith('on')))).toBe(false);
    expect(el.textContent).toContain('<script>alert(1)</script>');
    expect(el.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('renders https links with noopener and internal links as routes', async () => {
    const el = await render('[ext](https://example.com) [int](/paths?x=1)');
    const [ext, int] = Array.from(el.querySelectorAll('a'));
    expect(ext.getAttribute('rel')).toBe('noopener noreferrer');
    expect(ext.getAttribute('target')).toBe('_blank');
    expect(int.getAttribute('href')).toContain('/paths');
    expect(int.getAttribute('target')).toBeNull();
  });

  it('renders headings, one level lower when nested, and a table', async () => {
    const el = await render('# T\n## S **b**\ntext\n\n| A | B |\n|---|:--|\n| 1 | 2 |\n| only |\nafter');
    expect(el.querySelector('h1')?.textContent).toBe('T');
    expect(el.querySelector('h2 strong')?.textContent).toBe('b');
    expect([...el.querySelectorAll('th')].map((x) => x.textContent!.trim())).toEqual(['A', 'B']);
    expect([...el.querySelectorAll('td')].map((x) => x.textContent!.trim())).toEqual(['1', '2', 'only', '']);
    expect(el.textContent).toContain('after');
  });

  it('a bar or a hash that starts no table and no heading stays text', async () => {
    const el = await render('| a | b |\n\n#tag and #### four');
    expect(el.querySelector('table, h1, h2, h3, h4')).toBeNull();
    expect(el.textContent).toContain('| a | b |');
    expect(el.textContent).toContain('#tag');
  });

  it('renders lists and a code block with a copy button', async () => {
    const el = await render('- a\n- b\n\n```\nnpm i\n```');
    expect(el.querySelectorAll('ul > li')).toHaveLength(2);
    expect(el.querySelector('pre code')?.textContent).toBe('npm i');
    expect(el.querySelector('st-code-block button')).not.toBeNull();
  });

  it('numbers a list that goes on after a code block from its typed number', async () => {
    const el = await render('- 1. a\n\n```\nx\n```\n\n- 2. b');
    const ols = el.querySelectorAll('ol');
    expect(ols).toHaveLength(2);
    expect(ols[0].getAttribute('start')).toBeNull();
    expect(ols[1].getAttribute('start')).toBe('2');
  });
});

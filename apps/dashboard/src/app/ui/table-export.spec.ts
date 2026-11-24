import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Table, toCsv } from './table';

describe('toCsv numbers', () => {
  const cols = [{ key: 'n', label: 'Name' }, { key: 'v', label: 'Value', num: true }];
  const line = (v: unknown, sep?: string, c = cols) => toCsv(c, [{ n: 'a', v }], sep).split('\n')[1];

  it.each(['-5', '-', '12 345,6', '-1.5', '42%', '-3,2%', '+4', '1 234,5', '-0,0%'])('a pre-formatted number %j in a num column is left as is', (v) => {
    expect(line(v)).toBe(`"a","${v}"`);
  });

  it('keeps neutralising what is not purely numeric, and the same text outside a num column', () => {
    expect(line('=1+1')).toBe(`"a","'=1+1"`);
    expect(line('-5+cmd')).toBe(`"a","'-5+cmd"`);
    expect(line('+1;2')).toBe(`"a","'+1;2"`);
    expect(line('@x')).toBe(`"a","'@x"`);
    expect(line('\t1')).toBe(`"a","'\t1"`);
    expect(line('-5', ',', [cols[0], { key: 'v', label: 'V' }])).toBe(`"a","'-5"`);
    expect(line('-', ',', [cols[0], { key: 'v', label: 'V' }])).toBe(`"a","'-"`);
    expect(line('-')).toBe(`"a","-"`);
  });

  it('with the French separator, raw numbers get a decimal comma; strings and others are untouched', () => {
    expect(line(1234.5, ';')).toBe('"a";"1234,5"');
    expect(line(-0.25, ';')).toBe('"a";"-0,25"');
    expect(line(7, ';')).toBe('"a";"7"');
    expect(line(1234.5, ',')).toBe('"a","1234.5"');
    expect(line('1.5', ';')).toBe('"a";"1.5"');
    expect(line(null, ';')).toBe('"a";""');
    expect(line(undefined)).toBe('"a",""');
  });
});

@Component({
  imports: [Table],
  template: `<st-table [columns]="cols" [rows]="rows" [clickable]="clickable()" /><st-table [columns]="cols" [rows]="rows" [clickable]="true" />`,
})
class Host { cols = [{ key: 'a', label: 'A' }]; rows = [{ a: 'x' }]; clickable = signal(true); }

describe('Table row hint', () => {
  it('a clickable row is described by a screen-reader hint, unique per table; a plain row is not', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const trs = [...f.nativeElement.querySelectorAll('tbody tr')] as HTMLElement[];
    const ids = trs.map((tr) => tr.getAttribute('aria-describedby')!);
    expect(ids[0]).toBeTruthy(); expect(ids[1]).toBeTruthy(); expect(ids[0]).not.toBe(ids[1]);
    for (const [i, id] of ids.entries()) {
      const hint = f.nativeElement.querySelector(`#${id}`) as HTMLElement;
      expect(hint.classList.contains('sr-only')).toBe(true);
      expect(hint.textContent!.trim().length).toBeGreaterThan(0);
      expect(trs[i].closest('st-table')!.contains(hint)).toBe(true);
    }
    f.componentInstance.clickable.set(false); f.detectChanges();
    const first = f.nativeElement.querySelector('tbody tr') as HTMLElement;
    expect(first.hasAttribute('aria-describedby')).toBe(false);
  });
});

import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Table, toCsv } from './table';

@Component({
  imports: [Table],
  template: `<st-table [columns]="cols" [rows]="rows" [clickable]="clickable()" (rowClick)="clicked = clicked + 1">
    <ng-template #stCell let-row><button type="button">{{ row.a }}</button></ng-template>
  </st-table>`,
})
class Host { cols = [{ key: 'a', label: 'A' }]; rows = [{ a: 'x' }]; clickable = signal(true); clicked = 0; }

describe('Table row keys', () => {
  const key = (el: Element, k: string) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e; };
  function setup() {
    const f = TestBed.createComponent(Host); f.detectChanges();
    return { f, tr: f.nativeElement.querySelector('tbody tr') as HTMLElement, btn: f.nativeElement.querySelector('tbody button') as HTMLElement };
  }

  it('a clickable row keeps its table semantics: focusable, but no role override', () => {
    const { f, tr } = setup();
    expect(tr.hasAttribute('role')).toBe(false);
    expect(tr.getAttribute('tabindex')).toBe('0');
    expect(tr.closest('table')?.querySelectorAll('tbody td').length).toBe(1);
    tr.click();
    expect(f.componentInstance.clicked).toBe(1);
    f.componentInstance.clickable.set(false); f.detectChanges();
    expect(tr.hasAttribute('tabindex')).toBe(false);
    expect(tr.hasAttribute('role')).toBe(false);
  });

  it('Enter and Space on the row open it', () => {
    const { f, tr } = setup();
    expect(key(tr, 'Enter').defaultPrevented).toBe(true);
    expect(key(tr, ' ').defaultPrevented).toBe(true);
    expect(f.componentInstance.clicked).toBe(2);
  });

  it('keys on a control inside the row stay with that control', () => {
    const { f, btn } = setup();
    expect(key(btn, ' ').defaultPrevented).toBe(false);
    key(btn, 'Enter');
    expect(f.componentInstance.clicked).toBe(0);
  });

  it('a non-clickable row leaves Space alone', () => {
    const { f, tr } = setup();
    f.componentInstance.clickable.set(false); f.detectChanges();
    expect(key(tr, ' ').defaultPrevented).toBe(false);
    expect(f.componentInstance.clicked).toBe(0);
  });
});

describe('toCsv', () => {
  const cols = [{ key: 'n', label: 'Name' }, { key: 'v', label: 'Value', num: true }];
  it('neutralises formulas from tracked-site data, keeps numbers and quotes', () => {
    const csv = toCsv(cols, [{ n: '=HYPERLINK("https://evil/","x")', v: -5 }, { n: '+1', v: 2 }, { n: '@a', v: 0 }, { n: 'plain "q"', v: 1 }]);
    const lines = csv.split('\n');
    expect(lines[1]).toBe(`"'=HYPERLINK(""https://evil/"",""x"")","-5"`);
    expect(lines[2]).toBe(`"'+1","2"`);
    expect(lines[3]).toBe(`"'@a","0"`);
    expect(lines[4]).toBe(`"plain ""q""","1"`);
  });
  it('uses the given separator and survives empty rows', () => {
    expect(toCsv(cols, [{ n: 'a', v: 1 }], ';')).toBe('"Name";"Value"\n"a";"1"');
    expect(toCsv(cols, [])).toBe('"Name","Value"');
  });
});

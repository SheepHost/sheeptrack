import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Table } from './table';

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

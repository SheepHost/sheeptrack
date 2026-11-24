import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConfirmSheet } from './confirm-sheet';

/** The pages' exact pattern: `[open]="!!x()" (openChange)="$event || x.set(null)" (confirmed)="handler(x())"`. */
@Component({
  imports: [ConfirmSheet],
  template: `<st-confirm-sheet [open]="!!x()" (openChange)="$event || x.set(null)" title="T" message="M" (confirmed)="handler(x())" />`,
})
class Host {
  x = signal<string | null>(null);
  seen: (string | null)[] = [];
  handler(v: string | null) { this.seen.push(v); }
}

/** The `!$event && x.set(null)` flavour used by the playlists page. */
@Component({
  imports: [ConfirmSheet],
  template: `<st-confirm-sheet [open]="!!x()" (openChange)="!$event && x.set(null)" title="T" message="M" (confirmed)="handler(x())" />`,
})
class HostNot extends Host {}

describe('ConfirmSheet', () => {
  function setup<T extends Host>(type: new () => T) {
    const f = TestBed.createComponent(type);
    f.componentInstance.x.set('row-1'); f.detectChanges();
    const buttons = [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('footer button, [sheet-actions] button, button')];
    const confirm = buttons.filter((b) => !b.getAttribute('aria-label')).at(-1)!; // last footer button = confirm
    return { f, h: f.componentInstance, confirm };
  }

  it.each([Host, HostNot])('confirmed fires while the consumer still holds its value, then the consumer clears it (%o)', (type) => {
    const { f, h, confirm } = setup(type as new () => Host);
    confirm.click(); f.detectChanges();
    expect(h.seen).toEqual(['row-1']);
    expect(h.x()).toBeNull();
  });

  it('a double click emits once', () => {
    const { f, h, confirm } = setup(Host);
    confirm.click(); confirm.click(); f.detectChanges(); confirm.click();
    expect(h.seen).toEqual(['row-1']);
  });
});

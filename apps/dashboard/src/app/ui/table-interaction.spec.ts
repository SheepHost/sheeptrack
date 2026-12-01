import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';
import { Table } from './table';

@Component({
  imports: [Table],
  template: `
    <st-table [columns]="cols" [rows]="rows" [clickable]="true" csvName="events" (rowClick)="opened.push($event.id)">
      <ng-template #stCell let-row let-col="col">
        @if (col.key === 'go') { <a href="#x" class="link" (click)="$event.preventDefault()"><span class="inner">go</span></a><button class="btn" type="button">b</button> }
        @else { <span class="txt">{{ row[col.key] }}</span> }
      </ng-template>
    </st-table>`,
})
class Host {
  cols = [{ key: 'name', label: 'Name' }, { key: 'time', label: 'Time', value: (r: { ts: string }) => r.ts }, { key: 'props', label: 'Props', value: (r: { props: object }) => JSON.stringify(r.props) }, { key: 'go', label: 'Go' }];
  rows = [{ id: 'r1', name: 'é;"q"', time: 'Today, 10:09', ts: '2026-10-25T10:09:00.000Z', props: { plan: 'pro' }, go: '' }];
  opened: string[] = [];
  lang = signal('en');
}

describe('Table interaction', () => {
  it('a click on a link or a button inside a cell does not also open the row, a click on plain text does', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    el.querySelector<HTMLElement>('.link')!.click();
    el.querySelector<HTMLElement>('.inner')!.click(); // a child of the link
    el.querySelector<HTMLElement>('.btn')!.click();
    expect(f.componentInstance.opened).toEqual([]);
    el.querySelector<HTMLElement>('.txt')!.click();
    expect(f.componentInstance.opened).toEqual(['r1']);
    el.querySelector<HTMLElement>('tbody tr')!.click(); // the row itself
    expect(f.componentInstance.opened).toEqual(['r1', 'r1']);
  });
});

describe('Table CSV export', () => {
  let blobs: Blob[], revoke: ReturnType<typeof vi.fn>, clicked: HTMLAnchorElement[];
  beforeEach(() => {
    vi.useFakeTimers();
    blobs = []; clicked = [];
    revoke = vi.fn();
    URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:x'; };
    URL.revokeObjectURL = revoke as never;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this); });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  async function exportIn(lang: 'fr' | 'en') {
    TestBed.inject(Settings).set({ lang });
    await TestBed.inject(I18n).ready;
    TestBed.flushEffects();
    const f = TestBed.createComponent(Host); f.detectChanges();
    (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.tools button')!.click();
    return new Response(blobs[0]).arrayBuffer().then((b) => new Uint8Array(b));
  }

  it('starts with a BOM, uses `value` accessors (ISO time, JSON props), and the separator of the language', async () => {
    vi.useRealTimers();
    const bytes = await exportIn('fr');
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    const [head, line] = text.split('\n');
    expect(head).toBe('"Name";"Time";"Props";"Go"');
    expect(line).toBe('"é;""q""";"2026-10-25T10:09:00.000Z";"{""plan"":""pro""}";""');
  });

  it('English uses a comma, and the blob URL is not revoked before the download had time to read it', async () => {
    vi.useRealTimers();
    const bytes = await exportIn('en');
    expect(new TextDecoder().decode(bytes).split('\n')[0]).toBe('"Name","Time","Props","Go"');
    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe('events.csv');
    expect(revoke).not.toHaveBeenCalled();
    expect(document.body.contains(clicked[0])).toBe(false); // the temporary link is gone
  });

  it('revokes the blob URL later', async () => {
    await exportIn('en').catch(() => undefined);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(revoke).toHaveBeenCalledWith('blob:x');
  });
});

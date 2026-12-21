import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Select } from './select';

@Component({ imports: [Select], template: `<st-select #s [options]="o" [value]="v()" (valueChange)="pick($event, s)" />` })
class Host {
  o = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: '__new', label: '+ New' }];
  v = signal('a');
  pick(x: string, s: Select): void { if (x === '__new') s.value.set(this.v()); else this.v.set(x); }
}

describe('st-select', () => {
  it('goes back to the current value when the parent refuses the choice (an entry that is an action)', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const el = (f.nativeElement as HTMLElement).querySelector('select')!;
    const choose = (v: string) => { el.value = v; el.dispatchEvent(new Event('change')); f.detectChanges(); return el.value; };
    expect(choose('__new')).toBe('a');
    expect(choose('b')).toBe('b');
    expect(choose('__new')).toBe('b');
  });
});

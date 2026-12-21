import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AdminApi, AdminJournalEntry } from './admin.api';
import { AdminJournal } from './admin-common';

const entry = (id: string): AdminJournalEntry => ({ id, actor: 'user:u1', actorEmail: 'op@example.com', action: 'operator.plan.create', target: null, organizationId: null, metadata: {}, ts: '2026-12-01T10:00:00.000Z' }) as unknown as AdminJournalEntry;

describe('AdminJournal', () => {
  it('asks for older entries after the id of the last one (the server refuses a date)', async () => {
    const journal = vi.fn(() => of({ items: [entry('b'), entry('c')], nextBefore: null }));
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: AdminApi, useValue: { journal } }] });
    const f = TestBed.createComponent(AdminJournal);
    f.componentRef.setInput('items', [entry('a'), entry('b')]); f.componentRef.setInput('more', true);
    const added: string[] = [];
    f.componentInstance.older.subscribe((l) => added.push(...l.map((e) => e.id)));
    await (f.componentInstance as unknown as { loadMore(): Promise<void> }).loadMore();
    expect(journal).toHaveBeenCalledWith('b');
    expect(added).toEqual(['c']);
  });
});

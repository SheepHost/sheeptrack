import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { SettingsApi } from '../settings/settings.api';
import { everReceived } from './ever-received';

describe('everReceived', () => {
  it.each([true, false])('answers with or without view_personal_data (%s)', async (personal) => {
    const api = { events: vi.fn(() => of({ events: [{ name: 'x' }] })), eventNames: vi.fn(() => of([{ name: 'x', count: 1 }])) };
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: { can: () => personal } }, { provide: SettingsApi, useValue: api },
        { provide: GlobalFilters, useValue: { value: signal({ project: 'p1' }) } },
      ],
    });
    const r = TestBed.runInInjectionContext(() => everReceived(() => true));
    r(); await vi.waitFor(() => { TestBed.tick(); expect(r()).toBe(true); });
    expect(api.events).toHaveBeenCalledTimes(personal ? 1 : 0); // the raw events are refused (403) without the capability
    expect(api.eventNames).toHaveBeenCalledTimes(personal ? 0 : 1);
  });
});

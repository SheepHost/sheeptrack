import { Signal, computed, inject, resource } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { SettingsApi } from '../settings/settings.api';
import { hasEvents } from '../settings/settings.logic';

/**
 * Whether the current project ever received an event, whatever the global filters: tells "install the SDK" from
 * "nothing for these filters". Asked only while `when()` holds (a view is empty), null until known.
 */
export function everReceived(when: () => boolean): Signal<boolean | null> {
  const api = inject(SettingsApi), filters = inject(GlobalFilters), ws = inject(Workspace);
  const r = resource({
    params: () => (when() ? filters.value().project ?? undefined : undefined),
    loader: ({ params }) => firstValueFrom(ws.can('view_personal_data') ? api.events(params) : api.eventNames(params)).then(hasEvents),
  });
  // A failed check counts as "never": the install hint is the safe fallback.
  return computed(() => (r.hasValue() ? r.value() : r.error() ? false : null));
}

/** Widest preset with no environment, version or cohort filter: the "show me something" escape of an empty view. */
export const WIDE_FILTERS = { range: '90d', env: null, version: null, cohort: null, notCohort: null } as const;

import { signal } from '@angular/core';
import { Params } from '@angular/router';
import { Filters, serializeFilters } from '../../core/filters';

/** The list (with its filters, sort and collection) a session was opened from: "back" from the player returns there instead of to an unfiltered list. */
export const listReturn = signal<{ project: string; url: string } | null>(null);

/**
 * Pages of the list walked through when a session was opened: cursors[index] is the page it was on, valid for the filters in `scope` only.
 * Coming back from the session shows that page again.
 */
export interface ListPager { scope: string; cursors: (string | null)[]; index: number }
export const listPager = signal<ListPager | null>(null);

/**
 * Query of the link back to the list: everything the list had (its filters, sort, collection), but the global filters (organization, project,
 * period, environment, version) are the ones in force now, so a period changed on the player page is not undone by going back. A global filter
 * that is at its default now is removed from the list's query rather than left at the value it had.
 */
export function backQuery(listQuery: Params, current: Filters): Params {
  const merged = { ...listQuery, ...serializeFilters(current) };
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v != null));
}

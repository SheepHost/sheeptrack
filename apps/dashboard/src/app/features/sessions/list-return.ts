import { signal } from '@angular/core';

/** The list (with its filters, sort and collection) a session was opened from: "back" from the player returns there instead of to an unfiltered list. */
export const listReturn = signal<{ project: string; url: string } | null>(null);

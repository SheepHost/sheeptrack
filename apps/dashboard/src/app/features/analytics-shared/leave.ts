import { effect, untracked } from '@angular/core';
import { Workspace } from '../../core/workspace';

/** A page about one item of a project (a dashboard, a cohort): another project does not have it, so choosing one runs `leave` (back to the list). */
export function leaveOnProjectChange(ws: Workspace, leave: () => void): void {
  let first: string | undefined;
  effect(() => {
    const p = ws.project()?.id;
    if (!p || p === first) return;
    if (first) untracked(leave);
    first = p;
  });
}

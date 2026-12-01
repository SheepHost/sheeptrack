import { PathsQuery, QueryFilters } from '../../core/api-analytics';
import { clampInt } from '../retention/retention.logic';
import { parsePatterns } from './sankey.logic';

/** Tabs of the Paths page, in display order (also listed in the command palette). */
export const PATHS_TABS = ['paths', 'lifecycle', 'stickiness', 'correlation', 'attribution'] as const;

export interface PathsDraft { startPath: string; endPath: string; steps: number; limit: number; patterns: string }
export const DEFAULT_PATHS: PathsDraft = { startPath: '', endPath: '', steps: 4, limit: 20, patterns: '' };

export function buildPathsQuery(d: PathsDraft, filters: QueryFilters): PathsQuery {
  const groupPatterns = parsePatterns(d.patterns);
  return {
    steps: clampInt(d.steps, 2, 10, DEFAULT_PATHS.steps), limit: clampInt(d.limit, 1, 200, DEFAULT_PATHS.limit),
    ...(d.startPath.trim() ? { startPath: d.startPath.trim() } : {}), ...(d.endPath.trim() ? { endPath: d.endPath.trim() } : {}),
    ...(groupPatterns.length ? { groupPatterns } : {}), filters,
  };
}

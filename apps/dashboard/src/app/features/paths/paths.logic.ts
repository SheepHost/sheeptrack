import { PathsQuery, QueryFilters } from '../../core/api-analytics';
import { parsePatterns } from './sankey.logic';

/** Tabs of the Paths page, in display order (also listed in the command palette). */
export const PATHS_TABS = ['paths', 'lifecycle', 'stickiness', 'correlation', 'attribution'] as const;

export interface PathsDraft { startPath: string; endPath: string; steps: number; limit: number; patterns: string }
export const DEFAULT_PATHS: PathsDraft = { startPath: '', endPath: '', steps: 4, limit: 20, patterns: '' };

export function buildPathsQuery(d: PathsDraft, filters: QueryFilters): PathsQuery {
  const groupPatterns = parsePatterns(d.patterns);
  return {
    steps: Math.min(10, Math.max(2, d.steps)), limit: Math.min(200, Math.max(1, d.limit)),
    ...(d.startPath.trim() ? { startPath: d.startPath.trim() } : {}), ...(d.endPath.trim() ? { endPath: d.endPath.trim() } : {}),
    ...(groupPatterns.length ? { groupPatterns } : {}), filters,
  };
}

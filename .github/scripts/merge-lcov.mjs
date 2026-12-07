// Merges the LCOV reports written by `pnpm test:coverage` and `pnpm test:e2e:coverage` (each in <package>/coverage/) into
// one file for SonarQube, with paths relative to the repository root.
// Each report names files relative to its package, sometimes outside it (the server e2e suite also runs ee/server). Records
// that land outside the repository (temporary folders of the tests) or in built or generated code are dropped.
// Usage: node .github/scripts/merge-lcov.mjs [output, default coverage/lcov.info]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path';

const root = process.cwd();
const output = process.argv[2] ?? 'coverage/lcov.info';
const WORKSPACES = ['apps', 'packages', 'ee'];
const SKIPPED = /(^|\/)(node_modules|dist|generated)\//;

const list = (dir, options) => {
  try {
    return readdirSync(dir, options);
  } catch {
    return [];
  }
};

const reports = [];
for (const workspace of WORKSPACES) {
  const packages = list(workspace, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => posix.join(workspace, d.name));
  for (const pkg of packages) {
    for (const f of list(join(pkg, 'coverage'), { recursive: true })) {
      if (String(f).endsWith('.info')) reports.push({ pkg, file: posix.join(pkg, 'coverage', String(f).split(sep).join('/')) });
    }
  }
}

const toRepoPath = (pkg, path) => {
  const p = isAbsolute(path) ? relative(root, path).split(sep).join('/') : posix.normalize(posix.join(pkg, path.split(sep).join('/')));
  return p.startsWith('../') || p === '..' || isAbsolute(p) || SKIPPED.test(p) ? null : p;
};

// One record per file: the same source file is covered by several reports (the server by its unit and e2e tests, and by
// ee/server), and the hit counts are added up.
const files = new Map();
for (const { pkg, file } of reports) {
  let records = 0, dropped = 0;
  for (const block of readFileSync(file, 'utf8').split(/^end_of_record\s*$/m)) {
    const sf = /^SF:(.+)$/m.exec(block);
    if (!sf) continue;
    const path = toRepoPath(pkg, sf[1].trim());
    if (!path) { dropped++; continue; }
    records++;
    const entry = files.get(path) ?? { lines: new Map(), branches: new Map() };
    files.set(path, entry);
    for (const [, line, hits] of block.matchAll(/^DA:(\d+),(\d+)/gm)) entry.lines.set(+line, (entry.lines.get(+line) ?? 0) + +hits);
    for (const [, key, taken] of block.matchAll(/^BRDA:(\d+,[^,]+,[^,]+),(\d+|-)$/gm)) {
      entry.branches.set(key, (entry.branches.get(key) ?? 0) + (taken === '-' ? 0 : +taken));
    }
  }
  console.log(`${file}: ${records} files kept, ${dropped} outside the sources`);
}

const kept = [...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, { lines, branches }]) => {
  const out = [`SF:${path}`];
  for (const [line, hits] of [...lines].sort((a, b) => a[0] - b[0])) out.push(`DA:${line},${hits}`);
  out.push(`LF:${lines.size}`, `LH:${[...lines.values()].filter((h) => h > 0).length}`);
  for (const [key, taken] of branches) out.push(`BRDA:${key},${taken}`);
  out.push(`BRF:${branches.size}`, `BRH:${[...branches.values()].filter((h) => h > 0).length}`, 'end_of_record');
  return out.join('\n');
});

if (!kept.length) {
  console.error('No coverage record found: did `pnpm test:coverage` run?');
  process.exit(1);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${kept.join('\n')}\n`);
console.log(`${output}: ${kept.length} files from ${reports.length} reports`);

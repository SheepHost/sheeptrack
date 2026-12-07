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

const kept = [];
for (const { pkg, file } of reports) {
  let records = 0, dropped = 0;
  for (const block of readFileSync(file, 'utf8').split(/^end_of_record\s*$/m)) {
    const sf = /^SF:(.+)$/m.exec(block);
    if (!sf) continue;
    const path = toRepoPath(pkg, sf[1].trim());
    if (!path) { dropped++; continue; }
    records++;
    kept.push(`${block.slice(sf.index).replace(/^SF:.+$/m, `SF:${path}`).trim()}\nend_of_record`);
  }
  console.log(`${file}: ${records} files kept, ${dropped} outside the sources`);
}

if (!kept.length) {
  console.error('No coverage record found: did `pnpm test:coverage` run?');
  process.exit(1);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${kept.join('\n')}\n`);
console.log(`${output}: ${kept.length} records from ${reports.length} reports`);

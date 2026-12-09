// Checks what npm would publish for the packages released to npm: only the expected top-level entries, no source maps, tests or env files.
// Usage: node .github/scripts/check-pack.mjs   (run after the build: @sheeptrack/web publishes dist/)
import { execFileSync } from 'node:child_process';

const packages = {
  'packages/sdk-web': { dirs: ['dist/'], files: ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE'], must: ['dist/esm/index.js', 'dist/types/index.d.ts'] },
  'packages/cli': { dirs: ['bin/'], files: ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE'], must: ['bin/sheeptrack.mjs'] },
};
const forbidden = /(\.map$|\.test\.|\.spec\.|(^|\/)\.env|(^|\/)src\/|tsconfig|\.pem$|\.key$)/;

let bad = 0;
for (const [dir, rule] of Object.entries(packages)) {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8' }));
  const paths = pack.files.map((f) => f.path);
  const problems = [
    ...paths.filter((p) => !rule.files.includes(p) && !rule.dirs.some((d) => p.startsWith(d))).map((p) => `unexpected file ${p}`),
    ...paths.filter((p) => forbidden.test(p)).map((p) => `forbidden file ${p}`),
    ...rule.must.filter((p) => !paths.includes(p)).map((p) => `missing file ${p}`),
  ];
  for (const p of problems) console.error(`${dir}: ${p}`);
  bad += problems.length;
  console.log(`${dir}: ${paths.length} files, ${problems.length} problem(s)`);
}
process.exit(bad ? 1 : 0);

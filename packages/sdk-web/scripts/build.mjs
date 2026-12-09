// Core as IIFE for <script>, ESM (+ lazy chunks) for npm. replay/consent/fingerprint are self-contained ESM files shared by both.
import { build } from 'esbuild';
const common = { bundle: true, minify: true, target: 'es2020', legalComments: 'none', logLevel: 'warning' };
await build({ ...common, format: 'esm', outdir: 'dist/esm', splitting: true, chunkNames: 'chunk-[hash]',
  entryPoints: { index: 'src/index.ts', replay: 'src/replay.ts', consent: 'src/consent.ts', fingerprint: 'src/fingerprint.ts' } });
await build({ ...common, format: 'iife', outfile: 'dist/sheeptrack.js', entryPoints: ['src/iife.ts'],
  plugins: [{ name: 'lazy', setup(b) {
    b.onResolve({ filter: /^\.\/(replay|consent|fingerprint)\.js$/ }, (a) => ({ path: a.path, external: true }));
  } }] });
await build({ ...common, format: 'esm', outdir: 'dist', entryPoints: { replay: 'src/replay.ts', consent: 'src/consent.ts', fingerprint: 'src/fingerprint.ts' } });

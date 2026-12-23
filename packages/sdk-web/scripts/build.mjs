// Core as IIFE for <script>, ESM (+ lazy chunks) for npm. replay/consent/fingerprint/hints/strict are self-contained ESM files shared by both.
import { build } from 'esbuild';
import { iife } from './iife.mjs';
const common = { bundle: true, minify: true, target: 'es2020', legalComments: 'none', logLevel: 'warning' };
await build({ ...common, format: 'esm', outdir: 'dist/esm', splitting: true, chunkNames: 'chunk-[hash]',
  entryPoints: { index: 'src/index.ts', replay: 'src/replay.ts', consent: 'src/consent.ts', fingerprint: 'src/fingerprint.ts', hints: 'src/hints.ts', strict: 'src/strict.ts' } });
await build({ ...common, ...iife, outfile: 'dist/sheeptrack.js' });
await build({ ...common, format: 'esm', outdir: 'dist', entryPoints: { replay: 'src/replay.ts', consent: 'src/consent.ts', fingerprint: 'src/fingerprint.ts', hints: 'src/hints.ts', strict: 'src/strict.ts' } });

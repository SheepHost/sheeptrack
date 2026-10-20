import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/main.ts'], bundle: true, minify: true, format: 'iife', target: 'es2022',
  outfile: 'dist/player.js', loader: { '.css': 'css' }, legalComments: 'none',
});
cpSync('index.html', 'dist/index.html');

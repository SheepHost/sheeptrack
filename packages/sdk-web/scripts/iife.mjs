// esbuild options of the classic <script> build (dist/sheeptrack.js), shared with test/lazy-files.test.ts.
// The tag loads the script from another origin, without `crossorigin`: browsers then refuse a relative import() ("the base URL is
// about:blank"), so no banner and no replay. The lazy files are imported by absolute URL instead, next to the script's own `src`.
import { readFile } from 'node:fs/promises';
const LAZY = /import\('(\.\/(?:replay|consent|fingerprint|hints|strict)\.js)'\)/g;
export const iife = {
  format: 'iife', entryPoints: ['src/iife.ts'],
  plugins: [{ name: 'lazy', setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/](index|debug)\.ts$/ }, async ({ path }) => ({
      loader: 'ts',
      contents: "import { lazy } from './lazy.js';\n" + (await readFile(path, 'utf8')).replace(LAZY, "import(lazy('$1'))"),
    }));
  } }],
};

import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
    // 30 s per test: helpers.ts `tick` may wait up to 2 s of real time per call on a loaded machine, and several tests call it
    // 5+ times. The 5 s default failed on busy CI runners although the code was fine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Used by `pnpm test:coverage` only; coverage/lcov.info is read by SonarQube.
    coverage: { provider: 'v8', include: ['src/**'], reporter: ['lcovonly', 'text-summary'] },
  },
});

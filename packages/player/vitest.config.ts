import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { runScripts: 'dangerously' } },
    // Used by `pnpm test:coverage` only; coverage/lcov.info is read by SonarQube.
    coverage: { provider: 'v8', include: ['src/**'], reporter: ['lcovonly', 'text-summary'] },
  },
});

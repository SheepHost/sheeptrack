// Root ESLint config (flat). Run with `pnpm lint`. Kept close to the recommended presets: the goal is to catch real bugs,
// not to restyle the codebase.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**', '**/node_modules/**', '**/.angular/**', '**/coverage/**', '**/build/**',
      'apps/server/src/generated/**', 'sdks/**', '_bmad/**', '_bmad-output/**', '.claude/**', 'docs/brand/**',
      'packages/sdk-web/test-results/**', 'apps/dashboard/test-results/**', 'apps/dashboard/playwright-report/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      // Nest decorators, DTOs and test doubles use these on purpose.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
      // Sanitisers and path checks match control characters on purpose.
      'no-control-regex': 'off',
      'prefer-const': ['error', { destructuring: 'all' }],
      // `a && b()` and `a ? b() : c()` as statements are used in the SDK to keep the bundle small.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
    },
  },
  // k6 injects __ENV.
  { files: ['deploy/k6/**'], languageOptions: { globals: { __ENV: 'readonly' } } },
);

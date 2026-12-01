import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'dist-cli/**', '.e2e-dist/**', 'node_modules/**', 'coverage/**', 'playwright-report/**', 'test-results/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    rules: {
      // XSS prevention: ban raw HTML injection APIs across the entire codebase.
      'no-restricted-properties': [
        'error',
        {
          property: 'innerHTML',
          message: 'Use the safe DOM helper h() / textContent instead of innerHTML (XSS guard).',
        },
        {
          property: 'outerHTML',
          message: 'Use the safe DOM helper h() / textContent instead of outerHTML (XSS guard).',
        },
        {
          property: 'insertAdjacentHTML',
          message: 'Use the safe DOM helper h() / textContent instead of insertAdjacentHTML (XSS guard).',
        },
        {
          object: 'document',
          property: 'write',
          message: 'document.write is forbidden.',
        },
      ],
    },
  },
  {
    // Strict purity guard: src/core/ must have zero DOM, browser storage, or Node fs dependencies.
    files: ['src/core/**/*.ts'],
    languageOptions: {
      globals: globals.es2022,
    },
    rules: {
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'localStorage',
        'sessionStorage',
        'indexedDB',
        'fetch',
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*', 'fs', 'path', 'child_process', 'os', 'http', 'https'],
              message: 'src/core/ must stay runtime-agnostic with zero Node.js built-in imports.',
            },
            {
              group: ['../ui/*', '../github/*', '../worker/*'],
              message: 'src/core/ must not import from ui/, github/, or worker/.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/ui/**/*.ts', 'src/github/**/*.ts'],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ['src/worker/**/*.ts', 'cloudflare-worker/src/**/*.ts', 'monitor-worker/src/**/*.ts'],
    languageOptions: {
      globals: globals.worker,
    },
  },
  {
    files: ['test/**/*.ts', 'v2/cli/**/*.ts'],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: ['test/e2e/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
);

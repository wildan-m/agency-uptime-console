import js from '@eslint/js';
import nextVitals from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';

const consoleFiles = ['apps/console/**/*.{ts,tsx}'];

const config = [
  {
    ignores: ['**/node_modules/**', '**/.next/**', '.tools/**', '.data/**', '.aws-sam/**', '**/next-env.d.ts', 'coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...nextVitals.map((entry) => ({ ...entry, files: consoleFiles })),
  {
    files: consoleFiles,
    settings: { next: { rootDir: 'apps/console' } },
    // App Router only: there is no pages directory to link into.
    rules: { '@next/next/no-html-link-for-pages': 'off' },
  },
  {
    files: ['**/*.{ts,tsx,mjs}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', fetch: 'readonly', setTimeout: 'readonly', Buffer: 'readonly' } },
  },
];

export default config;

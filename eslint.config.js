const { FlatCompat } = require('@eslint/eslintrc');
const js = require('@eslint/js');
const tsParser = require('@typescript-eslint/parser');
const reactPlugin = require('eslint-plugin-react');
const formatjsModule = require('eslint-plugin-formatjs');
const formatjsPlugin = formatjsModule.default || formatjsModule;
const globals = require('globals');

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

module.exports = [
  // Base recommended rules
  js.configs.recommended,

  // Next.js recommended (flat config — includes @typescript-eslint, jsx-a11y, react-hooks)
  ...require('eslint-config-next'),

  // Prettier must be last to override formatting rules
  ...compat.extends('prettier'),

  // Main config for all TS/TSX files
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2021,
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        // Vitest, not Jest — `globals: true` in vitest.config.ts exposes
        // describe/it/expect/vi, and globals.jest does not include `vi`.
        ...globals.vitest,
        ...globals.es2021,
      },
    },
    plugins: {
      formatjs: formatjsPlugin,
    },
    settings: {
      react: {
        pragma: 'React',
        version: '19',
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'warn',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/naming-convention': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      '@typescript-eslint/no-use-before-define': 'off',
      'jsx-a11y/no-noninteractive-tabindex': 'off',
      'arrow-parens': 'off',
      'jsx-a11y/anchor-is-valid': 'off',
      'no-console': 'warn',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'off',
      'formatjs/no-offset': 'error',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { caughtErrors: 'none' }],
      // Must be off for TypeScript. tsc already reports undefined identifiers, and
      // no-undef cannot see type-only usage or ambient declarations — it flagged
      // `React` (as a type namespace), `NodeJS`, `BufferEncoding` and `Middleware`,
      // 154 false positives that were 82% of every error `pnpm lint` reported.
      // This is typescript-eslint's own documented recommendation; upstream gets it
      // for free from the `typescript-eslint` meta-package, which we do not use.
      'no-undef': 'off',
      '@typescript-eslint/array-type': ['error', { default: 'array' }],
      'jsx-a11y/no-onchange': 'off',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
        },
      ],
    },
  },

  // TSX-specific rules
  {
    files: ['**/*.tsx'],
    plugins: {
      react: reactPlugin,
    },
    rules: {
      'react/prop-types': 'off',
      'react/self-closing-comp': 'error',
    },
  },

  // Ignore patterns
  {
    ignores: ['node_modules/', '.next/', 'dist/', 'config/', 'next-env.d.ts'],
  },
];

// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';
import fs from 'node:fs';

// Classic browser scripts share globals with each other and Alpine's HTML.
const browserGlobals = Object.fromEntries(
  ['core', 'pages'].flatMap((dir) =>
    fs
      .readdirSync(`web/assets/js/${dir}`)
      .flatMap((file) =>
        [
          ...fs
            .readFileSync(`web/assets/js/${dir}/${file}`, 'utf8')
            .matchAll(/^(?:function|const|let)\s+([A-Za-z_$][\w$]*)/gm),
        ].map((match) => [match[1], 'writable']),
      ),
  ),
);

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist-pack/**',
      'server/dist/**',
      '.package-smoke/**',
      '.npm-test-cache/**',
      'web/assets/vendor/**',
      '_diag/**',
      '.claude/**',
      '.mxDev/**',
    ],
  },
  { ...js.configs.recommended, files: ['scripts/**/*.{js,mjs}', 'web/assets/js/**/*.js', '*.mjs'] },
  { files: ['scripts/**/*.{js,mjs}', '*.mjs'], languageOptions: { globals: globals.node } },
  { files: ['scripts/*.js'], languageOptions: { sourceType: 'commonjs' } },
  {
    files: ['web/assets/js/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...browserGlobals,
        SL: 'readonly',
        echarts: 'readonly',
        Alpine: 'readonly',
        initTheme: 'readonly',
        t: 'readonly',
        tf: 'readonly',
        errText: 'readonly',
        errDetail: 'readonly',
        withDetail: 'readonly',
        probeDetailText: 'readonly',
        qrcode: 'readonly',
      },
    },
    rules: {
      'no-redeclare': ['error', { builtinGlobals: false }],
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', vars: 'local' },
      ],
    },
  },
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ['server/src/**/*.ts'] })),
  {
    files: ['server/src/**/*.ts'],
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'function', format: ['camelCase'], leadingUnderscore: 'allow' },
        {
          selector: 'variable',
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
        { selector: 'parameter', format: ['camelCase', 'PascalCase'], leadingUnderscore: 'allow' },
        { selector: 'variable', modifiers: ['destructured'], format: null },
        { selector: 'variable', filter: { regex: '^__dirname$', match: true }, format: null },
        { selector: ['objectLiteralProperty', 'typeProperty'], format: null },
      ],
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}', '*.mjs'],
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}', 'web/assets/js/**/*.js', '*.mjs'],
    rules: {
      camelcase: ['error', { properties: 'never', ignoreDestructuring: true, ignoreGlobals: true }],
    },
  },
  prettier,
);

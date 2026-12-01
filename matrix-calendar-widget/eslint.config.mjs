/* Modified for Matrix Calendar Widget fork, 2026. */
/*
 * Copyright 2026 Nordeck IT + Consulting GmbH
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { fixupPluginRules } from '@eslint/compat';
import js from '@eslint/js';
import vitest from '@vitest/eslint-plugin';
import notice from 'eslint-plugin-notice';
import pluginPromise from 'eslint-plugin-promise';
import react from 'eslint-plugin-react';
import hooksPlugin from 'eslint-plugin-react-hooks';
import testingLibrary from 'eslint-plugin-testing-library';
import path from 'path';
import ts from 'typescript-eslint';
import { fileURLToPath } from 'url';
import { sharedBase } from '../dev/eslint.base.config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const reactRecommended = react.configs.flat.recommended;

export default ts.config(
  {
    ignores: ['coverage/', 'dist/'],
  },
  {
    settings: {
      react: {
        version: 'detect',
      },
    },
  },
  js.configs.recommended,
  ...sharedBase,
  pluginPromise.configs['flat/recommended'],
  {
    plugins: {
      notice: fixupPluginRules(notice),
    },
    rules: {
      'notice/notice': [
        'error',
        {
          templateFile: path.resolve(
            __dirname,
            '../scripts/license-header.txt',
          ),
          onNonMatchingHeader: 'replace',
          templateVars: { NAME: 'Matrix Calendar Widget contributors' },
          varRegexps: { NAME: /.+/ },
        },
      ],
      '@typescript-eslint/no-empty-object-type': 'off',
      // Allow unused vars starting with _
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      'object-shorthand': 'error',
    },
  },
  {
    ...reactRecommended,
    plugins: {
      ...reactRecommended.plugins,
      // eslint-plugin-react has not released an ESLint 10 compatible peer range yet.
      // Keep its recommended rules active while adapting removed rule APIs.
      react: fixupPluginRules(react),
      'react-hooks': hooksPlugin,
    },
    rules: {
      // Keep the pre-7.x recommended coverage while the 7.x preset adds
      // React Compiler checks that require a separate application refactor.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      ...reactRecommended.rules,
      'react/display-name': 'off',
      'react/react-in-jsx-scope': 'off',
    },
  },
  {
    files: ['**/*.test.*'],
    plugins: {
      vitest,
      'testing-library': testingLibrary,
    },
    rules: {
      ...vitest.configs.recommended.rules,
      ...testingLibrary.configs['flat/react'].rules,
      '@typescript-eslint/ban-ts-comment': 'off',
      'vitest/expect-expect': 'off',
    },
  },
);

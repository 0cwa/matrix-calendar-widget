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
import notice from 'eslint-plugin-notice';
import pluginPromise from 'eslint-plugin-promise';
import path from 'path';
import ts from 'typescript-eslint';
import { fileURLToPath } from 'url';
import { sharedBase } from '../dev/eslint.base.config.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default ts.config(
  {
    ignores: ['coverage/', 'lib/'],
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
          caughtErrors: 'none',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/no-explicit-any': 0,
      '@typescript-eslint/ban-ts-comment': 'off',
      'object-shorthand': 'error',
    },
  },
  {
    // Keep decoded OpenID proofs and private DAV error details out of causes.
    basePath: __dirname,
    files: [
      'src/middleware/MatrixAuthMiddleware.ts',
      'test/integration/PrivateCalendarClientRadicaleContract.test.ts',
    ],
    rules: { 'preserve-caught-error': 'off' },
  },
  {
    // Preserve the existing authorization and private DAV code in this upgrade.
    basePath: __dirname,
    files: [
      'src/service/private-client/PrivateCalendarClientPolicy.ts',
      'src/service/public-feed/RadicalePublicFeedClient.ts',
    ],
    rules: { 'no-useless-assignment': 'off' },
  },
);

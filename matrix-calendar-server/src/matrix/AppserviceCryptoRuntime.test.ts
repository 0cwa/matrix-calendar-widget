/*
 * Copyright 2026 Matrix Calendar Widget contributors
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

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PostgresRoomReminderStore } from '../reminder/PostgresRoomReminderStore';
import { AppserviceCryptoRuntime } from './AppserviceCryptoRuntime';

describe('AppserviceCryptoRuntime', () => {
  it('does not log in or create a replacement device when persisted files are missing', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-runtime-'),
    );
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    try {
      const store = {
        hasAppserviceCryptoState: jest.fn().mockResolvedValue(true),
      } as unknown as PostgresRoomReminderStore;
      const runtime = new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        '@service:example.test',
        'service-token',
        directory,
        store,
      );
      await expect(runtime.start()).rejects.toThrow(
        'Appservice crypto runtime unavailable',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      await rm(directory, { recursive: true, force: true });
    }
  });
});

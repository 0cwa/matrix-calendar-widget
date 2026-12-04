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

import type postgres from 'postgres';
import { PostgresSableCalendarMirrorStore } from './PostgresSableCalendarMirrorStore';

function createStore(acquired = true) {
  const statements: string[] = [];
  const connection = Object.assign(
    jest.fn(async (strings: TemplateStringsArray) => {
      statements.push(strings.join(' '));
      return [{ acquired }];
    }),
    { release: jest.fn(async () => undefined) },
  );
  const sql = Object.assign(jest.fn(), {
    reserve: jest.fn(async () => connection),
  });
  return {
    store: new PostgresSableCalendarMirrorStore(
      sql as unknown as ReturnType<typeof postgres>,
    ),
    connection,
    statements,
  };
}

const pair = { sourceRoomId: '!room:test', destinationRoomId: '!room:test' };

describe('PostgresSableCalendarMirrorStore room lock', () => {
  it('releases the advisory lock and reserved connection when reconciliation throws', async () => {
    const { store, connection, statements } = createStore();
    await expect(
      store.withRoomLock(pair, async () => {
        throw new Error('reconciliation failed');
      }),
    ).rejects.toThrow('reconciliation failed');
    expect(statements).toHaveLength(2);
    expect(statements[1]).toContain('pg_advisory_unlock');
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it('does not run reconciliation when another connection holds the room lock', async () => {
    const { store, connection, statements } = createStore(false);
    const action = jest.fn(async () => 'ran');
    await expect(store.withRoomLock(pair, action)).resolves.toBeUndefined();
    expect(action).not.toHaveBeenCalled();
    expect(statements).toHaveLength(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });
});

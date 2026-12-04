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

import type { SableCalendarMirrorPair } from './SableCalendarMirror';
import { SableCalendarMirrorPoller } from './SableCalendarMirrorPoller';

describe('SableCalendarMirrorPoller', () => {
  it('does not schedule or inspect Matrix/CalDAV when no explicit pairs are configured', async () => {
    const port = {
      inspectRooms: jest.fn(),
      readCanonicalSource: jest.fn(),
    };
    const poller = new SableCalendarMirrorPoller([], port as never, 60_000);
    poller.onModuleInit();
    await poller.onModuleDestroy();
    expect(port.inspectRooms).not.toHaveBeenCalled();
    expect(port.readCanonicalSource).not.toHaveBeenCalled();
  });

  it('bounds pair count and the enabled poll interval', () => {
    const port = {} as never;
    expect(
      () =>
        new SableCalendarMirrorPoller(
          Array.from({ length: 33 }, (_, index) => ({
            sourceRoomId: `!source${index}:example.org`,
            destinationRoomId: `!dest${index}:example.org`,
          })),
          port,
          60_000,
        ),
    ).toThrow('pair limit');
    expect(
      () =>
        new SableCalendarMirrorPoller(
          [
            {
              sourceRoomId: '!source:example.org',
              destinationRoomId: '!dest:example.org',
            },
          ],
          port,
          1,
        ),
    ).toThrow('out of bounds');
  });

  it('runs configured pairs sequentially on its bounded interval', async () => {
    jest.useFakeTimers();
    const pair = {
      sourceRoomId: '!dest:example.org',
      destinationRoomId: '!dest:example.org',
    };
    const secondPair = {
      sourceRoomId: '!second:example.org',
      destinationRoomId: '!second:example.org',
    };
    const source = { authoritative: true, events: [] };
    let finishFirstRead = () => {};
    const firstRead = new Promise<typeof source>((resolve) => {
      finishFirstRead = () => resolve(source);
    });
    const port = {
      inspectRooms: jest.fn(async () => ({
        destinationRoomType: 'chat.commet.calendar',
        destinationJoinRule: 'invite',
        destinationVisibility: 'private',
        destinationHistoryVisibility: 'joined',
        destinationCanSendCalendarEvents: true,
        destinationCanRedactOwnEvents: true,
        sourceAudience: ['@bot:example.org'],
        destinationAudience: ['@bot:example.org'],
        sourceCalendarBindingExists: true,
        sameRoom: true,
        botIsSteward: true,
        safeForOwnedCleanup: true,
      })),
      withRoomLock: jest.fn(async (_pair, action) => action()),
      findPublishedEvent: jest.fn(async () => undefined),
      readCanonicalSource: jest
        .fn(async (_pair: SableCalendarMirrorPair) => source)
        .mockReturnValueOnce(firstRead),
      listOwnedProjections: jest.fn(async () => []),
    };
    const poller = new SableCalendarMirrorPoller(
      [pair, secondPair],
      port as never,
      30_000,
    );
    poller.onModuleInit();
    const polledRooms = () =>
      port.readCanonicalSource.mock.calls.map(([room]) => room);
    try {
      await jest.advanceTimersByTimeAsync(0);
      expect(polledRooms()).toEqual([pair]);
      finishFirstRead();
      await jest.advanceTimersByTimeAsync(29_999);
      expect(polledRooms()).toEqual([pair, secondPair]);
      await jest.advanceTimersByTimeAsync(1);
      expect(polledRooms()).toEqual([pair, secondPair, pair, secondPair]);
    } finally {
      finishFirstRead();
      await poller.onModuleDestroy();
      jest.useRealTimers();
    }
  });
});

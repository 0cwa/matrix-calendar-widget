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

import { MatrixClient } from 'matrix-bot-sdk';
import { IAppConfiguration } from '../IAppConfiguration';
import { MatrixOpenIdCalDavCredentialProviderFactory } from '../caldav';
import { GatewayAccessService } from './GatewayAccessService';
import { GatewayCalendarService } from './GatewayCalendarService';
import { MatrixCalendarAuthorizationFactory } from './MatrixCalendarAuthorization';
import { RoomCalendarCalDavAccess } from './RoomCalendarCalDavAccess';

const roomId = '!room:example.org';
const user = {
  userId: '@member:remote.example',
  locale: 'en',
  timezone: 'UTC',
};

describe('room calendar name', () => {
  const authorize = jest.fn();
  const lookup = jest.fn();
  const service = new GatewayCalendarService(
    {} as IAppConfiguration,
    {
      forRoom: () => ({ isAllowed: async () => false }),
    } as unknown as MatrixCalendarAuthorizationFactory,
    {} as MatrixOpenIdCalDavCredentialProviderFactory,
    {} as RoomCalendarCalDavAccess,
    {
      authorizeRoomCalendarTarget: authorize,
    } as unknown as GatewayAccessService,
    undefined,
    undefined,
    { getRoomStateEvent: lookup } as unknown as MatrixClient,
  );
  beforeEach(() => {
    authorize
      .mockReset()
      .mockResolvedValue({ roomId, calendarId: 'stable-id' });
    lookup.mockReset();
  });
  it('looks up the exact authorized room after binding, and refreshes names without changing identity', async () => {
    lookup
      .mockResolvedValueOnce({ name: '  Café\u202e 🌍  ' })
      .mockResolvedValueOnce({ name: 'Renamed' });
    const first = await service.listCalendars(user, undefined, roomId, 'room');
    const second = await service.listCalendars(user, undefined, roomId, 'room');
    expect(first[0]).toMatchObject({ id: 'stable-id', name: 'Café 🌍' });
    expect(second[0]).toMatchObject({ id: 'stable-id', name: 'Renamed' });
    expect(lookup).toHaveBeenCalledWith(roomId, 'm.room.name', '');
    expect(authorize.mock.invocationCallOrder[0]).toBeLessThan(
      lookup.mock.invocationCallOrder[0],
    );
  });
  it('does not look up names for denied or unbound rooms', async () => {
    authorize
      .mockRejectedValueOnce(new Error('denied'))
      .mockRejectedValueOnce(new Error('unbound'));
    await expect(
      service.listCalendars(user, undefined, roomId, 'room'),
    ).rejects.toThrow();
    await expect(
      service.listCalendars(user, undefined, roomId, 'room'),
    ).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
  it('uses the real access service to check the exact federated member before binding and lookup', async () => {
    const members = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([user.userId]);
    const client = {
      getJoinedRoomMembers: members,
      getRoomStateEvent: lookup,
    } as unknown as MatrixClient;
    const resolve = jest
      .fn()
      .mockResolvedValue({ roomId, calendarId: 'stable-id' });
    const factory = new MatrixCalendarAuthorizationFactory(client);
    const access = new GatewayAccessService({} as IAppConfiguration, factory, {
      resolve,
    } as never);
    const guarded = new GatewayCalendarService(
      {} as IAppConfiguration,
      factory,
      {} as MatrixOpenIdCalDavCredentialProviderFactory,
      {} as RoomCalendarCalDavAccess,
      access,
      undefined,
      undefined,
      { getRoomStateEvent: lookup } as unknown as MatrixClient,
    );
    await expect(
      guarded.listCalendars(user, undefined, roomId, 'room'),
    ).rejects.toThrow();
    expect(resolve).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockResolvedValue({ name: 'Team' });
    expect(
      (await guarded.listCalendars(user, undefined, roomId, 'room'))[0],
    ).toMatchObject({ id: 'stable-id', name: 'Team' });
    expect(members).toHaveBeenCalledWith(roomId);
    expect(members.mock.invocationCallOrder[1]).toBeLessThan(
      resolve.mock.invocationCallOrder[0],
    );
    expect(resolve.mock.invocationCallOrder[0]).toBeLessThan(
      lookup.mock.invocationCallOrder[0],
    );
  });
  it('falls back when the state lookup does not finish', async () => {
    jest.useFakeTimers();
    try {
      lookup.mockReturnValue(new Promise(() => undefined));
      const result = service.listCalendars(user, undefined, roomId, 'room');
      await jest.advanceTimersByTimeAsync(1000);
      expect((await result)[0].name).toBe('Room calendar');
    } finally {
      jest.useRealTimers();
    }
  });
  it('falls back on missing or failed names and bounds Unicode by code point', async () => {
    lookup
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ name: '🌍'.repeat(140) });
    expect(
      (await service.listCalendars(user, undefined, roomId, 'room'))[0].name,
    ).toBe('Room calendar');
    expect(
      (await service.listCalendars(user, undefined, roomId, 'room'))[0].name,
    ).toBe('Room calendar');
    expect(
      (await service.listCalendars(user, undefined, roomId, 'room'))[0].name,
    ).toBe('🌍'.repeat(128));
  });
});

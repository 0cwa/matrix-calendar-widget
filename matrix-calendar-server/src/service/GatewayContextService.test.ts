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
import { MatrixOpenIdCalDavCredentialProviderFactory } from '../caldav/MatrixOpenIdCalDavCredentialProviderFactory';
import { IAppConfiguration } from '../IAppConfiguration';
import { PrivateCalendarClientStore } from '../model/IPrivateCalendarClientStore';
import { GatewayAccessService } from './GatewayAccessService';
import { GatewayContextService } from './GatewayContextService';
import { RoomCalendarBindingRegistry } from './IRoomCalendarBindingRegistry';
import { MatrixCalendarAuthorizationFactory } from './MatrixCalendarAuthorization';
import { PrivateCalendarClientService } from './private-client/PrivateCalendarClientService';
import { PublicCalendarFeedService } from './public-feed/PublicCalendarFeedService';
import { RoomCalendarCalDavAccess } from './RoomCalendarCalDavAccess';

describe('GatewayContextService with Matrix authorization', () => {
  const userId = '@alice:example.test';
  const roomId = '!team:example.test';
  const user = { userId, locale: 'en', timezone: 'UTC' };
  const binding = { roomId, calendarId: 'team-calendar' };

  it.each([
    [true, true, true, true],
    [true, false, true, false],
    [false, true, false, true],
    [false, false, false, false],
  ])(
    'evaluates independent public (%s) and private (%s) gates',
    async (publicEnabled, privateEnabled, publicAllowed, privateAllowed) => {
      const { service, matrix, factory, network, proof, dav } = setup({
        public_calendar_feed_enabled: publicEnabled,
        private_calendar_clients_enabled: privateEnabled,
      });
      const context = await service.getContext(user, roomId);
      expect(context.roomCalendar).toMatchObject({
        canReadEvents: true,
        canWriteEvents: true,
        canManageReminders: true,
        canManagePublicFeed: publicAllowed,
        canManagePrivateClients: privateAllowed,
      });
      expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(1);
      expect(matrix.getRoomStateEvent).toHaveBeenCalledTimes(1);
      expect(matrix.getRoomState).toHaveBeenCalledTimes(1);
      expect(network).not.toHaveBeenCalled();
      expect(proof).not.toHaveBeenCalled();
      expect(dav).not.toHaveBeenCalled();
      await factory.forRoom(userId, roomId).isAllowed({
        action: 'manage-calendar',
        calendarId: binding.calendarId,
      });
      expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(2);
      expect(matrix.getRoomStateEvent).toHaveBeenCalledTimes(2);
      expect(matrix.getRoomState).toHaveBeenCalledTimes(2);
    },
  );

  it('skips power and management evaluation when reading is disabled', async () => {
    const { service, matrix, network, proof, dav } = setup({
      room_calendar_access_enabled: false,
    });
    const context = await service.getContext(user, roomId);
    expect(context.roomCalendar).toMatchObject({
      canReadEvents: false,
      canWriteEvents: false,
      canManageReminders: false,
      canManagePublicFeed: false,
      canManagePrivateClients: false,
    });
    expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(1);
    expect(matrix.getRoomStateEvent).not.toHaveBeenCalled();
    expect(matrix.getRoomState).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(proof).not.toHaveBeenCalled();
    expect(dav).not.toHaveBeenCalled();
  });

  it('rechecks membership and power for later requests and actions', async () => {
    const { service, matrix, factory } = setup({});
    await service.getContext(user, roomId);
    matrix.getRoomStateEvent.mockResolvedValue({
      users: { [userId]: 0 },
      events_default: 50,
      state_default: 50,
    });
    const action = factory.forRoom(userId, roomId);
    expect(
      await action.isAllowed({
        action: 'create-event',
        calendarId: binding.calendarId,
      }),
    ).toBe(false);
    expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(2);
    expect(matrix.getRoomStateEvent).toHaveBeenCalledTimes(2);
    matrix.getJoinedRoomMembers.mockResolvedValue([]);
    await expect(service.getContext(user, roomId)).rejects.toThrow(
      'Not allowed',
    );
    expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(3);
    expect(matrix.getRoomStateEvent).toHaveBeenCalledTimes(2);
    expect(matrix.getRoomState).toHaveBeenCalledTimes(1);
  });

  it.each(['public', 'private'] as const)(
    'denies a later %s management action after membership is revoked',
    async (kind) => {
      const {
        service,
        matrix,
        publicFeed,
        privateClient,
        network,
        proof,
        dav,
      } = setup({});
      await service.getContext(user, roomId);
      matrix.getJoinedRoomMembers.mockResolvedValue([]);
      const target = { target: 'room' as const, ...binding };
      const action =
        kind === 'public'
          ? publicFeed.publish(user, undefined, target, true)
          : privateClient.create(user, undefined, target);
      await expect(action).rejects.toThrow('You cannot manage');
      expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(2);
      expect(network).not.toHaveBeenCalled();
      expect(proof).not.toHaveBeenCalled();
      expect(dav).not.toHaveBeenCalled();
    },
  );

  it('rechecks a retained default room authorization after power is lowered', async () => {
    const { factory, matrix } = setup({});
    const authorization = factory.forRoom(userId, roomId);
    const request = {
      action: 'manage-calendar' as const,
      calendarId: binding.calendarId,
    };
    expect(await authorization.isAllowed(request)).toBe(true);
    matrix.getRoomState.mockResolvedValue([]);
    expect(await authorization.isAllowed(request)).toBe(false);
    expect(matrix.getJoinedRoomMembers).toHaveBeenCalledTimes(2);
    expect(matrix.getRoomStateEvent).toHaveBeenCalledTimes(2);
  });

  function setup(overrides: Partial<IAppConfiguration>) {
    const config = {
      radicale_url: 'https://radicale.example.test/',
      room_calendar_access_enabled: true,
      room_calendar_event_writes_enabled: true,
      room_reminder_configuration_enabled: true,
      reminder_database_url: 'postgres://example.test/db',
      public_calendar_feed_enabled: true,
      public_calendar_feed_origin: 'https://feed.example.test',
      public_calendar_feed_signing_key: 'key',
      private_calendar_clients_enabled: true,
      private_calendar_client_epoch_key: Buffer.alloc(32),
      private_calendar_client_callback_key: Buffer.alloc(32),
      private_calendar_client_database_url: 'postgres://example.test/db',
      private_calendar_client_origin: 'https://client.example.test',
      ...overrides,
    } as unknown as IAppConfiguration;
    const matrix = {
      getJoinedRoomMembers: jest.fn().mockResolvedValue([userId]),
      getRoomStateEvent: jest
        .fn()
        .mockResolvedValue({ users: { [userId]: 0 }, state_default: 50 }),
      getRoomState: jest.fn().mockResolvedValue([
        {
          type: 'm.room.create',
          state_key: '',
          sender: userId,
          content: { room_version: '12' },
        },
      ]),
    };
    const factory = new MatrixCalendarAuthorizationFactory(
      matrix as unknown as MatrixClient,
    );
    const network = jest.fn();
    const proof = jest.fn();
    const dav = jest.fn();
    const credentials = {
      forRequest: proof,
      forPrincipal: proof,
    } as unknown as MatrixOpenIdCalDavCredentialProviderFactory;
    const roomAccess = {
      forAuthorizedTarget: dav,
    } as unknown as RoomCalendarCalDavAccess;
    const publicFeed = new PublicCalendarFeedService(
      config,
      factory,
      credentials,
      roomAccess,
      network,
    );
    const privateClient = new PrivateCalendarClientService(
      config,
      factory,
      credentials,
      roomAccess,
      {} as PrivateCalendarClientStore,
      network,
    );
    const registry = {
      resolve: async () => binding,
    } as unknown as RoomCalendarBindingRegistry;
    const access = new GatewayAccessService(config, factory, registry);
    return {
      service: new GatewayContextService(
        config,
        factory,
        access,
        publicFeed,
        privateClient,
      ),
      matrix,
      factory,
      publicFeed,
      privateClient,
      network,
      proof,
      dav,
    };
  }
});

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

import { CalendarAuthorization } from '@matrix-calendar-widget/calendar';
import {
  MatrixClient,
  MatrixError,
  PowerLevelsEventContent,
} from 'matrix-bot-sdk';
import { instance, mock, verify, when } from 'ts-mockito';
import { StateEventName } from '../model/StateEventName';
import {
  MATRIX_CALENDAR_EVENT_WRITE_POLICY,
  MATRIX_CALENDAR_MANAGE_POLICY,
  MatrixCalendarAuthorizationFactory,
} from './MatrixCalendarAuthorization';

describe('MatrixCalendarAuthorizationFactory', () => {
  const roomId = '!team:example.test';
  const userId = '@alice:example.test';

  let matrixClientMock: MatrixClient;
  let authorization: CalendarAuthorization;

  beforeEach(() => {
    matrixClientMock = mock(MatrixClient);
    authorization = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    ).forRoom(userId, roomId);

    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([userId]);
    when(matrixClientMock.getRoomState(roomId)).thenResolve([]);
  });

  it('allows joined members to discover and read calendars', async () => {
    await expect(
      authorization.isAllowed({ action: 'list-calendars' }),
    ).resolves.toBe(true);
    await expect(
      authorization.isAllowed({
        action: 'read-events',
        calendarId: 'team',
      }),
    ).resolves.toBe(true);
  });

  it('shares membership and power lookups within one authorization, but not across requests', async () => {
    setPowerLevels({ users: { [userId]: 100 }, state_default: 50 });
    authorization = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    ).forRoom(userId, roomId, true);
    await authorization.isAllowed({ action: 'list-calendars' });
    await Promise.all([
      authorization.isAllowed({ action: 'create-event', calendarId: 'team' }),
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ]);
    verify(matrixClientMock.getJoinedRoomMembers(roomId)).once();
    verify(
      matrixClientMock.getRoomStateEvent(
        roomId,
        StateEventName.M_ROOM_POWER_LEVELS_EVENT,
        '',
      ),
    ).once();
    verify(matrixClientMock.getRoomState(roomId)).never();
    await new MatrixCalendarAuthorizationFactory(instance(matrixClientMock))
      .forRoom(userId, roomId)
      .isAllowed({ action: 'list-calendars' });
    verify(matrixClientMock.getJoinedRoomMembers(roomId)).twice();
  });

  it('denies all actions to users who are not joined', async () => {
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      '@someone-else:example.test',
    ]);

    await expect(
      authorization.isAllowed({
        action: 'read-events',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
    await expect(
      authorization.isAllowed({
        action: 'create-event',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it.each(['left', 'banned'])(
    'denies calendar access to a %s user absent from the joined-member list',
    async () => {
      when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([]);

      await expect(
        authorization.isAllowed({ action: 'list-calendars' }),
      ).resolves.toBe(false);
      await expect(
        authorization.isAllowed({
          action: 'manage-calendar',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
    },
  );

  it('denies access when joined-member lookup fails', async () => {
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenReject(
      new Error('membership lookup failed'),
    );

    await expect(
      authorization.isAllowed({ action: 'list-calendars' }),
    ).resolves.toBe(false);
    await expect(
      authorization.isAllowed({
        action: 'create-event',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it('uses events_default for event writes by default', async () => {
    setPowerLevels({
      users: { [userId]: 0 },
      events_default: 0,
      state_default: 50,
    });

    await expect(
      authorization.isAllowed({
        action: 'create-event',
        calendarId: 'team',
      }),
    ).resolves.toBe(true);
    await expect(
      authorization.isAllowed({
        action: 'delete-event',
        calendarId: 'team',
        eventId: 'planning',
      }),
    ).resolves.toBe(true);
    verify(matrixClientMock.getRoomState(roomId)).never();
  });

  it('uses state_default for calendar management by default', async () => {
    setPowerLevels({
      users: { [userId]: 50 },
      events_default: 0,
      state_default: 50,
    });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: '@another-user:example.test',
        content: { room_version: '11' },
      },
    ]);

    await expect(
      authorization.isAllowed({ action: 'create-calendar' }),
    ).resolves.toBe(true);
    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(true);
  });

  it('denies calendar management to ordinary members', async () => {
    setPowerLevels({
      users: { [userId]: 0 },
      events_default: 0,
      state_default: 50,
    });

    await expect(
      authorization.isAllowed({ action: 'create-calendar' }),
    ).resolves.toBe(false);
  });

  it('requires joined membership before checking calendar manager power', async () => {
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      '@someone-else:example.test',
    ]);
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: userId,
        content: { room_version: '12' },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );

    await expect(factory.canManageCalendars(userId, roomId)).resolves.toBe(
      false,
    );
    verify(
      matrixClientMock.getRoomStateEvent(
        roomId,
        StateEventName.M_ROOM_POWER_LEVELS_EVENT,
        '',
      ),
    ).never();
    verify(matrixClientMock.getRoomState(roomId)).never();
  });

  it('allows joined calendar managers to access diagnostics', async () => {
    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    setPowerLevels({
      users: { [userId]: 50 },
      state_default: 50,
    });

    await expect(factory.canManageCalendars(userId, roomId)).resolves.toBe(
      true,
    );
  });

  it('denies diagnostics to joined members below manager power', async () => {
    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    setPowerLevels({
      users: { [userId]: 49 },
      state_default: 50,
    });
    await expect(factory.canManageCalendars(userId, roomId)).resolves.toBe(
      false,
    );
  });

  it('recognizes the room-v12 create-event sender as a manager', async () => {
    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: userId,
        content: { room_version: '12' },
      },
    ]);

    await expect(factory.canManageCalendars(userId, roomId)).resolves.toBe(
      true,
    );
  });

  it('recognizes room-v12 additional creators as managers', async () => {
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: '@room-owner:example.test',
        content: {
          room_version: '12',
          additional_creators: [userId],
        },
      },
    ]);

    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(true);
  });

  it('accepts a slash in a current-grammar additional creator ID', async () => {
    const slashUserId = '@alice/team:example.test';
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      slashUserId,
    ]);
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: '@room-owner:example.test',
        content: {
          room_version: '12',
          additional_creators: [slashUserId],
        },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    await expect(factory.canManageCalendars(slashUserId, roomId)).resolves.toBe(
      true,
    );
  });

  it('preserves a historical sender localpart for a joined creator', async () => {
    const historicalUserId = '@legacy user:example.test';
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      historicalUserId,
    ]);
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: historicalUserId,
        content: { room_version: '12' },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    await expect(
      factory.canManageCalendars(historicalUserId, roomId),
    ).resolves.toBe(true);
  });

  it('preserves non-surrogate Unicode in a historical sender localpart', async () => {
    const historicalUserId = '@legacy-🗓:example.test';
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      historicalUserId,
    ]);
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: historicalUserId,
        content: { room_version: '12' },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    await expect(
      factory.canManageCalendars(historicalUserId, roomId),
    ).resolves.toBe(true);
  });

  it('preserves the empty historical sender localpart', async () => {
    const historicalUserId = '@:example.test';
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      historicalUserId,
    ]);
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: historicalUserId,
        content: { room_version: '12' },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    await expect(
      factory.canManageCalendars(historicalUserId, roomId),
    ).resolves.toBe(true);
  });

  it.each([
    ['historical whitespace localpart', '@old user:example.test'],
    ['non-ASCII localpart', '@legacy-🗓:example.test'],
    ['empty localpart', '@:example.test'],
    ['invalid server name', '@other:bad/server'],
    ['256-byte user ID', `@${'a'.repeat(242)}:example.test`],
  ])(
    'rejects %s in additional creators even beside the authenticated creator',
    async (_label, malformedCreator) => {
      setPowerLevels({ users_default: 0, state_default: 50 });
      setRoomState([
        {
          type: 'm.room.create',
          state_key: '',
          sender: '@room-owner:example.test',
          content: {
            room_version: '12',
            additional_creators: [userId, malformedCreator],
          },
        },
      ]);

      await expect(
        authorization.isAllowed({
          action: 'manage-calendar',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
    },
  );

  it.each([
    ['invalid server name', '@room-owner:bad server'],
    ['NUL localpart', '@room-owner\u0000:example.test'],
    ['unpaired surrogate localpart', '@room-owner\ud800:example.test'],
    ['256-byte user ID', `@${'a'.repeat(242)}:example.test`],
  ])(
    'rejects a v12 sender with %s even beside a listed creator',
    async (_label, sender) => {
      setPowerLevels({ users_default: 0, state_default: 50 });
      setRoomState([
        {
          type: 'm.room.create',
          state_key: '',
          sender,
          content: { room_version: '12', additional_creators: [userId] },
        },
      ]);

      await expect(
        authorization.isAllowed({
          action: 'manage-calendar',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
    },
  );

  it('accepts a v12 sender at the 255-byte Matrix user-ID limit', async () => {
    const boundaryUserId = `@${'a'.repeat(241)}:example.test`;
    when(matrixClientMock.getJoinedRoomMembers(roomId)).thenResolve([
      boundaryUserId,
    ]);
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: boundaryUserId,
        content: { room_version: '12' },
      },
    ]);

    const factory = new MatrixCalendarAuthorizationFactory(
      instance(matrixClientMock),
    );
    await expect(
      factory.canManageCalendars(boundaryUserId, roomId),
    ).resolves.toBe(true);
  });

  it('denies ordinary room-v12 members below manager power', async () => {
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: '@room-owner:example.test',
        content: { room_version: '12', additional_creators: [] },
      },
    ]);

    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it('does not infer implicit creator power for another room version', async () => {
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: userId,
        content: { room_version: '11' },
      },
    ]);

    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it('does not infer implicit creator power for an unknown room version', async () => {
    setPowerLevels({ users_default: 0, state_default: 50 });
    setRoomState([
      {
        type: 'm.room.create',
        state_key: '',
        sender: userId,
        content: { room_version: '13' },
      },
    ]);

    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it.each([
    ['missing create state', []],
    [
      'duplicate create state',
      [
        {
          type: 'm.room.create',
          state_key: '',
          sender: userId,
          content: { room_version: '12' },
        },
        {
          type: 'm.room.create',
          state_key: '',
          sender: userId,
          content: { room_version: '12' },
        },
      ],
    ],
    [
      'malformed create state key',
      [
        {
          type: 'm.room.create',
          state_key: 'unexpected',
          sender: userId,
          content: { room_version: '12' },
        },
      ],
    ],
    [
      'missing room version',
      [
        {
          type: 'm.room.create',
          state_key: '',
          sender: userId,
          content: {},
        },
      ],
    ],
    [
      'malformed additional creators',
      [
        {
          type: 'm.room.create',
          state_key: '',
          sender: '@room-owner:example.test',
          content: { room_version: '12', additional_creators: [userId, 7] },
        },
      ],
    ],
    [
      'non-array additional creators',
      [
        {
          type: 'm.room.create',
          state_key: '',
          sender: '@room-owner:example.test',
          content: { room_version: '12', additional_creators: userId },
        },
      ],
    ],
  ])(
    'fails closed on %s when checking implicit creator power',
    async (_label, state) => {
      setPowerLevels({ users_default: 0, state_default: 50 });
      setRoomState(state as Record<string, unknown>[]);

      await expect(
        authorization.isAllowed({
          action: 'manage-calendar',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
    },
  );

  it('fails closed when current room-state lookup for creator power fails', async () => {
    setPowerLevels({ users_default: 0, state_default: 50 });
    when(matrixClientMock.getRoomState(roomId)).thenReject(
      new Error('room state unavailable'),
    );

    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it('supports dedicated Matrix power-level overrides', async () => {
    setPowerLevels({
      users: { [userId]: 50 },
      events: {
        [MATRIX_CALENDAR_EVENT_WRITE_POLICY]: 40,
        [MATRIX_CALENDAR_MANAGE_POLICY]: 75,
      },
      events_default: 0,
      state_default: 50,
    });

    await expect(
      authorization.isAllowed({
        action: 'update-event',
        calendarId: 'team',
        eventId: 'planning',
      }),
    ).resolves.toBe(true);
    await expect(
      authorization.isAllowed({
        action: 'manage-calendar',
        calendarId: 'team',
      }),
    ).resolves.toBe(false);
  });

  it('uses Matrix defaults only when the power-level event is missing', async () => {
    when(
      matrixClientMock.getRoomStateEvent(
        roomId,
        StateEventName.M_ROOM_POWER_LEVELS_EVENT,
        '',
      ),
    ).thenReject(
      new MatrixError(
        { errcode: 'M_NOT_FOUND', error: 'State event not found' },
        404,
      ),
    );

    await expect(
      authorization.isAllowed({
        action: 'create-event',
        calendarId: 'team',
      }),
    ).resolves.toBe(true);
    await expect(
      authorization.isAllowed({ action: 'create-calendar' }),
    ).resolves.toBe(false);
  });

  it.each([
    [
      'a permission error',
      new MatrixError({ errcode: 'M_FORBIDDEN', error: 'Forbidden' }, 403),
    ],
    ['a server error', new Error('homeserver unavailable')],
    [
      'an unrelated 404',
      new MatrixError({ errcode: 'M_UNKNOWN', error: 'Unknown' }, 404),
    ],
  ])(
    'denies writes and management when power-level lookup has %s',
    async (_label, error) => {
      when(
        matrixClientMock.getRoomStateEvent(
          roomId,
          StateEventName.M_ROOM_POWER_LEVELS_EVENT,
          '',
        ),
      ).thenReject(error);

      await expect(
        authorization.isAllowed({
          action: 'create-event',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
      await expect(
        authorization.isAllowed({
          action: 'manage-calendar',
          calendarId: 'team',
        }),
      ).resolves.toBe(false);
    },
  );

  function setPowerLevels(content: Partial<PowerLevelsEventContent>): void {
    when(
      matrixClientMock.getRoomStateEvent(
        roomId,
        StateEventName.M_ROOM_POWER_LEVELS_EVENT,
        '',
      ),
    ).thenResolve(content as PowerLevelsEventContent);
  }

  function setRoomState(state: Record<string, unknown>[]): void {
    when(matrixClientMock.getRoomState(roomId)).thenResolve(state);
  }
});

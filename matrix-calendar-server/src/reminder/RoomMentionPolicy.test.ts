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

import { MATRIX_CALENDAR_MANAGE_POLICY } from '../service/MatrixCalendarAuthorization';
import { RoomCalendarPrincipalIdentity } from '../service/RoomCalendarPrincipalIdentity';
import {
  authorizeRoomMentionDelivery,
  authorizeRoomMentionScheduling,
  normalizeRoomMentionDisplayName,
  RoomMentionMatrixState,
} from './RoomMentionPolicy';

const roomId = '!team:example.test';
const calendarId = 'team';
const actorUserId = '@alice:example.test';
const senderUserId = '@calendar-bot:example.test';
const appserviceIdentity: RoomCalendarPrincipalIdentity = Object.freeze({
  mode: 'appservice',
  userId: senderUserId,
});
const botAccountIdentity: RoomCalendarPrincipalIdentity = Object.freeze({
  mode: 'bot-account',
  userId: '@normal-bot:example.test',
});
const configuredBindings = [{ roomId, calendarId }];

describe('normalizeRoomMentionDisplayName', () => {
  it('does not leave trailing whitespace when truncation reaches a separator', () => {
    const normalized = normalizeRoomMentionDisplayName(`${'x'.repeat(255)} y`);

    expect(normalized).toBe('x'.repeat(255));
    expect(normalized).toBe(normalized?.trim());
    expect(Array.from(normalized ?? '')).toHaveLength(255);
  });
});

describe('authorizeRoomMentionScheduling', () => {
  let state: jest.Mocked<RoomMentionMatrixState>;
  const request = {
    authenticatedActorUserId: actorUserId,
    roomId,
    calendarId,
    configuredBindings,
  };

  beforeEach(() => {
    state = {
      isRoomEncrypted: jest.fn().mockResolvedValue(false),
      getJoinedRoomMembers: jest.fn().mockResolvedValue([actorUserId]),
      getPowerLevels: jest.fn().mockResolvedValue({
        users: { [actorUserId]: 50 },
        state_default: 50,
      }),
      getRoomVersion: jest.fn().mockResolvedValue('10'),
    };
  });

  it('allows the current actor when joined with app action power and an exact binding', async () => {
    const binding = await authorizeRoomMentionScheduling(request, state);

    expect(state.isRoomEncrypted).toHaveBeenCalledWith(roomId);
    expect(state.getJoinedRoomMembers).toHaveBeenCalledWith(roomId);
    expect(state.getPowerLevels).toHaveBeenCalledWith(roomId);
    expect(binding).toEqual({ roomId, calendarId });
    expect(binding).not.toHaveProperty('actorUserId');
  });

  it('denies an actor who is not currently joined', async () => {
    state.getJoinedRoomMembers.mockResolvedValue([
      '@someone-else:example.test',
    ]);

    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toBeUndefined();
  });

  it('denies an encrypted room before loading members or powers', async () => {
    state.isRoomEncrypted.mockResolvedValue(true);

    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toBeUndefined();
    expect(state.isRoomEncrypted).toHaveBeenCalledWith(roomId);
    expect(state.getJoinedRoomMembers).not.toHaveBeenCalled();
    expect(state.getPowerLevels).not.toHaveBeenCalled();
    expect(state.getRoomVersion).not.toHaveBeenCalled();
  });

  it('allows encrypted scheduling only when encrypted delivery is ready', async () => {
    state.isRoomEncrypted.mockResolvedValue(true);
    const canSendEncryptedRoom = jest.fn().mockResolvedValue(true);
    state.canSendEncryptedRoom = canSendEncryptedRoom;
    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toEqual({ roomId, calendarId });
    canSendEncryptedRoom.mockRejectedValue(new Error('crypto unavailable'));
    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toBeUndefined();
  });

  it('denies an actor below the default app action power', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [actorUserId]: 49 },
      state_default: 50,
    });

    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['1', ' +00050 ', '00050', 50],
    ['3', ' +00050 ', '00050', 50],
    ['9', ' +00050 ', '00050', 50],
    ['9', ' -0001 ', '-0002', 0],
  ])(
    'accepts legacy room v%s signed integer strings with padding',
    async (
      roomVersion: string,
      actorPower: string,
      managePower: string,
      fallback: number,
    ) => {
      state.getRoomVersion.mockResolvedValue(roomVersion);
      state.getPowerLevels.mockResolvedValue({
        users: { [actorUserId]: actorPower },
        events: { [MATRIX_CALENDAR_MANAGE_POLICY]: managePower },
        state_default: fallback,
      });

      await expect(
        authorizeRoomMentionScheduling(request, state),
      ).resolves.toEqual({ roomId, calendarId });
    },
  );

  it('truncates room v3 fractional power levels before comparing', async () => {
    state.getRoomVersion.mockResolvedValue('3');
    state.getPowerLevels.mockResolvedValue({
      users: { [actorUserId]: 50.9 },
      events: { [MATRIX_CALENDAR_MANAGE_POLICY]: 50.1 },
    });

    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toEqual({
      roomId,
      calendarId,
    });
  });

  it('uses the configured app action power override', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [actorUserId]: 40 },
      events: { [MATRIX_CALENDAR_MANAGE_POLICY]: 40 },
      state_default: 50,
    });

    await expect(
      authorizeRoomMentionScheduling(request, state),
    ).resolves.toEqual({
      roomId,
      calendarId,
    });
  });

  it('denies a missing or mismatched binding', async () => {
    await expect(
      authorizeRoomMentionScheduling(
        { ...request, calendarId: 'other' },
        state,
      ),
    ).resolves.toBeUndefined();
  });

  it.each(['encryption', 'membership', 'power levels', 'room version'])(
    'fails closed on a %s lookup error',
    async (lookup) => {
      if (lookup === 'encryption') {
        state.isRoomEncrypted.mockRejectedValue(new Error('state unavailable'));
      } else if (lookup === 'membership') {
        state.getJoinedRoomMembers.mockRejectedValue(
          new Error('state unavailable'),
        );
      } else if (lookup === 'power levels') {
        state.getPowerLevels.mockRejectedValue(new Error('state unavailable'));
      } else {
        state.getRoomVersion.mockRejectedValue(new Error('state unavailable'));
      }

      await expect(
        authorizeRoomMentionScheduling(request, state),
      ).resolves.toBeUndefined();
    },
  );
});

describe('authorizeRoomMentionDelivery', () => {
  let state: jest.Mocked<RoomMentionMatrixState>;
  const request = {
    roomId,
    calendarId,
    roomCalendarPrincipalIdentity: appserviceIdentity,
    configuredBindings,
  };

  beforeEach(() => {
    state = {
      isRoomEncrypted: jest.fn().mockResolvedValue(false),
      getJoinedRoomMembers: jest.fn().mockResolvedValue([senderUserId]),
      getPowerLevels: jest.fn().mockResolvedValue({
        users: { [senderUserId]: 50 },
        events_default: 0,
      }),
      getRoomVersion: jest.fn().mockResolvedValue('10'),
    };
  });

  it('allows the joined sender when message and default room mention thresholds are met', async () => {
    await expect(authorizeRoomMentionDelivery(request, state)).resolves.toEqual(
      {
        roomId,
        calendarId,
      },
    );
  });

  it('uses the shared bot-account identity for membership and power checks', async () => {
    const identity = botAccountIdentity;
    state.getJoinedRoomMembers.mockResolvedValue([identity.userId]);
    state.getPowerLevels.mockResolvedValue({
      users: { [identity.userId]: 50 },
      events_default: 0,
    });

    await expect(
      authorizeRoomMentionDelivery(
        { ...request, roomCalendarPrincipalIdentity: identity },
        state,
      ),
    ).resolves.toEqual({ roomId, calendarId });
  });

  it('denies an invalid selected principal before reading room state', async () => {
    await expect(
      authorizeRoomMentionDelivery(
        {
          ...request,
          roomCalendarPrincipalIdentity: {
            mode: 'bot-account',
            userId: 'not-a-matrix-user',
          } as RoomCalendarPrincipalIdentity,
        },
        state,
      ),
    ).resolves.toBeUndefined();
    expect(state.isRoomEncrypted).not.toHaveBeenCalled();
    expect(state.getJoinedRoomMembers).not.toHaveBeenCalled();
  });

  it('denies encrypted rooms before loading members or sender power', async () => {
    state.isRoomEncrypted.mockResolvedValue(true);

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
    expect(state.getJoinedRoomMembers).not.toHaveBeenCalled();
    expect(state.getPowerLevels).not.toHaveBeenCalled();
    expect(state.getRoomVersion).not.toHaveBeenCalled();
  });

  it('requires bot crypto and encrypted-event power for encrypted delivery', async () => {
    state.isRoomEncrypted.mockResolvedValue(true);
    state.canSendEncryptedRoom = jest.fn().mockResolvedValue(true);
    state.getJoinedRoomMembers.mockResolvedValue([botAccountIdentity.userId]);
    state.getPowerLevels.mockResolvedValue({
      users: { [botAccountIdentity.userId]: 50 },
      events: { 'm.room.message': 0, 'm.room.encrypted': 51 },
      notifications: { room: 0 },
    });
    const botRequest = {
      ...request,
      roomCalendarPrincipalIdentity: botAccountIdentity,
    };
    await expect(
      authorizeRoomMentionDelivery(botRequest, state),
    ).resolves.toBeUndefined();
    state.getPowerLevels.mockResolvedValue({
      users: { [botAccountIdentity.userId]: 50 },
      events: { 'm.room.encrypted': 50 },
      notifications: { room: 0 },
    });
    await expect(
      authorizeRoomMentionDelivery(botRequest, state),
    ).resolves.toEqual({ roomId, calendarId });
    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });

  it('accepts legacy room v3 signed integer strings with padding', async () => {
    state.getRoomVersion.mockResolvedValue('3');
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: ' +00050 ' },
      events: { 'm.room.message': '0000' },
      notifications: { room: '+00050' },
    });

    await expect(authorizeRoomMentionDelivery(request, state)).resolves.toEqual(
      {
        roomId,
        calendarId,
      },
    );
  });

  it('truncates room v3 fractional power levels before comparing', async () => {
    state.getRoomVersion.mockResolvedValue('3');
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: 50.9 },
      events: { 'm.room.message': 50.1 },
      notifications: { room: 50.9 },
    });

    await expect(authorizeRoomMentionDelivery(request, state)).resolves.toEqual(
      {
        roomId,
        calendarId,
      },
    );
  });

  it.each([
    ['10', '50'],
    ['10', 50.9],
    [undefined, '50'],
    ['unknown', 50.9],
  ])(
    'rejects non-integer encodings for room version %s',
    async (version: string | undefined, power: string | number) => {
      state.getRoomVersion.mockResolvedValue(version);
      state.getPowerLevels.mockResolvedValue({
        users: { [senderUserId]: power },
        users_default: 100,
        events_default: 0,
        notifications: { room: 0 },
      });

      await expect(
        authorizeRoomMentionDelivery(request, state),
      ).resolves.toBeUndefined();
    },
  );

  it.each([
    '50.0',
    '1e2',
    '',
    '9007199254740992',
    '-9007199254740992',
    9007199254740992,
    -9007199254740992,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    null,
  ])(
    'fails closed on malformed or out-of-range legacy values: %p',
    async (power) => {
      state.getRoomVersion.mockResolvedValue('9');
      state.getPowerLevels.mockResolvedValue({
        users: { [senderUserId]: power as never },
        users_default: 100,
        events_default: 0,
        notifications: { room: 0 },
      });

      await expect(
        authorizeRoomMentionDelivery(request, state),
      ).resolves.toBeUndefined();
    },
  );

  it('denies a sender who is not currently joined', async () => {
    state.getJoinedRoomMembers.mockResolvedValue([
      '@someone-else:example.test',
    ]);

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });

  it('denies when current m.room.message power is above the sender power', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: 40 },
      events: { 'm.room.message': 50 },
      notifications: { room: 0 },
    });

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });

  it('applies the default room mention threshold of 50', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: 49 },
      events_default: 0,
    });

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });

  it('denies when the current room mention threshold is above the sender power', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: 49 },
      events_default: 0,
      notifications: { room: 50 },
    });

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });

  it('uses the current room mention threshold override', async () => {
    state.getPowerLevels.mockResolvedValue({
      users: { [senderUserId]: 60 },
      events_default: 0,
      notifications: { room: 60 },
    });

    await expect(authorizeRoomMentionDelivery(request, state)).resolves.toEqual(
      {
        roomId,
        calendarId,
      },
    );
  });

  it('denies if the binding changed after scheduling', async () => {
    await expect(
      authorizeRoomMentionDelivery(
        {
          ...request,
          configuredBindings: [{ roomId, calendarId: 'new-team' }],
        },
        state,
      ),
    ).resolves.toBeUndefined();
    expect(state.getJoinedRoomMembers).not.toHaveBeenCalled();
  });

  it('rechecks membership and power state on each delivery', async () => {
    await expect(authorizeRoomMentionDelivery(request, state)).resolves.toEqual(
      {
        roomId,
        calendarId,
      },
    );
    state.getJoinedRoomMembers.mockResolvedValue([]);
    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
    expect(state.getJoinedRoomMembers).toHaveBeenCalledTimes(2);
    expect(state.getPowerLevels).toHaveBeenCalledTimes(2);
  });

  it.each(['membership', 'power levels', 'room version'])(
    'fails closed on a %s lookup error',
    async (lookup) => {
      if (lookup === 'membership') {
        state.getJoinedRoomMembers.mockRejectedValue(
          new Error('state unavailable'),
        );
      } else if (lookup === 'power levels') {
        state.getPowerLevels.mockRejectedValue(new Error('state unavailable'));
      } else {
        state.getRoomVersion.mockRejectedValue(new Error('state unavailable'));
      }

      await expect(
        authorizeRoomMentionDelivery(request, state),
      ).resolves.toBeUndefined();
    },
  );

  it('uses Matrix default power when no power-level state event exists', async () => {
    state.getPowerLevels.mockResolvedValue(undefined);

    await expect(
      authorizeRoomMentionDelivery(request, state),
    ).resolves.toBeUndefined();
  });
});

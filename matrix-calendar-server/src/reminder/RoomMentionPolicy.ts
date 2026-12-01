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

import { RoomCalendarBinding } from '../model/IRoomCalendarBinding';
import {
  MATRIX_CALENDAR_MANAGE_POLICY,
  normalizeMatrixPowerLevel,
} from '../service/MatrixCalendarAuthorization';
import { resolveRoomCalendarBinding } from '../service/RoomCalendarBindingResolver';
import type { RoomCalendarPrincipalIdentity } from '../service/RoomCalendarPrincipalIdentity';

export type RoomMentionPowerLevel = number | string;

export interface RoomMentionPowerLevels {
  readonly users?: Readonly<Record<string, RoomMentionPowerLevel>>;
  readonly users_default?: RoomMentionPowerLevel;
  readonly events?: Readonly<Record<string, RoomMentionPowerLevel>>;
  readonly events_default?: RoomMentionPowerLevel;
  readonly state_default?: RoomMentionPowerLevel;
  readonly notifications?: Readonly<Record<string, RoomMentionPowerLevel>>;
}

export type RoomMentionRecipient = Readonly<{
  userId: string;
  displayName: string | null;
}>;

export function normalizeRoomMentionDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = Array.from(value.normalize('NFC'), (character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && isRoomMentionControlCodePoint(codePoint)
      ? ' '
      : character;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  return Array.from(normalized).slice(0, 256).join('').trimEnd();
}

function isRoomMentionControlCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x00 && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

/**
 * This port must return undefined only when m.room.power_levels is genuinely
 * absent. Transport and state lookup errors must reject so policy fails closed.
 * When a signal is supplied, implementations must observe abort and
 * stop/settle outstanding lookups.
 */
export interface RoomMentionMatrixState {
  /** Return true for an m.room.encryption state event; absence means false. */
  isRoomEncrypted(roomId: string, signal?: AbortSignal): Promise<boolean>;
  canSendEncryptedRoom?(roomId: string, signal?: AbortSignal): Promise<boolean>;
  getJoinedRoomMembers(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<readonly string[]>;
  /** Optional directory projection for the manager-facing reminder picker. */
  getJoinedRoomRecipients?(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<readonly RoomMentionRecipient[]>;
  /** Preserve raw string/number fields; do not coerce before policy evaluation. */
  getPowerLevels(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<RoomMentionPowerLevels | undefined>;
  /**
   * Resolve from m.room.create. Return "1" when an older create event omits
   * content.room_version. Undefined means unknown; reject on lookup errors.
   */
  getRoomVersion(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<string | undefined>;
}

export interface RoomMentionScheduleRequest {
  /** Validated current widget actor, never copied from an untrusted body. */
  readonly authenticatedActorUserId: string;
  readonly roomId: string;
  readonly calendarId?: string;
  readonly configuredBindings?: unknown;
  readonly resolveBinding?: (
    signal?: AbortSignal,
  ) => Promise<RoomCalendarBinding>;
}

/**
 * Authorize configuration with the current widget actor. The returned binding
 * deliberately contains no actor identity for later delivery.
 */
export async function authorizeRoomMentionScheduling(
  request: RoomMentionScheduleRequest,
  state: RoomMentionMatrixState,
  signal?: AbortSignal,
): Promise<RoomCalendarBinding | undefined> {
  if (signal?.aborted || request.authenticatedActorUserId.length === 0) {
    return undefined;
  }

  try {
    if (
      (await getRoomEncryption(state, request.roomId, signal)) &&
      !(await state.canSendEncryptedRoom?.(request.roomId, signal))
    ) {
      return undefined;
    }
    const members = await getJoinedRoomMembers(state, request.roomId, signal);
    if (!members.includes(request.authenticatedActorUserId)) {
      return undefined;
    }
    const [powerLevels, roomVersion] = await Promise.all([
      getPowerLevels(state, request.roomId, signal),
      getRoomVersion(state, request.roomId, signal),
    ]);

    const actorPower = effectivePowerLevel(
      powerLevels?.users?.[request.authenticatedActorUserId],
      powerLevels?.users_default,
      0,
      roomVersion,
    );
    const managePower = effectivePowerLevel(
      powerLevels?.events?.[MATRIX_CALENDAR_MANAGE_POLICY],
      powerLevels?.state_default,
      50,
      roomVersion,
    );
    if (actorPower === undefined || managePower === undefined) {
      return undefined;
    }
    if (actorPower < managePower) {
      return undefined;
    }

    if (request.resolveBinding) {
      return await request.resolveBinding(signal);
    }

    return resolveRoomCalendarBinding(
      request.configuredBindings,
      request.roomId,
      request.calendarId,
    );
  } catch {
    return undefined;
  }
}

export interface RoomMentionDeliveryRequest {
  readonly roomId: string;
  readonly calendarId: string;
  /** Shared server-selected identity; never derived from request input. */
  readonly roomCalendarPrincipalIdentity: RoomCalendarPrincipalIdentity;
  readonly configuredBindings: unknown;
  /** User-only mentions do not require room-notification power. */
  readonly mentionTarget?: 'room' | 'users';
}

/** Re-resolve room binding and current sender authorization for each delivery. */
export async function authorizeRoomMentionDelivery(
  request: RoomMentionDeliveryRequest,
  state: RoomMentionMatrixState,
  signal?: AbortSignal,
): Promise<RoomCalendarBinding | undefined> {
  return (
    await authorizeRoomMentionDeliveryWithEncryption(request, state, signal)
  )?.binding;
}

export async function authorizeRoomMentionDeliveryWithEncryption(
  request: RoomMentionDeliveryRequest,
  state: RoomMentionMatrixState,
  signal?: AbortSignal,
): Promise<{ binding: RoomCalendarBinding; encrypted: boolean } | undefined> {
  const identity = request.roomCalendarPrincipalIdentity;
  if (
    signal?.aborted ||
    !isValidPrincipalIdentity(identity) ||
    (request.mentionTarget !== undefined &&
      !['room', 'users'].includes(request.mentionTarget))
  ) {
    return undefined;
  }

  let binding: RoomCalendarBinding;
  try {
    binding = resolveRoomCalendarBinding(
      request.configuredBindings,
      request.roomId,
      request.calendarId,
    );
  } catch {
    return undefined;
  }

  try {
    const encrypted = await getRoomEncryption(state, request.roomId, signal);
    if (
      encrypted &&
      (identity.mode !== 'bot-account' ||
        !(await state.canSendEncryptedRoom?.(request.roomId, signal)))
    ) {
      return undefined;
    }
    const [members, powerLevels, roomVersion] = await Promise.all([
      getJoinedRoomMembers(state, request.roomId, signal),
      getPowerLevels(state, request.roomId, signal),
      getRoomVersion(state, request.roomId, signal),
    ]);
    if (!members.includes(identity.userId)) {
      return undefined;
    }

    const senderPower = effectivePowerLevel(
      powerLevels?.users?.[identity.userId],
      powerLevels?.users_default,
      0,
      roomVersion,
    );
    const messagePower = effectivePowerLevel(
      powerLevels?.events?.[encrypted ? 'm.room.encrypted' : 'm.room.message'],
      powerLevels?.events_default,
      0,
      roomVersion,
    );
    const roomMentionPower =
      request.mentionTarget === 'users'
        ? 0
        : effectivePowerLevel(
            powerLevels?.notifications?.room,
            undefined,
            50,
            roomVersion,
          );

    if (
      senderPower === undefined ||
      messagePower === undefined ||
      roomMentionPower === undefined ||
      senderPower < messagePower ||
      senderPower < roomMentionPower
    ) {
      return undefined;
    }

    return { binding, encrypted };
  } catch {
    return undefined;
  }
}

function isValidPrincipalIdentity(
  identity: RoomCalendarPrincipalIdentity | undefined,
): identity is RoomCalendarPrincipalIdentity {
  return (
    identity !== undefined &&
    Object.isFrozen(identity) &&
    (identity.mode === 'appservice' || identity.mode === 'bot-account') &&
    isCanonicalMatrixUserId(identity.userId)
  );
}

function isCanonicalMatrixUserId(value: string): boolean {
  return /^@[^\s:#?]+:[^\s?#]+$/.test(value);
}

function getJoinedRoomMembers(
  state: RoomMentionMatrixState,
  roomId: string,
  signal: AbortSignal | undefined,
): Promise<readonly string[]> {
  return signal === undefined
    ? state.getJoinedRoomMembers(roomId)
    : state.getJoinedRoomMembers(roomId, signal);
}

function getRoomEncryption(
  state: RoomMentionMatrixState,
  roomId: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  return signal === undefined
    ? state.isRoomEncrypted(roomId)
    : state.isRoomEncrypted(roomId, signal);
}

function getPowerLevels(
  state: RoomMentionMatrixState,
  roomId: string,
  signal: AbortSignal | undefined,
): Promise<RoomMentionPowerLevels | undefined> {
  return signal === undefined
    ? state.getPowerLevels(roomId)
    : state.getPowerLevels(roomId, signal);
}

function getRoomVersion(
  state: RoomMentionMatrixState,
  roomId: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  return signal === undefined
    ? state.getRoomVersion(roomId)
    : state.getRoomVersion(roomId, signal);
}

/** Undefined means absent and may use the fallback; malformed is denied. */
function effectivePowerLevel(
  value: unknown,
  fallback: unknown,
  defaultValue: number,
  roomVersion: string | undefined,
): number | undefined {
  if (value !== undefined) {
    return normalizeMatrixPowerLevel(value, roomVersion);
  }
  if (fallback !== undefined) {
    return normalizeMatrixPowerLevel(fallback, roomVersion);
  }
  return defaultValue;
}

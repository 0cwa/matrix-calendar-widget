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

import { createHash } from 'crypto';

export type RoomReminderTarget =
  | Readonly<{ kind: 'room' }>
  | Readonly<{ kind: 'users'; userIds: readonly string[] }>;

export type RoomReminderAllDaySchedule = Readonly<{
  /** Number of local calendar days before the occurrence starts. */
  daysBefore: number;
  /** Local wall-clock time, HH:mm, in `timezone`. */
  localTime: string;
  /** Explicit IANA timezone selected by the room manager. */
  timezone: string;
}>;

export type RoomReminderConfiguration = {
  roomId: string;
  calendarId: string;
  eventUid: string;
  recurrenceId: string | null;
  alarmUid: string;
  /** Omitted only by legacy in-process callers; persisted rows normalize it. */
  target?: RoomReminderTarget;
  /** DATE events require an explicit sidecar schedule; timed events use VALARM. */
  allDaySchedule?: RoomReminderAllDaySchedule | null;
  /** When the current all-day Matrix schedule became active. */
  scheduleEffectiveAt?: Date | null;
  /** Incremented only when target or schedule metadata changes. */
  revision?: number;
};

/** Stable identity for one alarm firing on one event occurrence. */
export type ReminderDeliveryIdentity = RoomReminderConfiguration & {
  triggerOrdinal: number;
};

/** One actual occurrence firing. Even a non-recurring event uses its DTSTART
 * identity here so moving DTSTART creates a distinct delivery key. */
export type ReminderFiringIdentity = Omit<
  ReminderDeliveryIdentity,
  'recurrenceId'
> & {
  recurrenceId: string;
};

/** Keyset cursor over a room/calendar's ordered reminder configurations. */
export type ReminderConfigurationCursor = Pick<
  RoomReminderConfiguration,
  'eventUid' | 'recurrenceId' | 'alarmUid'
>;

export const MAX_REMINDER_CONFIGURATION_PAGE_SIZE = 100;

export type ReminderDeliveryClaim = {
  deliveryKey: string;
  claimToken: string;
  attemptCount: number;
  leaseExpiresAt: Date;
};

export type ReminderDeliveryEventType = 'm.room.message' | 'm.room.encrypted';

/** The current lease could not reserve the Matrix send endpoint. */
export class ReminderEventTypeReservationDenied extends Error {
  constructor() {
    super('Reminder event type reservation denied');
    this.name = 'ReminderEventTypeReservationDenied';
  }
}

export type ReminderDeliverySkipReason = 'no-current-recipients';
export type ReminderDeliverySendResult = 'sent' | 'no-current-recipients';

/**
 * Operations that accept a signal must observe abort and settle promptly.
 * Database cancellation is best effort: an aborted caller cannot infer that
 * PostgreSQL did not finish the operation.
 */
export interface RoomReminderStore {
  /** False when persistence is disabled and all operations reject. */
  readonly enabled: boolean;

  upsertConfiguration(configuration: RoomReminderConfiguration): Promise<void>;
  /**
   * Atomically create a missing configuration or replace the exact stored
   * snapshot supplied by the caller. `undefined` means the row must be absent.
   */
  compareAndUpsertConfiguration(
    configuration: RoomReminderConfiguration,
    expectedCurrent: RoomReminderConfiguration | undefined,
  ): Promise<boolean>;
  listConfigurations(
    roomId: string,
    calendarId: string,
  ): Promise<RoomReminderConfiguration[]>;
  /** Return a stable, exclusive keyset page ordered by event/recurrence/alarm. */
  listConfigurationPage(
    roomId: string,
    calendarId: string,
    after: ReminderConfigurationCursor | undefined,
    limit: number,
    signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration[]>;
  /** Check that a configuration still exists immediately before delivery. */
  hasConfiguration(
    configuration: RoomReminderConfiguration,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** Read the latest sidecar revision before sending a claimed firing. */
  getConfiguration(
    configuration: RoomReminderConfiguration,
    signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration | undefined>;
  deleteConfiguration(configuration: RoomReminderConfiguration): Promise<void>;
  deleteEventConfigurations(
    calendarId: string,
    eventUid: string,
  ): Promise<void>;
  deleteCalendarConfigurations(calendarId: string): Promise<void>;

  claimDelivery(
    identity: ReminderDeliveryIdentity,
    leaseDurationMs: number,
    signal?: AbortSignal,
  ): Promise<ReminderDeliveryClaim | undefined>;
  reserveDeliveryEventType(
    deliveryKey: string,
    claimToken: string,
    eventType: ReminderDeliveryEventType,
    signal?: AbortSignal,
  ): Promise<boolean>;
  markDeliverySent(
    deliveryKey: string,
    claimToken: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
  markDeliverySkipped(
    deliveryKey: string,
    claimToken: string,
    reason: ReminderDeliverySkipReason,
    signal?: AbortSignal,
  ): Promise<boolean>;
  releaseDeliveryClaim(
    deliveryKey: string,
    claimToken: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
}

const REMINDER_CONFIGURATION_KEYS = [
  'roomId',
  'calendarId',
  'eventUid',
  'recurrenceId',
  'alarmUid',
] as const;
const REMINDER_CONFIGURATION_KEYS_WITH_METADATA = [
  ...REMINDER_CONFIGURATION_KEYS,
  'target',
  'allDaySchedule',
  'scheduleEffectiveAt',
  'revision',
] as const;
const REMINDER_DELIVERY_IDENTITY_KEYS = [
  ...REMINDER_CONFIGURATION_KEYS,
  'triggerOrdinal',
] as const;

export class ReminderStoreDisabledError extends Error {
  constructor() {
    super(
      'Room reminders are disabled because MATRIX_CALENDAR_REMINDER_DATABASE_URL is not configured',
    );
    this.name = 'ReminderStoreDisabledError';
  }
}

export class DisabledRoomReminderStore implements RoomReminderStore {
  readonly enabled = false;

  async upsertConfiguration(
    _configuration: RoomReminderConfiguration,
  ): Promise<void> {
    throw new ReminderStoreDisabledError();
  }

  async compareAndUpsertConfiguration(
    _configuration: RoomReminderConfiguration,
    _expectedCurrent: RoomReminderConfiguration | undefined,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }

  async listConfigurations(
    _roomId: string,
    _calendarId: string,
  ): Promise<RoomReminderConfiguration[]> {
    throw new ReminderStoreDisabledError();
  }

  async listConfigurationPage(
    _roomId: string,
    _calendarId: string,
    _after: ReminderConfigurationCursor | undefined,
    _limit: number,
    _signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration[]> {
    throw new ReminderStoreDisabledError();
  }

  async hasConfiguration(
    _configuration: RoomReminderConfiguration,
    _signal?: AbortSignal,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }

  async getConfiguration(
    _configuration: RoomReminderConfiguration,
    _signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration | undefined> {
    throw new ReminderStoreDisabledError();
  }

  async deleteConfiguration(
    _configuration: RoomReminderConfiguration,
  ): Promise<void> {
    throw new ReminderStoreDisabledError();
  }

  async deleteEventConfigurations(
    _calendarId: string,
    _eventUid: string,
  ): Promise<void> {
    throw new ReminderStoreDisabledError();
  }

  async deleteCalendarConfigurations(_calendarId: string): Promise<void> {
    throw new ReminderStoreDisabledError();
  }

  async claimDelivery(
    _identity: ReminderDeliveryIdentity,
    _leaseDurationMs: number,
    _signal?: AbortSignal,
  ): Promise<ReminderDeliveryClaim | undefined> {
    throw new ReminderStoreDisabledError();
  }

  async reserveDeliveryEventType(
    _deliveryKey: string,
    _claimToken: string,
    _eventType: ReminderDeliveryEventType,
    _signal?: AbortSignal,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }

  async markDeliverySent(
    _deliveryKey: string,
    _claimToken: string,
    _signal?: AbortSignal,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }

  async markDeliverySkipped(
    _deliveryKey: string,
    _claimToken: string,
    _reason: ReminderDeliverySkipReason,
    _signal?: AbortSignal,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }

  async releaseDeliveryClaim(
    _deliveryKey: string,
    _claimToken: string,
    _signal?: AbortSignal,
  ): Promise<boolean> {
    throw new ReminderStoreDisabledError();
  }
}

export function validateReminderDeliveryIdentity(
  identity: ReminderDeliveryIdentity,
): void {
  if (!hasExactKeys(identity, REMINDER_DELIVERY_IDENTITY_KEYS)) {
    throw new Error('Invalid reminder delivery identity: shape');
  }
  validateRoomReminderConfiguration({
    roomId: identity.roomId,
    calendarId: identity.calendarId,
    eventUid: identity.eventUid,
    recurrenceId: identity.recurrenceId,
    alarmUid: identity.alarmUid,
  });
  if (
    typeof identity.triggerOrdinal !== 'number' ||
    !Number.isSafeInteger(identity.triggerOrdinal) ||
    identity.triggerOrdinal < 0
  ) {
    throw new Error('Invalid reminder delivery identity: triggerOrdinal');
  }
}

export function validateRoomReminderConfiguration(
  configuration: RoomReminderConfiguration,
): void {
  if (
    !hasRequiredAndOnlyAllowedKeys(
      configuration,
      REMINDER_CONFIGURATION_KEYS,
      REMINDER_CONFIGURATION_KEYS_WITH_METADATA,
    )
  ) {
    throw new Error('Invalid room reminder configuration: shape');
  }
  for (const name of [
    'roomId',
    'calendarId',
    'eventUid',
    'alarmUid',
  ] as const) {
    const value = configuration[name];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Invalid room reminder configuration: ${name}`);
    }
  }
  if (
    configuration.recurrenceId !== null &&
    (typeof configuration.recurrenceId !== 'string' ||
      configuration.recurrenceId.trim().length === 0)
  ) {
    throw new Error('Invalid room reminder configuration: recurrenceId');
  }

  const target =
    configuration.target === undefined
      ? { kind: 'room' as const }
      : configuration.target;
  if (target.kind === 'room') {
    if (Object.keys(target).length !== 1) {
      throw new Error('Invalid room reminder configuration: target');
    }
  } else if (target.kind === 'users') {
    if (
      Object.keys(target).length !== 2 ||
      !Array.isArray(target.userIds) ||
      target.userIds.length === 0 ||
      target.userIds.length > MAX_SELECTED_REMINDER_RECIPIENTS ||
      target.userIds.some((userId) => !isCanonicalMatrixUserId(userId)) ||
      new Set(target.userIds).size !== target.userIds.length
    ) {
      throw new Error('Invalid room reminder configuration: target');
    }
  } else {
    throw new Error('Invalid room reminder configuration: target');
  }

  const allDaySchedule = configuration.allDaySchedule ?? null;
  if (allDaySchedule !== null) {
    if (
      !hasExactKeys(allDaySchedule, ['daysBefore', 'localTime', 'timezone']) ||
      !Number.isSafeInteger(allDaySchedule.daysBefore) ||
      allDaySchedule.daysBefore < 0 ||
      allDaySchedule.daysBefore > 366 ||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(allDaySchedule.localTime) ||
      !isValidIanaTimezone(allDaySchedule.timezone)
    ) {
      throw new Error('Invalid room reminder configuration: allDaySchedule');
    }
  }

  if (
    configuration.revision !== undefined &&
    (!Number.isSafeInteger(configuration.revision) ||
      configuration.revision < 1)
  ) {
    throw new Error('Invalid room reminder configuration: revision');
  }

  if (
    configuration.scheduleEffectiveAt !== undefined &&
    configuration.scheduleEffectiveAt !== null &&
    (!(configuration.scheduleEffectiveAt instanceof Date) ||
      !Number.isFinite(configuration.scheduleEffectiveAt.getTime()))
  ) {
    throw new Error('Invalid room reminder configuration: scheduleEffectiveAt');
  }
}

export const MAX_SELECTED_REMINDER_RECIPIENTS = 50;

export function normalizeRoomReminderConfiguration(
  configuration: RoomReminderConfiguration,
): RoomReminderConfiguration & {
  target: RoomReminderTarget;
  allDaySchedule: RoomReminderAllDaySchedule | null;
  revision: number;
} {
  validateRoomReminderConfiguration(configuration);
  const target = configuration.target ?? { kind: 'room' as const };
  return {
    roomId: configuration.roomId,
    calendarId: configuration.calendarId,
    eventUid: configuration.eventUid,
    recurrenceId: configuration.recurrenceId,
    alarmUid: configuration.alarmUid,
    target:
      target.kind === 'room'
        ? { kind: 'room' }
        : { kind: 'users', userIds: [...target.userIds].sort() },
    allDaySchedule: configuration.allDaySchedule ?? null,
    ...(configuration.scheduleEffectiveAt === undefined
      ? {}
      : {
          scheduleEffectiveAt:
            configuration.scheduleEffectiveAt === null
              ? null
              : new Date(configuration.scheduleEffectiveAt.getTime()),
        }),
    revision: configuration.revision ?? 1,
  };
}

export function validateReminderConfigurationCursorShape(
  cursor: ReminderConfigurationCursor,
): void {
  if (!hasExactKeys(cursor, ['eventUid', 'recurrenceId', 'alarmUid'])) {
    throw new Error('Invalid reminder configuration page cursor');
  }
  if (
    typeof cursor.eventUid !== 'string' ||
    cursor.eventUid.trim().length === 0 ||
    (cursor.recurrenceId !== null &&
      (typeof cursor.recurrenceId !== 'string' ||
        cursor.recurrenceId.trim().length === 0)) ||
    typeof cursor.alarmUid !== 'string' ||
    cursor.alarmUid.trim().length === 0
  ) {
    throw new Error('Invalid reminder configuration page cursor');
  }
}

function hasExactKeys(value: object, expectedKeys: readonly string[]): boolean {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expectedKeys.length &&
    expectedKeys.every((key) => keys.includes(key))
  );
}

function hasRequiredAndOnlyAllowedKeys(
  value: object,
  requiredKeys: readonly string[],
  allowedKeys: readonly string[],
): boolean {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  return (
    requiredKeys.every((key) => keys.includes(key)) &&
    keys.every((key) =>
      typeof key === 'string' ? allowedKeys.includes(key) : false,
    )
  );
}

function isCanonicalMatrixUserId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    /^@[^:\s?#]+:[^\s?#]+$/.test(value)
  );
}

function isValidIanaTimezone(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 64 ||
    value.trim() !== value ||
    /\s/.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 0x20)
  ) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Stable opaque key shared by the durable store and Matrix transaction ID. */
export function createReminderDeliveryKey(
  identity: ReminderDeliveryIdentity,
): string {
  validateReminderDeliveryIdentity(identity);
  const stableParts = [
    identity.roomId,
    identity.calendarId,
    identity.eventUid,
    identity.recurrenceId,
    identity.alarmUid,
    identity.triggerOrdinal,
  ];
  return createHash('sha256').update(JSON.stringify(stableParts)).digest('hex');
}

export function validateReminderConfigurationPageLimit(limit: number): void {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_REMINDER_CONFIGURATION_PAGE_SIZE
  ) {
    throw new Error(
      `Reminder configuration page size must be between 1 and ${MAX_REMINDER_CONFIGURATION_PAGE_SIZE}`,
    );
  }
}

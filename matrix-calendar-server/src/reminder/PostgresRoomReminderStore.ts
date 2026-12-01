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

import { randomUUID } from 'crypto';
import postgres from 'postgres';
import { PostgresAppserviceCryptoTransactionStore } from '../matrix/PostgresAppserviceCryptoTransactionStore';
import {
  createReminderDeliveryKey,
  normalizeRoomReminderConfiguration,
  ReminderConfigurationCursor,
  ReminderDeliveryClaim,
  ReminderDeliveryEventType,
  ReminderDeliveryIdentity,
  ReminderDeliverySkipReason,
  RoomReminderAllDaySchedule,
  RoomReminderConfiguration,
  RoomReminderStore,
  RoomReminderTarget,
  validateReminderConfigurationCursorShape,
  validateReminderConfigurationPageLimit,
  validateReminderDeliveryIdentity,
  validateRoomReminderConfiguration,
} from './RoomReminderStore';

export { createReminderDeliveryKey } from './RoomReminderStore';

type Sql = ReturnType<typeof postgres>;

type DatabaseRoomReminderConfiguration = {
  room_id: string;
  calendar_id: string;
  event_uid: string;
  recurrence_id: string;
  alarm_uid: string;
  target_json?: unknown;
  all_day_schedule_json?: unknown;
  schedule_effective_at?: Date | null;
  revision?: number;
};

type DatabaseDeliveryClaim = {
  delivery_key: string;
  claim_token: string;
  attempt_count: number;
  lease_expires_at: Date;
};

type CancellableQuery<T> = Promise<T> & { cancel(): void };

/**
 * Request cancellation of queued/in-flight PostgreSQL work when a deadline
 * expires. PostgreSQL cancellation is best effort; the caller must remain
 * safe if the statement completes despite the abort.
 */
function awaitCancellableQuery<T>(
  query: CancellableQuery<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return query;

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      query.cancel();
      reject(new Error('Reminder store operation aborted'));
    };
    if (signal.aborted) {
      onAbort();
      void query.catch(() => undefined);
      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
    void query
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
      .catch(reject);
  });
}

const reminderStoreMigrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE matrix_calendar.room_reminder_configurations (
        room_id text NOT NULL,
        calendar_id text NOT NULL,
        event_uid text NOT NULL,
        recurrence_id text NOT NULL DEFAULT '',
        alarm_uid text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (room_id, calendar_id, event_uid, recurrence_id, alarm_uid)
      );

      CREATE INDEX room_reminder_configurations_calendar_idx
        ON matrix_calendar.room_reminder_configurations (calendar_id, event_uid);

      CREATE TABLE matrix_calendar.reminder_deliveries (
        delivery_key text PRIMARY KEY,
        room_id text NOT NULL,
        calendar_id text NOT NULL,
        event_uid text NOT NULL,
        recurrence_id text NOT NULL DEFAULT '',
        alarm_uid text NOT NULL,
        trigger_ordinal integer NOT NULL CHECK (trigger_ordinal >= 0),
        state text NOT NULL CHECK (state IN ('claimed', 'pending', 'sent')),
        claim_token uuid,
        lease_expires_at timestamptz,
        attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        sent_at timestamptz,
        UNIQUE (room_id, calendar_id, event_uid, recurrence_id, alarm_uid, trigger_ordinal),
        CHECK ((state = 'sent') = (sent_at IS NOT NULL)),
        CHECK (
          (state = 'claimed' AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR
          (state <> 'claimed' AND claim_token IS NULL AND lease_expires_at IS NULL)
        )
      );

      CREATE INDEX reminder_deliveries_claim_idx
        ON matrix_calendar.reminder_deliveries (state, lease_expires_at);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE matrix_calendar.room_reminder_configurations
        ADD COLUMN target_json jsonb NOT NULL DEFAULT '{"kind":"room"}'::jsonb;
      ALTER TABLE matrix_calendar.room_reminder_configurations
        ADD COLUMN all_day_schedule_json jsonb;
      ALTER TABLE matrix_calendar.room_reminder_configurations
        ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE matrix_calendar.reminder_deliveries
        ADD COLUMN skip_reason text;
      ALTER TABLE matrix_calendar.reminder_deliveries
        DROP CONSTRAINT reminder_deliveries_state_check;
      ALTER TABLE matrix_calendar.reminder_deliveries
        ADD CONSTRAINT reminder_deliveries_state_check
          CHECK (state IN ('claimed', 'pending', 'sent', 'skipped'));
      ALTER TABLE matrix_calendar.reminder_deliveries
        ADD CONSTRAINT reminder_deliveries_skip_reason_check
          CHECK (
            (state = 'skipped' AND skip_reason = 'no-current-recipients')
            OR
            (state <> 'skipped' AND skip_reason IS NULL)
          );
    `,
  },
  {
    version: 4,
    sql: `
      ALTER TABLE matrix_calendar.room_reminder_configurations
        ADD COLUMN schedule_effective_at timestamptz;
      UPDATE matrix_calendar.room_reminder_configurations
        SET schedule_effective_at = clock_timestamp()
        WHERE all_day_schedule_json IS NOT NULL;
      ALTER TABLE matrix_calendar.room_reminder_configurations
        ADD CONSTRAINT room_reminder_configurations_schedule_effective_check
          CHECK (
            (all_day_schedule_json IS NULL AND schedule_effective_at IS NULL)
            OR
            (all_day_schedule_json IS NOT NULL AND schedule_effective_at IS NOT NULL)
          );
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE matrix_calendar.reminder_deliveries
        ADD COLUMN attempted_event_type text
        CHECK (attempted_event_type IN ('m.room.message', 'm.room.encrypted'));
      UPDATE matrix_calendar.reminder_deliveries
        SET attempted_event_type = 'm.room.message'
        WHERE state IN ('pending', 'claimed');
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE matrix_calendar.appservice_crypto_devices (
        device_key text PRIMARY KEY CHECK (device_key ~ '^[a-f0-9]{64}$'),
        device_id text NOT NULL,
        counts jsonb NOT NULL DEFAULT '{}'::jsonb,
        fallback jsonb NOT NULL DEFAULT '[]'::jsonb
      );
      CREATE TABLE matrix_calendar.appservice_crypto_ingress_sessions (
        device_key text PRIMARY KEY CHECK (device_key ~ '^[a-f0-9]{64}$'),
        dirty boolean NOT NULL,
        owner_id text,
        send_inflight boolean NOT NULL DEFAULT false,
        inflight_hash text CHECK (inflight_hash IS NULL OR inflight_hash ~ '^[a-f0-9]{64}$')
      );
      CREATE TABLE matrix_calendar.appservice_crypto_transactions (
        device_key text NOT NULL REFERENCES matrix_calendar.appservice_crypto_devices(device_key),
        transaction_hash text NOT NULL CHECK (transaction_hash ~ '^[a-f0-9]{64}$'),
        PRIMARY KEY (device_key, transaction_hash)
      );
    `,
  },
];
const latestReminderStoreMigrationVersion = Math.max(
  ...reminderStoreMigrations.map(({ version }) => version),
);

function readConfigurationRow(
  row: DatabaseRoomReminderConfiguration,
): RoomReminderConfiguration {
  if (
    typeof row.room_id !== 'string' ||
    typeof row.calendar_id !== 'string' ||
    typeof row.event_uid !== 'string' ||
    typeof row.recurrence_id !== 'string' ||
    typeof row.alarm_uid !== 'string'
  ) {
    throw new Error('Invalid room reminder configuration in store');
  }
  const configuration: RoomReminderConfiguration = {
    roomId: row.room_id,
    calendarId: row.calendar_id,
    eventUid: row.event_uid,
    recurrenceId: row.recurrence_id || null,
    alarmUid: row.alarm_uid,
    ...(row.target_json === undefined
      ? {}
      : { target: row.target_json as RoomReminderTarget }),
    ...(row.all_day_schedule_json === undefined
      ? {}
      : {
          allDaySchedule:
            row.all_day_schedule_json as RoomReminderAllDaySchedule | null,
        }),
    ...(row.revision === undefined ? {} : { revision: row.revision }),
    ...(row.schedule_effective_at == null
      ? {}
      : { scheduleEffectiveAt: row.schedule_effective_at }),
  };
  if (
    (configuration.allDaySchedule != null) !==
    (row.schedule_effective_at instanceof Date &&
      Number.isFinite(row.schedule_effective_at.getTime()))
  ) {
    throw new Error('Invalid room reminder configuration in store');
  }
  try {
    return normalizeRoomReminderConfiguration(configuration);
  } catch {
    throw new Error('Invalid room reminder configuration in store');
  }
}

/**
 * PostgreSQL adapter for Matrix-specific reminder metadata and delivery
 * claims. CalDAV remains the canonical source of calendar/event data.
 */
export class PostgresRoomReminderStore implements RoomReminderStore {
  readonly enabled = true;

  private cryptoOwner?: {
    connection: Sql;
    live: () => boolean;
    id: string;
    deviceKey: string;
    pid: number;
  };
  private readonly beforeClose: Array<() => Promise<void>> = [];

  constructor(private readonly sql: Sql) {}

  registerBeforeClose(action: () => Promise<void>): void {
    this.beforeClose.push(action);
  }

  /** A dirty session fences all ingress after an unclean stop or ambiguous update. */
  async beginAppserviceCryptoIngressSession(
    deviceKey: string,
  ): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/u.test(deviceKey))
      throw new Error('Invalid crypto device');
    if (this.cryptoOwner) return false;
    let connected = true;
    const connection = postgres({
      ...this.sql.options,
      max: 1,
      idle_timeout: 0,
      max_lifetime: null,
      onclose: () => {
        connected = false;
      },
    } as unknown as postgres.Options<Record<string, postgres.PostgresType>>);
    try {
      const [lock] =
        await connection`SELECT pg_try_advisory_lock(hashtextextended(${deviceKey}, 0)) AS acquired, pg_backend_pid() AS pid`;
      if (!lock.acquired) {
        await connection.end({ timeout: 1 });
        return false;
      }
      this.cryptoOwner = {
        connection,
        live: () => connected,
        id: randomUUID(),
        deviceKey,
        pid: lock.pid as number,
      };
    } catch (error) {
      await connection.end({ timeout: 1 });
      throw error;
    }
    return connection.begin(async (transaction) => {
      const [identity] = await transaction`SELECT pg_backend_pid() AS pid`;
      if (!connected || identity.pid !== this.cryptoOwner!.pid)
        throw new Error('Crypto ownership unavailable');
      await transaction`INSERT INTO matrix_calendar.appservice_crypto_ingress_sessions (device_key, dirty) VALUES (${deviceKey}, false) ON CONFLICT DO NOTHING`;
      await transaction`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET owner_id = ${this.cryptoOwner!.id} WHERE device_key = ${deviceKey}`;
      const rows =
        await transaction`SELECT dirty, inflight_hash FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${deviceKey} FOR UPDATE`;
      if (
        rows.length !== 1 ||
        rows[0].dirty !== false ||
        rows[0].inflight_hash !== null
      )
        return false;
      await transaction`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET dirty = true WHERE device_key = ${deviceKey}`;
      return true;
    });
  }

  async endAppserviceCryptoIngressSession(deviceKey: string): Promise<void> {
    if (!(await this.hasCryptoOwnership(deviceKey)))
      throw new Error('Crypto ownership unavailable');
    const rows = await this
      .sql`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET dirty = false WHERE device_key = ${deviceKey} AND owner_id = ${this.cryptoOwner!.id} AND dirty = true AND send_inflight = false AND inflight_hash IS NULL RETURNING device_key`;
    if (rows.length !== 1)
      throw new Error('Appservice crypto ingress fence unavailable');
  }

  async canRecoverAppserviceCryptoIngress(deviceKey: string): Promise<boolean> {
    if (!(await this.hasCryptoOwnership(deviceKey))) return false;
    const rows = await this
      .sql`SELECT dirty, inflight_hash, send_inflight FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${deviceKey} AND owner_id = ${this.cryptoOwner!.id}`;
    return (
      rows.length === 1 &&
      rows[0].dirty === true &&
      rows[0].inflight_hash === null &&
      rows[0].send_inflight === false
    );
  }

  async beginAppserviceCryptoSend(deviceKey: string): Promise<void> {
    if (!(await this.hasCryptoOwnership(deviceKey)))
      throw new Error('Crypto ownership unavailable');
    const rows = await this
      .sql`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET send_inflight = true WHERE device_key = ${deviceKey} AND owner_id = ${this.cryptoOwner!.id} AND dirty = true AND send_inflight = false AND inflight_hash IS NULL RETURNING device_key`;
    if (rows.length !== 1) throw new Error('Crypto send unavailable');
  }

  async finishAppserviceCryptoSend(deviceKey: string): Promise<void> {
    if (!(await this.hasCryptoOwnership(deviceKey)))
      throw new Error('Crypto ownership unavailable');
    const rows = await this
      .sql`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET send_inflight = false WHERE device_key = ${deviceKey} AND owner_id = ${this.cryptoOwner!.id} AND send_inflight = true RETURNING device_key`;
    if (rows.length !== 1) throw new Error('Crypto send unavailable');
  }

  async hasCryptoOwnership(deviceKey: string): Promise<boolean> {
    const owner = this.cryptoOwner;
    if (!owner || owner.deviceKey !== deviceKey || !owner.live()) return false;
    try {
      const [row] = await owner.connection`SELECT pg_backend_pid() AS pid`;
      return owner.live() && row.pid === owner.pid;
    } catch {
      return false;
    }
  }

  async releaseCryptoOwnership(): Promise<void> {
    const owner = this.cryptoOwner;
    this.cryptoOwner = undefined;
    if (!owner) return;
    try {
      if (owner.live())
        await owner.connection`SELECT pg_advisory_unlock(hashtextextended(${owner.deviceKey}, 0))`;
    } finally {
      await owner.connection.end({ timeout: 1 });
    }
  }

  async getAppserviceCryptoDeviceId(
    deviceKey: string,
  ): Promise<string | undefined> {
    if (!/^[a-f0-9]{64}$/u.test(deviceKey))
      throw new Error('Invalid crypto device');
    const rows = await this
      .sql`SELECT device_id FROM matrix_calendar.appservice_crypto_devices WHERE device_key = ${deviceKey}`;
    return rows.length === 0 ? undefined : (rows[0].device_id as string);
  }

  async reserveAppserviceCryptoDevice(deviceKey: string): Promise<void> {
    const rows = await this
      .sql`INSERT INTO matrix_calendar.appservice_crypto_devices (device_key, device_id) VALUES (${deviceKey}, '') ON CONFLICT DO NOTHING RETURNING device_key`;
    if (rows.length !== 1)
      throw new Error('Appservice crypto enrollment unavailable');
  }

  async activateAppserviceCryptoDevice(
    deviceKey: string,
    deviceId: string,
  ): Promise<void> {
    if (!deviceId) throw new Error('Invalid crypto device');
    const rows = await this
      .sql`UPDATE matrix_calendar.appservice_crypto_devices SET device_id = ${deviceId} WHERE device_key = ${deviceKey} AND device_id = '' RETURNING device_key`;
    if (rows.length !== 1)
      throw new Error('Appservice crypto enrollment unavailable');
  }

  async createAppserviceCryptoTransactionStore(
    deviceKey: string,
    deviceId: string,
    isNew: boolean,
  ): Promise<PostgresAppserviceCryptoTransactionStore> {
    const store = new PostgresAppserviceCryptoTransactionStore(
      this.sql,
      deviceKey,
      deviceId,
      this.cryptoOwner?.id ?? '',
    );
    await store.initialize(isNew);
    return store;
  }

  /**
   * Close only after module-destroy hooks have drained the reminder scheduler.
   * Nest invokes `onModuleDestroy` hooks concurrently, so closing the pool in
   * this adapter's module-destroy phase can race an in-flight scheduler scan.
   */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.beforeClose.map((action) => action()));
    await this.releaseCryptoOwnership();
    await this.sql.end({ timeout: 5 });
  }

  async migrate(): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 1)`;
      await transaction`CREATE SCHEMA IF NOT EXISTS matrix_calendar`;
      await transaction`
        CREATE TABLE IF NOT EXISTS matrix_calendar.schema_migrations (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
      `;

      const [newerMigration] = await transaction<{ version: number }[]>`
        SELECT version
        FROM matrix_calendar.schema_migrations
        WHERE version > ${latestReminderStoreMigrationVersion}
        ORDER BY version DESC
        LIMIT 1
      `;
      if (newerMigration) {
        throw new Error(
          `Reminder store schema version ${newerMigration.version} is newer than the supported version ${latestReminderStoreMigrationVersion}`,
        );
      }

      for (const migration of reminderStoreMigrations) {
        const [applied] = await transaction<{ version: number }[]>`
          SELECT version
          FROM matrix_calendar.schema_migrations
          WHERE version = ${migration.version}
        `;
        if (!applied) {
          await transaction.unsafe(migration.sql);
          await transaction`
            INSERT INTO matrix_calendar.schema_migrations (version)
            VALUES (${migration.version})
          `;
        }
      }
    });
  }

  async upsertConfiguration(
    configuration: RoomReminderConfiguration,
  ): Promise<void> {
    const normalized = normalizeRoomReminderConfiguration(configuration);
    await this.sql`
      INSERT INTO matrix_calendar.room_reminder_configurations (
        room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
        target_json, all_day_schedule_json, schedule_effective_at, revision
      ) VALUES (
        ${normalized.roomId},
        ${normalized.calendarId},
        ${normalized.eventUid},
        ${normalized.recurrenceId ?? ''},
        ${normalized.alarmUid},
        ${this.sql.json(normalized.target)},
        ${normalized.allDaySchedule === null ? null : this.sql.json(normalized.allDaySchedule)},
        CASE
          WHEN ${normalized.allDaySchedule === null} THEN NULL
          ELSE clock_timestamp()
        END,
        1
      )
      ON CONFLICT (room_id, calendar_id, event_uid, recurrence_id, alarm_uid)
      DO UPDATE SET
        target_json = EXCLUDED.target_json,
        all_day_schedule_json = EXCLUDED.all_day_schedule_json,
        schedule_effective_at = CASE
          WHEN matrix_calendar.room_reminder_configurations.all_day_schedule_json
                 IS DISTINCT FROM EXCLUDED.all_day_schedule_json
          THEN EXCLUDED.schedule_effective_at
          ELSE matrix_calendar.room_reminder_configurations.schedule_effective_at
        END,
        revision = matrix_calendar.room_reminder_configurations.revision + 1
      WHERE matrix_calendar.room_reminder_configurations.target_json
              IS DISTINCT FROM EXCLUDED.target_json
         OR matrix_calendar.room_reminder_configurations.all_day_schedule_json
              IS DISTINCT FROM EXCLUDED.all_day_schedule_json
    `;
  }

  async compareAndUpsertConfiguration(
    configuration: RoomReminderConfiguration,
    expectedCurrent: RoomReminderConfiguration | undefined,
  ): Promise<boolean> {
    const normalized = normalizeRoomReminderConfiguration(configuration);
    const targetJson = this.sql.json(normalized.target);
    const scheduleJson =
      normalized.allDaySchedule === null
        ? null
        : this.sql.json(normalized.allDaySchedule);

    if (expectedCurrent === undefined) {
      const inserted = await this.sql<{ revision: number }[]>`
        INSERT INTO matrix_calendar.room_reminder_configurations (
          room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
          target_json, all_day_schedule_json, schedule_effective_at, revision
        ) VALUES (
          ${normalized.roomId},
          ${normalized.calendarId},
          ${normalized.eventUid},
          ${normalized.recurrenceId ?? ''},
          ${normalized.alarmUid},
          ${targetJson},
          ${scheduleJson},
          CASE
            WHEN ${normalized.allDaySchedule === null} THEN NULL
            ELSE clock_timestamp()
          END,
          1
        )
        ON CONFLICT (room_id, calendar_id, event_uid, recurrence_id, alarm_uid)
        DO NOTHING
        RETURNING revision
      `;
      return inserted.length === 1;
    }

    const expected = normalizeRoomReminderConfiguration(expectedCurrent);
    if (
      normalized.roomId !== expected.roomId ||
      normalized.calendarId !== expected.calendarId ||
      normalized.eventUid !== expected.eventUid ||
      normalized.recurrenceId !== expected.recurrenceId ||
      normalized.alarmUid !== expected.alarmUid
    ) {
      return false;
    }

    const expectedScheduleJson =
      expected.allDaySchedule === null
        ? null
        : this.sql.json(expected.allDaySchedule);
    const expectedScheduleEffectiveAt = expected.scheduleEffectiveAt ?? null;
    const updated = await this.sql<{ revision: number }[]>`
      UPDATE matrix_calendar.room_reminder_configurations
      SET target_json = ${targetJson},
          all_day_schedule_json = ${scheduleJson},
          schedule_effective_at = CASE
            WHEN all_day_schedule_json IS DISTINCT FROM ${scheduleJson}
            THEN CASE
              WHEN ${normalized.allDaySchedule === null} THEN NULL
              ELSE clock_timestamp()
            END
            ELSE schedule_effective_at
          END,
          revision = revision + CASE
            WHEN target_json IS DISTINCT FROM ${targetJson}
              OR all_day_schedule_json IS DISTINCT FROM ${scheduleJson}
            THEN 1
            ELSE 0
          END
      WHERE room_id = ${normalized.roomId}
        AND calendar_id = ${normalized.calendarId}
        AND event_uid = ${normalized.eventUid}
        AND recurrence_id = ${normalized.recurrenceId ?? ''}
        AND alarm_uid = ${normalized.alarmUid}
        AND revision = ${expected.revision}
        AND target_json IS NOT DISTINCT FROM ${this.sql.json(expected.target)}
        AND all_day_schedule_json IS NOT DISTINCT FROM ${expectedScheduleJson}
        AND date_trunc('milliseconds', schedule_effective_at)
              IS NOT DISTINCT FROM ${expectedScheduleEffectiveAt}
      RETURNING revision
    `;
    return updated.length === 1;
  }

  async listConfigurations(
    roomId: string,
    calendarId: string,
  ): Promise<RoomReminderConfiguration[]> {
    const rows = await this.sql<DatabaseRoomReminderConfiguration[]>`
      SELECT room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
             target_json, all_day_schedule_json, schedule_effective_at, revision
      FROM matrix_calendar.room_reminder_configurations
      WHERE room_id = ${roomId} AND calendar_id = ${calendarId}
      ORDER BY event_uid, recurrence_id, alarm_uid
    `;

    return rows.map(readConfigurationRow);
  }

  async listConfigurationPage(
    roomId: string,
    calendarId: string,
    after: ReminderConfigurationCursor | undefined,
    limit: number,
    signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration[]> {
    validateReminderConfigurationPageLimit(limit);
    if (after !== undefined) {
      validateReminderConfigurationCursorShape(after);
    }

    const query = after
      ? this.sql<DatabaseRoomReminderConfiguration[]>`
          SELECT room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
                 target_json, all_day_schedule_json, schedule_effective_at, revision
          FROM matrix_calendar.room_reminder_configurations
          WHERE room_id = ${roomId}
            AND calendar_id = ${calendarId}
            AND (event_uid, recurrence_id, alarm_uid) > (
              ${after.eventUid}, ${after.recurrenceId ?? ''}, ${after.alarmUid}
            )
          ORDER BY event_uid, recurrence_id, alarm_uid
          LIMIT ${limit}
        `
      : this.sql<DatabaseRoomReminderConfiguration[]>`
          SELECT room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
                 target_json, all_day_schedule_json, schedule_effective_at, revision
          FROM matrix_calendar.room_reminder_configurations
          WHERE room_id = ${roomId} AND calendar_id = ${calendarId}
          ORDER BY event_uid, recurrence_id, alarm_uid
          LIMIT ${limit}
        `;
    const rows = await awaitCancellableQuery(query, signal);

    return rows.map(readConfigurationRow);
  }

  async hasConfiguration(
    configuration: RoomReminderConfiguration,
    signal?: AbortSignal,
  ): Promise<boolean> {
    validateRoomReminderConfiguration(configuration);
    const query = this.sql<{ configuration_exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM matrix_calendar.room_reminder_configurations
        WHERE room_id = ${configuration.roomId}
          AND calendar_id = ${configuration.calendarId}
          AND event_uid = ${configuration.eventUid}
          AND recurrence_id = ${configuration.recurrenceId ?? ''}
          AND alarm_uid = ${configuration.alarmUid}
      ) AS configuration_exists
    `;
    const [row] = await awaitCancellableQuery(query, signal);
    return row.configuration_exists;
  }

  async getConfiguration(
    configuration: RoomReminderConfiguration,
    signal?: AbortSignal,
  ): Promise<RoomReminderConfiguration | undefined> {
    validateRoomReminderConfiguration(configuration);
    const query = this.sql<DatabaseRoomReminderConfiguration[]>`
      SELECT room_id, calendar_id, event_uid, recurrence_id, alarm_uid,
             target_json, all_day_schedule_json, schedule_effective_at, revision
      FROM matrix_calendar.room_reminder_configurations
      WHERE room_id = ${configuration.roomId}
        AND calendar_id = ${configuration.calendarId}
        AND event_uid = ${configuration.eventUid}
        AND recurrence_id = ${configuration.recurrenceId ?? ''}
        AND alarm_uid = ${configuration.alarmUid}
      LIMIT 1
    `;
    const [row] = await awaitCancellableQuery(query, signal);
    return row ? readConfigurationRow(row) : undefined;
  }

  async deleteConfiguration(
    configuration: RoomReminderConfiguration,
  ): Promise<void> {
    validateRoomReminderConfiguration(configuration);
    await this.sql`
      DELETE FROM matrix_calendar.room_reminder_configurations
      WHERE room_id = ${configuration.roomId}
        AND calendar_id = ${configuration.calendarId}
        AND event_uid = ${configuration.eventUid}
        AND recurrence_id = ${configuration.recurrenceId ?? ''}
        AND alarm_uid = ${configuration.alarmUid}
    `;
  }

  async deleteEventConfigurations(
    calendarId: string,
    eventUid: string,
  ): Promise<void> {
    await this.sql`
      DELETE FROM matrix_calendar.room_reminder_configurations
      WHERE calendar_id = ${calendarId} AND event_uid = ${eventUid}
    `;
  }

  async deleteCalendarConfigurations(calendarId: string): Promise<void> {
    await this.sql`
      DELETE FROM matrix_calendar.room_reminder_configurations
      WHERE calendar_id = ${calendarId}
    `;
  }

  async claimDelivery(
    identity: ReminderDeliveryIdentity,
    leaseDurationMs: number,
    signal?: AbortSignal,
  ): Promise<ReminderDeliveryClaim | undefined> {
    validateReminderDeliveryIdentity(identity);
    if (!Number.isSafeInteger(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new Error('Reminder delivery lease duration must be positive');
    }

    const deliveryKey = createReminderDeliveryKey(identity);
    const claimToken = randomUUID();
    const insertQuery = this.sql<DatabaseDeliveryClaim[]>`
      INSERT INTO matrix_calendar.reminder_deliveries (
        delivery_key, room_id, calendar_id, event_uid, recurrence_id,
        alarm_uid, trigger_ordinal, state, claim_token, lease_expires_at,
        attempt_count
      ) VALUES (
        ${deliveryKey},
        ${identity.roomId},
        ${identity.calendarId},
        ${identity.eventUid},
        ${identity.recurrenceId ?? ''},
        ${identity.alarmUid},
        ${identity.triggerOrdinal},
        'claimed',
        ${claimToken},
        clock_timestamp() + (${leaseDurationMs} * interval '1 millisecond'),
        1
      )
      ON CONFLICT DO NOTHING
      RETURNING delivery_key, claim_token, attempt_count, lease_expires_at
    `;
    let [row] = await awaitCancellableQuery(insertQuery, signal);

    if (!row) {
      // Both delivery_key and the full firing tuple are unique. During
      // concurrent first claims PostgreSQL can report the tuple constraint
      // even though the deterministic delivery_key is identical. Treat any
      // unique conflict as a signal to try the exact existing row, while
      // allowing unrelated database errors to propagate from the INSERT.
      const reclaimQuery = this.sql<DatabaseDeliveryClaim[]>`
        UPDATE matrix_calendar.reminder_deliveries
        SET state = 'claimed',
            claim_token = ${claimToken},
            lease_expires_at = clock_timestamp() + (${leaseDurationMs} * interval '1 millisecond'),
            attempt_count = matrix_calendar.reminder_deliveries.attempt_count + 1,
            updated_at = clock_timestamp()
        WHERE delivery_key = ${deliveryKey}
          AND room_id = ${identity.roomId}
          AND calendar_id = ${identity.calendarId}
          AND event_uid = ${identity.eventUid}
          AND recurrence_id = ${identity.recurrenceId ?? ''}
          AND alarm_uid = ${identity.alarmUid}
          AND trigger_ordinal = ${identity.triggerOrdinal}
          AND (
            state = 'pending'
            OR lease_expires_at <= clock_timestamp()
          )
        RETURNING delivery_key, claim_token, attempt_count, lease_expires_at
      `;
      [row] = await awaitCancellableQuery(reclaimQuery, signal);
    }

    if (!row) {
      return undefined;
    }

    return {
      deliveryKey: row.delivery_key,
      claimToken: row.claim_token,
      attemptCount: row.attempt_count,
      leaseExpiresAt: row.lease_expires_at,
    };
  }

  async reserveDeliveryEventType(
    deliveryKey: string,
    claimToken: string,
    eventType: ReminderDeliveryEventType,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (eventType !== 'm.room.message' && eventType !== 'm.room.encrypted') {
      throw new Error('Invalid reminder delivery event type');
    }
    const query = this.sql<{ delivery_key: string }[]>`
      UPDATE matrix_calendar.reminder_deliveries
      SET attempted_event_type = ${eventType}, updated_at = clock_timestamp()
      WHERE delivery_key = ${deliveryKey}
        AND state = 'claimed'
        AND claim_token = ${claimToken}
        AND lease_expires_at > clock_timestamp()
        AND (attempted_event_type IS NULL OR attempted_event_type = ${eventType})
      RETURNING delivery_key
    `;
    const updated = await awaitCancellableQuery(query, signal);
    return updated.length === 1;
  }

  async markDeliverySent(
    deliveryKey: string,
    claimToken: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const query = this.sql<{ delivery_key: string }[]>`
      UPDATE matrix_calendar.reminder_deliveries
      SET state = 'sent',
          claim_token = NULL,
          lease_expires_at = NULL,
          sent_at = clock_timestamp(),
          updated_at = clock_timestamp()
      WHERE delivery_key = ${deliveryKey}
        AND state = 'claimed'
        AND claim_token = ${claimToken}
      RETURNING delivery_key
    `;
    const updated = await awaitCancellableQuery(query, signal);
    return updated.length === 1;
  }

  async markDeliverySkipped(
    deliveryKey: string,
    claimToken: string,
    reason: ReminderDeliverySkipReason,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (reason !== 'no-current-recipients') {
      throw new Error('Invalid reminder delivery skip reason');
    }
    const query = this.sql<{ delivery_key: string }[]>`
      UPDATE matrix_calendar.reminder_deliveries
      SET state = 'skipped',
          skip_reason = ${reason},
          claim_token = NULL,
          lease_expires_at = NULL,
          updated_at = clock_timestamp()
      WHERE delivery_key = ${deliveryKey}
        AND state = 'claimed'
        AND claim_token = ${claimToken}
      RETURNING delivery_key
    `;
    const updated = await awaitCancellableQuery(query, signal);
    return updated.length === 1;
  }

  async releaseDeliveryClaim(
    deliveryKey: string,
    claimToken: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const query = this.sql<{ delivery_key: string }[]>`
      UPDATE matrix_calendar.reminder_deliveries
      SET state = 'pending',
          claim_token = NULL,
          lease_expires_at = NULL,
          updated_at = clock_timestamp()
      WHERE delivery_key = ${deliveryKey}
        AND state = 'claimed'
        AND claim_token = ${claimToken}
      RETURNING delivery_key
    `;
    const updated = await awaitCancellableQuery(query, signal);
    return updated.length === 1;
  }
}

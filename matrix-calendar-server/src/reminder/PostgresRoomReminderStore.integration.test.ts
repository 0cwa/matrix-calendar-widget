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

import { createHash, randomUUID } from 'crypto';
import express from 'express';
import { request, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import postgres from 'postgres';
import { AppserviceCryptoGateway } from '../matrix/AppserviceCryptoGateway';
import { AppserviceCryptoRuntime } from '../matrix/AppserviceCryptoRuntime';
import {
  createReminderDeliveryKey,
  PostgresRoomReminderStore,
} from './PostgresRoomReminderStore';
import {
  getReminderDatabaseTlsOptions,
  parseReminderDatabaseTlsMode,
} from './ReminderDatabaseConnection';

const databaseUrl = process.env.MATRIX_CALENDAR_REMINDER_DATABASE_URL;
const databaseTlsMode = parseReminderDatabaseTlsMode(
  process.env.MATRIX_CALENDAR_REMINDER_DATABASE_TLS_MODE,
);
const describeWithDatabase = databaseUrl ? describe : describe.skip;

async function requireIsolatedTestDatabase(
  sql: ReturnType<typeof postgres>,
): Promise<void> {
  const [database] = await sql<
    {
      name: string;
      role: string;
      owner: string;
      is_superuser: boolean;
      can_create_database: boolean;
      can_create_role: boolean;
      can_connect_current_database: boolean;
      can_connect_postgres: boolean;
      can_connect_template1: boolean;
    }[]
  >`
    SELECT current_database() AS name,
           current_user AS role,
           pg_get_userbyid(database.datdba) AS owner,
           current_role_row.rolsuper AS is_superuser,
           current_role_row.rolcreatedb AS can_create_database,
           current_role_row.rolcreaterole AS can_create_role,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect_current_database,
           has_database_privilege(current_user, 'postgres', 'CONNECT') AS can_connect_postgres,
           has_database_privilege(current_user, 'template1', 'CONNECT') AS can_connect_template1
    FROM pg_database AS database
    JOIN pg_roles AS current_role_row
      ON current_role_row.rolname = current_user
    WHERE database.datname = current_database()
  `;
  if (database.name !== 'matrix_calendar_test') {
    throw new Error(
      'The PostgreSQL reminder contract requires the isolated matrix_calendar_test database',
    );
  }
  if (
    database.owner !== database.role ||
    database.is_superuser ||
    database.can_create_database ||
    database.can_create_role ||
    !database.can_connect_current_database ||
    database.can_connect_postgres ||
    database.can_connect_template1
  ) {
    throw new Error(
      'The PostgreSQL reminder contract requires a database-owning role without elevated PostgreSQL privileges',
    );
  }
}

function createTestPostgresClient(): ReturnType<typeof postgres> {
  // Match the runtime-supported host/port arrays used for IP URL targets;
  // Postgres.js 3.4.5's public Options type does not declare those arrays.
  const postgresOptions = {
    ...getReminderDatabaseTlsOptions(databaseTlsMode, databaseUrl as string),
    max: 3,
    connect_timeout: 5,
  } as unknown as Parameters<typeof postgres>[1];
  return postgres(databaseUrl as string, postgresOptions);
}

async function waitForQueryActivity(
  sql: ReturnType<typeof postgres>,
  marker: string,
  active: boolean,
): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const [row] = await sql<{ active: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND usename = current_user
          AND state = 'active'
          AND query LIKE ${`%${marker}%`}
      ) AS active
    `;
    if (row.active === active) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

describeWithDatabase('PostgresRoomReminderStore integration', () => {
  const roomId = `!reminder-store-${randomUUID()}:example.test`;
  const calendarId = 'room-calendar';
  const cryptoDeviceKey = createHash('sha256').update(roomId).digest('hex');
  const pendingDeviceKey = createHash('sha256')
    .update(roomId + '-pending')
    .digest('hex');
  let sql: ReturnType<typeof postgres>;
  let store: PostgresRoomReminderStore;
  let initialized = false;

  beforeAll(async () => {
    sql = createTestPostgresClient();
    await requireIsolatedTestDatabase(sql);
    store = new PostgresRoomReminderStore(sql);
    await store.migrate();
    initialized = true;
  });

  afterAll(async () => {
    if (sql) {
      try {
        if (initialized) {
          await sql`DELETE FROM matrix_calendar.appservice_crypto_transactions WHERE device_key = ${cryptoDeviceKey}`;
          await sql`DELETE FROM matrix_calendar.appservice_crypto_devices WHERE device_key = ${cryptoDeviceKey}`;
          await sql`DELETE FROM matrix_calendar.appservice_crypto_devices WHERE device_key = ${pendingDeviceKey}`;
          await sql`DELETE FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${cryptoDeviceKey}`;
          await sql`
            DELETE FROM matrix_calendar.reminder_deliveries
            WHERE room_id = ${roomId}
          `;
          await sql`
            DELETE FROM matrix_calendar.room_reminder_configurations
            WHERE room_id = ${roomId}
          `;
        }
      } finally {
        await sql.end({ timeout: 5 });
      }
    }
  });

  it('applies repeatable migrations and upserts/removes room configurations', async () => {
    await store.migrate();
    const config = {
      roomId,
      calendarId,
      eventUid: 'weekly-planning',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
    };

    await store.upsertConfiguration(config);
    await store.upsertConfiguration(config);
    expect(await store.listConfigurations(roomId, calendarId)).toEqual([
      {
        ...config,
        target: { kind: 'room' },
        allDaySchedule: null,
        revision: 1,
      },
    ]);

    await store.deleteConfiguration(config);
    expect(await store.listConfigurations(roomId, calendarId)).toEqual([]);
  });

  it('atomically rejects stale configuration snapshots and duplicate creates', async () => {
    const identity = {
      roomId,
      calendarId,
      eventUid: 'compare-and-upsert',
      recurrenceId: null,
      alarmUid: 'compare-and-upsert-alarm',
    };
    const firstSchedule = {
      daysBefore: 1,
      localTime: '09:00',
      timezone: 'Europe/Stockholm',
    };
    const changedSchedule = { ...firstSchedule, daysBefore: 2 };
    await store.upsertConfiguration({
      ...identity,
      allDaySchedule: firstSchedule,
    });
    const initial = await store.getConfiguration(identity);
    if (!initial) throw new Error('Initial reminder configuration missing');

    const targetOnly = {
      ...identity,
      target: { kind: 'users' as const, userIds: ['@alice:example.test'] },
      allDaySchedule: firstSchedule,
    };
    await expect(
      store.compareAndUpsertConfiguration(targetOnly, initial),
    ).resolves.toBe(true);
    const afterTargetOnly = await store.getConfiguration(identity);
    if (!afterTargetOnly) {
      throw new Error('Target-only reminder edit was not stored');
    }

    await expect(
      store.compareAndUpsertConfiguration(
        {
          ...identity,
          target: { kind: 'users', userIds: ['@alice:example.test'] },
          allDaySchedule: firstSchedule,
        },
        undefined,
      ),
    ).resolves.toBe(false);

    await store.upsertConfiguration({
      ...identity,
      target: targetOnly.target,
      allDaySchedule: changedSchedule,
    });
    await expect(
      store.compareAndUpsertConfiguration(
        {
          ...identity,
          target: { kind: 'room' },
          allDaySchedule: firstSchedule,
        },
        afterTargetOnly,
      ),
    ).resolves.toBe(false);
    await expect(store.getConfiguration(identity)).resolves.toMatchObject({
      target: targetOnly.target,
      allDaySchedule: changedSchedule,
      revision: 3,
    });
    await store.deleteConfiguration(identity);
    await expect(
      store.compareAndUpsertConfiguration(
        {
          ...identity,
          target: { kind: 'room' },
          allDaySchedule: firstSchedule,
        },
        afterTargetOnly,
      ),
    ).resolves.toBe(false);
    await expect(store.getConfiguration(identity)).resolves.toBeUndefined();
  });

  it('keeps pre-metadata reminder rows on the room and untimed defaults', async () => {
    const legacy = {
      roomId,
      calendarId,
      eventUid: 'legacy-v1-reminder',
      recurrenceId: null,
      alarmUid: 'legacy-alarm-uid',
    };
    await sql`
      INSERT INTO matrix_calendar.room_reminder_configurations (
        room_id, calendar_id, event_uid, recurrence_id, alarm_uid
      ) VALUES (
        ${legacy.roomId}, ${legacy.calendarId}, ${legacy.eventUid},
        ${legacy.recurrenceId ?? ''}, ${legacy.alarmUid}
      )
    `;

    expect(await store.getConfiguration(legacy)).toEqual({
      ...legacy,
      target: { kind: 'room' },
      allDaySchedule: null,
      revision: 1,
    });
    expect(
      await sql<{ version: number }[]>`
        SELECT version FROM matrix_calendar.schema_migrations ORDER BY version
      `,
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
    ]);
    await store.deleteConfiguration(legacy);
  });

  it('backfills schedule activation on a v3 all-day configuration without resetting its delivery', async () => {
    const config = {
      roomId,
      calendarId,
      eventUid: 'migration-v3-all-day',
      recurrenceId: null,
      alarmUid: 'migration-alarm',
      target: { kind: 'users' as const, userIds: ['@alice:example.test'] },
      allDaySchedule: {
        daysBefore: 1,
        localTime: '09:00',
        timezone: 'Europe/Stockholm',
      },
    };
    const identity = {
      roomId: config.roomId,
      calendarId: config.calendarId,
      eventUid: config.eventUid,
      recurrenceId: config.recurrenceId,
      alarmUid: config.alarmUid,
      triggerOrdinal: 0,
    };
    await store.upsertConfiguration(config);
    const claim = await store.claimDelivery(identity, 60_000);
    expect(claim).toBeDefined();
    expect(
      await store.markDeliverySent(claim!.deliveryKey, claim!.claimToken),
    ).toBe(true);

    await sql`
      ALTER TABLE matrix_calendar.room_reminder_configurations
      DROP CONSTRAINT room_reminder_configurations_schedule_effective_check
    `;
    await sql`
      ALTER TABLE matrix_calendar.room_reminder_configurations
      DROP COLUMN schedule_effective_at
    `;
    await sql`
      DELETE FROM matrix_calendar.schema_migrations WHERE version = 4
    `;

    const migrationStartedAt = Date.now();
    await store.migrate();
    const migrationFinishedAt = Date.now();
    const restored = await store.getConfiguration(config);
    expect(restored?.scheduleEffectiveAt).toBeInstanceOf(Date);
    expect(restored!.scheduleEffectiveAt!.getTime()).toBeGreaterThanOrEqual(
      migrationStartedAt - 2_000,
    );
    expect(restored!.scheduleEffectiveAt!.getTime()).toBeLessThanOrEqual(
      migrationFinishedAt + 2_000,
    );
    expect(await store.claimDelivery(identity, 60_000)).toBeUndefined();
    expect(
      await sql<{ state: string; attempt_count: number }[]>`
        SELECT state, attempt_count
        FROM matrix_calendar.reminder_deliveries
        WHERE delivery_key = ${claim!.deliveryKey}
      `,
    ).toEqual([{ state: 'sent', attempt_count: 1 }]);
    await store.deleteConfiguration(config);
  });

  it('returns bounded exclusive configuration pages and checks exact existence', async () => {
    const configurations = [
      {
        roomId,
        calendarId,
        eventUid: 'paging-a',
        recurrenceId: null,
        alarmUid: 'alarm-a',
      },
      {
        roomId,
        calendarId,
        eventUid: 'paging-a',
        recurrenceId: '20261001T090000Z',
        alarmUid: 'alarm-a',
      },
      {
        roomId,
        calendarId,
        eventUid: 'paging-b',
        recurrenceId: null,
        alarmUid: 'alarm-a',
      },
    ];
    for (const configuration of configurations) {
      await store.upsertConfiguration(configuration);
    }
    const normalizedConfigurations = configurations.map((configuration) => ({
      ...configuration,
      target: { kind: 'room' as const },
      allDaySchedule: null,
      revision: 1,
    }));

    const firstPage = await store.listConfigurationPage(
      roomId,
      calendarId,
      undefined,
      2,
    );
    const secondPage = await store.listConfigurationPage(
      roomId,
      calendarId,
      {
        eventUid: firstPage[1].eventUid,
        recurrenceId: firstPage[1].recurrenceId,
        alarmUid: firstPage[1].alarmUid,
      },
      2,
    );

    expect(firstPage).toEqual(normalizedConfigurations.slice(0, 2));
    expect(secondPage).toEqual(normalizedConfigurations.slice(2));
    expect(await store.hasConfiguration(configurations[0])).toBe(true);
    expect(
      await store.hasConfiguration({
        ...configurations[0],
        alarmUid: 'missing-alarm',
      }),
    ).toBe(false);
    await expect(
      store.listConfigurationPage(roomId, calendarId, undefined, 101),
    ).rejects.toThrow(
      'Reminder configuration page size must be between 1 and 100',
    );

    await sql`
      DELETE FROM matrix_calendar.room_reminder_configurations
      WHERE room_id = ${roomId} AND event_uid LIKE 'paging-%'
    `;
  });

  it('cancels an in-flight PostgreSQL query and leaves store reads healthy', async () => {
    const marker = 'reminder_cancel_contract';
    const query = sql.unsafe(
      `SELECT pg_sleep(10) /* ${marker} */`,
    ) as Promise<unknown> & { cancel(): void };
    const cancellableStore = new PostgresRoomReminderStore(
      (() => query) as unknown as ReturnType<typeof postgres>,
    );
    const controller = new AbortController();
    const pendingPage = cancellableStore.listConfigurationPage(
      roomId,
      calendarId,
      undefined,
      1,
      controller.signal,
    );
    let queryStopped = false;

    try {
      expect(await waitForQueryActivity(sql, marker, true)).toBe(true);
      controller.abort();
      await expect(pendingPage).rejects.toThrow(
        'Reminder store operation aborted',
      );
      queryStopped = await waitForQueryActivity(sql, marker, false);
      expect(queryStopped).toBe(true);
      expect(
        await store.listConfigurationPage(roomId, calendarId, undefined, 1),
      ).toEqual(expect.any(Array));
    } finally {
      controller.abort();
      if (!queryStopped) query.cancel();
      await pendingPage.catch(() => undefined);
    }
  });

  it('refuses a schema version newer than this server supports', async () => {
    await requireIsolatedTestDatabase(sql);

    const [latestApplied] = await sql<{ version: number }[]>`
      SELECT COALESCE(MAX(version), 0)::integer AS version
      FROM matrix_calendar.schema_migrations
    `;
    const futureVersion = latestApplied.version + 1;
    const [insertedVersion] = await sql<{ version: number }[]>`
      INSERT INTO matrix_calendar.schema_migrations (version)
      VALUES (${futureVersion})
      ON CONFLICT (version) DO NOTHING
      RETURNING version
    `;

    if (!insertedVersion) {
      throw new Error('Could not insert the synthetic future schema version');
    }

    try {
      expect(insertedVersion.version).toBe(futureVersion);
      await expect(store.migrate()).rejects.toThrow(
        `Reminder store schema version ${futureVersion} is newer than the supported version`,
      );
    } finally {
      await sql`
        DELETE FROM matrix_calendar.schema_migrations
        WHERE version = ${futureVersion}
      `;
    }
  });

  it('atomically grants one concurrent claim and prevents a second send after completion', async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const identity = {
        roomId,
        calendarId,
        eventUid: `concurrent-planning-${attempt}`,
        recurrenceId: '20261001T090000Z',
        alarmUid: 'alarm-uid',
        triggerOrdinal: 0,
      };
      const claims = await Promise.all([
        store.claimDelivery(identity, 60_000),
        store.claimDelivery(identity, 60_000),
      ]);
      const claim = claims.find((candidate) => candidate !== undefined);

      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(claim?.attemptCount).toBe(1);
      expect(await store.claimDelivery(identity, 60_000)).toBeUndefined();
      expect(
        await store.markDeliverySent(claim!.deliveryKey, claim!.claimToken),
      ).toBe(true);
      expect(await store.claimDelivery(identity, 60_000)).toBeUndefined();
    }
  });

  it('pins the Matrix event type across retries and rejects stale claims', async () => {
    const identity = {
      roomId,
      calendarId,
      eventUid: 'event-type-retry',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
      triggerOrdinal: 0,
    };
    const first = (await store.claimDelivery(identity, 60_000))!;
    // A failure before reserving a type leaves the next attempt free to choose.
    expect(
      await store.releaseDeliveryClaim(first.deliveryKey, first.claimToken),
    ).toBe(true);
    const second = (await store.claimDelivery(identity, 60_000))!;
    expect(
      await store.reserveDeliveryEventType(
        first.deliveryKey,
        first.claimToken,
        'm.room.message',
      ),
    ).toBe(false);
    expect(
      await store.reserveDeliveryEventType(
        second.deliveryKey,
        second.claimToken,
        'm.room.message',
      ),
    ).toBe(true);
    expect(
      await store.releaseDeliveryClaim(second.deliveryKey, second.claimToken),
    ).toBe(true);
    const third = (await store.claimDelivery(identity, 60_000))!;
    expect(
      await store.reserveDeliveryEventType(
        third.deliveryKey,
        third.claimToken,
        'm.room.encrypted',
      ),
    ).toBe(false);
    expect(
      await store.reserveDeliveryEventType(
        third.deliveryKey,
        third.claimToken,
        'm.room.message',
      ),
    ).toBe(true);
    expect(
      await store.markDeliverySent(third.deliveryKey, third.claimToken),
    ).toBe(true);
  });

  it('serializes competing event-type reservations', async () => {
    const identity = {
      roomId,
      calendarId,
      eventUid: 'event-type-race',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
      triggerOrdinal: 0,
    };
    const claim = (await store.claimDelivery(identity, 60_000))!;
    const choices = await Promise.all([
      store.reserveDeliveryEventType(
        claim.deliveryKey,
        claim.claimToken,
        'm.room.message',
      ),
      store.reserveDeliveryEventType(
        claim.deliveryKey,
        claim.claimToken,
        'm.room.encrypted',
      ),
    ]);
    expect(choices.filter(Boolean)).toHaveLength(1);
    await store.releaseDeliveryClaim(claim.deliveryKey, claim.claimToken);
  });

  it('retains pending device enrollment and activates it only once', async () => {
    expect(
      await store.getAppserviceCryptoDeviceId(pendingDeviceKey),
    ).toBeUndefined();
    await store.reserveAppserviceCryptoDevice(pendingDeviceKey);
    expect(await store.getAppserviceCryptoDeviceId(pendingDeviceKey)).toBe('');
    await expect(
      store.reserveAppserviceCryptoDevice(pendingDeviceKey),
    ).rejects.toThrow();
    await store.activateAppserviceCryptoDevice(pendingDeviceKey, 'DEVICE');
    expect(await store.getAppserviceCryptoDeviceId(pendingDeviceKey)).toBe(
      'DEVICE',
    );
    await expect(
      store.activateAppserviceCryptoDevice(pendingDeviceKey, 'OTHER'),
    ).rejects.toThrow();
    await expect(
      store.createAppserviceCryptoTransactionStore(
        pendingDeviceKey,
        'DEVICE',
        false,
      ),
    ).resolves.toBeDefined();
  });

  it('retains old appservice transaction identities and device state across restart', async () => {
    const deviceKey = cryptoDeviceKey;
    expect(await store.beginAppserviceCryptoIngressSession(deviceKey)).toBe(
      true,
    );
    const crypto = await store.createAppserviceCryptoTransactionStore(
      deviceKey,
      'DEVICE',
      true,
    );
    expect(await store.beginAppserviceCryptoIngressSession(deviceKey)).toBe(
      false,
    );
    await crypto.begin('interrupted');
    expect(await store.canRecoverAppserviceCryptoIngress(deviceKey)).toBe(
      false,
    );
    await expect(crypto.begin('later')).rejects.toThrow();
    await crypto.complete('interrupted', {}, []);
    expect(await store.canRecoverAppserviceCryptoIngress(deviceKey)).toBe(true);
    for (let index = 0; index < 1100; index++) {
      await crypto.begin(`transaction-${index}`);
      await crypto.complete(
        `transaction-${index}`,
        { signed_curve25519: index },
        [],
      );
    }
    await store.endAppserviceCryptoIngressSession(deviceKey);
    await store.releaseCryptoOwnership();
    expect(await store.beginAppserviceCryptoIngressSession(deviceKey)).toBe(
      true,
    );
    const restored = await store.createAppserviceCryptoTransactionStore(
      deviceKey,
      'DEVICE',
      false,
    );
    expect(await restored.isComplete('transaction-0')).toBe(true);
    expect(await restored.isComplete('transaction-1099')).toBe(true);
    expect(await restored.isComplete('unknown')).toBe(false);
    expect(await restored.loadKeyState()).toEqual({
      counts: { signed_curve25519: 1099 },
      fallback: [],
    });
    await expect(
      store.createAppserviceCryptoTransactionStore(deviceKey, 'OTHER', false),
    ).rejects.toThrow();
    await expect(
      store.createAppserviceCryptoTransactionStore(deviceKey, 'DEVICE', true),
    ).rejects.toThrow();
    await store.releaseCryptoOwnership();
  });

  it('fences replacement owners when a send is active and the lock connection is lost', async () => {
    const key = createHash('sha256').update(randomUUID()).digest('hex');
    const firstSql = createTestPostgresClient();
    const secondSql = createTestPostgresClient();
    const first = new PostgresRoomReminderStore(firstSql);
    const second = new PostgresRoomReminderStore(secondSql);
    try {
      expect(await first.beginAppserviceCryptoIngressSession(key)).toBe(true);
      expect(await second.beginAppserviceCryptoIngressSession(key)).toBe(false);
      expect(await second.canRecoverAppserviceCryptoIngress(key)).toBe(false);
      await first.beginAppserviceCryptoSend(key);
      const pid = (first as unknown as { cryptoOwner: { pid: number } })
        .cryptoOwner.pid;
      await sql`SELECT pg_terminate_backend(${pid})`;
      expect(await second.beginAppserviceCryptoIngressSession(key)).toBe(false);
      expect(await second.canRecoverAppserviceCryptoIngress(key)).toBe(false);
      await expect(first.finishAppserviceCryptoSend(key)).rejects.toThrow();
      await expect(
        first.endAppserviceCryptoIngressSession(key),
      ).rejects.toThrow();
      const [row] =
        await sql`SELECT dirty, send_inflight FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${key}`;
      expect(row).toMatchObject({ dirty: true, send_inflight: true });
    } finally {
      await first.onApplicationShutdown().catch(() => undefined);
      await second.onApplicationShutdown().catch(() => undefined);
      await sql`DELETE FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${key}`;
    }
  });

  it('holds HTTP ingress across an unclean restart until the earliest rejected transaction is reconciled', async () => {
    const user = `@recovery-${randomUUID()}:example.test`;
    const makeRuntime = () =>
      new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        user,
        'token',
        '/unused',
        store,
      );
    const original = makeRuntime();
    const key = path.basename(
      (original as unknown as { device: { directory: string } }).device
        .directory,
    );
    const makeServer = async (runtime: AppserviceCryptoRuntime) => {
      const gateway = new AppserviceCryptoGateway(
        'homeserver-token',
        'operator-token',
        runtime,
      );
      const app = express();
      app.use(gateway.use.bind(gateway));
      return new Promise<Server>((resolve) => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
      });
    };
    const send = (server: Server, id: string, recovery = false) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: (server.address() as AddressInfo).port,
            method: recovery ? 'POST' : 'PUT',
            path: recovery
              ? '/_matrix/app/v1/crypto/recover'
              : `/_matrix/app/v1/transactions/${id}`,
            headers: {
              authorization: recovery
                ? 'Bearer operator-token'
                : 'Bearer homeserver-token',
              'content-type': 'application/json',
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode!));
          },
        );
        req.on('error', reject);
        req.end(
          recovery
            ? JSON.stringify({ expected_transaction_id: id })
            : '{"events":[]}',
        );
      });
    let firstServer: Server | undefined;
    let secondServer: Server | undefined;
    try {
      await original.initializeIngressFence();
      // Simulate rejection at the queue boundary, then a process exit without shutdown hooks.
      original.rejectIngress('B', 33);
      firstServer = await makeServer(original);
      expect(await send(firstServer, 'C')).toBe(503);
      await new Promise<void>((resolve, reject) =>
        firstServer!.close((e) => (e ? reject(e) : resolve())),
      );
      firstServer = undefined;
      await store.releaseCryptoOwnership();
      const restarted = makeRuntime();
      await restarted.initializeIngressFence();
      const process = jest.fn().mockResolvedValue(undefined);
      jest
        .spyOn(restarted, 'start')
        .mockResolvedValue({ transactions: { process } } as never);
      secondServer = await makeServer(restarted);
      expect(await send(secondServer, 'D')).toBe(503);
      expect(await send(secondServer, 'C')).toBe(503);
      expect(await send(secondServer, 'B', true)).toBe(204);
      expect(await send(secondServer, 'C')).toBe(503);
      expect(await send(secondServer, 'B')).toBe(200);
      expect(await send(secondServer, 'D')).toBe(503);
      expect(await send(secondServer, 'C', true)).toBe(204);
      expect(await send(secondServer, 'C')).toBe(200);
      expect(await send(secondServer, 'D', true)).toBe(204);
      expect(await send(secondServer, 'D')).toBe(200);
      expect(process.mock.calls.map(([id]) => id)).toEqual(['B', 'C', 'D']);
      expect(await restarted.recoverAfterUnclean(null)).toBe(true);
      restarted.onModuleDestroy();
      await new Promise<void>((resolve, reject) =>
        secondServer!.close((e) => (e ? reject(e) : resolve())),
      );
      secondServer = undefined;
      await restarted.onApplicationShutdown();
      await store.releaseCryptoOwnership();
      expect(await store.beginAppserviceCryptoIngressSession(key)).toBe(true);
      await store.endAppserviceCryptoIngressSession(key);
      await store.releaseCryptoOwnership();
    } finally {
      if (firstServer)
        await new Promise<void>((resolve) =>
          firstServer!.close(() => resolve()),
        );
      if (secondServer)
        await new Promise<void>((resolve) =>
          secondServer!.close(() => resolve()),
        );
      await sql`DELETE FROM matrix_calendar.appservice_crypto_ingress_sessions WHERE device_key = ${key}`;
    }
  });

  it('pins pending and claimed v4 deliveries to their original plaintext endpoint', async () => {
    const identity = {
      roomId,
      calendarId,
      eventUid: 'legacy-pending',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
      triggerOrdinal: 0,
    };
    const claimedIdentity = { ...identity, eventUid: 'legacy-claimed' };
    const pending = (await store.claimDelivery(identity, 60_000))!;
    const claimed = (await store.claimDelivery(claimedIdentity, 60_000))!;
    await store.releaseDeliveryClaim(pending.deliveryKey, pending.claimToken);
    await sql`ALTER TABLE matrix_calendar.reminder_deliveries DROP COLUMN attempted_event_type`;
    await sql`DELETE FROM matrix_calendar.schema_migrations WHERE version = 5`;
    await store.migrate();
    const pendingRetry = (await store.claimDelivery(identity, 60_000))!;
    expect(
      await store.reserveDeliveryEventType(
        pendingRetry.deliveryKey,
        pendingRetry.claimToken,
        'm.room.encrypted',
      ),
    ).toBe(false);
    expect(
      await store.reserveDeliveryEventType(
        pendingRetry.deliveryKey,
        pendingRetry.claimToken,
        'm.room.message',
      ),
    ).toBe(true);
    expect(
      await store.reserveDeliveryEventType(
        claimed.deliveryKey,
        claimed.claimToken,
        'm.room.encrypted',
      ),
    ).toBe(false);
    expect(
      await store.reserveDeliveryEventType(
        claimed.deliveryKey,
        claimed.claimToken,
        'm.room.message',
      ),
    ).toBe(true);
    await store.releaseDeliveryClaim(
      pendingRetry.deliveryKey,
      pendingRetry.claimToken,
    );
    await store.releaseDeliveryClaim(claimed.deliveryKey, claimed.claimToken);
  });

  it('allows a stale lease to be reclaimed and rejects updates from the prior worker', async () => {
    const identity = {
      roomId,
      calendarId,
      eventUid: 'retry-planning',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
      triggerOrdinal: 0,
    };
    const oldClaim = await store.claimDelivery(identity, 50);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const newClaim = await store.claimDelivery(identity, 60_000);

    expect(oldClaim).toBeDefined();
    expect(newClaim?.attemptCount).toBe(2);
    expect(newClaim?.claimToken).not.toBe(oldClaim?.claimToken);
    expect(
      await store.markDeliverySent(oldClaim!.deliveryKey, oldClaim!.claimToken),
    ).toBe(false);
    expect(
      await store.releaseDeliveryClaim(
        newClaim!.deliveryKey,
        newClaim!.claimToken,
      ),
    ).toBe(true);

    const retryClaim = await store.claimDelivery(identity, 60_000);
    expect(retryClaim?.attemptCount).toBe(3);
    expect(
      await store.markDeliverySent(
        retryClaim!.deliveryKey,
        retryClaim!.claimToken,
      ),
    ).toBe(true);
  });

  it('persists reminder configuration and delivery state across repository restart', async () => {
    const config = {
      roomId,
      calendarId,
      eventUid: 'restart-planning',
      recurrenceId: null,
      alarmUid: 'alarm-uid',
      target: { kind: 'users' as const, userIds: ['@alice:example.test'] },
      allDaySchedule: {
        daysBefore: 1,
        localTime: '09:00',
        timezone: 'Europe/Stockholm',
      },
    };
    const identity = {
      roomId: config.roomId,
      calendarId: config.calendarId,
      eventUid: config.eventUid,
      recurrenceId: config.recurrenceId,
      alarmUid: config.alarmUid,
      triggerOrdinal: 0,
    };

    await store.upsertConfiguration(config);
    const firstConfiguration = await store.getConfiguration(config);
    expect(firstConfiguration?.scheduleEffectiveAt).toBeInstanceOf(Date);
    const deliveryKeyBeforeMetadataEdit = createReminderDeliveryKey(identity);
    const claim = await store.claimDelivery(identity, 60_000);
    expect(claim).toBeDefined();
    expect(
      await store.markDeliverySent(claim!.deliveryKey, claim!.claimToken),
    ).toBe(true);

    await store.upsertConfiguration({
      ...config,
      target: { kind: 'users', userIds: ['@bob:example.test'] },
    });
    const targetOnlyEdit = await store.getConfiguration(config);
    expect(targetOnlyEdit?.scheduleEffectiveAt).toEqual(
      firstConfiguration?.scheduleEffectiveAt,
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    await store.upsertConfiguration({
      ...config,
      target: { kind: 'users', userIds: ['@bob:example.test'] },
      allDaySchedule: {
        daysBefore: 0,
        localTime: '09:00',
        timezone: 'Europe/Stockholm',
      },
    });
    const scheduleEdit = await store.getConfiguration(config);
    expect(scheduleEdit?.scheduleEffectiveAt).toBeInstanceOf(Date);
    expect(scheduleEdit!.scheduleEffectiveAt!.getTime()).toBeGreaterThan(
      firstConfiguration!.scheduleEffectiveAt!.getTime(),
    );
    const deliveryKeyAfterMetadataEdit = createReminderDeliveryKey(identity);
    expect(deliveryKeyAfterMetadataEdit).toBe(deliveryKeyBeforeMetadataEdit);

    await store.onApplicationShutdown();
    sql = createTestPostgresClient();
    store = new PostgresRoomReminderStore(sql);
    await store.migrate();

    expect(await store.getConfiguration(config)).toEqual({
      ...config,
      target: { kind: 'users', userIds: ['@bob:example.test'] },
      allDaySchedule: {
        daysBefore: 0,
        localTime: '09:00',
        timezone: 'Europe/Stockholm',
      },
      scheduleEffectiveAt: scheduleEdit!.scheduleEffectiveAt,
      revision: 3,
    });
    expect(await store.claimDelivery(identity, 60_000)).toBeUndefined();
  });
});

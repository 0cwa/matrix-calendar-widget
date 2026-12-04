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

import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { PRIVATE_CALENDAR_CLIENT_LIMITS } from '../model/IPrivateCalendarClientStore';
import {
  getPostgresDatabaseTlsOptions,
  parseReminderDatabaseTlsMode,
} from '../reminder/ReminderDatabaseConnection';
import { PostgresPrivateCalendarClientStore } from './PostgresPrivateCalendarClientStore';
import { privateCalendarClientSecretVerifier } from './private-client/PrivateCalendarClientCredentials';
import { PrivateCalendarClientPolicy } from './private-client/PrivateCalendarClientPolicy';

const databaseUrl = process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_URL;
const databaseTlsMode = parseReminderDatabaseTlsMode(
  process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_TLS_MODE,
);
const databaseName = 'matrix_calendar_private_clients_test';
const owner = '@private-client-store-test:example.test';
const localpart = 'private-client-store-test';
const target = {
  target: 'personal' as const,
  calendarId: `http://radicale.example.test/${localpart}/personal/`,
};
const appIds = {
  pending: `mcwpc~${'1'.repeat(48)}`,
  bootstrap: `mcwpc~${'7'.repeat(48)}`,
  active: `mcwpc~${'2'.repeat(48)}`,
  revoked: `mcwpc~${'3'.repeat(48)}`,
  removed: `mcwpc~${'4'.repeat(48)}`,
  expiredActive: `mcwpc~${'5'.repeat(48)}`,
  expiredPending: `mcwpc~${'6'.repeat(48)}`,
  bootstrapExpires: `mcwpc~${'8'.repeat(48)}`,
};
const accountAppId = `mcwpc~${'9'.repeat(48)}`;
const accountRoomId = '!private-client-store-test:example.test';
const now = new Date('2026-10-21T12:00:00.000Z');
const clientSecret = Buffer.alloc(32, 0x73).toString('base64url');
const epochKey = Buffer.alloc(32, 0x61);
const rotatedEpochKey = Buffer.alloc(32, 0x62);
const callbackKey = Buffer.alloc(32, 0x63);
const epochHash = createHash('sha256').update(epochKey).digest('hex');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const verifyRestoredDump =
  process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_STORE_VERIFY_RESTORED === 'true';

function parseExplicitDisposableDatabaseUrl(value: string): URL {
  const parsed = new URL(value);
  if (
    !['localhost', '127.0.0.1'].includes(parsed.hostname) ||
    parsed.pathname.slice(1) !== databaseName ||
    decodeURIComponent(parsed.username) !== 'matrix_calendar_app' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    !/^\d{1,5}$/u.test(parsed.port) ||
    Number(parsed.port) < 1 ||
    Number(parsed.port) > 65535
  ) {
    throw new Error(
      `The private client contract requires a query-free loopback URL for ${databaseName} and matrix_calendar_app`,
    );
  }
  return parsed;
}

function createTestPostgresClient(): ReturnType<typeof postgres> {
  const parsed = parseExplicitDisposableDatabaseUrl(databaseUrl as string);
  const options = {
    ...getPostgresDatabaseTlsOptions(databaseTlsMode, parsed.toString()),
    max: 3,
    connect_timeout: 5,
    onnotice: () => undefined,
  } as unknown as Parameters<typeof postgres>[1];
  return postgres(parsed.toString(), options);
}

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
           role_row.rolsuper AS is_superuser,
           role_row.rolcreatedb AS can_create_database,
           role_row.rolcreaterole AS can_create_role,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect_current_database,
           has_database_privilege(current_user, 'postgres', 'CONNECT') AS can_connect_postgres,
           has_database_privilege(current_user, 'template1', 'CONNECT') AS can_connect_template1
    FROM pg_database AS database
    JOIN pg_roles AS role_row ON role_row.rolname = current_user
    WHERE database.datname = current_database()
  `;
  if (
    database.name !== databaseName ||
    database.role !== 'matrix_calendar_app'
  ) {
    throw new Error(
      `The private client contract requires the isolated ${databaseName} database and matrix_calendar_app role`,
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
      'The private client contract requires a database-owning role without elevated PostgreSQL privileges',
    );
  }
}

describeWithDatabase('PostgresPrivateCalendarClientStore integration', () => {
  let sql: ReturnType<typeof postgres>;
  let store: PostgresPrivateCalendarClientStore;
  let initialized = false;

  beforeAll(async () => {
    sql = createTestPostgresClient();
    await requireIsolatedTestDatabase(sql);
    store = new PostgresPrivateCalendarClientStore(sql);
    await store.migrate();
    if (!verifyRestoredDump) {
      await sql`
        DELETE FROM matrix_calendar_private_clients.private_calendar_account_aliases
        WHERE app_id = ${accountAppId}
      `;
      await sql`
        DELETE FROM matrix_calendar_private_clients.room_subscription_policies
        WHERE room_id = ${accountRoomId}
      `;
      await sql`
        DELETE FROM matrix_calendar_private_clients.private_calendar_clients
        WHERE app_id = ANY(${[...Object.values(appIds), accountAppId]}::text[])
      `;
    }
    initialized = true;
  });

  afterAll(async () => {
    if (!initialized) {
      await sql?.end({ timeout: 5 });
      return;
    }
    await sql.end({ timeout: 5 });
  });

  it('persists pending, active, expired, and revoked rows across adapter restart', async () => {
    const activeExpiry = new Date(now.getTime() + 1);
    const makeRecord = (
      appId: string,
      createdAt = now,
      expiresAt = new Date(
        createdAt.getTime() +
          PRIVATE_CALENDAR_CLIENT_LIMITS.credentialLifetimeMs,
      ),
    ) => ({
      appId,
      createdBy: owner,
      target,
      canonicalPath: `/${localpart}/personal/`,
      secretVerifier: privateCalendarClientSecretVerifier(appId, clientSecret),
      credentialEpochHash: epochHash,
      createdAt,
      expiresAt,
    });
    if (verifyRestoredDump) {
      expect(await store.getByAppId(appIds.pending, now)).toMatchObject({
        state: 'pending',
        mapState: 'pending',
        secretVerifier: privateCalendarClientSecretVerifier(
          appIds.pending,
          clientSecret,
        ),
      });
      expect(await store.getByAppId(appIds.bootstrap, now)).toMatchObject({
        state: 'pending',
        mapState: 'bootstrap',
        secretVerifier: privateCalendarClientSecretVerifier(
          appIds.bootstrap,
          clientSecret,
        ),
      });
      expect(await store.getByAppId(appIds.active, now)).toMatchObject({
        state: 'active',
        mapState: 'present',
        credentialEpochHash: epochHash,
      });
      for (const [appId, mapState] of [
        [appIds.revoked, 'cleanup-pending'],
        [appIds.removed, 'removed'],
        [appIds.expiredActive, 'cleanup-pending'],
        [appIds.expiredPending, 'cleanup-pending'],
        [appIds.bootstrapExpires, 'cleanup-pending'],
      ] as const) {
        const revoked = await store.getByAppId(appId, now);
        expect(revoked).toMatchObject({ state: 'revoked', mapState });
        expect(revoked).not.toHaveProperty('secretVerifier');
      }

      const policyForEpoch = (key: Buffer) =>
        new PrivateCalendarClientPolicy(
          {
            private_calendar_clients_enabled: true,
            private_calendar_client_epoch_key: key,
            private_calendar_client_callback_key: callbackKey,
          } as never,
          store,
          { canManageCalendars: jest.fn() } as never,
          { getJoinedRoomMembers: jest.fn() } as never,
          {} as never,
          () => now,
        );
      expect(
        await policyForEpoch(epochKey).authenticate(
          appIds.active,
          clientSecret,
        ),
      ).toBe(true);
      expect(
        await policyForEpoch(rotatedEpochKey).authenticate(
          appIds.active,
          clientSecret,
        ),
      ).toBe(false);
      return;
    }

    const created = await store.createPending(makeRecord(appIds.pending));
    expect(created).toEqual({ kind: 'created' });
    await store.createPending(makeRecord(appIds.bootstrap));
    expect(await store.beginBootstrap(appIds.bootstrap, now)).toMatchObject({
      state: 'pending',
      mapState: 'bootstrap',
    });
    await store.createPending(makeRecord(appIds.revoked));
    expect(await store.beginBootstrap(appIds.revoked, now)).toMatchObject({
      state: 'pending',
      mapState: 'bootstrap',
    });
    expect(await store.revoke(appIds.revoked, now)).toMatchObject({
      state: 'revoked',
      mapState: 'cleanup-pending',
    });
    const revokedBootstrap = await store.getByAppId(appIds.revoked, now);
    expect(revokedBootstrap).not.toHaveProperty('secretVerifier');
    expect(await store.activate(appIds.revoked, now)).toBeUndefined();

    expect(await store.createPending(makeRecord(appIds.active))).toEqual({
      kind: 'created',
    });
    expect(await store.beginBootstrap(appIds.active, now)).toMatchObject({
      state: 'pending',
      mapState: 'bootstrap',
    });
    expect(await store.activate(appIds.active, now)).toMatchObject({
      state: 'active',
      mapState: 'present',
      secretVerifier: privateCalendarClientSecretVerifier(
        appIds.active,
        clientSecret,
      ),
    });

    await store.createPending(makeRecord(appIds.removed));
    await store.beginBootstrap(appIds.removed, now);
    await store.activate(appIds.removed, now);
    const revokedRemoved = await store.revoke(appIds.removed, now);
    expect(revokedRemoved).not.toHaveProperty('secretVerifier');
    const removed = await store.markMapRemoved(appIds.removed);
    expect(removed).toMatchObject({
      state: 'revoked',
      mapState: 'removed',
    });
    expect(removed).not.toHaveProperty('secretVerifier');

    await store.createPending(
      makeRecord(appIds.expiredActive, now, activeExpiry),
    );
    await store.beginBootstrap(appIds.expiredActive, now);
    expect(await store.activate(appIds.expiredActive, now)).toMatchObject({
      state: 'active',
      secretVerifier: privateCalendarClientSecretVerifier(
        appIds.expiredActive,
        clientSecret,
      ),
    });
    const expiredActive = await store.getByAppId(
      appIds.expiredActive,
      activeExpiry,
    );
    expect(expiredActive).toMatchObject({
      state: 'revoked',
      mapState: 'cleanup-pending',
      revokedAt: activeExpiry,
    });
    expect(expiredActive).not.toHaveProperty('secretVerifier');

    const bootstrapExpiry = new Date(now.getTime() + 1);
    await store.createPending(
      makeRecord(appIds.bootstrapExpires, now, bootstrapExpiry),
    );
    expect(
      await store.beginBootstrap(appIds.bootstrapExpires, now),
    ).toMatchObject({ state: 'pending', mapState: 'bootstrap' });
    expect(
      await store.activate(appIds.bootstrapExpires, bootstrapExpiry),
    ).toBeUndefined();
    const expiredBootstrap = await store.getByAppId(
      appIds.bootstrapExpires,
      bootstrapExpiry,
    );
    expect(expiredBootstrap).toMatchObject({
      state: 'revoked',
      mapState: 'cleanup-pending',
    });
    expect(expiredBootstrap).not.toHaveProperty('secretVerifier');

    const expiredPendingCreatedAt = new Date(
      now.getTime() - PRIVATE_CALENDAR_CLIENT_LIMITS.pendingLifetimeMs,
    );
    await store.createPending(
      makeRecord(appIds.expiredPending, expiredPendingCreatedAt),
    );
    expect(
      await store.beginBootstrap(appIds.expiredPending, now),
    ).toBeUndefined();
    expect(await store.activate(appIds.expiredPending, now)).toBeUndefined();
    const expiredPending = await store.getByAppId(appIds.expiredPending, now);
    expect(expiredPending).toMatchObject({
      state: 'revoked',
      mapState: 'cleanup-pending',
      revokedAt: now,
    });
    expect(expiredPending).not.toHaveProperty('secretVerifier');

    await store.onApplicationShutdown();
    sql = createTestPostgresClient();
    await requireIsolatedTestDatabase(sql);
    store = new PostgresPrivateCalendarClientStore(sql);
    await store.migrate();

    expect(await store.getByAppId(appIds.pending, now)).toMatchObject({
      state: 'pending',
      mapState: 'pending',
      secretVerifier: privateCalendarClientSecretVerifier(
        appIds.pending,
        clientSecret,
      ),
    });
    expect(await store.getByAppId(appIds.active, now)).toMatchObject({
      state: 'active',
      mapState: 'present',
      secretVerifier: privateCalendarClientSecretVerifier(
        appIds.active,
        clientSecret,
      ),
    });
    for (const appId of [
      appIds.revoked,
      appIds.removed,
      appIds.expiredActive,
      appIds.expiredPending,
      appIds.bootstrapExpires,
    ]) {
      const record = await store.getByAppId(appId, now);
      expect(record).toMatchObject({ state: 'revoked' });
      expect(record).not.toHaveProperty('secretVerifier');
    }
    expect(await store.getByAppId(appIds.revoked, now)).toMatchObject({
      state: 'revoked',
      mapState: 'cleanup-pending',
    });
    expect(await store.getByAppId(appIds.removed, now)).toMatchObject({
      state: 'revoked',
      mapState: 'removed',
    });
    expect(await store.createPending(makeRecord(appIds.revoked))).toEqual({
      kind: 'id-collision',
    });
  });

  it('stores read-only accounts, stable aliases, and default-off room export', async () => {
    if (verifyRestoredDump) return;
    const account = {
      appId: accountAppId,
      createdBy: owner,
      target: { target: 'account' as const },
      canonicalPath: `/${accountAppId}/`,
      secretVerifier: privateCalendarClientSecretVerifier(
        accountAppId,
        clientSecret,
      ),
      credentialEpochHash: epochHash,
      createdAt: now,
      expiresAt: new Date(
        now.getTime() + PRIVATE_CALENDAR_CLIENT_LIMITS.credentialLifetimeMs,
      ),
    };
    expect(await store.createPending(account)).toEqual({ kind: 'created' });
    await store.beginBootstrap(accountAppId, now);
    expect(await store.activate(accountAppId, now)).toMatchObject({
      target: { target: 'account' },
      state: 'active',
    });
    expect(
      (await store.listAccountsForUser(owner, now)).map((row) => row.appId),
    ).toEqual([accountAppId]);

    const personal = {
      appId: accountAppId,
      alias: `cal-${'a'.repeat(24)}`,
      source: target,
      canonicalPath: `/${localpart}/personal/`,
      nativeOwner: localpart,
      createdAt: now,
    };
    const reserved = await store.reserveAccountAlias(personal);
    expect(reserved).toMatchObject({
      kind: 'created',
      alias: { state: 'pending' },
    });
    // The same canonical collection keeps its first alias.
    expect(
      await store.reserveAccountAlias({
        ...personal,
        alias: `cal-${'b'.repeat(24)}`,
      }),
    ).toMatchObject({ kind: 'exists', alias: { alias: personal.alias } });
    expect(
      await store.setAccountAliasState(
        accountAppId,
        personal.alias,
        ['created'],
        'present',
      ),
    ).toBeUndefined();
    await store.setAccountAliasState(
      accountAppId,
      personal.alias,
      ['pending'],
      'created',
    );
    expect(
      await store.setAccountAliasState(
        accountAppId,
        personal.alias,
        ['created'],
        'present',
      ),
    ).toMatchObject({ state: 'present' });

    expect(
      await store.getRoomSubscriptionPolicy(accountRoomId, 'team'),
    ).toEqual({ roomId: accountRoomId, calendarId: 'team', enabled: false });
    await store.setRoomSubscriptionPolicy({
      roomId: accountRoomId,
      calendarId: 'team',
      enabled: true,
      updatedBy: owner,
      updatedAt: now,
    });
    expect(
      await store.getRoomSubscriptionPolicy(accountRoomId, 'team'),
    ).toMatchObject({ enabled: true, updatedBy: owner });

    const reopened = new PostgresPrivateCalendarClientStore(sql);
    expect(await reopened.listAccountAliases(accountAppId)).toEqual([
      expect.objectContaining({ alias: personal.alias, state: 'present' }),
    ]);
    const roomA = {
      appId: accountAppId,
      alias: `cal-${'d'.repeat(24)}`,
      source: {
        target: 'room' as const,
        roomId: accountRoomId,
        calendarId: 'transferred-calendar',
      },
      canonicalPath: personal.canonicalPath,
      nativeOwner: localpart,
      createdAt: now,
    };
    const roomB = {
      ...roomA,
      alias: `cal-${'e'.repeat(24)}`,
      source: {
        ...roomA.source,
        roomId: '!private-client-store-test-moved:example.test',
      },
    };
    expect(await reopened.reserveAccountAlias(roomA)).toMatchObject({
      kind: 'created',
      alias: { alias: roomA.alias },
    });
    expect(
      await reopened.reserveAccountAlias({
        ...roomA,
        alias: `cal-${'f'.repeat(24)}`,
      }),
    ).toMatchObject({ kind: 'exists', alias: { alias: roomA.alias } });
    expect(await reopened.reserveAccountAlias(roomB)).toMatchObject({
      kind: 'created',
      alias: { alias: roomB.alias },
    });
    expect(await reopened.revoke(accountAppId, now)).toMatchObject({
      state: 'revoked',
      target: { target: 'account' },
    });
    expect(
      await reopened.reserveAccountAlias({
        ...personal,
        alias: `cal-${'c'.repeat(24)}`,
        canonicalPath: `/${localpart}/other/`,
        source: {
          target: 'personal',
          calendarId: `http://radicale.example.test/${localpart}/other/`,
        },
      }),
    ).toEqual({ kind: 'unavailable' });
  });
});

describeWithDatabase(
  'PostgresPrivateCalendarClientStore room binding generations',
  () => {
    const roomA = '!binding-generation-a:example.test';
    const roomB = '!binding-generation-b:example.test';
    const dynamicRoom = '!binding-generation-dynamic:example.test';
    const manager = '@binding-generation-manager:example.test';
    const rooms = [roomA, roomB, dynamicRoom];
    let sql: ReturnType<typeof postgres>;

    /** A fresh client and store, as a restarted gateway would open them. */
    async function restart(
      bindings: readonly { roomId: string; calendarId: string }[],
    ): Promise<PostgresPrivateCalendarClientStore> {
      const store = new PostgresPrivateCalendarClientStore(sql);
      await store.migrate();
      await store.reconcileStaticRoomBindings(bindings, now);
      return store;
    }

    async function enable(
      store: PostgresPrivateCalendarClientStore,
      roomId: string,
      calendarId: string,
    ): Promise<void> {
      await store.setRoomSubscriptionPolicy({
        roomId,
        calendarId,
        enabled: true,
        updatedBy: manager,
        updatedAt: now,
      });
    }

    async function enabled(
      store: PostgresPrivateCalendarClientStore,
      roomId: string,
      calendarId: string,
    ): Promise<boolean> {
      return (await store.getRoomSubscriptionPolicy(roomId, calendarId))
        .enabled;
    }

    beforeAll(async () => {
      sql = createTestPostgresClient();
      await requireIsolatedTestDatabase(sql);
      await new PostgresPrivateCalendarClientStore(sql).migrate();
    });

    beforeEach(async () => {
      await sql`
      DELETE FROM matrix_calendar_private_clients.room_subscription_policies
      WHERE room_id = ANY(${rooms}::text[])
    `;
      await sql`
      DELETE FROM matrix_calendar_private_clients.room_binding_generations
    `;
    });

    afterAll(async () => {
      await sql?.end({ timeout: 5 });
    });

    it('keeps a static opt-in for the life of one process', async () => {
      const store = await restart([{ roomId: roomA, calendarId: 'gen-x' }]);
      await enable(store, roomA, 'gen-x');

      expect(await enabled(store, roomA, 'gen-x')).toBe(true);
      expect(
        await enabled(
          new PostgresPrivateCalendarClientStore(sql),
          roomA,
          'gen-x',
        ),
      ).toBe(true);
    });

    it('turns a static opt-in off at every restart, even with an unchanged binding', async () => {
      // Between these two starts the gateway may have run with private clients
      // disabled and A -> Y, which leaves no record in this store. Restarting
      // with A -> X again must not revive the earlier opt-in.
      const config = [{ roomId: roomA, calendarId: 'gen-x' }];
      await enable(await restart(config), roomA, 'gen-x');
      const reopened = await restart(config);

      expect(await enabled(reopened, roomA, 'gen-x')).toBe(false);

      await enable(reopened, roomA, 'gen-x');
      expect(await enabled(reopened, roomA, 'gen-x')).toBe(true);
    });

    it('keeps dynamic opt-ins across a restart that resets static ones', async () => {
      const config = [{ roomId: roomA, calendarId: 'gen-x' }];
      const store = await restart(config);
      await enable(store, roomA, 'gen-x');
      await enable(store, dynamicRoom, 'gen-dynamic');

      const reopened = await restart(config);
      expect(await enabled(reopened, roomA, 'gen-x')).toBe(false);
      expect(await enabled(reopened, dynamicRoom, 'gen-dynamic')).toBe(true);
    });

    it('does not revive an opt-in when a room moves to another calendar and back', async () => {
      await enable(
        await restart([{ roomId: roomA, calendarId: 'gen-x' }]),
        roomA,
        'gen-x',
      );

      // Config edited while stopped; the gateway then starts with A -> Y.
      const moved = await restart([{ roomId: roomA, calendarId: 'gen-y' }]);
      expect(await enabled(moved, roomA, 'gen-x')).toBe(false);
      expect(await enabled(moved, roomA, 'gen-y')).toBe(false);

      // Edited back to A -> X: the earlier decision stays off.
      const back = await restart([{ roomId: roomA, calendarId: 'gen-x' }]);
      expect(await enabled(back, roomA, 'gen-x')).toBe(false);

      // A manager's fresh opt-in for the new binding works again.
      await enable(back, roomA, 'gen-x');
      expect(await enabled(back, roomA, 'gen-x')).toBe(true);
    });

    it('does not revive an opt-in after the binding is removed and restored', async () => {
      const config = [{ roomId: roomA, calendarId: 'gen-x' }];
      await enable(await restart(config), roomA, 'gen-x');
      await restart([]);

      expect(await enabled(await restart(config), roomA, 'gen-x')).toBe(false);
    });

    it('does not revive opt-ins when a calendar moves to another room and back', async () => {
      const original = [
        { roomId: roomA, calendarId: 'gen-x' },
        { roomId: roomB, calendarId: 'gen-z' },
      ];
      const store = await restart(original);
      await enable(store, roomA, 'gen-x');
      await enable(store, roomB, 'gen-z');

      const swapped = await restart([
        { roomId: roomA, calendarId: 'gen-z' },
        { roomId: roomB, calendarId: 'gen-x' },
      ]);
      for (const [roomId, calendarId] of [
        [roomA, 'gen-x'],
        [roomA, 'gen-z'],
        [roomB, 'gen-x'],
        [roomB, 'gen-z'],
      ]) {
        expect(await enabled(swapped, roomId, calendarId)).toBe(false);
      }

      const reverted = await restart(original);
      expect(await enabled(reverted, roomA, 'gen-x')).toBe(false);
      expect(await enabled(reverted, roomB, 'gen-z')).toBe(false);
    });

    it('never reuses a generation for the same binding', async () => {
      const config = [{ roomId: roomA, calendarId: 'gen-x' }];
      const generations: string[] = [];
      for (const bindings of [config, config, [], config]) {
        await restart(bindings);
        const [row] = await sql<{ generation: string }[]>`
        SELECT generation::text AS generation
        FROM matrix_calendar_private_clients.room_binding_generations
        WHERE room_id = ${roomA}
      `;
        if (row) generations.push(row.generation);
      }

      expect(generations).toHaveLength(3);
      expect(BigInt(generations[1])).toBeGreaterThan(BigInt(generations[0]));
      expect(BigInt(generations[2])).toBeGreaterThan(BigInt(generations[1]));
    });

    it('keeps dynamic opt-ins until a static binding claims the room', async () => {
      const store = await restart([]);
      await enable(store, dynamicRoom, 'gen-dynamic');
      expect(await enabled(await restart([]), dynamicRoom, 'gen-dynamic')).toBe(
        true,
      );

      const claimed = await restart([
        { roomId: dynamicRoom, calendarId: 'gen-dynamic' },
      ]);
      expect(await enabled(claimed, dynamicRoom, 'gen-dynamic')).toBe(false);
    });

    it('treats opt-ins stored without a generation as off', async () => {
      await restart([{ roomId: roomA, calendarId: 'gen-x' }]);
      await sql`
      INSERT INTO matrix_calendar_private_clients.room_subscription_policies (
        room_id, calendar_id, enabled, updated_by, updated_at
      ) VALUES (${roomA}, 'gen-x', TRUE, ${manager}, ${now})
    `;

      expect(
        await enabled(
          new PostgresPrivateCalendarClientStore(sql),
          roomA,
          'gen-x',
        ),
      ).toBe(false);
    });

    it('rejects an invalid static binding set without changing generations', async () => {
      const store = await restart([{ roomId: roomA, calendarId: 'gen-x' }]);
      await enable(store, roomA, 'gen-x');

      await expect(
        store.reconcileStaticRoomBindings(
          [
            { roomId: roomA, calendarId: 'gen-y' },
            { roomId: roomB, calendarId: 'gen-y' },
          ],
          now,
        ),
      ).rejects.toThrow('Invalid static room bindings');
      expect(await enabled(store, roomA, 'gen-x')).toBe(true);
    });
  },
);

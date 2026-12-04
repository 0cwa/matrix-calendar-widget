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

import postgres from 'postgres';
import {
  NewPrivateCalendarAccountAlias,
  NewPrivateCalendarClientRecord,
  NewPrivateCalendarRoomSubscriptionPolicy,
  PRIVATE_CALENDAR_ACCOUNT_ALIAS_PATTERN,
  PRIVATE_CALENDAR_CLIENT_LIMITS,
  PrivateCalendarAccountAlias,
  PrivateCalendarAccountAliasInsertResult,
  PrivateCalendarAccountAliasState,
  PrivateCalendarClientInsertResult,
  PrivateCalendarClientMapState,
  PrivateCalendarClientRecord,
  PrivateCalendarClientRecordTarget,
  PrivateCalendarClientState,
  PrivateCalendarClientStore,
  PrivateCalendarClientTarget,
  PrivateCalendarRoomSubscriptionPolicy,
  PrivateCalendarStaticRoomBinding,
} from '../model/IPrivateCalendarClientStore';
import { isMatrixUserId } from './MatrixIdentifiers';
import { isCanonicalMatrixRoomId } from './RoomCalendarBindingResolver';

type Sql = ReturnType<typeof postgres>;

type PrivateCalendarClientRow = {
  app_id: string;
  created_by: string;
  target_kind: string;
  owner_user_id: string | null;
  room_id: string | null;
  calendar_id: string;
  canonical_path: string;
  secret_verifier: string | null;
  credential_epoch_hash: string;
  state: string;
  map_state: string;
  created_at: Date | string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
};

type PrivateCalendarAccountAliasRow = {
  app_id: string;
  alias: string;
  source_kind: string;
  room_id: string | null;
  calendar_id: string;
  canonical_path: string;
  native_owner: string;
  state: string;
  created_at: Date | string;
};

type RoomSubscriptionPolicyRow = {
  room_id: string;
  calendar_id: string;
  enabled: boolean;
  updated_by: string;
  updated_at: Date | string;
  /** True only when the row's generation is the room's current generation. */
  current_generation: boolean;
};

type RoomBindingGenerationRow = {
  room_id: string;
  calendar_id: string;
  origin: string;
  generation: string;
};

const APP_ID_PATTERN = /^mcwpc~[a-f0-9]{48}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const CALENDAR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const STORE_MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE matrix_calendar_private_clients.private_calendar_clients (
        app_id text PRIMARY KEY,
        created_by text NOT NULL,
        target_kind text NOT NULL CHECK (target_kind IN ('personal', 'room')),
        owner_user_id text,
        room_id text,
        calendar_id text NOT NULL,
        canonical_path text NOT NULL,
        secret_verifier text,
        credential_epoch_hash text NOT NULL,
        state text NOT NULL CHECK (state IN ('pending', 'active', 'revoked')),
        map_state text NOT NULL CHECK (map_state IN ('pending', 'present', 'cleanup-pending', 'removed')),
        created_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        CHECK (app_id ~ '^mcwpc~[a-f0-9]{48}$'),
        CHECK (secret_verifier IS NULL OR secret_verifier ~ '^[a-f0-9]{64}$'),
        CHECK (credential_epoch_hash ~ '^[a-f0-9]{64}$'),
        CHECK (expires_at > created_at),
        CHECK (
          (target_kind = 'personal' AND owner_user_id = created_by AND room_id IS NULL)
          OR
          (target_kind = 'room' AND owner_user_id IS NULL AND room_id IS NOT NULL)
        ),
        CHECK (
          (state = 'revoked' AND secret_verifier IS NULL AND revoked_at IS NOT NULL
            AND map_state IN ('cleanup-pending', 'removed'))
          OR
          (state = 'pending' AND secret_verifier IS NOT NULL AND revoked_at IS NULL
            AND map_state = 'pending')
          OR
          (state = 'active' AND secret_verifier IS NOT NULL AND revoked_at IS NULL
            AND map_state = 'present')
        )
      );

      CREATE INDEX private_calendar_clients_target_idx
        ON matrix_calendar_private_clients.private_calendar_clients
          (target_kind, room_id, owner_user_id, calendar_id, created_at DESC);
      CREATE INDEX private_calendar_clients_expiry_idx
        ON matrix_calendar_private_clients.private_calendar_clients
          (expires_at)
        WHERE state = 'active';
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        DROP CONSTRAINT IF EXISTS private_calendar_clients_map_state_check;
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        ADD CONSTRAINT private_calendar_clients_map_state_check
        CHECK (map_state IN ('pending', 'bootstrap', 'present', 'cleanup-pending', 'removed'));
      DO $$
      DECLARE existing_constraint text;
      BEGIN
        FOR existing_constraint IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'matrix_calendar_private_clients.private_calendar_clients'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%map_state%'
            AND pg_get_constraintdef(oid) LIKE '%revoked%'
        LOOP
          EXECUTE format(
            'ALTER TABLE matrix_calendar_private_clients.private_calendar_clients DROP CONSTRAINT %I',
            existing_constraint
          );
        END LOOP;
      END $$;
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        ADD CONSTRAINT private_calendar_clients_state_shape_check CHECK (
          (state = 'revoked' AND secret_verifier IS NULL AND revoked_at IS NOT NULL
            AND map_state IN ('cleanup-pending', 'removed'))
          OR
          (state = 'pending' AND secret_verifier IS NOT NULL AND revoked_at IS NULL
            AND map_state IN ('pending', 'bootstrap'))
          OR
          (state = 'active' AND secret_verifier IS NOT NULL AND revoked_at IS NULL
            AND map_state = 'present')
        );
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        DROP CONSTRAINT IF EXISTS private_calendar_clients_target_kind_check;
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        ADD CONSTRAINT private_calendar_clients_target_kind_check
        CHECK (target_kind IN ('personal', 'room', 'account'));
      DO $$
      DECLARE existing_constraint text;
      BEGIN
        FOR existing_constraint IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'matrix_calendar_private_clients.private_calendar_clients'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%owner_user_id%'
        LOOP
          EXECUTE format(
            'ALTER TABLE matrix_calendar_private_clients.private_calendar_clients DROP CONSTRAINT %I',
            existing_constraint
          );
        END LOOP;
      END $$;
      ALTER TABLE matrix_calendar_private_clients.private_calendar_clients
        ADD CONSTRAINT private_calendar_clients_target_shape_check CHECK (
          (target_kind = 'personal' AND owner_user_id = created_by AND room_id IS NULL)
          OR
          (target_kind = 'room' AND owner_user_id IS NULL AND room_id IS NOT NULL)
          OR
          (target_kind = 'account' AND owner_user_id = created_by AND room_id IS NULL
            AND calendar_id = 'all' AND canonical_path = '/' || app_id || '/')
        );
      CREATE INDEX private_calendar_clients_account_owner_idx
        ON matrix_calendar_private_clients.private_calendar_clients
          (owner_user_id, created_at DESC)
        WHERE target_kind = 'account';

      CREATE TABLE matrix_calendar_private_clients.private_calendar_account_aliases (
        app_id text NOT NULL
          REFERENCES matrix_calendar_private_clients.private_calendar_clients (app_id),
        alias text NOT NULL CHECK (alias ~ '^cal-[a-f0-9]{24}$'),
        source_kind text NOT NULL CHECK (source_kind IN ('personal', 'room')),
        room_id text,
        calendar_id text NOT NULL,
        canonical_path text NOT NULL,
        native_owner text NOT NULL,
        state text NOT NULL CHECK (state IN ('pending', 'created', 'present', 'removed')),
        created_at timestamptz NOT NULL,
        PRIMARY KEY (app_id, alias),
        UNIQUE (app_id, canonical_path),
        CHECK (
          (source_kind = 'personal' AND room_id IS NULL)
          OR (source_kind = 'room' AND room_id IS NOT NULL)
        )
      );

      CREATE TABLE matrix_calendar_private_clients.room_subscription_policies (
        room_id text NOT NULL,
        calendar_id text NOT NULL,
        enabled boolean NOT NULL,
        updated_by text NOT NULL,
        updated_at timestamptz NOT NULL,
        PRIMARY KEY (room_id, calendar_id)
      );
    `,
  },
  {
    // ADR049: a room's opt-in belongs to one continuous binding. Every time a
    // room's binding is (re)established it gets a never-reused generation
    // from the sequence; opt-ins stored under another generation are off.
    // Rows written before this version have no generation and stay off.
    version: 4,
    sql: `
      CREATE SEQUENCE matrix_calendar_private_clients.room_binding_generation_seq
        AS bigint NO CYCLE;
      CREATE TABLE matrix_calendar_private_clients.room_binding_generations (
        room_id text PRIMARY KEY,
        calendar_id text NOT NULL UNIQUE,
        origin text NOT NULL CHECK (origin IN ('static', 'dynamic')),
        generation bigint NOT NULL UNIQUE
          DEFAULT nextval('matrix_calendar_private_clients.room_binding_generation_seq'),
        observed_at timestamptz NOT NULL
      );
      ALTER SEQUENCE matrix_calendar_private_clients.room_binding_generation_seq
        OWNED BY matrix_calendar_private_clients.room_binding_generations.generation;
      ALTER TABLE matrix_calendar_private_clients.room_subscription_policies
        ADD COLUMN binding_generation bigint;
    `,
  },
  {
    // A room may be rebound to a different static room while its canonical
    // collection path stays the same. Alias identity follows the source.
    version: 5,
    sql: `
      ALTER TABLE matrix_calendar_private_clients.private_calendar_account_aliases
        DROP CONSTRAINT IF EXISTS private_calendar_account_aliases_app_id_canonical_path_key;
      CREATE UNIQUE INDEX private_calendar_account_aliases_personal_source_idx
        ON matrix_calendar_private_clients.private_calendar_account_aliases
          (app_id, calendar_id)
        WHERE source_kind = 'personal';
      CREATE UNIQUE INDEX private_calendar_account_aliases_room_source_idx
        ON matrix_calendar_private_clients.private_calendar_account_aliases
          (app_id, room_id, calendar_id)
        WHERE source_kind = 'room';
    `,
  },
];

const latestMigrationVersion = Math.max(
  ...STORE_MIGRATIONS.map(({ version }) => version),
);

function toDate(value: Date | string | null): Date | undefined {
  if (value === null) return undefined;
  const date =
    value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function readRecord(
  row: PrivateCalendarClientRow,
): PrivateCalendarClientRecord {
  const createdAt = toDate(row.created_at);
  const expiresAt = toDate(row.expires_at);
  const revokedAt = toDate(row.revoked_at);
  const target =
    row.target_kind === 'personal' && row.owner_user_id !== null
      ? { target: 'personal' as const, calendarId: row.calendar_id }
      : row.target_kind === 'account' &&
          row.owner_user_id === row.created_by &&
          row.room_id === null &&
          row.calendar_id === 'all' &&
          row.canonical_path === `/${row.app_id}/`
        ? { target: 'account' as const }
        : row.target_kind === 'room' && row.room_id !== null
          ? {
              target: 'room' as const,
              roomId: row.room_id,
              calendarId: row.calendar_id,
            }
          : undefined;

  if (
    !APP_ID_PATTERN.test(row.app_id) ||
    !isMatrixUserId(row.created_by, true) ||
    !target ||
    (target.target === 'personal' && row.owner_user_id !== row.created_by) ||
    (target.target === 'personal' &&
      !isPersonalTargetPath(row.calendar_id, row.canonical_path)) ||
    (target.target === 'room' && !isCanonicalMatrixRoomId(target.roomId)) ||
    (target.target === 'room' &&
      !CALENDAR_ID_PATTERN.test(target.calendarId)) ||
    (target.target !== 'account' && !isSafeCanonicalPath(row.canonical_path)) ||
    (row.secret_verifier !== null && !HASH_PATTERN.test(row.secret_verifier)) ||
    !HASH_PATTERN.test(row.credential_epoch_hash) ||
    !isClientState(row.state) ||
    !isMapState(row.map_state) ||
    !createdAt ||
    !expiresAt ||
    expiresAt <= createdAt ||
    (row.revoked_at !== null && !revokedAt) ||
    (row.state === 'revoked' &&
      (row.secret_verifier !== null ||
        revokedAt === undefined ||
        !['cleanup-pending', 'removed'].includes(row.map_state))) ||
    (row.state !== 'revoked' &&
      (row.secret_verifier === null ||
        revokedAt !== undefined ||
        (row.state === 'pending' &&
          row.map_state !== 'pending' &&
          row.map_state !== 'bootstrap') ||
        (row.state === 'active' && row.map_state !== 'present')))
  ) {
    throw new Error('Invalid private calendar client record in store');
  }

  return Object.freeze({
    appId: row.app_id,
    createdBy: row.created_by,
    target,
    canonicalPath: row.canonical_path,
    ...(row.secret_verifier ? { secretVerifier: row.secret_verifier } : {}),
    credentialEpochHash: row.credential_epoch_hash,
    state: row.state as PrivateCalendarClientState,
    mapState: row.map_state as PrivateCalendarClientMapState,
    createdAt,
    expiresAt,
    ...(revokedAt ? { revokedAt } : {}),
  });
}

function isClientState(value: string): value is PrivateCalendarClientState {
  return value === 'pending' || value === 'active' || value === 'revoked';
}

function isMapState(value: string): value is PrivateCalendarClientMapState {
  return (
    value === 'pending' ||
    value === 'bootstrap' ||
    value === 'present' ||
    value === 'cleanup-pending' ||
    value === 'removed'
  );
}

function isSafeCanonicalPath(path: string): boolean {
  if (
    !path.startsWith('/') ||
    !path.endsWith('/') ||
    path.includes('?') ||
    path.includes('#') ||
    path.includes('\\') ||
    /%(?![A-Fa-f0-9]{2})|%(?:2f|5c|00)/iu.test(path)
  ) {
    return false;
  }

  const segments = path.slice(1, -1).split('/');
  if (segments.length !== 2 || segments.some((segment) => !segment)) {
    return false;
  }
  return segments.every((segment) => {
    try {
      const decoded = decodeURIComponent(segment);
      return (
        decoded !== '.' &&
        decoded !== '..' &&
        !decoded.includes('/') &&
        !decoded.includes('\\') &&
        !decoded.includes('%') &&
        // Intentional validation of raw control characters in path segments.
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u001f\u007f]/u.test(decoded)
      );
    } catch {
      return false;
    }
  });
}

function targetColumns(target: PrivateCalendarClientRecordTarget): {
  targetKind: 'personal' | 'room' | 'account';
  ownerUserId: string | null;
  roomId: string | null;
  calendarId: string;
} {
  if (target.target === 'account') {
    return {
      targetKind: 'account',
      ownerUserId: null,
      roomId: null,
      calendarId: 'all',
    };
  }
  if (target.target === 'personal') {
    return {
      targetKind: 'personal',
      ownerUserId: null,
      roomId: null,
      calendarId: target.calendarId,
    };
  }
  return {
    targetKind: 'room',
    ownerUserId: null,
    roomId: target.roomId,
    calendarId: target.calendarId,
  };
}

function validateNewRecord(record: NewPrivateCalendarClientRecord): void {
  if (
    !APP_ID_PATTERN.test(record.appId) ||
    !isMatrixUserId(record.createdBy, true) ||
    (record.target.target === 'account'
      ? record.canonicalPath !== `/${record.appId}/`
      : !isSafeCanonicalPath(record.canonicalPath)) ||
    !HASH_PATTERN.test(record.secretVerifier) ||
    !HASH_PATTERN.test(record.credentialEpochHash) ||
    !(record.createdAt instanceof Date) ||
    !Number.isFinite(record.createdAt.getTime()) ||
    !(record.expiresAt instanceof Date) ||
    !Number.isFinite(record.expiresAt.getTime()) ||
    record.expiresAt <= record.createdAt ||
    record.expiresAt.getTime() - record.createdAt.getTime() >
      PRIVATE_CALENDAR_CLIENT_LIMITS.credentialLifetimeMs ||
    (record.target.target === 'personal' &&
      !isPersonalTargetPath(record.target.calendarId, record.canonicalPath))
  ) {
    throw new Error('Invalid new private calendar client record');
  }

  if (
    record.target.target === 'room' &&
    (!isCanonicalMatrixRoomId(record.target.roomId) ||
      !CALENDAR_ID_PATTERN.test(record.target.calendarId))
  ) {
    throw new Error('Invalid new private calendar client target');
  }
}

/** PostgreSQL-backed credential registry; revoked app IDs remain tombstoned. */
export class PostgresPrivateCalendarClientStore implements PrivateCalendarClientStore {
  readonly enabled = true;

  constructor(private readonly sql: Sql) {}

  async migrate(): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 4)`;
      await transaction`CREATE SCHEMA IF NOT EXISTS matrix_calendar_private_clients`;
      await transaction`
        CREATE TABLE IF NOT EXISTS matrix_calendar_private_clients.schema_migrations (
          version integer PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
      `;
      const [newerMigration] = await transaction<{ version: number }[]>`
        SELECT version
        FROM matrix_calendar_private_clients.schema_migrations
        WHERE version > ${latestMigrationVersion}
        ORDER BY version DESC
        LIMIT 1
      `;
      if (newerMigration) {
        throw new Error(
          `Private calendar client store schema version ${newerMigration.version} is newer than the supported version ${latestMigrationVersion}`,
        );
      }

      for (const migration of STORE_MIGRATIONS) {
        const [applied] = await transaction<{ version: number }[]>`
          SELECT version
          FROM matrix_calendar_private_clients.schema_migrations
          WHERE version = ${migration.version}
        `;
        if (!applied) {
          await transaction.unsafe(migration.sql);
          await transaction`
            INSERT INTO matrix_calendar_private_clients.schema_migrations (version)
            VALUES (${migration.version})
          `;
        }
      }
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }

  async createPending(
    record: NewPrivateCalendarClientRecord,
  ): Promise<PrivateCalendarClientInsertResult> {
    validateNewRecord(record);
    const columns = targetColumns(record.target);
    if (
      (record.target.target === 'personal' && record.createdBy.length === 0) ||
      (record.target.target === 'room' &&
        columns.roomId !== record.target.roomId)
    ) {
      throw new Error('Invalid private calendar client owner');
    }

    return this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 4)`;
      await transaction`
        UPDATE matrix_calendar_private_clients.private_calendar_clients
        SET state = 'revoked',
            secret_verifier = NULL,
            revoked_at = COALESCE(revoked_at, ${record.createdAt}),
            map_state = CASE WHEN map_state = 'removed' THEN 'removed' ELSE 'cleanup-pending' END
        WHERE ((state IN ('active', 'pending') AND expires_at <= ${record.createdAt})
           OR (state = 'pending' AND created_at <= ${new Date(record.createdAt.getTime() - PRIVATE_CALENDAR_CLIENT_LIMITS.pendingLifetimeMs)}))
      `;

      const [existing] = await transaction<{ app_id: string }[]>`
        SELECT app_id
        FROM matrix_calendar_private_clients.private_calendar_clients
        WHERE app_id = ${record.appId}
      `;
      if (existing) return { kind: 'id-collision' };

      const roomId = columns.roomId;
      const ownerUserId =
        record.target.target === 'personal' ||
        record.target.target === 'account'
          ? record.createdBy
          : null;
      const [countRow] = await transaction<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM matrix_calendar_private_clients.private_calendar_clients
        WHERE created_by = ${record.createdBy}
          AND target_kind = ${columns.targetKind}
          AND owner_user_id IS NOT DISTINCT FROM ${ownerUserId}
          AND room_id IS NOT DISTINCT FROM ${roomId}
          AND calendar_id = ${columns.calendarId}
          AND state IN ('pending', 'active')
          AND expires_at > ${record.createdAt}
      `;
      if (
        !Number.isInteger(countRow?.count) ||
        (countRow?.count ?? 0) >=
          PRIVATE_CALENDAR_CLIENT_LIMITS.maxActivePerActorAndTarget
      ) {
        return { kind: 'capacity-reached' };
      }

      try {
        await transaction`
          INSERT INTO matrix_calendar_private_clients.private_calendar_clients (
            app_id, created_by, target_kind, owner_user_id, room_id,
            calendar_id, canonical_path, secret_verifier,
            credential_epoch_hash, state, map_state, created_at, expires_at,
            revoked_at
          ) VALUES (
            ${record.appId}, ${record.createdBy}, ${columns.targetKind},
            ${ownerUserId}, ${roomId}, ${columns.calendarId},
            ${record.canonicalPath}, ${record.secretVerifier},
            ${record.credentialEpochHash}, 'pending', 'pending',
            ${record.createdAt}, ${record.expiresAt}, NULL
          )
        `;
      } catch (error) {
        if (isUniqueViolation(error)) return { kind: 'id-collision' };
        throw error;
      }
      return { kind: 'created' };
    });
  }

  async getByAppId(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined> {
    await expireRows(this.sql, now, appId);
    const [row] = await this.sql<PrivateCalendarClientRow[]>`
      SELECT *
      FROM matrix_calendar_private_clients.private_calendar_clients
      WHERE app_id = ${appId}
    `;
    return row ? readRecord(row) : undefined;
  }

  async listForTarget(
    target: PrivateCalendarClientTarget,
    personalOwnerUserId: string,
    now: Date,
  ): Promise<readonly PrivateCalendarClientRecord[]> {
    const columns = targetColumns(target);
    if (!isMatrixUserId(personalOwnerUserId, true)) {
      throw new Error('Invalid private calendar client target owner');
    }
    await expireRows(this.sql, now);
    const ownerUserId =
      target.target === 'personal' ? personalOwnerUserId : null;
    const rows = await this.sql<PrivateCalendarClientRow[]>`
      SELECT *
      FROM matrix_calendar_private_clients.private_calendar_clients
      WHERE target_kind = ${columns.targetKind}
        AND owner_user_id IS NOT DISTINCT FROM ${ownerUserId}
        AND room_id IS NOT DISTINCT FROM ${columns.roomId}
        AND calendar_id = ${columns.calendarId}
      ORDER BY created_at DESC, app_id
    `;
    return Object.freeze(rows.map(readRecord));
  }

  async beginBootstrap(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined> {
    const [row] = await this.sql<PrivateCalendarClientRow[]>`
      UPDATE matrix_calendar_private_clients.private_calendar_clients
      SET map_state = 'bootstrap'
      WHERE app_id = ${appId}
        AND state = 'pending'
        AND map_state = 'pending'
        AND expires_at > ${now}
        AND created_at > ${new Date(now.getTime() - PRIVATE_CALENDAR_CLIENT_LIMITS.pendingLifetimeMs)}
      RETURNING *
    `;
    return row ? readRecord(row) : undefined;
  }

  async activate(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined> {
    const [row] = await this.sql<PrivateCalendarClientRow[]>`
      UPDATE matrix_calendar_private_clients.private_calendar_clients
      SET state = 'active', map_state = 'present'
      WHERE app_id = ${appId}
        AND state = 'pending'
        AND map_state = 'bootstrap'
        AND expires_at > ${now}
        AND created_at > ${new Date(now.getTime() - PRIVATE_CALENDAR_CLIENT_LIMITS.pendingLifetimeMs)}
      RETURNING *
    `;
    return row ? readRecord(row) : undefined;
  }

  async revoke(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined> {
    await this.sql`
      UPDATE matrix_calendar_private_clients.private_calendar_clients
      SET state = 'revoked',
          secret_verifier = NULL,
          revoked_at = COALESCE(revoked_at, ${now}),
          map_state = CASE WHEN map_state = 'removed' THEN 'removed' ELSE 'cleanup-pending' END
      WHERE app_id = ${appId}
        AND state <> 'revoked'
    `;
    return this.getByAppId(appId, now);
  }

  async markMapRemoved(
    appId: string,
  ): Promise<PrivateCalendarClientRecord | undefined> {
    const [row] = await this.sql<PrivateCalendarClientRow[]>`
      UPDATE matrix_calendar_private_clients.private_calendar_clients
      SET map_state = 'removed'
      WHERE app_id = ${appId}
        AND state = 'revoked'
      RETURNING *
    `;
    return row ? readRecord(row) : undefined;
  }

  async listAccountsForUser(
    userId: string,
    now: Date,
  ): Promise<readonly PrivateCalendarClientRecord[]> {
    if (!isMatrixUserId(userId, true)) {
      throw new Error('Invalid private calendar account owner');
    }
    await expireRows(this.sql, now);
    const rows = await this.sql<PrivateCalendarClientRow[]>`
      SELECT *
      FROM matrix_calendar_private_clients.private_calendar_clients
      WHERE target_kind = 'account'
        AND owner_user_id = ${userId}
      ORDER BY created_at DESC, app_id
      LIMIT 64
    `;
    return Object.freeze(rows.map(readRecord));
  }

  async reserveAccountAlias(
    alias: NewPrivateCalendarAccountAlias,
  ): Promise<PrivateCalendarAccountAliasInsertResult> {
    validateNewAlias(alias);
    const roomId = alias.source.target === 'room' ? alias.source.roomId : null;
    return this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 4)`;
      const [account] = await transaction<PrivateCalendarClientRow[]>`
        SELECT *
        FROM matrix_calendar_private_clients.private_calendar_clients
        WHERE app_id = ${alias.appId}
          AND target_kind = 'account'
          AND state IN ('pending', 'active')
        FOR UPDATE
      `;
      if (!account) return { kind: 'unavailable' };

      const [existing] = await transaction<PrivateCalendarAccountAliasRow[]>`
        SELECT *
        FROM matrix_calendar_private_clients.private_calendar_account_aliases
        WHERE app_id = ${alias.appId}
          AND source_kind = ${alias.source.target}
          AND calendar_id = ${alias.source.calendarId}
          AND room_id IS NOT DISTINCT FROM ${roomId}
      `;
      if (existing) {
        const parsed = readAlias(existing);
        // A continuing calendar keeps its alias; never point it at another
        // source even when the canonical path text repeats.
        if (
          !sameAccountSource(parsed.source, alias.source) ||
          parsed.canonicalPath !== alias.canonicalPath ||
          parsed.nativeOwner !== alias.nativeOwner
        ) {
          return { kind: 'unavailable' };
        }
        return { kind: 'exists', alias: parsed };
      }

      const [countRow] = await transaction<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM matrix_calendar_private_clients.private_calendar_account_aliases
        WHERE app_id = ${alias.appId}
      `;
      if (
        !Number.isInteger(countRow?.count) ||
        (countRow?.count ?? 0) >=
          PRIVATE_CALENDAR_CLIENT_LIMITS.maxAliasesPerAccount
      ) {
        return { kind: 'capacity-reached' };
      }

      try {
        const [row] = await transaction<PrivateCalendarAccountAliasRow[]>`
          INSERT INTO matrix_calendar_private_clients.private_calendar_account_aliases (
            app_id, alias, source_kind, room_id, calendar_id, canonical_path,
            native_owner, state, created_at
          ) VALUES (
            ${alias.appId}, ${alias.alias}, ${alias.source.target}, ${roomId},
            ${alias.source.calendarId}, ${alias.canonicalPath},
            ${alias.nativeOwner}, 'pending', ${alias.createdAt}
          )
          RETURNING *
        `;
        return { kind: 'created', alias: readAlias(row) };
      } catch (error) {
        if (isUniqueViolation(error)) return { kind: 'unavailable' };
        throw error;
      }
    });
  }

  async listAccountAliases(
    appId: string,
  ): Promise<readonly PrivateCalendarAccountAlias[]> {
    if (!APP_ID_PATTERN.test(appId)) return Object.freeze([]);
    const rows = await this.sql<PrivateCalendarAccountAliasRow[]>`
      SELECT *
      FROM matrix_calendar_private_clients.private_calendar_account_aliases
      WHERE app_id = ${appId}
      ORDER BY created_at, alias
    `;
    return Object.freeze(rows.map(readAlias));
  }

  async setAccountAliasState(
    appId: string,
    alias: string,
    from: readonly PrivateCalendarAccountAliasState[],
    to: PrivateCalendarAccountAliasState,
  ): Promise<PrivateCalendarAccountAlias | undefined> {
    if (
      !APP_ID_PATTERN.test(appId) ||
      !PRIVATE_CALENDAR_ACCOUNT_ALIAS_PATTERN.test(alias) ||
      !isAliasState(to) ||
      from.length === 0 ||
      !from.every(isAliasState)
    ) {
      return undefined;
    }
    const [row] = await this.sql<PrivateCalendarAccountAliasRow[]>`
      UPDATE matrix_calendar_private_clients.private_calendar_account_aliases
      SET state = ${to}
      WHERE app_id = ${appId}
        AND alias = ${alias}
        AND state = ANY(${this.sql.array([...from])})
      RETURNING *
    `;
    return row ? readAlias(row) : undefined;
  }

  async reconcileStaticRoomBindings(
    bindings: readonly PrivateCalendarStaticRoomBinding[],
    now: Date,
  ): Promise<void> {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new Error('Invalid static room binding reconciliation time');
    }
    const configured = new Map<string, string>();
    const configuredCalendars = new Set<string>();
    for (const binding of bindings) {
      if (
        !isCanonicalMatrixRoomId(binding.roomId) ||
        !CALENDAR_ID_PATTERN.test(binding.calendarId) ||
        configured.has(binding.roomId) ||
        configuredCalendars.has(binding.calendarId)
      ) {
        throw new Error('Invalid static room bindings');
      }
      configured.set(binding.roomId, binding.calendarId);
      configuredCalendars.add(binding.calendarId);
    }

    await this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 4)`;
      const rows = await transaction<RoomBindingGenerationRow[]>`
        SELECT room_id, calendar_id, origin, generation::text AS generation
        FROM matrix_calendar_private_clients.room_binding_generations
        FOR UPDATE
      `;
      const retired: string[] = [];
      for (const row of rows) {
        // Every static row is retired, even when its binding is unchanged.
        // The gateway may have run with private clients disabled since this
        // row was written, and such a run records nothing, so the store
        // cannot tell an unchanged binding from one that moved away and
        // back. A static room therefore needs a fresh opt-in after every
        // restart. Dynamic bindings are append-only. A dynamic row stays
        // current only while no static binding claims its room or calendar.
        const keep =
          row.origin === 'dynamic' &&
          !configured.has(row.room_id) &&
          !configuredCalendars.has(row.calendar_id);
        if (!keep) retired.push(row.room_id);
      }
      if (retired.length > 0) {
        await transaction`
          DELETE FROM matrix_calendar_private_clients.room_binding_generations
          WHERE room_id = ANY(${retired}::text[])
        `;
      }
      for (const [roomId, calendarId] of configured) {
        await transaction`
          INSERT INTO matrix_calendar_private_clients.room_binding_generations (
            room_id, calendar_id, origin, observed_at
          ) VALUES (${roomId}, ${calendarId}, 'static', ${now})
        `;
      }
    });
  }

  async getRoomSubscriptionPolicy(
    roomId: string,
    calendarId: string,
  ): Promise<PrivateCalendarRoomSubscriptionPolicy> {
    if (
      !isCanonicalMatrixRoomId(roomId) ||
      !CALENDAR_ID_PATTERN.test(calendarId)
    ) {
      throw new Error('Invalid room subscription policy target');
    }
    const [row] = await this.sql<RoomSubscriptionPolicyRow[]>`
      SELECT policy.room_id, policy.calendar_id, policy.enabled,
             policy.updated_by, policy.updated_at,
             (binding.generation IS NOT NULL
               AND policy.binding_generation IS NOT NULL
               AND policy.binding_generation = binding.generation)
               AS current_generation
      FROM matrix_calendar_private_clients.room_subscription_policies AS policy
      LEFT JOIN matrix_calendar_private_clients.room_binding_generations AS binding
        ON binding.room_id = policy.room_id
        AND binding.calendar_id = policy.calendar_id
      WHERE policy.room_id = ${roomId}
        AND policy.calendar_id = ${calendarId}
    `;
    if (!row) return Object.freeze({ roomId, calendarId, enabled: false });
    return readRoomPolicy(row);
  }

  async setRoomSubscriptionPolicy(
    policy: NewPrivateCalendarRoomSubscriptionPolicy,
  ): Promise<PrivateCalendarRoomSubscriptionPolicy> {
    if (
      !isCanonicalMatrixRoomId(policy.roomId) ||
      !CALENDAR_ID_PATTERN.test(policy.calendarId) ||
      typeof policy.enabled !== 'boolean' ||
      !isMatrixUserId(policy.updatedBy, true) ||
      !(policy.updatedAt instanceof Date) ||
      !Number.isFinite(policy.updatedAt.getTime())
    ) {
      throw new Error('Invalid room subscription policy');
    }
    return this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 4)`;
      const [current] = await transaction<RoomBindingGenerationRow[]>`
        SELECT room_id, calendar_id, origin, generation::text AS generation
        FROM matrix_calendar_private_clients.room_binding_generations
        WHERE room_id = ${policy.roomId}
        FOR UPDATE
      `;
      let generation = current?.generation;
      if (!current || current.calendar_id !== policy.calendarId) {
        // Startup reconciliation records every static binding, so a missing or
        // different row means a dynamic binding seen for the first time, or a
        // binding that changed under us. Either way start a new generation:
        // that can only switch earlier opt-ins off, never on.
        await transaction`
          DELETE FROM matrix_calendar_private_clients.room_binding_generations
          WHERE room_id = ${policy.roomId}
            OR calendar_id = ${policy.calendarId}
        `;
        const [inserted] = await transaction<{ generation: string }[]>`
          INSERT INTO matrix_calendar_private_clients.room_binding_generations (
            room_id, calendar_id, origin, observed_at
          ) VALUES (
            ${policy.roomId}, ${policy.calendarId}, 'dynamic', ${policy.updatedAt}
          )
          RETURNING generation::text AS generation
        `;
        generation = inserted.generation;
      }
      const [row] = await transaction<RoomSubscriptionPolicyRow[]>`
        INSERT INTO matrix_calendar_private_clients.room_subscription_policies (
          room_id, calendar_id, enabled, updated_by, updated_at,
          binding_generation
        ) VALUES (
          ${policy.roomId}, ${policy.calendarId}, ${policy.enabled},
          ${policy.updatedBy}, ${policy.updatedAt}, ${generation}::bigint
        )
        ON CONFLICT (room_id, calendar_id) DO UPDATE
        SET enabled = EXCLUDED.enabled,
            updated_by = EXCLUDED.updated_by,
            updated_at = EXCLUDED.updated_at,
            binding_generation = EXCLUDED.binding_generation
        RETURNING room_id, calendar_id, enabled, updated_by, updated_at,
          TRUE AS current_generation
      `;
      return readRoomPolicy(row);
    });
  }
}

export class DisabledPrivateCalendarClientStore implements PrivateCalendarClientStore {
  readonly enabled = false;

  async createPending(): Promise<PrivateCalendarClientInsertResult> {
    throw new Error('Private calendar client store is disabled');
  }

  async getByAppId(): Promise<undefined> {
    return undefined;
  }

  async listForTarget(): Promise<readonly PrivateCalendarClientRecord[]> {
    return Object.freeze([]);
  }

  async beginBootstrap(): Promise<undefined> {
    return undefined;
  }

  async activate(): Promise<undefined> {
    return undefined;
  }

  async revoke(): Promise<undefined> {
    return undefined;
  }

  async markMapRemoved(): Promise<undefined> {
    return undefined;
  }

  async listAccountsForUser(): Promise<readonly PrivateCalendarClientRecord[]> {
    return Object.freeze([]);
  }

  async reserveAccountAlias(): Promise<PrivateCalendarAccountAliasInsertResult> {
    return { kind: 'unavailable' };
  }

  async listAccountAliases(): Promise<readonly PrivateCalendarAccountAlias[]> {
    return Object.freeze([]);
  }

  async setAccountAliasState(): Promise<undefined> {
    return undefined;
  }

  async reconcileStaticRoomBindings(): Promise<void> {
    return undefined;
  }

  async getRoomSubscriptionPolicy(
    roomId: string,
    calendarId: string,
  ): Promise<PrivateCalendarRoomSubscriptionPolicy> {
    return Object.freeze({ roomId, calendarId, enabled: false });
  }

  async setRoomSubscriptionPolicy(): Promise<PrivateCalendarRoomSubscriptionPolicy> {
    throw new Error('Private calendar client store is disabled');
  }
}

function isAliasState(
  value: string,
): value is PrivateCalendarAccountAliasState {
  return (
    value === 'pending' ||
    value === 'created' ||
    value === 'present' ||
    value === 'removed'
  );
}

function sameAccountSource(
  left: PrivateCalendarAccountAlias['source'],
  right: PrivateCalendarAccountAlias['source'],
): boolean {
  return (
    left.target === right.target &&
    left.calendarId === right.calendarId &&
    (left.target === 'personal' ||
      (right.target === 'room' && left.roomId === right.roomId))
  );
}

function validateNewAlias(alias: NewPrivateCalendarAccountAlias): void {
  if (
    !APP_ID_PATTERN.test(alias.appId) ||
    !PRIVATE_CALENDAR_ACCOUNT_ALIAS_PATTERN.test(alias.alias) ||
    !isSafeCanonicalPath(alias.canonicalPath) ||
    !alias.nativeOwner ||
    alias.nativeOwner.length > 255 ||
    !(alias.createdAt instanceof Date) ||
    !Number.isFinite(alias.createdAt.getTime()) ||
    (alias.source.target === 'personal' &&
      !isPersonalTargetPath(alias.source.calendarId, alias.canonicalPath)) ||
    (alias.source.target === 'room' &&
      (!isCanonicalMatrixRoomId(alias.source.roomId) ||
        !CALENDAR_ID_PATTERN.test(alias.source.calendarId)))
  ) {
    throw new Error('Invalid private calendar account alias');
  }
}

function readAlias(
  row: PrivateCalendarAccountAliasRow,
): PrivateCalendarAccountAlias {
  const createdAt = toDate(row.created_at);
  const source =
    row.source_kind === 'personal' && row.room_id === null
      ? { target: 'personal' as const, calendarId: row.calendar_id }
      : row.source_kind === 'room' && row.room_id !== null
        ? {
            target: 'room' as const,
            roomId: row.room_id,
            calendarId: row.calendar_id,
          }
        : undefined;
  if (
    !APP_ID_PATTERN.test(row.app_id) ||
    !PRIVATE_CALENDAR_ACCOUNT_ALIAS_PATTERN.test(row.alias) ||
    !source ||
    !isSafeCanonicalPath(row.canonical_path) ||
    (source.target === 'personal' &&
      !isPersonalTargetPath(source.calendarId, row.canonical_path)) ||
    (source.target === 'room' &&
      (!isCanonicalMatrixRoomId(source.roomId) ||
        !CALENDAR_ID_PATTERN.test(source.calendarId))) ||
    !row.native_owner ||
    !isAliasState(row.state) ||
    !createdAt
  ) {
    throw new Error('Invalid private calendar account alias in store');
  }
  return Object.freeze({
    appId: row.app_id,
    alias: row.alias,
    source,
    canonicalPath: row.canonical_path,
    nativeOwner: row.native_owner,
    state: row.state,
    createdAt,
  });
}

function readRoomPolicy(
  row: RoomSubscriptionPolicyRow,
): PrivateCalendarRoomSubscriptionPolicy {
  const updatedAt = toDate(row.updated_at);
  if (
    !isCanonicalMatrixRoomId(row.room_id) ||
    !CALENDAR_ID_PATTERN.test(row.calendar_id) ||
    typeof row.enabled !== 'boolean' ||
    typeof row.current_generation !== 'boolean' ||
    !isMatrixUserId(row.updated_by, true) ||
    !updatedAt
  ) {
    throw new Error('Invalid room subscription policy in store');
  }
  return Object.freeze({
    roomId: row.room_id,
    calendarId: row.calendar_id,
    // An opt-in from an earlier binding of this room never counts.
    enabled: row.enabled && row.current_generation,
    updatedBy: row.updated_by,
    updatedAt,
  });
}

async function expireRows(sql: Sql, now: Date, appId?: string): Promise<void> {
  const pendingBefore = new Date(
    now.getTime() - PRIVATE_CALENDAR_CLIENT_LIMITS.pendingLifetimeMs,
  );
  await sql`
    UPDATE matrix_calendar_private_clients.private_calendar_clients
    SET state = 'revoked',
        secret_verifier = NULL,
        revoked_at = COALESCE(revoked_at, ${now}),
        map_state = CASE WHEN map_state = 'removed' THEN 'removed' ELSE 'cleanup-pending' END
    WHERE (${appId ?? null}::text IS NULL OR app_id = ${appId ?? null})
      AND ((state IN ('active', 'pending') AND expires_at <= ${now})
        OR (state = 'pending' AND created_at <= ${pendingBefore}))
  `;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function isPersonalTargetPath(
  calendarId: string,
  canonicalPath: string,
): boolean {
  try {
    const url = new URL(calendarId);
    return (
      url.origin !== 'null' &&
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === canonicalPath
    );
  } catch {
    return false;
  }
}

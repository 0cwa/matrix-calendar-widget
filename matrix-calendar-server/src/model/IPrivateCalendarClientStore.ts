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

export const PRIVATE_CALENDAR_CLIENT_LIMITS = Object.freeze({
  maxActivePerActorAndTarget: 8,
  maxAliasesPerAccount: 64,
  credentialLifetimeMs: 90 * 24 * 60 * 60 * 1000,
  pendingLifetimeMs: 5 * 60 * 1000,
});

/** Target of a single-calendar client credential (ADR046). */
export type PrivateCalendarClientTarget =
  | Readonly<{ target: 'personal'; calendarId: string }>
  | Readonly<{ target: 'room'; roomId: string; calendarId: string }>;

/** Stored target: one calendar, or a read-only multi-calendar account. */
export type PrivateCalendarClientRecordTarget =
  PrivateCalendarClientTarget | Readonly<{ target: 'account' }>;

/** One calendar source that a read-only multi-calendar account can expose. */
export type PrivateCalendarAccountSource =
  | Readonly<{ target: 'personal'; calendarId: string }>
  | Readonly<{ target: 'room'; roomId: string; calendarId: string }>;

/**
 * Alias lifecycle: `pending` reserves the alias before the owner map exists,
 * `created` has a verified owner map awaiting acceptance with the account
 * credential, `present` is accepted and verified, `removed` is cleaned up.
 */
export type PrivateCalendarAccountAliasState =
  'pending' | 'created' | 'present' | 'removed';

export const PRIVATE_CALENDAR_ACCOUNT_ALIAS_PATTERN = /^cal-[a-f0-9]{24}$/u;

export type PrivateCalendarAccountAlias = Readonly<{
  appId: string;
  alias: string;
  source: PrivateCalendarAccountSource;
  canonicalPath: string;
  nativeOwner: string;
  state: PrivateCalendarAccountAliasState;
  createdAt: Date;
}>;

export type NewPrivateCalendarAccountAlias = Omit<
  PrivateCalendarAccountAlias,
  'state'
>;

export type PrivateCalendarAccountAliasInsertResult =
  | Readonly<{ kind: 'created'; alias: PrivateCalendarAccountAlias }>
  | Readonly<{ kind: 'exists'; alias: PrivateCalendarAccountAlias }>
  | Readonly<{ kind: 'capacity-reached' }>
  | Readonly<{ kind: 'unavailable' }>;

/**
 * A room's external-subscription opt-in. `enabled` is true only when the
 * stored opt-in was made under the room's current binding generation, so a
 * binding that moves away and back never revives an earlier decision.
 */
export type PrivateCalendarRoomSubscriptionPolicy = Readonly<{
  roomId: string;
  calendarId: string;
  enabled: boolean;
  updatedBy?: string;
  updatedAt?: Date;
}>;

export type NewPrivateCalendarRoomSubscriptionPolicy = Readonly<{
  roomId: string;
  calendarId: string;
  enabled: boolean;
  updatedBy: string;
  updatedAt: Date;
}>;

/** One static `{ roomId, calendarId }` binding from operator configuration. */
export type PrivateCalendarStaticRoomBinding = Readonly<{
  roomId: string;
  calendarId: string;
}>;

export type PrivateCalendarClientState = 'pending' | 'active' | 'revoked';
export type PrivateCalendarClientMapState =
  'pending' | 'bootstrap' | 'present' | 'cleanup-pending' | 'removed';

/** Persistent data only; never includes the displayed client secret. */
export type PrivateCalendarClientRecord = Readonly<{
  appId: string;
  createdBy: string;
  target: PrivateCalendarClientRecordTarget;
  canonicalPath: string;
  secretVerifier?: string;
  credentialEpochHash: string;
  state: PrivateCalendarClientState;
  mapState: PrivateCalendarClientMapState;
  createdAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
}>;

export type NewPrivateCalendarClientRecord = Readonly<{
  appId: string;
  createdBy: string;
  target: PrivateCalendarClientRecordTarget;
  canonicalPath: string;
  secretVerifier: string;
  credentialEpochHash: string;
  createdAt: Date;
  expiresAt: Date;
}>;

export type PrivateCalendarClientInsertResult =
  | Readonly<{ kind: 'created' }>
  | Readonly<{ kind: 'capacity-reached' }>
  | Readonly<{ kind: 'id-collision' }>;

/** Durable, never-reuse credential registry for scoped CalDAV app IDs. */
export interface PrivateCalendarClientStore {
  readonly enabled: boolean;

  createPending(
    record: NewPrivateCalendarClientRecord,
  ): Promise<PrivateCalendarClientInsertResult>;

  getByAppId(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined>;

  listForTarget(
    target: PrivateCalendarClientTarget,
    personalOwnerUserId: string,
    now: Date,
  ): Promise<readonly PrivateCalendarClientRecord[]>;

  /** Advance a collision-checked pending client to Radicale home bootstrap. */
  beginBootstrap(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined>;

  activate(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined>;

  /** Revoke first, clear the verifier, and retain the app ID tombstone. */
  revoke(
    appId: string,
    now: Date,
  ): Promise<PrivateCalendarClientRecord | undefined>;

  markMapRemoved(
    appId: string,
  ): Promise<PrivateCalendarClientRecord | undefined>;

  /** Active and pending multi-calendar accounts owned by one Matrix user. */
  listAccountsForUser(
    userId: string,
    now: Date,
  ): Promise<readonly PrivateCalendarClientRecord[]>;

  /**
   * Reserve one never-reused alias for a canonical collection. Returns the
   * existing row when that account already has an alias for the same path.
   */
  reserveAccountAlias(
    alias: NewPrivateCalendarAccountAlias,
  ): Promise<PrivateCalendarAccountAliasInsertResult>;

  listAccountAliases(
    appId: string,
  ): Promise<readonly PrivateCalendarAccountAlias[]>;

  setAccountAliasState(
    appId: string,
    alias: string,
    from: readonly PrivateCalendarAccountAliasState[],
    to: PrivateCalendarAccountAliasState,
  ): Promise<PrivateCalendarAccountAlias | undefined>;

  /**
   * Record the static bindings this process runs with before it serves any
   * request. Every static room gets a new, never-reused binding generation on
   * each call, even when its binding is unchanged, because a run with private
   * clients disabled may have moved it away and back without a record. That
   * disables every static opt-in stored under an earlier generation. Static
   * rooms that disappeared, and dynamic rows a static binding now claims, lose
   * their generation. Callers must treat a failure as fatal so no process runs
   * with an unrecorded binding.
   */
  reconcileStaticRoomBindings(
    bindings: readonly PrivateCalendarStaticRoomBinding[],
    now: Date,
  ): Promise<void>;

  /**
   * Missing policy rows, and rows stored under an earlier binding generation
   * of the room, mean external subscriptions are disabled.
   */
  getRoomSubscriptionPolicy(
    roomId: string,
    calendarId: string,
  ): Promise<PrivateCalendarRoomSubscriptionPolicy>;

  /**
   * Store an opt-in for the caller-resolved current binding, pinned to the
   * room's current binding generation.
   */
  setRoomSubscriptionPolicy(
    policy: NewPrivateCalendarRoomSubscriptionPolicy,
  ): Promise<PrivateCalendarRoomSubscriptionPolicy>;
}

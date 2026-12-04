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

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { MatrixClient } from 'matrix-bot-sdk';
import { createHash, randomBytes } from 'node:crypto';
import type { CalDavCredentialProvider } from '../../caldav/CalDavCredentialProvider';
import { CalDavDiscoveryClient } from '../../caldav/CalDavDiscoveryClient';
import type { MatrixOpenIdCalDavCredentialProviderFactory } from '../../caldav/MatrixOpenIdCalDavCredentialProviderFactory';
import type { IAppConfiguration } from '../../IAppConfiguration';
import type { IMatrixOpenIdCredential } from '../../model/IMatrixOpenIdCredential';
import {
  PRIVATE_CALENDAR_CLIENT_LIMITS,
  type PrivateCalendarAccountAlias,
  type PrivateCalendarAccountSource,
  type PrivateCalendarClientRecord,
  type PrivateCalendarClientStore,
} from '../../model/IPrivateCalendarClientStore';
import type { IUserContext } from '../../model/IUserContext';
import type { RoomCalendarBindingRegistry } from '../IRoomCalendarBindingRegistry';
import type { MatrixCalendarAuthorizationFactory } from '../MatrixCalendarAuthorization';
import { isCanonicalMatrixRoomId } from '../RoomCalendarBindingResolver';
import type { RoomCalendarCalDavAccess } from '../RoomCalendarCalDavAccess';
import {
  type AccountEligibilityMemo,
  PrivateCalendarAccountEligibility,
  isOwnPersonalCollection,
} from './PrivateCalendarAccountEligibility';
import {
  PRIVATE_CALENDAR_CLIENT_APP_ID_PATTERN,
  privateCalendarClientSecretVerifier,
} from './PrivateCalendarClientCredentials';
import type { PrivateCalendarAccountDiscoveryReconciler } from './PrivateCalendarClientDavGateway';
import {
  basicCredentialProvider,
  findUniqueMap,
  parseCanonicalCollectionUrl,
  parseMatrixUserId,
  parseRadicaleBaseUrl,
  validatePersonalCollectionUrl,
} from './PrivateCalendarClientService';
import {
  type PrivateClientMapShape,
  RadicalePrivateClientMapClient,
  RadicalePrivateClientMapError,
  accountAliasMapShape,
  isExactMap,
} from './RadicalePrivateClientMapClient';

const SECRET_LENGTH_BYTES = 32;
const ROOM_SCAN_INTERVAL_MS = 60_000;
const PERSONAL_SCAN_INTERVAL_MS = 60_000;
const MAX_PERSONAL_SCAN_KEYS = 512;
const MAX_ROOM_SCAN_ENTRIES = 10_000;
const FALLBACK_ROOM_NAME = 'Room calendar';

export type PrivateCalendarAccountSourceSummary = Readonly<{
  target: 'personal' | 'room';
  name: string;
  roomId?: string;
}>;

export type PrivateCalendarAccountMetadata = Readonly<{
  appId: string;
  state: PrivateCalendarClientRecord['state'];
  createdAt: Date;
  expiresAt: Date;
  revokedAt?: Date;
}>;

export type PrivateCalendarAccountOverview = Readonly<{
  sources: readonly PrivateCalendarAccountSourceSummary[];
  accounts: readonly PrivateCalendarAccountMetadata[];
  roomSubscriptions?: Readonly<{
    roomId: string;
    enabled: boolean;
    canManage: boolean;
  }>;
}>;

export type CreatedPrivateCalendarAccount = Readonly<{
  account: PrivateCalendarAccountMetadata;
  secret: string;
  username: string;
  setupUrl: string;
  sources: readonly PrivateCalendarAccountSourceSummary[];
}>;

type ResolvedSource = Readonly<{
  source: PrivateCalendarAccountSource;
  canonicalPath: string;
  nativeOwner: string;
  ownerCredential: CalDavCredentialProvider;
  name: string;
}>;

/**
 * Read-only multi-calendar CalDAV accounts (ADR049). One credential exposes
 * one alias per eligible personal or room calendar. Current policy is
 * enforced by PrivateCalendarClientPolicy on every DAV request.
 */
export class PrivateCalendarAccountService implements PrivateCalendarAccountDiscoveryReconciler {
  private readonly mapClient?: RadicalePrivateClientMapClient;
  private readonly eligibility: PrivateCalendarAccountEligibility;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly lastRoomScan = new Map<string, number>();
  private readonly lastPersonalScan = new Map<string, number>();
  private readonly personalScans = new Map<string, Promise<void>>();

  constructor(
    private readonly appConfig: IAppConfiguration,
    private readonly authorizationFactory: MatrixCalendarAuthorizationFactory,
    private readonly credentialProviderFactory: MatrixOpenIdCalDavCredentialProviderFactory,
    private readonly roomCalendarCalDavAccess: RoomCalendarCalDavAccess,
    private readonly bindingRegistry: RoomCalendarBindingRegistry | undefined,
    private readonly store: PrivateCalendarClientStore,
    private readonly matrixClient: MatrixClient,
    fetchImpl: typeof fetch,
    private readonly randomBytesImpl: (size: number) => Buffer = randomBytes,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.eligibility = new PrivateCalendarAccountEligibility(
      store,
      matrixClient,
      roomCalendarCalDavAccess,
    );
    if (appConfig.radicale_url) {
      try {
        this.mapClient = new RadicalePrivateClientMapClient(
          appConfig.radicale_url,
          fetchImpl,
        );
      } catch {
        // A malformed internal Radicale URL disables this optional capability.
      }
    }
  }

  /** Advisory UI hint only; every endpoint rechecks the gate itself. */
  isAvailable(): boolean {
    try {
      this.assertEnabled();
      return true;
    } catch {
      return false;
    }
  }

  async overview(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    roomId: string | undefined,
  ): Promise<PrivateCalendarAccountOverview> {
    this.assertEnabled();
    const contextRoomId = await this.authorizeContextRoom(userContext, roomId);
    const [sources, records, roomSubscriptions] = await Promise.all([
      this.resolveSources(userContext, openIdCredential),
      this.requireStore().listAccountsForUser(userContext.userId, this.now()),
      this.roomSubscriptionState(userContext, contextRoomId),
    ]);
    return Object.freeze({
      sources: Object.freeze(sources.map(summary)),
      accounts: Object.freeze(records.map(accountMetadata)),
      ...(roomSubscriptions ? { roomSubscriptions } : {}),
    });
  }

  async create(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    roomId: string | undefined,
  ): Promise<CreatedPrivateCalendarAccount> {
    this.assertEnabled();
    await this.authorizeContextRoom(userContext, roomId);
    return this.withLock(`user\0${userContext.userId}`, async () => {
      const sources = await this.resolveSources(userContext, openIdCredential);
      const store = this.requireStore();
      const mapClient = this.requireMapClient();
      const secretBytes = this.randomBytesImpl(SECRET_LENGTH_BYTES);
      if (secretBytes.byteLength !== SECRET_LENGTH_BYTES) {
        throw this.unavailable();
      }
      const secret = secretBytes.toString('base64url');
      const credentialEpochHash = this.credentialEpochHash();

      let appId: string | undefined;
      for (let attempt = 0; attempt < 4 && !appId; attempt += 1) {
        const idBytes = this.randomBytesImpl(24);
        if (idBytes.byteLength !== 24) throw this.unavailable();
        const candidate = `mcwpc~${idBytes.toString('hex')}`;
        const createdAt = this.now();
        const result = await store.createPending({
          appId: candidate,
          createdBy: userContext.userId,
          target: { target: 'account' },
          canonicalPath: `/${candidate}/`,
          secretVerifier: privateCalendarClientSecretVerifier(
            candidate,
            secret,
          ),
          credentialEpochHash,
          createdAt,
          expiresAt: new Date(
            createdAt.getTime() +
              PRIVATE_CALENDAR_CLIENT_LIMITS.credentialLifetimeMs,
          ),
        });
        if (result.kind === 'created') appId = candidate;
        if (result.kind === 'capacity-reached') {
          throw new ConflictException({
            code: 'private-calendar-client-capacity-reached',
            message: 'You have reached the calendar app account limit',
          });
        }
      }
      if (!appId) throw this.unavailable();

      const clientCredential = basicCredentialProvider(appId, secret);
      try {
        try {
          await mapClient.assertPrincipalHomeAbsent(appId, clientCredential);
        } catch (error) {
          if (
            error instanceof RadicalePrivateClientMapError &&
            error.code === 'conflict'
          ) {
            throw new ConflictException({
              code: 'private-calendar-client-principal-conflict',
              message: 'A private calendar client principal already exists',
            });
          }
          throw error;
        }
        const bootstrap = await store.beginBootstrap(appId, this.now());
        if (
          bootstrap?.state !== 'pending' ||
          bootstrap.mapState !== 'bootstrap'
        )
          throw this.unavailable();
        await mapClient.ensurePrincipalHome(appId, clientCredential);

        // Partial source failure leaves that source for the next refresh or
        // discovery; it never blocks the other calendars.
        for (const source of sources) {
          await this.enrollSource(appId, source, clientCredential).catch(
            () => undefined,
          );
        }

        const active = await store.activate(appId, this.now());
        if (active?.state !== 'active' || active.mapState !== 'present') {
          throw this.unavailable();
        }
        const enrolled = await this.presentSources(appId, sources);
        return Object.freeze({
          account: accountMetadata(active),
          secret,
          username: appId,
          setupUrl: new URL(
            `/${appId}/`,
            this.privateClientOrigin(),
          ).toString(),
          sources: Object.freeze(enrolled.map(summary)),
        });
      } catch (error) {
        await this.revokeAndCleanup(appId, userContext, openIdCredential);
        throw error;
      }
    });
  }

  /**
   * Enroll calendars that became eligible since creation, using the fresh
   * widget proof for personal calendars. New maps wait for acceptance on the
   * account's next discovery request.
   */
  async refresh(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    appId: string,
    roomId: string | undefined,
  ): Promise<PrivateCalendarAccountMetadata> {
    this.assertEnabled();
    await this.authorizeContextRoom(userContext, roomId);
    const record = await this.ownedAccount(userContext, appId);
    if (record.state !== 'active') return accountMetadata(record);
    return this.withLock(`account\0${appId}`, async () => {
      const sources = await this.resolveSources(userContext, openIdCredential);
      for (const source of sources) {
        await this.enrollSource(appId, source, undefined).catch(
          () => undefined,
        );
      }
      const current = await this.requireStore().getByAppId(appId, this.now());
      return accountMetadata(current ?? record);
    });
  }

  /**
   * Best-effort personal-source reconciliation from an authenticated widget
   * request. The caller must pass the request's fresh OpenID proof.
   */
  async reconcilePersonalCalendars(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    onlyCalendarId?: string,
  ): Promise<void> {
    if (!this.isAvailable()) return;
    const userId = userContext.userId;
    const inFlight = this.personalScans.get(userId);
    if (inFlight) return inFlight;
    const now = this.now().getTime();
    const lastScan = this.lastPersonalScan.get(userId);
    if (
      onlyCalendarId === undefined &&
      lastScan !== undefined &&
      now - lastScan < PERSONAL_SCAN_INTERVAL_MS
    ) {
      return;
    }
    if (onlyCalendarId === undefined) {
      if (
        !this.lastPersonalScan.has(userId) &&
        this.lastPersonalScan.size >= MAX_PERSONAL_SCAN_KEYS
      ) {
        const oldestUserId = this.lastPersonalScan.keys().next().value;
        if (oldestUserId !== undefined) {
          this.lastPersonalScan.delete(oldestUserId);
        }
      }
      this.lastPersonalScan.set(userId, now);
    }

    const scan = this.reconcilePersonalCalendarsNow(
      userContext,
      openIdCredential,
      onlyCalendarId,
    );
    this.personalScans.set(userId, scan);
    try {
      await scan;
    } finally {
      if (this.personalScans.get(userId) === scan) {
        this.personalScans.delete(userId);
      }
    }
  }

  private async reconcilePersonalCalendarsNow(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    onlyCalendarId?: string,
  ): Promise<void> {
    try {
      const accounts = (
        await this.requireStore().listAccountsForUser(
          userContext.userId,
          this.now(),
        )
      )
        .filter(
          (record) =>
            record.target.target === 'account' &&
            record.state === 'active' &&
            record.mapState === 'present',
        )
        .slice(0, PRIVATE_CALENDAR_CLIENT_LIMITS.maxActivePerActorAndTarget);
      if (accounts.length === 0) return;
      const sources = (
        await this.personalSources(userContext, openIdCredential)
      ).filter(
        (source) =>
          onlyCalendarId === undefined ||
          source.source.calendarId === onlyCalendarId,
      );
      for (const record of accounts) {
        await this.withLock(`account\0${record.appId}`, async () => {
          const aliases = await this.requireStore().listAccountAliases(
            record.appId,
          );
          const existingSources = sources.filter((source) =>
            aliases.some(
              (alias) =>
                sameAccountSource(alias.source, source.source) &&
                alias.canonicalPath === source.canonicalPath &&
                alias.nativeOwner === source.nativeOwner,
            ),
          );
          const retrySources = existingSources.filter((source) =>
            aliases.some(
              (alias) =>
                sameAccountSource(alias.source, source.source) &&
                alias.canonicalPath === source.canonicalPath &&
                alias.nativeOwner === source.nativeOwner &&
                alias.state !== 'present',
            ),
          );
          const activeAliasCount = aliases.filter(
            (alias) => alias.state !== 'removed',
          ).length;
          const newSources = sources
            .filter(
              (source) =>
                !existingSources.some((candidate) =>
                  sameAccountSource(candidate.source, source.source),
                ),
            )
            .slice(
              0,
              Math.max(
                0,
                PRIVATE_CALENDAR_CLIENT_LIMITS.maxAliasesPerAccount -
                  activeAliasCount,
              ),
            );
          for (const source of [...retrySources, ...newSources]) {
            await this.enrollSource(record.appId, source, undefined).catch(
              () => undefined,
            );
          }
        }).catch(() => undefined);
      }
    } catch {
      // Calendar listing and creation remain successful when optional account
      // enrollment is disabled or temporarily unavailable.
    }
  }

  async revoke(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
    appId: string,
  ): Promise<PrivateCalendarAccountMetadata> {
    this.assertEnabled();
    await this.ownedAccount(userContext, appId);
    return this.withLock(`account\0${appId}`, async () => {
      const revoked = await this.requireStore().revoke(appId, this.now());
      if (!revoked) throw this.notFound();
      await this.cleanupAliases(appId, userContext, openIdCredential);
      return accountMetadata(
        (await this.requireStore().getByAppId(appId, this.now())) ?? revoked,
      );
    });
  }

  async setRoomSubscriptionPolicy(
    userContext: IUserContext,
    roomId: unknown,
    enabled: unknown,
  ): Promise<Readonly<{ roomId: string; enabled: boolean; canManage: true }>> {
    this.assertEnabled();
    if (
      typeof roomId !== 'string' ||
      !isCanonicalMatrixRoomId(roomId) ||
      typeof enabled !== 'boolean'
    ) {
      throw this.invalidRequest();
    }
    if (
      !(await this.authorizationFactory
        .canManageCalendars(userContext.userId, roomId)
        .catch(() => false))
    ) {
      throw new ForbiddenException({
        code: 'private-calendar-subscription-policy-forbidden',
        message: 'You cannot change calendar app sharing for this room',
      });
    }
    const binding = await this.resolveBinding(roomId);
    await this.requireStore().setRoomSubscriptionPolicy({
      roomId,
      calendarId: binding.calendarId,
      enabled,
      updatedBy: userContext.userId,
      updatedAt: this.now(),
    });
    return Object.freeze({ roomId, enabled, canManage: true });
  }

  async reconcileForDiscovery(
    appId: string,
    clientCredential: CalDavCredentialProvider,
  ): Promise<void> {
    if (
      !this.isAvailable() ||
      !PRIVATE_CALENDAR_CLIENT_APP_ID_PATTERN.test(appId)
    )
      return;
    await this.withLock(`account\0${appId}`, async () => {
      const store = this.requireStore();
      const record = await store.getByAppId(appId, this.now());
      if (
        record?.target.target !== 'account' ||
        record.state !== 'active' ||
        record.mapState !== 'present'
      ) {
        return;
      }
      const memo: AccountEligibilityMemo = new Map();

      if (this.shouldScanRooms(appId)) {
        const rooms = await this.eligibleRoomSources(record.createdBy, memo);
        for (const room of rooms) {
          await this.enrollSource(appId, room, clientCredential).catch(
            () => undefined,
          );
        }
      }

      for (const alias of await store.listAccountAliases(appId)) {
        if (alias.state !== 'created') continue;
        if (!(await this.eligibility.isAliasEligible(record, alias, memo))) {
          continue;
        }
        await this.acceptAlias(alias, clientCredential).catch(() => undefined);
      }
    });
  }

  private async enrollSource(
    appId: string,
    source: ResolvedSource,
    clientCredential: CalDavCredentialProvider | undefined,
  ): Promise<void> {
    const store = this.requireStore();
    const mapClient = this.requireMapClient();
    const reservation = await store.reserveAccountAlias({
      appId,
      alias: `cal-${this.randomHex(12)}`,
      source: source.source,
      canonicalPath: source.canonicalPath,
      nativeOwner: source.nativeOwner,
      createdAt: this.now(),
    });
    if (reservation.kind !== 'created' && reservation.kind !== 'exists') {
      return;
    }
    let alias = reservation.alias;
    if (alias.state === 'present') return;
    await this.retireReplacedSources(appId, alias, source.ownerCredential);
    const shape = accountAliasMapShape(appId, alias.alias);

    if (alias.state === 'pending' || alias.state === 'removed') {
      const existing = findUniqueMap(
        await mapClient.listForCollection(
          source.canonicalPath,
          source.ownerCredential,
        ),
        shape.aliasPath,
      );
      if (!existing) {
        try {
          await mapClient.createForClient(
            source.canonicalPath,
            appId,
            source.ownerCredential,
            shape,
          );
        } catch (error) {
          if (
            !(error instanceof RadicalePrivateClientMapError) ||
            error.code !== 'conflict'
          ) {
            throw error;
          }
        }
      }
      const created = findUniqueMap(
        await mapClient.listForCollection(
          source.canonicalPath,
          source.ownerCredential,
        ),
        shape.aliasPath,
      );
      if (!created) throw new RadicalePrivateClientMapError('invalid-response');
      const next = this.expectedState(created, alias, shape);
      if (!next) throw new RadicalePrivateClientMapError('invalid-response');
      const updated = await store.setAccountAliasState(
        appId,
        alias.alias,
        [alias.state],
        next,
      );
      if (!updated) return;
      alias = updated;
    }
    if (alias.state === 'created' && clientCredential) {
      await this.acceptAlias(alias, clientCredential, source.ownerCredential);
    }
  }

  private async acceptAlias(
    alias: PrivateCalendarAccountAlias,
    clientCredential: CalDavCredentialProvider,
    ownerCredential?: CalDavCredentialProvider,
  ): Promise<void> {
    const mapClient = this.requireMapClient();
    const shape = accountAliasMapShape(alias.appId, alias.alias);
    await mapClient.acceptForClient(alias.appId, clientCredential, shape);
    await mapClient.assertAliasReadable(alias.appId, shape, clientCredential);
    const owner = ownerCredential ?? (await this.ownerCredentialFor(alias));
    if (!owner) {
      // Personal sources without a fresh owner proof: the alias resolved for
      // the app credential above, which requires owner and user enablement.
      await this.requireStore().setAccountAliasState(
        alias.appId,
        alias.alias,
        ['created'],
        'present',
      );
      return;
    }
    const accepted = findUniqueMap(
      await mapClient.listForCollection(alias.canonicalPath, owner),
      shape.aliasPath,
    );
    if (
      !accepted ||
      !isExactMap(
        accepted,
        alias.canonicalPath,
        alias.appId,
        alias.nativeOwner,
        'accepted',
        shape,
      )
    ) {
      throw new RadicalePrivateClientMapError('invalid-response');
    }
    await this.requireStore().setAccountAliasState(
      alias.appId,
      alias.alias,
      ['created'],
      'present',
    );
  }

  /**
   * Radicale permits only one map of a collection to a given user. When a
   * room binding moves but keeps the same canonical path, remove the old
   * source's map before creating the new source's fresh alias.
   */
  private async retireReplacedSources(
    appId: string,
    replacement: PrivateCalendarAccountAlias,
    ownerCredential: CalDavCredentialProvider,
  ): Promise<void> {
    const store = this.requireStore();
    const mapClient = this.requireMapClient();
    const replaced = (await store.listAccountAliases(appId)).filter(
      (candidate) =>
        candidate.state !== 'removed' &&
        candidate.alias !== replacement.alias &&
        candidate.canonicalPath === replacement.canonicalPath &&
        candidate.nativeOwner === replacement.nativeOwner &&
        !sameAccountSource(candidate.source, replacement.source),
    );
    if (replaced.length === 0) return;

    const maps = await mapClient.listForCollection(
      replacement.canonicalPath,
      ownerCredential,
    );
    for (const previous of replaced) {
      const shape = accountAliasMapShape(previous.appId, previous.alias);
      const matches = maps.filter((map) => map.PathOrToken === shape.aliasPath);
      if (matches.length > 1) {
        throw new RadicalePrivateClientMapError('invalid-response');
      }
      if (matches.length === 1) {
        await mapClient.deleteExact(
          matches[0],
          previous.canonicalPath,
          previous.appId,
          previous.nativeOwner,
          ownerCredential,
          shape,
        );
      }
      await store.setAccountAliasState(
        previous.appId,
        previous.alias,
        ['pending', 'created', 'present'],
        'removed',
      );
    }
  }

  /** Owner credential that does not need a user proof: room sources only. */
  private async ownerCredentialFor(
    alias: PrivateCalendarAccountAlias,
  ): Promise<CalDavCredentialProvider | undefined> {
    if (alias.source.target !== 'room') return undefined;
    const principal = await this.roomCalendarCalDavAccess.forAuthorizedTarget(
      {
        roomId: alias.source.roomId,
        calendarId: alias.source.calendarId,
        principal: { kind: 'service' },
      },
      'read',
    );
    if (new URL(principal.calendarUrl).pathname !== alias.canonicalPath) {
      return undefined;
    }
    return this.credentialProviderFactory.forPrincipal(
      principal.userId,
      principal.credential,
    );
  }

  private expectedState(
    map: Parameters<typeof isExactMap>[0],
    alias: PrivateCalendarAccountAlias,
    shape: PrivateClientMapShape,
  ): 'created' | 'present' | undefined {
    const args = [
      map,
      alias.canonicalPath,
      alias.appId,
      alias.nativeOwner,
    ] as const;
    if (isExactMap(...args, 'pending', shape)) return 'created';
    if (isExactMap(...args, 'accepted', shape)) return 'present';
    return undefined;
  }

  private async presentSources(
    appId: string,
    sources: readonly ResolvedSource[],
  ): Promise<readonly ResolvedSource[]> {
    const present = (
      await this.requireStore().listAccountAliases(appId)
    ).filter((alias) => alias.state === 'present');
    return sources.filter((source) =>
      present.some(
        (alias) =>
          sameAccountSource(alias.source, source.source) &&
          alias.canonicalPath === source.canonicalPath &&
          alias.nativeOwner === source.nativeOwner,
      ),
    );
  }

  private async resolveSources(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
  ): Promise<ResolvedSource[]> {
    const [personal, rooms] = await Promise.all([
      this.personalSources(userContext, openIdCredential),
      this.eligibleRoomSources(userContext.userId, new Map()),
    ]);
    return [...personal, ...rooms];
  }

  private async personalSources(
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
  ): Promise<ResolvedSource[]> {
    const radicaleUrl = this.appConfig.radicale_url;
    const owner = parseMatrixUserId(userContext.userId);
    if (!radicaleUrl || !owner) throw this.unavailable();
    const base = parseRadicaleBaseUrl(radicaleUrl);
    const ownerCredential = this.credentialProviderFactory.forRequest(
      userContext,
      openIdCredential,
    );
    let discovered;
    try {
      discovered = await new CalDavDiscoveryClient(
        base.toString(),
        ownerCredential,
      ).discover();
    } catch {
      throw this.unavailable();
    }
    const result: ResolvedSource[] = [];
    for (const calendar of discovered.calendars) {
      if (calendar.components && !calendar.components.includes('VEVENT')) {
        continue;
      }
      let url: URL;
      try {
        url = validatePersonalCollectionUrl(
          base,
          calendar.href,
          userContext.userId,
        );
      } catch {
        continue;
      }
      // Radicale lists accepted incoming map shares as direct children of
      // the recipient's home and reports an empty DAV:owner for them. Only a
      // collection whose owner is this user's own principal is personal.
      if (
        !isOwnPersonalCollection(
          userContext.userId,
          url.pathname,
          owner.localpart,
        ) ||
        !isOwnPrincipalUrl(base, calendar.ownerUrl, owner.localpart)
      ) {
        continue;
      }
      result.push({
        source: { target: 'personal', calendarId: calendar.href },
        canonicalPath: url.pathname,
        nativeOwner: owner.localpart,
        ownerCredential,
        name: sanitizeName(calendar.displayName) ?? 'Personal calendar',
      });
    }
    return result;
  }

  private async eligibleRoomSources(
    userId: string,
    memo: AccountEligibilityMemo,
  ): Promise<ResolvedSource[]> {
    if (!this.bindingRegistry || !this.appConfig.room_calendar_access_enabled) {
      return [];
    }
    let bindings;
    try {
      bindings = await this.bindingRegistry.getSnapshot();
    } catch {
      return [];
    }
    const radicaleUrl = this.appConfig.radicale_url;
    if (!radicaleUrl) return [];
    const base = parseRadicaleBaseUrl(radicaleUrl);
    const resolved = await Promise.all(
      bindings.map(async (binding): Promise<ResolvedSource | undefined> => {
        const source = {
          target: 'room' as const,
          roomId: binding.roomId,
          calendarId: binding.calendarId,
        };
        try {
          if (
            !(await this.eligibility.isRoomSourceEligible(
              userId,
              source,
              undefined,
              memo,
            ))
          ) {
            return undefined;
          }
          const principal =
            await this.roomCalendarCalDavAccess.forAuthorizedTarget(
              { ...source, principal: { kind: 'service' } },
              'read',
            );
          const calendar = parseCanonicalCollectionUrl(
            base,
            principal.calendarUrl,
          );
          const owner = parseMatrixUserId(principal.userId);
          if (!owner) return undefined;
          return {
            source,
            canonicalPath: calendar.pathname,
            nativeOwner: owner.localpart,
            ownerCredential: this.credentialProviderFactory.forPrincipal(
              principal.userId,
              principal.credential,
            ),
            name: await this.roomName(binding.roomId),
          };
        } catch {
          return undefined;
        }
      }),
    );
    return resolved.filter((source) => source !== undefined);
  }

  private async cleanupAliases(
    appId: string,
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
  ): Promise<void> {
    const store = this.requireStore();
    const mapClient = this.requireMapClient();
    let aliases: readonly PrivateCalendarAccountAlias[];
    try {
      aliases = await store.listAccountAliases(appId);
    } catch {
      return;
    }
    let remaining = 0;
    for (const alias of aliases) {
      if (alias.state === 'removed') continue;
      try {
        const owner =
          alias.source.target === 'personal'
            ? this.credentialProviderFactory.forRequest(
                userContext,
                openIdCredential,
              )
            : await this.ownerCredentialFor(alias);
        if (!owner) throw new Error('owner unavailable');
        const shape = accountAliasMapShape(appId, alias.alias);
        const map = findUniqueMap(
          await mapClient.listForCollection(alias.canonicalPath, owner),
          shape.aliasPath,
        );
        if (map) {
          await mapClient.deleteExact(
            map,
            alias.canonicalPath,
            appId,
            alias.nativeOwner,
            owner,
            shape,
          );
        }
        await store.setAccountAliasState(
          appId,
          alias.alias,
          ['pending', 'created', 'present'],
          'removed',
        );
      } catch {
        // The revoked credential cannot authenticate; an inert map may stay
        // until a later owner-authenticated cleanup.
        remaining += 1;
      }
    }
    if (remaining === 0)
      await store.markMapRemoved(appId).catch(() => undefined);
  }

  private async revokeAndCleanup(
    appId: string,
    userContext: IUserContext,
    openIdCredential: IMatrixOpenIdCredential | undefined,
  ): Promise<void> {
    try {
      await this.requireStore().revoke(appId, this.now());
      await this.cleanupAliases(appId, userContext, openIdCredential);
    } catch {
      // Expiry and the pending lifetime still bound an unfinished account.
    }
  }

  private async roomSubscriptionState(
    userContext: IUserContext,
    roomId: string | undefined,
  ): Promise<
    | Readonly<{ roomId: string; enabled: boolean; canManage: boolean }>
    | undefined
  > {
    if (!roomId || !this.appConfig.room_calendar_access_enabled) {
      return undefined;
    }
    try {
      const binding = await this.resolveBinding(roomId);
      const [policy, canManage] = await Promise.all([
        this.requireStore().getRoomSubscriptionPolicy(
          roomId,
          binding.calendarId,
        ),
        this.authorizationFactory
          .canManageCalendars(userContext.userId, roomId)
          .catch(() => false),
      ]);
      return Object.freeze({ roomId, enabled: policy.enabled, canManage });
    } catch {
      return undefined;
    }
  }

  private async resolveBinding(roomId: string) {
    if (!this.bindingRegistry) throw this.unavailable();
    try {
      return await this.bindingRegistry.resolve(roomId);
    } catch {
      throw new BadRequestException({
        code: 'private-calendar-room-not-bound',
        message: 'This room has no calendar',
      });
    }
  }

  private async authorizeContextRoom(
    userContext: IUserContext,
    roomId: string | undefined,
  ): Promise<string | undefined> {
    if (roomId === undefined) return undefined;
    if (!isCanonicalMatrixRoomId(roomId)) throw this.invalidRequest();
    const allowed = await this.authorizationFactory
      .forRoom(userContext.userId, roomId)
      .isAllowed({ action: 'list-calendars' })
      .catch(() => false);
    if (!allowed) {
      throw new ForbiddenException({
        code: 'private-calendar-account-forbidden',
        message: 'Not allowed to manage calendar app accounts here',
      });
    }
    return roomId;
  }

  private async ownedAccount(
    userContext: IUserContext,
    appId: string,
  ): Promise<PrivateCalendarClientRecord> {
    if (!PRIVATE_CALENDAR_CLIENT_APP_ID_PATTERN.test(appId))
      throw this.notFound();
    const record = await this.requireStore().getByAppId(appId, this.now());
    if (
      !record ||
      record.target.target !== 'account' ||
      record.createdBy !== userContext.userId
    ) {
      throw this.notFound();
    }
    return record;
  }

  private shouldScanRooms(appId: string): boolean {
    const now = this.now().getTime();
    const last = this.lastRoomScan.get(appId);
    if (last !== undefined && now - last < ROOM_SCAN_INTERVAL_MS) return false;
    if (this.lastRoomScan.size >= MAX_ROOM_SCAN_ENTRIES) {
      for (const [key, value] of this.lastRoomScan) {
        if (now - value >= ROOM_SCAN_INTERVAL_MS) this.lastRoomScan.delete(key);
      }
      if (this.lastRoomScan.size >= MAX_ROOM_SCAN_ENTRIES) return false;
    }
    this.lastRoomScan.set(appId, now);
    return true;
  }

  private async roomName(roomId: string): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state: unknown = await Promise.race([
        this.matrixClient.getRoomStateEvent(roomId, 'm.room.name', ''),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 1000);
        }),
      ]);
      return (
        sanitizeName((state as { name?: unknown } | undefined)?.name) ??
        FALLBACK_ROOM_NAME
      );
    } catch {
      return FALLBACK_ROOM_NAME;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private randomHex(bytes: number): string {
    const value = this.randomBytesImpl(bytes);
    if (value.byteLength !== bytes) throw this.unavailable();
    return value.toString('hex');
  }

  private credentialEpochHash(): string {
    const epochKey = this.appConfig.private_calendar_client_epoch_key;
    if (!epochKey || epochKey.byteLength !== 32) throw this.unavailable();
    return createHash('sha256').update(epochKey).digest('hex');
  }

  private async withLock<T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(key);
    let release!: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    this.locks.set(key, current);
    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(key) === current) this.locks.delete(key);
    }
  }

  private privateClientOrigin(): URL {
    try {
      const origin = new URL(
        this.appConfig.private_calendar_client_origin ?? '',
      );
      if (
        (origin.protocol !== 'https:' && origin.protocol !== 'http:') ||
        origin.username ||
        origin.password ||
        origin.pathname !== '/' ||
        origin.search ||
        origin.hash
      ) {
        throw new Error('invalid origin');
      }
      return new URL(`${origin.origin}/`);
    } catch {
      throw this.unavailable();
    }
  }

  private assertEnabled(): void {
    if (
      this.appConfig.private_calendar_clients_enabled !== true ||
      this.appConfig.private_calendar_accounts_enabled !== true ||
      !this.appConfig.private_calendar_client_epoch_key ||
      !this.appConfig.private_calendar_client_callback_key ||
      !this.appConfig.private_calendar_client_database_url ||
      !this.appConfig.private_calendar_client_origin ||
      !this.mapClient ||
      !this.store.enabled
    ) {
      throw this.unavailable();
    }
  }

  private requireStore(): PrivateCalendarClientStore {
    if (!this.store.enabled) throw this.unavailable();
    return this.store;
  }

  private requireMapClient(): RadicalePrivateClientMapClient {
    if (!this.mapClient) throw this.unavailable();
    return this.mapClient;
  }

  private invalidRequest(): BadRequestException {
    return new BadRequestException({
      code: 'private-calendar-account-request-invalid',
      message: 'Calendar app account request is invalid',
    });
  }

  private notFound(): ForbiddenException {
    return new ForbiddenException({
      code: 'private-calendar-client-not-found',
      message: 'Private calendar client is unavailable',
    });
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'private-calendar-accounts-disabled',
      message: 'Calendar app accounts are not available',
    });
  }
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

function summary(source: ResolvedSource): PrivateCalendarAccountSourceSummary {
  return Object.freeze({
    target: source.source.target,
    name: source.name,
    ...(source.source.target === 'room'
      ? { roomId: source.source.roomId }
      : {}),
  });
}

function accountMetadata(
  record: PrivateCalendarClientRecord,
): PrivateCalendarAccountMetadata {
  return Object.freeze({
    appId: record.appId,
    state: record.state,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    ...(record.revokedAt ? { revokedAt: record.revokedAt } : {}),
  });
}

/** Matrix and CalDAV names are untrusted display text. */
function sanitizeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  /* eslint-disable no-control-regex */
  const sanitized = Array.from(
    value.replace(/[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g, '').trim(),
  )
    .slice(0, 128)
    .join('')
    .trim();
  /* eslint-enable no-control-regex */
  return sanitized || undefined;
}

/** True when a discovered DAV:owner is exactly this user's Radicale home. */
function isOwnPrincipalUrl(
  base: URL,
  ownerUrl: string | undefined,
  localpart: string,
): boolean {
  if (!ownerUrl) return false;
  try {
    const url = new URL(ownerUrl);
    const segments = url.pathname.split('/');
    return (
      url.origin === base.origin &&
      !url.search &&
      !url.hash &&
      segments.length === 3 &&
      segments[0] === '' &&
      segments[2] === '' &&
      decodeURIComponent(segments[1]) === localpart
    );
  } catch {
    return false;
  }
}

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

import type { MatrixClient } from 'matrix-bot-sdk';
import type { CalDavCredentialProvider } from '../../caldav/CalDavCredentialProvider';
import { CalDavDiscoveryClient } from '../../caldav/CalDavDiscoveryClient';
import type { MatrixOpenIdCalDavCredentialProviderFactory } from '../../caldav/MatrixOpenIdCalDavCredentialProviderFactory';
import type { IAppConfiguration } from '../../IAppConfiguration';
import type { IMatrixOpenIdCredential } from '../../model/IMatrixOpenIdCredential';
import type {
  NewPrivateCalendarAccountAlias,
  NewPrivateCalendarClientRecord,
  PrivateCalendarAccountAlias,
  PrivateCalendarAccountAliasState,
  PrivateCalendarClientRecord,
  PrivateCalendarClientStore,
  PrivateCalendarRoomSubscriptionPolicy,
} from '../../model/IPrivateCalendarClientStore';
import type { IUserContext } from '../../model/IUserContext';
import type { RoomCalendarBindingRegistry } from '../IRoomCalendarBindingRegistry';
import type { MatrixCalendarAuthorizationFactory } from '../MatrixCalendarAuthorization';
import type { RoomCalendarCalDavAccess } from '../RoomCalendarCalDavAccess';
import { PrivateCalendarAccountService } from './PrivateCalendarAccountService';

jest.mock('../../caldav/CalDavDiscoveryClient');

const OWNER = '@alice:example.test';
const OUTSIDER = '@mallory:example.test';
const ORG = '!all-members:example.test';
const DESIGN = '!design:example.test';
const EVENTS = '!events:example.test';
const NOW = new Date('2026-12-04T12:00:00.000Z');
const RADICALE = 'http://radicale.example.test';

const userContext: IUserContext = {
  userId: OWNER,
  locale: 'en',
  timezone: 'UTC',
};
const proof: IMatrixOpenIdCredential = {
  accessToken: 'synthetic-openid-proof',
  matrixServerName: 'example.test',
};

type MapRecord = {
  PathOrToken: string;
  PathMapped: string;
  Owner: string;
  User: string;
  Permissions: string;
  Conversion: string | null;
  EnabledByOwner: boolean;
  EnabledByUser: boolean;
  HiddenByOwner: boolean;
  HiddenByUser: boolean;
};

/** Minimal Radicale 3.8 sharing and principal-home behavior. */
class FakeRadicale {
  maps: MapRecord[] = [];
  homes = new Set<string>();
  failCreateFor = new Set<string>();
  requests: string[] = [];

  readonly fetch = jest.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    this.requests.push(`${method} ${url.pathname}`);
    if (method === 'PROPFIND' && url.pathname.split('/').length === 4) {
      const map = this.maps.find(
        (candidate) => candidate.PathOrToken === url.pathname,
      );
      return fakeResponse(map?.EnabledByOwner && map.EnabledByUser ? 207 : 404);
    }
    if (method === 'PROPFIND') {
      const appId = url.pathname.split('/')[1];
      if (this.homes.has(appId)) return fakeResponse(207);
      // Radicale creates the synthetic home on the first W-granted request;
      // the first absence probe runs with R only.
      if (
        this.requests.filter((entry) => entry === `PROPFIND /${appId}/`)
          .length > 1
      ) {
        this.homes.add(appId);
        return fakeResponse(207);
      }
      return fakeResponse(404);
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    const json = (value: unknown) => fakeResponse(200, value);
    switch (url.pathname) {
      case '/.sharing/v1/map/list':
        return json({
          Status: 'success',
          Content: this.maps.filter(
            (map) => map.PathMapped === body.PathMapped,
          ),
        });
      case '/.sharing/v1/map/create': {
        if (this.failCreateFor.has(String(body.PathMapped))) {
          return fakeResponse(500);
        }
        if (
          this.maps.some(
            (map) =>
              map.PathMapped === body.PathMapped && map.User === body.User,
          )
        ) {
          return fakeResponse(409);
        }
        this.maps.push({
          PathOrToken: String(body.PathOrToken),
          PathMapped: String(body.PathMapped),
          Owner: String(body.PathMapped).split('/')[1],
          User: String(body.User),
          Permissions: String(body.Permissions),
          Conversion: String(body.Conversion),
          EnabledByOwner: true,
          HiddenByOwner: false,
          EnabledByUser: false,
          HiddenByUser: true,
        });
        return json({ Status: 'success' });
      }
      case '/.sharing/v1/map/enable':
      case '/.sharing/v1/map/unhide': {
        const map = this.maps.find(
          (candidate) => candidate.PathOrToken === body.PathOrToken,
        );
        if (!map) return json({ Status: 'not-found' });
        if (url.pathname.endsWith('enable')) map.EnabledByUser = true;
        else map.HiddenByUser = false;
        return json({ Status: 'success' });
      }
      case '/.sharing/v1/map/delete':
        this.maps = this.maps.filter(
          (map) => map.PathOrToken !== body.PathOrToken,
        );
        return json({ Status: 'success' });
      default:
        return fakeResponse(404);
    }
  });
}

class MemoryStore implements Partial<PrivateCalendarClientStore> {
  readonly enabled = true;
  records = new Map<string, PrivateCalendarClientRecord>();
  aliases: PrivateCalendarAccountAlias[] = [];
  policies = new Map<string, boolean>();

  async createPending(record: NewPrivateCalendarClientRecord) {
    if (this.records.has(record.appId))
      return { kind: 'id-collision' as const };
    this.records.set(record.appId, {
      ...record,
      state: 'pending',
      mapState: 'pending',
    });
    return { kind: 'created' as const };
  }
  async getByAppId(appId: string) {
    return this.records.get(appId);
  }
  private update(appId: string, patch: Partial<PrivateCalendarClientRecord>) {
    const record = this.records.get(appId);
    if (!record) return undefined;
    const next = { ...record, ...patch } as PrivateCalendarClientRecord;
    this.records.set(appId, next);
    return next;
  }
  async beginBootstrap(appId: string) {
    return this.records.get(appId)?.mapState === 'pending'
      ? this.update(appId, { mapState: 'bootstrap' })
      : undefined;
  }
  async activate(appId: string) {
    return this.records.get(appId)?.mapState === 'bootstrap'
      ? this.update(appId, { state: 'active', mapState: 'present' })
      : undefined;
  }
  async revoke(appId: string, now: Date) {
    return this.update(appId, {
      state: 'revoked',
      secretVerifier: undefined,
      mapState: 'cleanup-pending',
      revokedAt: now,
    });
  }
  async markMapRemoved(appId: string) {
    return this.update(appId, { mapState: 'removed' });
  }
  async listAccountsForUser(userId: string) {
    return [...this.records.values()].filter(
      (record) =>
        record.target.target === 'account' && record.createdBy === userId,
    );
  }
  async reserveAccountAlias(alias: NewPrivateCalendarAccountAlias) {
    const existing = this.aliases.find(
      (candidate) =>
        candidate.appId === alias.appId &&
        candidate.source.target === alias.source.target &&
        candidate.source.calendarId === alias.source.calendarId &&
        (candidate.source.target === 'personal' ||
          (alias.source.target === 'room' &&
            candidate.source.roomId === alias.source.roomId)),
    );
    if (existing) {
      if (
        existing.canonicalPath !== alias.canonicalPath ||
        existing.nativeOwner !== alias.nativeOwner
      ) {
        return { kind: 'unavailable' as const };
      }
      return { kind: 'exists' as const, alias: existing };
    }
    const created = { ...alias, state: 'pending' as const };
    this.aliases.push(created);
    return { kind: 'created' as const, alias: created };
  }
  async listAccountAliases(appId: string) {
    return this.aliases.filter((alias) => alias.appId === appId);
  }
  async setAccountAliasState(
    appId: string,
    alias: string,
    from: readonly PrivateCalendarAccountAliasState[],
    to: PrivateCalendarAccountAliasState,
  ) {
    const index = this.aliases.findIndex(
      (candidate) =>
        candidate.appId === appId &&
        candidate.alias === alias &&
        from.includes(candidate.state),
    );
    if (index < 0) return undefined;
    this.aliases[index] = { ...this.aliases[index], state: to };
    return this.aliases[index];
  }
  async getRoomSubscriptionPolicy(roomId: string, calendarId: string) {
    return {
      roomId,
      calendarId,
      enabled: this.policies.get(`${roomId}/${calendarId}`) === true,
    };
  }
  async setRoomSubscriptionPolicy(
    policy: Required<PrivateCalendarRoomSubscriptionPolicy>,
  ) {
    this.policies.set(`${policy.roomId}/${policy.calendarId}`, policy.enabled);
    return policy;
  }
}

describe('read-only multi-calendar account provisioning', () => {
  let radicale: FakeRadicale;
  let store: MemoryStore;
  let joined: Map<string, string[]>;
  let managers: Set<string>;
  let personalCalendars: {
    href: string;
    displayName: string;
    components: string[];
    ownerUrl?: string;
  }[];
  let appConfig: IAppConfiguration;
  let service: PrivateCalendarAccountService;
  let randomCounter: number;
  let personalDiscover: jest.Mock;
  let bindings: { roomId: string; calendarId: string }[];

  beforeEach(() => {
    radicale = new FakeRadicale();
    store = new MemoryStore();
    store.policies.set(`${ORG}/all-members`, true);
    store.policies.set(`${DESIGN}/design`, true);
    // Events team has not enabled external subscriptions.
    joined = new Map([
      [ORG, [OWNER, '@bob:example.test']],
      [DESIGN, [OWNER]],
      [EVENTS, [OWNER]],
    ]);
    managers = new Set([`${OWNER}/${ORG}`]);
    personalCalendars = [
      {
        href: `${RADICALE}/alice/personal/`,
        displayName: 'Personal',
        components: ['VEVENT'],
        ownerUrl: `${RADICALE}/alice/`,
      },
      {
        href: `${RADICALE}/alice/tasks/`,
        displayName: 'Tasks',
        components: ['VTODO'],
        ownerUrl: `${RADICALE}/alice/`,
      },
    ];
    personalDiscover = jest.fn(async () => ({
      principalUrl: `${RADICALE}/alice/`,
      calendarHomeUrl: `${RADICALE}/alice/`,
      calendars: personalCalendars,
    }));
    jest
      .mocked(CalDavDiscoveryClient)
      .mockImplementation(
        () =>
          ({ discover: personalDiscover }) as unknown as CalDavDiscoveryClient,
      );
    appConfig = {
      radicale_url: `${RADICALE}/`,
      room_calendar_access_enabled: true,
      private_calendar_clients_enabled: true,
      private_calendar_accounts_enabled: true,
      private_calendar_client_origin: 'https://api.example.test/',
      private_calendar_client_database_url:
        'postgresql://db.example.test/calendar',
      private_calendar_client_epoch_key: Buffer.alloc(32, 1),
      private_calendar_client_callback_key: Buffer.alloc(32, 2),
    } as IAppConfiguration;
    bindings = [
      { roomId: ORG, calendarId: 'all-members' },
      { roomId: DESIGN, calendarId: 'design' },
      { roomId: EVENTS, calendarId: 'events' },
    ];
    const registry = {
      getSnapshot: jest.fn(async () => bindings),
      resolve: jest.fn(async (roomId: string) => {
        const binding = bindings.find(
          (candidate) => candidate.roomId === roomId,
        );
        if (!binding) throw new Error('unbound');
        return binding;
      }),
    };
    const roomAccess = {
      forAuthorizedTarget: jest.fn(
        async (target: { roomId: string; calendarId: string }) => ({
          userId: '@calendarbot:example.test',
          calendarUrl: `${RADICALE}/calendarbot/${target.calendarId}/`,
          credential: {
            accessToken: 'service-proof',
            matrixServerName: 'example.test',
          },
        }),
      ),
    };
    const authorizationFactory = {
      forRoom: jest.fn((userId: string, roomId: string) => ({
        isAllowed: jest.fn(
          async () => joined.get(roomId)?.includes(userId) === true,
        ),
      })),
      canManageCalendars: jest.fn(async (userId: string, roomId: string) =>
        managers.has(`${userId}/${roomId}`),
      ),
    };
    const credentials = {
      forRequest: jest.fn(() => bearer('owner')),
      forPrincipal: jest.fn(() => bearer('service')),
    };
    const matrixClient = {
      getJoinedRoomMembers: jest.fn(
        async (roomId: string) => joined.get(roomId) ?? [],
      ),
      getRoomStateEvent: jest.fn(async (roomId: string) => ({
        name: {
          [ORG]: 'All members',
          [DESIGN]: 'Design team',
          [EVENTS]: 'Events team',
        }[roomId],
      })),
    };
    randomCounter = 0;
    service = new PrivateCalendarAccountService(
      appConfig,
      authorizationFactory as unknown as MatrixCalendarAuthorizationFactory,
      credentials as unknown as MatrixOpenIdCalDavCredentialProviderFactory,
      roomAccess as unknown as RoomCalendarCalDavAccess,
      registry as unknown as RoomCalendarBindingRegistry,
      store as unknown as PrivateCalendarClientStore,
      matrixClient as unknown as MatrixClient,
      radicale.fetch as unknown as typeof fetch,
      (size) => {
        randomCounter += 1;
        return Buffer.alloc(size, randomCounter);
      },
      () => NOW,
    );
  });

  it('creates one read-only account for personal and eligible room calendars', async () => {
    const created = await service.create(userContext, proof, ORG);

    expect(created.username).toMatch(/^mcwpc~[a-f0-9]{48}$/u);
    expect(created.setupUrl).toBe(
      `https://api.example.test/${created.username}/`,
    );
    expect(created.secret).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(created.sources.map((source) => source.name).sort()).toEqual(
      ['All members', 'Design team', 'Personal'].sort(),
    );
    expect(store.records.get(created.username)?.state).toBe('active');
    // VTODO-only calendars and rooms without export stay out.
    expect(radicale.maps.map((map) => map.PathMapped).sort()).toEqual([
      '/alice/personal/',
      '/calendarbot/all-members/',
      '/calendarbot/design/',
    ]);
    expect(
      radicale.requests.some((request) => /^(?:PUT|DELETE) /u.test(request)),
    ).toBe(false);
    for (const map of radicale.maps) {
      expect(map.Permissions).toBe('r');
      expect(map.User).toBe(created.username);
      expect(map.EnabledByUser).toBe(true);
      expect(map.HiddenByUser).toBe(false);
    }
    const aliases = await store.listAccountAliases(created.username);
    expect(new Set(aliases.map((alias) => alias.alias)).size).toBe(3);
    expect(aliases.every((alias) => alias.state === 'present')).toBe(true);
    expect(
      radicale.maps.filter((map) => map.PathMapped === '/calendarbot/design/'),
    ).toHaveLength(1);
    // The secret is never stored.
    expect(JSON.stringify([...store.records.values()])).not.toContain(
      created.secret,
    );
  });

  it('keeps other calendars working when one room fails and recovers on discovery', async () => {
    radicale.failCreateFor.add('/calendarbot/design/');
    const created = await service.create(userContext, proof, ORG);
    expect(created.sources.map((source) => source.name)).not.toContain(
      'Design team',
    );
    expect(store.records.get(created.username)?.state).toBe('active');

    radicale.failCreateFor.clear();
    const credential = basic(created.username, created.secret);
    await service.reconcileForDiscovery(created.username, credential);
    await service.reconcileForDiscovery(created.username, credential);

    const aliases = await store.listAccountAliases(created.username);
    expect(aliases).toHaveLength(3);
    expect(aliases.every((alias) => alias.state === 'present')).toBe(true);
    expect(
      radicale.maps.filter((map) => map.PathMapped === '/calendarbot/design/'),
    ).toHaveLength(1);
  });

  it('adds a room that becomes eligible under the same account', async () => {
    const created = await service.create(userContext, proof, ORG);
    store.policies.set(`${EVENTS}/events`, true);
    await service.reconcileForDiscovery(
      created.username,
      basic(created.username, created.secret),
    );
    const events = (await store.listAccountAliases(created.username)).find(
      (alias) =>
        alias.source.target === 'room' && alias.source.roomId === EVENTS,
    );
    expect(events?.state).toBe('present');
  });

  it('creates a new alias when the same calendar moves to another static room', async () => {
    const created = await service.create(userContext, proof, ORG);
    bindings = [
      { roomId: ORG, calendarId: 'all-members' },
      { roomId: EVENTS, calendarId: 'design' },
    ];
    store.policies.set(`${EVENTS}/design`, true);

    await service.reconcileForDiscovery(
      created.username,
      basic(created.username, created.secret),
    );

    const aliases = (await store.listAccountAliases(created.username)).filter(
      (alias) => alias.canonicalPath === '/calendarbot/design/',
    );
    expect(aliases).toHaveLength(2);
    expect(new Set(aliases.map((alias) => alias.alias)).size).toBe(2);
    expect(
      aliases
        .map((alias) =>
          alias.source.target === 'room' ? alias.source.roomId : undefined,
        )
        .sort(),
    ).toEqual([DESIGN, EVENTS].sort());
    expect(
      aliases.find(
        (alias) =>
          alias.source.target === 'room' && alias.source.roomId === DESIGN,
      )?.state,
    ).toBe('removed');
    expect(
      aliases.find(
        (alias) =>
          alias.source.target === 'room' && alias.source.roomId === EVENTS,
      )?.state,
    ).toBe('present');
    expect(
      radicale.maps.filter((map) => map.PathMapped === '/calendarbot/design/'),
    ).toHaveLength(1);
  });

  it('does not report a transferred room source through its predecessor alias', async () => {
    const appId = `mcwpc~${'02'.repeat(24)}`;
    const oldAlias = `cal-${'b'.repeat(24)}`;
    store.aliases.push({
      appId,
      alias: oldAlias,
      source: { target: 'room', roomId: DESIGN, calendarId: 'design' },
      canonicalPath: '/calendarbot/design/',
      nativeOwner: 'calendarbot',
      state: 'present',
      createdAt: NOW,
    });
    radicale.maps.push({
      PathOrToken: `/${appId}/${oldAlias}/`,
      PathMapped: '/calendarbot/design/',
      Owner: 'calendarbot',
      User: appId,
      Permissions: 'r',
      Conversion: 'none',
      EnabledByOwner: true,
      EnabledByUser: true,
      HiddenByOwner: false,
      HiddenByUser: false,
    });
    bindings = [
      { roomId: ORG, calendarId: 'all-members' },
      { roomId: EVENTS, calendarId: 'design' },
    ];
    store.policies.set(`${EVENTS}/design`, true);

    const created = await service.create(userContext, proof, ORG);

    expect(created.username).toBe(appId);
    expect(created.sources).toContainEqual({
      target: 'room',
      name: 'Events team',
      roomId: EVENTS,
    });
    expect(created.sources).not.toContainEqual(
      expect.objectContaining({ roomId: DESIGN }),
    );
    expect(store.aliases.find((alias) => alias.alias === oldAlias)?.state).toBe(
      'removed',
    );
  });

  it('attaches a new personal calendar on refresh and accepts it on discovery', async () => {
    const created = await service.create(userContext, proof, ORG);
    personalCalendars.push({
      href: `${RADICALE}/alice/work/`,
      displayName: 'Work',
      components: ['VEVENT'],
      ownerUrl: `${RADICALE}/alice/`,
    });
    await service.refresh(userContext, proof, created.username, ORG);
    const work = () =>
      store.aliases.find((alias) => alias.canonicalPath === '/alice/work/');
    // Refresh has the owner proof but not the app secret.
    expect(work()?.state).toBe('created');
    await service.reconcileForDiscovery(
      created.username,
      basic(created.username, created.secret),
    );
    expect(work()?.state).toBe('present');
  });

  it('reconciles personal calendars discovered on a later widget open', async () => {
    const created = await service.create(userContext, proof, ORG);
    personalCalendars.push({
      href: `${RADICALE}/alice/elsewhere/`,
      displayName: 'Elsewhere',
      components: ['VEVENT'],
      ownerUrl: `${RADICALE}/alice/`,
    });

    await Promise.all([
      service.reconcilePersonalCalendars(userContext, proof),
      service.reconcilePersonalCalendars(userContext, proof),
    ]);
    await service.reconcilePersonalCalendars(userContext, proof);

    const aliases = await store.listAccountAliases(created.username);
    expect(
      aliases.filter((alias) => alias.canonicalPath === '/alice/elsewhere/'),
    ).toHaveLength(1);
    expect(
      aliases.find((alias) => alias.canonicalPath === '/alice/elsewhere/')
        ?.state,
    ).toBe('created');
    expect(
      radicale.maps.filter((map) => map.PathMapped === '/alice/elsewhere/'),
    ).toHaveLength(1);
    expect(
      radicale.maps.find((map) => map.PathMapped === '/alice/elsewhere/')
        ?.Permissions,
    ).toBe('r');
    // Account creation discovers once; overlapping and repeated list
    // refreshes share one additional discovery.
    expect(personalDiscover).toHaveBeenCalledTimes(2);
  });

  it('does nothing when multi-calendar accounts are disabled', async () => {
    const created = await service.create(userContext, proof, ORG);
    personalCalendars.push({
      href: `${RADICALE}/alice/disabled/`,
      displayName: 'Disabled',
      components: ['VEVENT'],
      ownerUrl: `${RADICALE}/alice/`,
    });
    appConfig.private_calendar_accounts_enabled = false;

    await expect(
      service.reconcilePersonalCalendars(userContext, proof),
    ).resolves.toBeUndefined();
    expect(await store.listAccountAliases(created.username)).toHaveLength(3);
    expect(personalDiscover).toHaveBeenCalledTimes(1);
  });

  it('does not discover personal calendars when no account is active', async () => {
    const created = await service.create(userContext, proof, ORG);
    const discoveryCount = personalDiscover.mock.calls.length;
    await service.revoke(userContext, proof, created.username);

    await service.reconcilePersonalCalendars(userContext, proof);

    expect(personalDiscover).toHaveBeenCalledTimes(discoveryCount);
  });

  it('keeps reconciliation best effort and retries a partial alias failure', async () => {
    const created = await service.create(userContext, proof, ORG);
    personalCalendars.push({
      href: `${RADICALE}/alice/retry/`,
      displayName: 'Retry',
      components: ['VEVENT'],
      ownerUrl: `${RADICALE}/alice/`,
    });
    radicale.failCreateFor.add('/alice/retry/');

    await expect(
      service.reconcilePersonalCalendars(userContext, proof),
    ).resolves.toBeUndefined();
    expect(store.records.get(created.username)?.state).toBe('active');
    expect(
      (await store.listAccountAliases(created.username)).find(
        (alias) => alias.canonicalPath === '/alice/retry/',
      )?.state,
    ).toBe('pending');

    radicale.failCreateFor.clear();
    await service.reconcilePersonalCalendars(
      userContext,
      proof,
      `${RADICALE}/alice/retry/`,
    );
    expect(
      (await store.listAccountAliases(created.username)).some(
        (alias) =>
          alias.canonicalPath === '/alice/retry/' && alias.state === 'created',
      ),
    ).toBe(true);
  });

  it('never enrolls an incoming share listed in the owner home as personal', async () => {
    // Radicale 3.8 lists an accepted map share as a direct child of the
    // recipient's home and reports an empty DAV:owner for it.
    personalCalendars.push(
      {
        href: `${RADICALE}/alice/from-bob/`,
        displayName: 'bob/private',
        components: ['VEVENT'],
      },
      {
        href: `${RADICALE}/alice/spoofed/`,
        displayName: 'Other owner',
        components: ['VEVENT'],
        ownerUrl: `${RADICALE}/bob/`,
      },
    );
    const overview = await service.overview(userContext, proof, ORG);
    expect(overview.sources.map((source) => source.name)).not.toEqual(
      expect.arrayContaining(['bob/private', 'Other owner']),
    );
    const created = await service.create(userContext, proof, ORG);
    const paths = store.aliases
      .filter((alias) => alias.appId === created.username)
      .map((alias) => alias.canonicalPath);
    expect(paths).toContain('/alice/personal/');
    expect(paths).not.toContain('/alice/from-bob/');
    expect(paths).not.toContain('/alice/spoofed/');
    expect(
      radicale.maps.some((map) =>
        ['/alice/from-bob/', '/alice/spoofed/'].includes(map.PathMapped),
      ),
    ).toBe(false);
  });

  it('keeps an existing alias stable for a continuing calendar', async () => {
    const created = await service.create(userContext, proof, ORG);
    const before = (await store.listAccountAliases(created.username)).map(
      (alias) => alias.alias,
    );
    await service.refresh(userContext, proof, created.username, ORG);
    const after = (await store.listAccountAliases(created.username)).map(
      (alias) => alias.alias,
    );
    expect(after).toEqual(before);
  });

  it('revokes every alias and refuses other users', async () => {
    const created = await service.create(userContext, proof, ORG);
    await expect(
      service.revoke(
        { ...userContext, userId: OUTSIDER },
        proof,
        created.username,
      ),
    ).rejects.toMatchObject({ status: 403 });

    const revoked = await service.revoke(userContext, proof, created.username);
    expect(revoked.state).toBe('revoked');
    expect(radicale.maps).toHaveLength(0);
    expect(
      (await store.listAccountAliases(created.username)).every(
        (alias) => alias.state === 'removed',
      ),
    ).toBe(true);
    expect(store.records.get(created.username)?.mapState).toBe('removed');
  });

  it('lets only calendar managers change room export, and lists accounts per user', async () => {
    await expect(
      service.setRoomSubscriptionPolicy(userContext, DESIGN, false),
    ).rejects.toMatchObject({ status: 403 });
    await service.setRoomSubscriptionPolicy(userContext, ORG, false);
    expect(store.policies.get(`${ORG}/all-members`)).toBe(false);

    await service.create(userContext, proof, ORG);
    const overview = await service.overview(userContext, proof, ORG);
    expect(overview.accounts).toHaveLength(1);
    expect(overview.roomSubscriptions).toEqual({
      roomId: ORG,
      enabled: false,
      canManage: true,
    });
    expect(overview.sources.map((source) => source.name)).not.toContain(
      'All members',
    );
  });

  it('is unavailable while the account gate is off', async () => {
    appConfig.private_calendar_accounts_enabled = false;
    expect(service.isAvailable()).toBe(false);
    await expect(service.create(userContext, proof, ORG)).rejects.toMatchObject(
      { status: 503 },
    );
    await service.reconcileForDiscovery(
      `mcwpc~${'a'.repeat(48)}`,
      basic('x', 'y'),
    );
    expect(radicale.fetch).not.toHaveBeenCalled();
  });
});

/** The Jest environment's Response lacks a web stream body reader. */
function fakeResponse(status: number, value?: unknown): Response {
  const bytes = new TextEncoder().encode(
    value === undefined ? '' : JSON.stringify(value),
  );
  return {
    status,
    headers: new Headers({
      'Content-Type': 'text/json',
      'Content-Length': String(bytes.byteLength),
    }),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  } as unknown as Response;
}

function bearer(token: string): CalDavCredentialProvider {
  return {
    getRequestHeaders: async () => ({ Authorization: `Bearer ${token}` }),
  };
}

function basic(username: string, password: string): CalDavCredentialProvider {
  const value = Buffer.from(`${username}:${password}`).toString('base64');
  return {
    getRequestHeaders: async () => ({ Authorization: `Basic ${value}` }),
  };
}

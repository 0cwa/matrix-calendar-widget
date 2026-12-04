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
import { createHash } from 'node:crypto';
import { IAppConfiguration } from '../../IAppConfiguration';
import {
  PrivateCalendarAccountAlias,
  PrivateCalendarClientRecord,
  PrivateCalendarClientStore,
} from '../../model/IPrivateCalendarClientStore';
import { MatrixCalendarAuthorizationFactory } from '../MatrixCalendarAuthorization';
import { RoomCalendarCalDavAccess } from '../RoomCalendarCalDavAccess';
import { privateCalendarClientSecretVerifier } from './PrivateCalendarClientCredentials';
import { PrivateCalendarClientPolicy } from './PrivateCalendarClientPolicy';

const APP_ID = 'mcwpc~0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_APP_ID = 'mcwpc~fedcba9876543210fedcba9876543210fedcba9876543210';
const SECRET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq';
const EPOCH = Buffer.alloc(32, 21);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const OWNER = '@alice:example.test';
const ROOM_ID = '!all-members:example.test';
const OTHER_ROOM_ID = '!design:example.test';
const PERSONAL_ALIAS = 'cal-aaaaaaaaaaaaaaaaaaaaaaaa';
const ROOM_ALIAS = 'cal-bbbbbbbbbbbbbbbbbbbbbbbb';
const OTHER_ROOM_ALIAS = 'cal-cccccccccccccccccccccccc';

describe('read-only multi-calendar account policy', () => {
  let record: PrivateCalendarClientRecord;
  let aliases: PrivateCalendarAccountAlias[];
  let subscriptionsEnabled: Set<string>;
  let joined: Map<string, string[] | Error>;
  let boundPaths: Map<string, string>;
  let appConfig: IAppConfiguration;
  let store: Record<string, unknown> & { revoke: jest.Mock };
  let policy: PrivateCalendarClientPolicy;

  beforeEach(() => {
    record = accountRecord();
    aliases = [
      alias(
        PERSONAL_ALIAS,
        {
          target: 'personal',
          calendarId: 'http://radicale.internal/alice/work/',
        },
        '/alice/work/',
        'alice',
      ),
      alias(
        ROOM_ALIAS,
        { target: 'room', roomId: ROOM_ID, calendarId: 'all-members' },
        '/calendarbot/all-members/',
        'calendarbot',
      ),
      alias(
        OTHER_ROOM_ALIAS,
        { target: 'room', roomId: OTHER_ROOM_ID, calendarId: 'design' },
        '/calendarbot/design/',
        'calendarbot',
      ),
    ];
    subscriptionsEnabled = new Set([
      `${ROOM_ID}/all-members`,
      `${OTHER_ROOM_ID}/design`,
    ]);
    joined = new Map([
      [ROOM_ID, [OWNER, '@bob:example.test']],
      [OTHER_ROOM_ID, [OWNER]],
    ]);
    boundPaths = new Map([
      [`${ROOM_ID}/all-members`, '/calendarbot/all-members/'],
      [`${OTHER_ROOM_ID}/design`, '/calendarbot/design/'],
    ]);
    store = {
      enabled: true,
      getByAppId: jest.fn(async (appId: string) =>
        appId === record.appId ? record : undefined,
      ),
      revoke: jest.fn(),
      listAccountAliases: jest.fn(async (appId: string) =>
        aliases.filter((candidate) => candidate.appId === appId),
      ),
      getRoomSubscriptionPolicy: jest.fn(
        async (roomId: string, calendarId: string) => ({
          roomId,
          calendarId,
          enabled: subscriptionsEnabled.has(`${roomId}/${calendarId}`),
        }),
      ),
    };
    const matrixClient = {
      getJoinedRoomMembers: jest.fn(async (roomId: string) => {
        const value = joined.get(roomId);
        if (value instanceof Error) throw value;
        return value ?? [];
      }),
    };
    const roomAccess = {
      forAuthorizedTarget: jest.fn(
        async (target: { roomId: string; calendarId: string }) => {
          const path = boundPaths.get(`${target.roomId}/${target.calendarId}`);
          if (!path) throw new Error('unbound');
          return { calendarUrl: `http://radicale.internal${path}` };
        },
      ),
    };
    appConfig = {
      private_calendar_clients_enabled: true,
      private_calendar_accounts_enabled: true,
      private_calendar_client_epoch_key: EPOCH,
      private_calendar_client_callback_key: Buffer.alloc(32, 22),
    } as IAppConfiguration;
    policy = new PrivateCalendarClientPolicy(
      appConfig,
      store as unknown as PrivateCalendarClientStore,
      {
        canManageCalendars: jest.fn().mockResolvedValue(false),
      } as unknown as MatrixCalendarAuthorizationFactory,
      matrixClient as unknown as MatrixClient,
      roomAccess as unknown as RoomCalendarCalDavAccess,
      () => NOW,
    );
  });

  it('authenticates the account secret only while the account gate is on', async () => {
    expect(await policy.authenticate(APP_ID, SECRET)).toBe(true);
    expect(await policy.authenticate(APP_ID, `${SECRET.slice(1)}x`)).toBe(
      false,
    );
    appConfig.private_calendar_accounts_enabled = false;
    expect(await policy.authenticate(APP_ID, SECRET)).toBe(false);
  });

  it('allows only read methods and never writes through any alias', async () => {
    for (const method of [
      'GET',
      'HEAD',
      'REPORT',
      'PROPFIND',
      'OPTIONS',
    ] as const) {
      expect(
        await policy.authorizeDavRequest(
          APP_ID,
          method,
          'collection',
          ROOM_ALIAS,
        ),
      ).toBe(true);
    }
    for (const method of ['PUT', 'DELETE'] as const) {
      expect(
        await policy.authorizeDavRequest(
          APP_ID,
          method,
          'resource',
          PERSONAL_ALIAS,
        ),
      ).toBe(false);
    }
    expect(
      await policy.authorizeDavRequest(APP_ID, 'PROPFIND', 'principal'),
    ).toBe(true);
    expect(await policy.authorizeDavRequest(APP_ID, 'GET', 'principal')).toBe(
      false,
    );
  });

  it('denies the fixed single-calendar path and unknown or foreign aliases', async () => {
    expect(await policy.authorizeDavRequest(APP_ID, 'GET', 'collection')).toBe(
      false,
    );
    expect(
      await policy.authorizeDavRequest(
        APP_ID,
        'GET',
        'collection',
        'cal-dddddddddddddddddddddddd',
      ),
    ).toBe(false);
    aliases.push(
      alias(
        'cal-eeeeeeeeeeeeeeeeeeeeeeee',
        {
          target: 'personal',
          calendarId: 'http://radicale.internal/bob/home/',
        },
        '/bob/home/',
        'bob',
        OTHER_APP_ID,
      ),
    );
    expect(
      await policy.authorizeDavRequest(
        APP_ID,
        'GET',
        'collection',
        'cal-eeeeeeeeeeeeeeeeeeeeeeee',
      ),
    ).toBe(false);
  });

  it('rejects an account alias on a single-calendar credential', async () => {
    record = {
      ...accountRecord(),
      target: {
        target: 'personal',
        calendarId: 'http://radicale.internal/alice/work/',
      },
      canonicalPath: '/alice/work/',
    };
    expect(
      await policy.authorizeDavRequest(
        APP_ID,
        'GET',
        'collection',
        PERSONAL_ALIAS,
      ),
    ).toBe(false);
  });

  it('removes one departed room without affecting the other calendars', async () => {
    joined.set(OTHER_ROOM_ID, ['@bob:example.test']);
    expect(
      await policy.authorizeDavRequest(
        APP_ID,
        'GET',
        'resource',
        OTHER_ROOM_ALIAS,
      ),
    ).toBe(false);
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', ROOM_ALIAS),
    ).toBe(true);
    expect(
      await policy.authorizeDavRequest(
        APP_ID,
        'GET',
        'resource',
        PERSONAL_ALIAS,
      ),
    ).toBe(true);
    expect(
      [...(await policy.discoverableAccountAliases(APP_ID))].sort(),
    ).toEqual([PERSONAL_ALIAS, ROOM_ALIAS].sort());
    // Leaving one room never revokes the whole account.
    expect(store.revoke).not.toHaveBeenCalled();
  });

  it('fails closed for disabled export, rebinding, and unknown Matrix state', async () => {
    subscriptionsEnabled.delete(`${ROOM_ID}/all-members`);
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', ROOM_ALIAS),
    ).toBe(false);
    subscriptionsEnabled.add(`${ROOM_ID}/all-members`);

    boundPaths.set(`${ROOM_ID}/all-members`, '/calendarbot/rebound/');
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', ROOM_ALIAS),
    ).toBe(false);
    boundPaths.set(`${ROOM_ID}/all-members`, '/calendarbot/all-members/');

    joined.set(ROOM_ID, new Error('homeserver timeout'));
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', ROOM_ALIAS),
    ).toBe(false);
    expect(await policy.discoverableAccountAliases(APP_ID)).not.toContain(
      ROOM_ALIAS,
    );
    joined.set(ROOM_ID, [OWNER]);

    (store.getRoomSubscriptionPolicy as jest.Mock).mockRejectedValueOnce(
      new Error('db down'),
    );
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', ROOM_ALIAS),
    ).toBe(false);
  });

  it('only lists accepted aliases in discovery', async () => {
    aliases[1] = { ...aliases[1], state: 'created' };
    expect(await policy.discoverableAccountAliases(APP_ID)).not.toContain(
      ROOM_ALIAS,
    );
    expect(
      await policy.authorizeDavRequest(APP_ID, 'GET', 'collection', ROOM_ALIAS),
    ).toBe(false);
  });

  it('blocks every alias after revocation or expiry', async () => {
    record = {
      ...accountRecord(),
      state: 'revoked',
      secretVerifier: undefined,
      mapState: 'cleanup-pending',
      revokedAt: NOW,
    };
    expect(await policy.authenticate(APP_ID, SECRET)).toBe(false);
    for (const value of [PERSONAL_ALIAS, ROOM_ALIAS, OTHER_ROOM_ALIAS]) {
      expect(
        await policy.authorizeDavRequest(APP_ID, 'GET', 'resource', value),
      ).toBe(false);
    }
    expect((await policy.discoverableAccountAliases(APP_ID)).size).toBe(0);
  });

  it('grants Radicale only principal and eligible alias collection rights', async () => {
    expect(await policy.rights(APP_ID, `/${APP_ID}/`)).toBe('R');
    expect(await policy.rights(APP_ID, `/${APP_ID}/${ROOM_ALIAS}/`)).toBe('r');
    for (const path of [
      `/${APP_ID}/${ROOM_ALIAS}/event.ics`,
      `/${APP_ID}/calendar/`,
      '/alice/work/',
      '/alice/work/event.ics',
      '/calendarbot/all-members/',
      `/${APP_ID}/cal-dddddddddddddddddddddddd/`,
      `/${APP_ID}/${ROOM_ALIAS}%2f/`,
    ]) {
      expect(await policy.rights(APP_ID, path)).toBe('');
    }
    joined.set(ROOM_ID, ['@bob:example.test']);
    expect(await policy.rights(APP_ID, `/${APP_ID}/${ROOM_ALIAS}/`)).toBe('');
  });

  it('uses the bootstrap principal rights while the account is pending', async () => {
    record = { ...accountRecord(), state: 'pending', mapState: 'pending' };
    expect(await policy.rights(APP_ID, `/${APP_ID}/`)).toBe('R');
    record = { ...record, mapState: 'bootstrap' };
    expect(await policy.rights(APP_ID, `/${APP_ID}/`)).toBe('RWdD');
    expect(
      await policy.authorizeDavRequest(APP_ID, 'PROPFIND', 'principal'),
    ).toBe(false);
  });

  it('denies everything when the account gate is off', async () => {
    appConfig.private_calendar_accounts_enabled = false;
    expect(await policy.rights(APP_ID, `/${APP_ID}/`)).toBe('');
    expect(
      await policy.authorizeDavRequest(APP_ID, 'PROPFIND', 'principal'),
    ).toBe(false);
    expect(await policy.activeAccount(APP_ID)).toBeUndefined();
  });
});

function accountRecord(): PrivateCalendarClientRecord {
  return {
    appId: APP_ID,
    createdBy: OWNER,
    target: { target: 'account' },
    canonicalPath: `/${APP_ID}/`,
    secretVerifier: privateCalendarClientSecretVerifier(APP_ID, SECRET),
    credentialEpochHash: createHash('sha256').update(EPOCH).digest('hex'),
    state: 'active',
    mapState: 'present',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    expiresAt: new Date('2027-03-01T00:00:00.000Z'),
  };
}

function alias(
  value: string,
  source: PrivateCalendarAccountAlias['source'],
  canonicalPath: string,
  nativeOwner: string,
  appId = APP_ID,
): PrivateCalendarAccountAlias {
  return {
    appId,
    alias: value,
    source,
    canonicalPath,
    nativeOwner,
    state: 'present',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
  };
}

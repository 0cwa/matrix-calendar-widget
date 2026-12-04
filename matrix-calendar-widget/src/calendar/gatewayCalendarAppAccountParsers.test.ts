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

import { davx5SetupUri } from './CalendarAppAccountRepository';
import {
  parseCalendarAppAccountOverview,
  parseCreatedCalendarAppAccount,
} from './gatewayCalendarAppAccountParsers';

const APP_ID = `mcwpc~${'c'.repeat(48)}`;
const BASE = 'https://api.example.test';
const account = {
  appId: APP_ID,
  state: 'active',
  createdAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2027-03-01T10:00:00.000Z',
};

describe('calendar app account parsers', () => {
  const created = {
    account,
    secret: 'A'.repeat(43),
    username: APP_ID,
    setupUrl: `${BASE}/${APP_ID}/`,
    sources: [
      {
        target: 'room',
        name: 'All members',
        roomId: '!all-members:example.test',
      },
    ],
  };

  it('accepts a setup URL for the account principal on the gateway origin', () => {
    expect(parseCreatedCalendarAppAccount(created, BASE).setupUrl).toBe(
      `${BASE}/${APP_ID}/`,
    );
  });

  it('rejects foreign origins, other paths, mismatched usernames and bad secrets', () => {
    for (const patch of [
      { setupUrl: `https://evil.example.test/${APP_ID}/` },
      { setupUrl: `${BASE}/${APP_ID}/calendar/` },
      { setupUrl: `http://api.example.test/${APP_ID}/` },
      { setupUrl: `${BASE}/${APP_ID}/?x=1` },
      { username: `mcwpc~${'d'.repeat(48)}` },
      { secret: 'short' },
    ]) {
      expect(() =>
        parseCreatedCalendarAppAccount({ ...created, ...patch }, BASE),
      ).toThrow();
    }
  });

  it('rejects room policy for a different room and control characters in names', () => {
    expect(() =>
      parseCalendarAppAccountOverview(
        {
          sources: [],
          accounts: [account],
          roomSubscriptions: {
            roomId: '!other:example.test',
            enabled: true,
            canManage: true,
          },
        },
        '!all-members:example.test',
      ),
    ).toThrow();
    expect(() =>
      parseCalendarAppAccountOverview(
        {
          sources: [{ target: 'personal', name: 'bad\u0007name' }],
          accounts: [],
        },
        undefined,
      ),
    ).toThrow();
  });

  it('builds a DAVx⁵ setup address without credentials', () => {
    expect(davx5SetupUri(`${BASE}/${APP_ID}/`)).toBe(
      `caldavs://api.example.test/${APP_ID}/`,
    );
    expect(
      davx5SetupUri(`https://user:pass@api.example.test/${APP_ID}/`),
    ).toBeUndefined();
  });
});

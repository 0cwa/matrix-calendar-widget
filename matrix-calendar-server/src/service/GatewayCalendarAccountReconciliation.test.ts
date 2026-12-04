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

import { CalDavDiscoveryClient } from '../caldav/CalDavDiscoveryClient';
import type { IAppConfiguration } from '../IAppConfiguration';
import type { IMatrixOpenIdCredential } from '../model/IMatrixOpenIdCredential';
import type { IUserContext } from '../model/IUserContext';
import { GatewayCalendarService } from './GatewayCalendarService';
import type { PrivateCalendarAccountService } from './private-client/PrivateCalendarAccountService';

const roomId = '!room:example.org';
const user: IUserContext = {
  userId: '@member:example.org',
  locale: 'en',
  timezone: 'UTC',
};
const proof: IMatrixOpenIdCredential = {
  accessToken: 'synthetic-openid-proof',
  matrixServerName: 'example.org',
};

describe('gateway personal calendar account reconciliation', () => {
  let discover: jest.SpyInstance;
  let createCalendar: jest.SpyInstance;
  let reconcilePersonalCalendars: jest.Mock;

  beforeEach(() => {
    discover = jest
      .spyOn(CalDavDiscoveryClient.prototype, 'discover')
      .mockResolvedValue({
        principalUrl: 'https://radicale.example/alice/',
        calendarHomeUrl: 'https://radicale.example/alice/',
        calendars: [
          {
            href: 'https://radicale.example/alice/personal/',
            displayName: 'Personal',
            components: ['VEVENT'],
          },
        ],
      });
    createCalendar = jest
      .spyOn(CalDavDiscoveryClient.prototype, 'createCalendar')
      .mockResolvedValue({
        href: 'https://radicale.example/alice/new/',
        displayName: 'New',
        components: ['VEVENT'],
      });
    reconcilePersonalCalendars = jest
      .fn()
      .mockRejectedValue(new Error('optional enrollment unavailable'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps list and create successful when optional enrollment fails', async () => {
    const service = new GatewayCalendarService(
      { radicale_url: 'https://radicale.example/' } as IAppConfiguration,
      {
        forRoom: () => ({ isAllowed: async () => true }),
      } as never,
      { forRequest: () => ({}) } as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      {
        reconcilePersonalCalendars,
      } as unknown as PrivateCalendarAccountService,
    );

    const calendars = await service.listCalendars(user, proof, roomId);
    expect(calendars.map((calendar) => calendar.id)).toEqual([
      'https://radicale.example/alice/personal/',
    ]);
    expect(reconcilePersonalCalendars).toHaveBeenNthCalledWith(
      1,
      user,
      proof,
      undefined,
    );
    expect(discover).toHaveBeenCalledTimes(1);

    const created = await service.createCalendar(user, proof, 'New', roomId);
    expect(created.id).toBe('https://radicale.example/alice/new/');
    expect(createCalendar).toHaveBeenCalledTimes(1);
    expect(reconcilePersonalCalendars).toHaveBeenNthCalledWith(
      2,
      user,
      proof,
      'https://radicale.example/alice/new/',
    );
  });
});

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
import type { RoomCalendarPrincipalIdentityProvider } from '../service/RoomCalendarPrincipalIdentity';
import { MatrixReminderTransportBase } from './MatrixAppServiceReminderTransport';
import type { ReminderSchedulerRuntimeSource } from './RoomReminderScheduler';

export type MatrixBotAccountReminderTransportOptions = Readonly<{
  homeserverUrl: string;
  accessToken: string;
  principalIdentityProvider: RoomCalendarPrincipalIdentityProvider;
  matrixClient?: MatrixClient;
}>;

/** Ordinary Matrix Client-Server API transport for the authenticated bot account. */
export class MatrixBotAccountReminderTransport extends MatrixReminderTransportBase {
  constructor(
    options: MatrixBotAccountReminderTransportOptions,
    runtime: ReminderSchedulerRuntimeSource,
    fetchImpl: typeof fetch = fetch,
  ) {
    super(
      {
        mode: 'bot-account',
        homeserverUrl: options.homeserverUrl,
        bearerToken: options.accessToken,
        principalIdentityProvider: options.principalIdentityProvider,
        matrixClient: options.matrixClient,
      },
      runtime,
      fetchImpl,
    );
  }
}

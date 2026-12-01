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

import path from 'node:path';
import { PostgresRoomReminderStore } from '../reminder/PostgresRoomReminderStore';
import { AppserviceCryptoClient } from './AppserviceCryptoClient';
import { AppserviceCryptoDevice } from './AppserviceCryptoDevice';
import { AppserviceCryptoTransactions } from './AppserviceCryptoTransactions';
import { CryptoCompatibleMatrixClient } from './CryptoCompatibleMatrixClient';

export class AppserviceCryptoRuntime {
  private readonly device: AppserviceCryptoDevice;
  private readonly client: AppserviceCryptoClient;
  private starting?: Promise<{
    client: CryptoCompatibleMatrixClient;
    transactions: AppserviceCryptoTransactions;
  }>;
  constructor(
    homeserverUrl: string,
    userId: string,
    asToken: string,
    dataPath: string,
    private readonly reminderStore: PostgresRoomReminderStore,
  ) {
    this.device = new AppserviceCryptoDevice(
      homeserverUrl,
      userId,
      asToken,
      dataPath,
    );
    this.client = new AppserviceCryptoClient(this.device, homeserverUrl);
  }

  start(): Promise<{
    client: CryptoCompatibleMatrixClient;
    transactions: AppserviceCryptoTransactions;
  }> {
    this.starting ??= this.prepare();
    return this.starting;
  }

  private async prepare(): Promise<{
    client: CryptoCompatibleMatrixClient;
    transactions: AppserviceCryptoTransactions;
  }> {
    try {
      const deviceKey = path.basename(this.device.directory);
      const databaseHasState =
        await this.reminderStore.hasAppserviceCryptoState(deviceKey);
      const hasCredential = await this.device.hasStoredCredential();
      if (databaseHasState !== hasCredential) throw new Error();
      const client = await this.client.start();
      const credential = await this.device.credential();
      const store =
        await this.reminderStore.createAppserviceCryptoTransactionStore(
          deviceKey,
          credential.deviceId,
          this.device.isNew,
        );
      if (!client.crypto) throw new Error();
      return {
        client,
        transactions: new AppserviceCryptoTransactions(
          client.crypto,
          credential.userId,
          credential.deviceId,
          store,
        ),
      };
    } catch {
      throw new Error('Appservice crypto runtime unavailable');
    }
  }
}

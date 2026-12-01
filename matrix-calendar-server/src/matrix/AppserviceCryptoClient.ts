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
  RustSdkCryptoStorageProvider,
  SimpleFsStorageProvider,
} from 'matrix-bot-sdk';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { AppserviceCryptoDevice } from './AppserviceCryptoDevice';
import { CryptoCompatibleMatrixClient } from './CryptoCompatibleMatrixClient';

/** One persistent crypto machine for the selected appservice principal. */
export class AppserviceCryptoClient {
  private starting?: Promise<CryptoCompatibleMatrixClient>;
  constructor(
    private readonly device: AppserviceCryptoDevice,
    private readonly homeserverUrl: string,
  ) {}

  start(): Promise<CryptoCompatibleMatrixClient> {
    this.starting ??= this.prepare();
    return this.starting;
  }

  private async prepare(): Promise<CryptoCompatibleMatrixClient> {
    try {
      const credential = await this.device.credential();
      const cryptoPath = path.join(this.device.directory, 'crypto');
      if (!this.device.isNew) {
        for (const file of ['bot-sdk.sqlite', 'matrix-sdk-crypto.sqlite3']) {
          const info = await lstat(path.join(cryptoPath, file));
          if (!info.isFile() || info.size === 0) throw new Error();
        }
      }
      const cryptoStore = new RustSdkCryptoStorageProvider(cryptoPath);
      const storedDevice = await cryptoStore.getDeviceId();
      if (
        (!this.device.isNew && storedDevice !== credential.deviceId) ||
        (storedDevice && storedDevice !== credential.deviceId)
      )
        throw new Error();
      const storage = new SimpleFsStorageProvider(
        path.join(this.device.directory, 'client.json'),
      );
      const client = new CryptoCompatibleMatrixClient(
        this.homeserverUrl,
        credential.accessToken,
        storage,
        cryptoStore,
      );
      if (!client.crypto) throw new Error();
      await client.crypto.prepare(await client.getJoinedRooms());
      if (client.crypto.clientDeviceId !== credential.deviceId)
        throw new Error();
      return client;
    } catch {
      throw new Error('Appservice crypto client unavailable');
    }
  }
}

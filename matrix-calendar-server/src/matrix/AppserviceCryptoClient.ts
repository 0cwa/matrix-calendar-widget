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
  DeviceId,
  OlmMachine,
  UserId,
} from '@matrix-org/matrix-sdk-crypto-nodejs';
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

  start(allowUninitialized = false): Promise<CryptoCompatibleMatrixClient> {
    if (!this.starting) {
      const task = this.prepare(allowUninitialized);
      this.starting = task;
      void task.catch(() => {
        if (this.starting === task) this.starting = undefined;
      });
    }
    return this.starting;
  }

  private async prepare(
    allowUninitialized: boolean,
  ): Promise<CryptoCompatibleMatrixClient> {
    try {
      const credential = await this.device.credential();
      const cryptoPath = path.join(this.device.directory, 'crypto');
      const files = await Promise.all(
        ['bot-sdk.sqlite', 'matrix-sdk-crypto.sqlite3'].map(async (file) => {
          try {
            return await lstat(path.join(cryptoPath, file));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
              return undefined;
            throw error;
          }
        }),
      );
      // The SDK may create its metadata file before the Rust database exists.
      // Resume that partial stage only after proving the server has no device keys.
      const uninitialized = files[1] === undefined;
      if (uninitialized) {
        if (
          !allowUninitialized ||
          (files[0] && (!files[0].isFile() || files[0].size === 0))
        )
          throw new Error();
      } else if (files.some((file) => !file?.isFile() || file.size === 0)) {
        throw new Error();
      }
      const cryptoStore = new RustSdkCryptoStorageProvider(cryptoPath);
      const storedDevice = await cryptoStore.getDeviceId();
      if (
        (!uninitialized && storedDevice !== credential.deviceId) ||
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
      if (uninitialized) {
        const deviceKeys = await client.getUserDevices([credential.userId]);
        if (
          !publishedDeviceIsAbsent(
            deviceKeys,
            credential.userId,
            credential.deviceId,
          )
        )
          throw new Error();
      }
      if (!uninitialized) {
        const machine = await OlmMachine.initialize(
          new UserId(credential.userId),
          new DeviceId(credential.deviceId),
          cryptoStore.storagePath,
          '',
          cryptoStore.storageType,
        );
        try {
          const keys = machine.identityKeys;
          const localIdentity = {
            deviceEd25519: keys.ed25519.toBase64(),
            deviceCurve25519: keys.curve25519.toBase64(),
          };
          const published = await client.getUserDevices([credential.userId]);
          if (
            !matchesPublishedDeviceKeys(
              localIdentity,
              published,
              credential.userId,
              credential.deviceId,
            ) &&
            !(
              allowUninitialized &&
              publishedDeviceIsAbsent(
                published,
                credential.userId,
                credential.deviceId,
              )
            )
          )
            throw new Error();
        } finally {
          machine.close();
        }
      }
      if (!client.crypto) throw new Error();
      await client.crypto.prepare(await client.getJoinedRooms());
      if (client.crypto.clientDeviceId !== credential.deviceId)
        throw new Error();
      const identity = client.crypto as unknown as {
        deviceEd25519?: unknown;
        deviceCurve25519?: unknown;
      };
      const published = await client.getUserDevices([credential.userId]);
      if (
        !matchesPublishedDeviceKeys(
          identity,
          published,
          credential.userId,
          credential.deviceId,
        )
      )
        throw new Error();
      return client;
    } catch {
      throw new Error('Appservice crypto client unavailable');
    }
  }
}

/** Compare the SDK's locked-version public identity with the homeserver device. */
export function matchesPublishedDeviceKeys(
  identity: { deviceEd25519?: unknown; deviceCurve25519?: unknown },
  published: unknown,
  userId: string,
  deviceId: string,
): boolean {
  if (!published || typeof published !== 'object' || Array.isArray(published))
    return false;
  const result = published as {
    failures?: unknown;
    device_keys?: Record<
      string,
      Record<
        string,
        {
          user_id?: unknown;
          device_id?: unknown;
          keys?: Record<string, unknown>;
        }
      >
    >;
  };
  if (
    !result.failures ||
    typeof result.failures !== 'object' ||
    Array.isArray(result.failures) ||
    Object.keys(result.failures).length
  )
    return false;
  const device = result.device_keys?.[userId]?.[deviceId];
  return (
    typeof identity.deviceEd25519 === 'string' &&
    identity.deviceEd25519.length > 0 &&
    typeof identity.deviceCurve25519 === 'string' &&
    identity.deviceCurve25519.length > 0 &&
    device?.user_id === userId &&
    device.device_id === deviceId &&
    device.keys?.[`ed25519:${deviceId}`] === identity.deviceEd25519 &&
    device.keys?.[`curve25519:${deviceId}`] === identity.deviceCurve25519
  );
}

function publishedDeviceIsAbsent(
  published: unknown,
  userId: string,
  deviceId: string,
): boolean {
  if (!published || typeof published !== 'object' || Array.isArray(published))
    return false;
  const result = published as {
    failures?: unknown;
    device_keys?: Record<string, unknown>;
  };
  if (
    !result.failures ||
    typeof result.failures !== 'object' ||
    Array.isArray(result.failures) ||
    Object.keys(result.failures).length
  )
    return false;
  const devices = result.device_keys?.[userId];
  return (
    !!devices &&
    typeof devices === 'object' &&
    !Array.isArray(devices) &&
    !Object.prototype.hasOwnProperty.call(devices, deviceId)
  );
}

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
import { RustSdkCryptoStorageProvider } from 'matrix-bot-sdk';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AppserviceCryptoClient,
  matchesPublishedDeviceKeys,
} from './AppserviceCryptoClient';
import type { AppserviceCryptoDevice } from './AppserviceCryptoDevice';
import { CryptoCompatibleMatrixClient } from './CryptoCompatibleMatrixClient';

describe('AppserviceCryptoClient', () => {
  it('requires both locally stored identity keys to match the homeserver device', () => {
    const identity = { deviceEd25519: 'ed-key', deviceCurve25519: 'curve-key' };
    const device = {
      user_id: '@service:example.test',
      device_id: 'DEVICE',
      keys: { 'ed25519:DEVICE': 'ed-key', 'curve25519:DEVICE': 'curve-key' },
    };
    const published = {
      failures: {},
      device_keys: { '@service:example.test': { DEVICE: device } },
    };
    expect(
      matchesPublishedDeviceKeys(
        identity,
        published,
        '@service:example.test',
        'DEVICE',
      ),
    ).toBe(true);
    expect(
      matchesPublishedDeviceKeys(
        { ...identity, deviceCurve25519: 'other' },
        published,
        '@service:example.test',
        'DEVICE',
      ),
    ).toBe(false);
    expect(
      matchesPublishedDeviceKeys(
        { ...identity, deviceEd25519: 'other' },
        published,
        '@service:example.test',
        'DEVICE',
      ),
    ).toBe(false);
    expect(
      matchesPublishedDeviceKeys(
        identity,
        { ...published, failures: { 'example.test': {} } },
        '@service:example.test',
        'DEVICE',
      ),
    ).toBe(false);
  });
  it('rejects mismatched persisted identity before SDK preparation or key upload', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-identity-'),
    );
    const query = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getUserDevices')
      .mockResolvedValue({
        failures: {},
        device_keys: {
          '@service:example.test': {
            DEVICE: {
              user_id: '@service:example.test',
              device_id: 'DEVICE',
              keys: {
                'ed25519:DEVICE': 'different',
                'curve25519:DEVICE': 'different',
              },
            },
          },
        },
      } as never);
    const rooms = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getJoinedRooms')
      .mockRejectedValue(new Error('stopped after identity check'));
    try {
      const cryptoPath = path.join(directory, 'crypto');
      await mkdir(cryptoPath);
      const storage = new RustSdkCryptoStorageProvider(cryptoPath);
      await storage.setDeviceId('DEVICE');
      const machine = await OlmMachine.initialize(
        new UserId('@service:example.test'),
        new DeviceId('DEVICE'),
        storage.storagePath,
        '',
        storage.storageType,
      );
      machine.close();
      const device = {
        directory,
        credential: async () => ({
          userId: '@service:example.test',
          deviceId: 'DEVICE',
          accessToken: 'secret',
        }),
      } as unknown as AppserviceCryptoDevice;
      await expect(
        new AppserviceCryptoClient(
          device,
          'https://matrix.example.test',
        ).start(),
      ).rejects.toThrow('Appservice crypto client unavailable');
      expect(query).toHaveBeenCalledTimes(1);
      expect(rooms).not.toHaveBeenCalled();
      query.mockResolvedValue({
        failures: {},
        device_keys: { '@service:example.test': {} },
      } as never);
      await expect(
        new AppserviceCryptoClient(device, 'https://matrix.example.test').start(
          false,
        ),
      ).rejects.toThrow();
      expect(rooms).not.toHaveBeenCalled();
      await expect(
        new AppserviceCryptoClient(device, 'https://matrix.example.test').start(
          true,
        ),
      ).rejects.toThrow();
      expect(rooms).toHaveBeenCalledTimes(1);
      query.mockResolvedValue({
        failures: {},
        device_keys: { '@service:example.test': { DEVICE: null } },
      } as never);
      await expect(
        new AppserviceCryptoClient(device, 'https://matrix.example.test').start(
          true,
        ),
      ).rejects.toThrow();
      expect(rooms).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
      rooms.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('retries a failed first SDK key upload using the same persisted identity', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-upload-'),
    );
    const userId = '@service:example.test';
    let uploaded: unknown;
    let firstKeys: unknown;
    let failed = false;
    const query = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getUserDevices')
      .mockImplementation(
        async () =>
          ({
            failures: {},
            device_keys: { [userId]: uploaded ? { DEVICE: uploaded } : {} },
          }) as never,
      );
    const rooms = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getJoinedRooms')
      .mockResolvedValue([]);
    const getUser = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getUserId')
      .mockResolvedValue(userId);
    const whoami = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getWhoAmI')
      .mockResolvedValue({ user_id: userId, device_id: 'DEVICE' } as never);
    const request = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'doRequest')
      .mockImplementation(async (_method, url, _query, body) => {
        if (url === '/_matrix/client/v3/keys/upload') {
          if (!failed) {
            firstKeys = (body as { device_keys?: { keys?: unknown } })
              .device_keys?.keys;
            failed = true;
            throw new Error('synthetic upload failure');
          }
          uploaded = (body as { device_keys?: unknown }).device_keys;
          return { one_time_key_counts: { signed_curve25519: 0 } };
        }
        if (url === '/_matrix/client/v3/keys/query')
          return { device_keys: {}, failures: {} };
        throw new Error('unexpected request');
      });
    try {
      await mkdir(path.join(directory, 'crypto'));
      const device = {
        directory,
        credential: async () => ({
          userId,
          deviceId: 'DEVICE',
          accessToken: 'secret',
        }),
      } as unknown as AppserviceCryptoDevice;
      const client = new AppserviceCryptoClient(
        device,
        'https://matrix.example.test',
      );
      await expect(client.start(true)).rejects.toThrow(
        'Appservice crypto client unavailable',
      );
      expect(
        (
          await stat(
            path.join(directory, 'crypto', 'matrix-sdk-crypto.sqlite3'),
          )
        ).isFile(),
      ).toBe(true);
      const second = await client.start(true);
      expect(second.crypto?.clientDeviceId).toBe('DEVICE');
      expect(uploaded).toBeDefined();
      expect((uploaded as { keys?: unknown }).keys).toEqual(firstKeys);
    } finally {
      query.mockRestore();
      rooms.mockRestore();
      getUser.mockRestore();
      whoami.mockRestore();
      request.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('refuses a missing or empty crypto database for an existing device', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-client-'),
    );
    try {
      await mkdir(path.join(directory, 'crypto'));
      await writeFile(path.join(directory, 'crypto', 'bot-sdk.sqlite'), '{}');
      await writeFile(
        path.join(directory, 'crypto', 'matrix-sdk-crypto.sqlite3'),
        '',
      );
      const device = {
        directory,
        isNew: false,
        credential: async () => ({
          userId: '@service:example.test',
          deviceId: 'DEVICE',
          accessToken: 'secret',
        }),
      } as unknown as AppserviceCryptoDevice;
      await expect(
        new AppserviceCryptoClient(
          device,
          'https://matrix.example.test',
        ).start(),
      ).rejects.toThrow('Appservice crypto client unavailable');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('retries a transient start and refuses to replace keys already on the server', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-client-'),
    );
    const query = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getUserDevices')
      .mockResolvedValue({
        failures: {},
        device_keys: {
          '@service:example.test': {
            DEVICE: {
              device_id: 'DEVICE',
              keys: { 'curve25519:DEVICE': 'existing' },
            },
          },
        },
      } as never);
    try {
      await mkdir(path.join(directory, 'crypto'));
      const device = {
        directory,
        credential: async () => ({
          userId: '@service:example.test',
          deviceId: 'DEVICE',
          accessToken: 'secret',
        }),
      } as unknown as AppserviceCryptoDevice;
      const client = new AppserviceCryptoClient(
        device,
        'https://matrix.example.test',
      );
      await expect(client.start(false)).rejects.toThrow(
        'Appservice crypto client unavailable',
      );
      await expect(client.start(true)).rejects.toThrow(
        'Appservice crypto client unavailable',
      );
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('resumes a real partial SDK store after a transient key-query failure', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-client-'),
    );
    const query = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getUserDevices')
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValue({
        failures: {},
        device_keys: { '@service:example.test': {} },
      } as never);
    const rooms = jest
      .spyOn(CryptoCompatibleMatrixClient.prototype, 'getJoinedRooms')
      .mockRejectedValue(new Error('stop after key check'));
    try {
      await mkdir(path.join(directory, 'crypto'));
      const device = {
        directory,
        credential: async () => ({
          userId: '@service:example.test',
          deviceId: 'DEVICE',
          accessToken: 'secret',
        }),
      } as unknown as AppserviceCryptoDevice;
      const client = new AppserviceCryptoClient(
        device,
        'https://matrix.example.test',
      );
      await expect(client.start(true)).rejects.toThrow(
        'Appservice crypto client unavailable',
      );
      expect(
        (await stat(path.join(directory, 'crypto', 'bot-sdk.sqlite'))).isFile(),
      ).toBe(true);
      await expect(client.start(true)).rejects.toThrow(
        'Appservice crypto client unavailable',
      );
      expect(query).toHaveBeenCalledTimes(2);
      expect(rooms).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
      rooms.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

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

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PostgresRoomReminderStore } from '../reminder/PostgresRoomReminderStore';
import { AppserviceCryptoClient } from './AppserviceCryptoClient';
import { AppserviceCryptoDevice } from './AppserviceCryptoDevice';
import { AppserviceCryptoRuntime } from './AppserviceCryptoRuntime';
import type { CryptoCompatibleMatrixClient } from './CryptoCompatibleMatrixClient';

describe('AppserviceCryptoRuntime', () => {
  it('does not log in or create a replacement device when persisted files are missing', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-runtime-'),
    );
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    try {
      const store = {
        beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
        finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
        getAppserviceCryptoDeviceId: jest.fn().mockResolvedValue('DEVICE'),
      } as unknown as PostgresRoomReminderStore;
      const runtime = new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        '@service:example.test',
        'service-token',
        directory,
        store,
      );
      await expect(runtime.start()).rejects.toThrow(
        'Appservice crypto runtime unavailable',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('retries after a transient database error without initiating login', async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), 'appservice-runtime-'),
    );
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock;
    const getDevice = jest
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue('DEVICE');
    try {
      const store = {
        beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
        finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
        getAppserviceCryptoDeviceId: getDevice,
      } as unknown as PostgresRoomReminderStore;
      const runtime = new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        '@service:example.test',
        'service-token',
        directory,
        store,
      );
      await expect(runtime.start()).rejects.toThrow(
        'Appservice crypto runtime unavailable',
      );
      await expect(runtime.start()).rejects.toThrow(
        'Appservice crypto runtime unavailable',
      );
      expect(getDevice).toHaveBeenCalledTimes(2);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('resumes pending enrollment after credentials survive a restart', async () => {
    const credential = {
      userId: '@service:example.test',
      deviceId: 'DEVICE',
      accessToken: 'secret',
    };
    jest
      .spyOn(AppserviceCryptoDevice.prototype, 'hasStoredCredential')
      .mockResolvedValue(true);
    jest
      .spyOn(AppserviceCryptoDevice.prototype, 'credential')
      .mockResolvedValue(credential);
    const client = { crypto: {} } as CryptoCompatibleMatrixClient;
    const start = jest
      .spyOn(AppserviceCryptoClient.prototype, 'start')
      .mockResolvedValue(client);
    const activate = jest.fn().mockResolvedValue(undefined);
    const store = {
      beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      getAppserviceCryptoDeviceId: jest.fn().mockResolvedValue(''),
      activateAppserviceCryptoDevice: activate,
      createAppserviceCryptoTransactionStore: jest.fn().mockResolvedValue({}),
    } as unknown as PostgresRoomReminderStore;
    try {
      const runtime = new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        credential.userId,
        'service-token',
        '/unused',
        store,
      );
      await expect(runtime.start()).resolves.toMatchObject({ client });
      expect(start).toHaveBeenCalledWith(true);
      expect(activate).toHaveBeenCalledWith(expect.any(String), 'DEVICE');
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('does not repeat an ambiguous login after enrollment was reserved', async () => {
    const hasCredential = jest
      .spyOn(AppserviceCryptoDevice.prototype, 'hasStoredCredential')
      .mockResolvedValue(false);
    const login = jest
      .spyOn(AppserviceCryptoDevice.prototype, 'credential')
      .mockRejectedValue(new Error('connection lost'));
    const reserve = jest.fn().mockResolvedValue(undefined);
    const store = {
      beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      getAppserviceCryptoDeviceId: jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValue(''),
      reserveAppserviceCryptoDevice: reserve,
    } as unknown as PostgresRoomReminderStore;
    try {
      const runtime = new AppserviceCryptoRuntime(
        'https://matrix.example.test',
        '@service:example.test',
        'service-token',
        '/unused',
        store,
      );
      await expect(runtime.start()).rejects.toThrow();
      await expect(runtime.start()).rejects.toThrow();
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(login).toHaveBeenCalledTimes(1);
      expect(hasCredential).toHaveBeenCalledTimes(2);
    } finally {
      jest.restoreAllMocks();
    }
  });
  it('blocks sends until every rejected ingress transaction is retried', async () => {
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {} as PostgresRoomReminderStore,
    );
    (runtime as unknown as { recoveryRequired: boolean }).recoveryRequired =
      false;
    runtime.beginIngress();
    expect(runtime.isIngressHealthy()).toBe(false);
    runtime.endIngress();
    runtime.rejectIngress('first', 1);
    runtime.rejectIngress('second', 2);
    expect(runtime.isIngressHealthy()).toBe(false);
    runtime.confirmIngress('first');
    expect(runtime.isIngressHealthy()).toBe(false);
    runtime.confirmIngress('second');
    expect(runtime.isIngressHealthy()).toBe(true);
  });

  it('fails closed if too many distinct ingress rejections prevent tracking', () => {
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {} as PostgresRoomReminderStore,
    );
    for (let index = 0; index < 129; index++)
      runtime.rejectIngress(`transaction-${index}`, index);
    for (let index = 0; index < 129; index++)
      runtime.confirmIngress(`transaction-${index}`);
    expect(runtime.isIngressHealthy()).toBe(false);
  });
  it('keeps the oldest rejected transaction ahead of later retries', async () => {
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {} as PostgresRoomReminderStore,
    );
    (runtime as unknown as { recoveryRequired: boolean }).recoveryRequired =
      false;
    runtime.rejectIngress('B', 33);
    runtime.rejectIngress('C', 34);
    expect(runtime.canProcessIngress('earlier', 32)).toBe(true);
    expect(runtime.canAdmitIngress('C')).toBe(false);
    expect(runtime.canAdmitIngress('B')).toBe(true);
    runtime.confirmIngress('B');
    expect(runtime.canAdmitIngress('C')).toBe(true);
  });

  it('requires reconciliation after an unclean restart and orders its oldest transaction first', async () => {
    const store = {
      beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      beginAppserviceCryptoIngressSession: jest.fn().mockResolvedValue(false),
      canRecoverAppserviceCryptoIngress: jest.fn().mockResolvedValue(true),
    } as unknown as PostgresRoomReminderStore;
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      store,
    );
    await runtime.initializeIngressFence();
    runtime.rejectIngress('C', 0);
    expect(await runtime.recoverAfterUnclean(null)).toBe(false);
    expect(await runtime.recoverAfterUnclean('B')).toBe(true);
    expect(runtime.canAdmitIngress('C')).toBe(false);
    expect(runtime.canAdmitIngress('B')).toBe(true);
    runtime.confirmIngress('B');
    expect(runtime.canAdmitIngress('C')).toBe(false);
    expect(await runtime.recoverAfterUnclean('C')).toBe(true);
    expect(runtime.canAdmitIngress('C')).toBe(true);
    runtime.confirmIngress('C');
    expect(await runtime.recoverAfterUnclean(null)).toBe(true);
  });

  it('refuses recovery of an ambiguous crypto update', async () => {
    const store = {
      beginAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      finishAppserviceCryptoSend: jest.fn().mockResolvedValue(undefined),
      beginAppserviceCryptoIngressSession: jest.fn().mockResolvedValue(false),
      canRecoverAppserviceCryptoIngress: jest.fn().mockResolvedValue(false),
    } as unknown as PostgresRoomReminderStore;
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      store,
    );
    await runtime.initializeIngressFence();
    expect(await runtime.recoverAfterUnclean('B')).toBe(false);
    expect(runtime.canAdmitIngress('B')).toBe(false);
  });

  it('holds delivery on every new runtime until an operator releases a fresh, healthy stream', async () => {
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {} as PostgresRoomReminderStore,
    );
    (runtime as unknown as { recoveryRequired: boolean }).recoveryRequired =
      false;
    const transactions = {
      hasReceivedTransaction: jest.fn().mockReturnValue(false),
    };
    jest.spyOn(runtime, 'start').mockResolvedValue({ transactions } as never);
    expect(runtime.isDeliveryReleased()).toBe(false);
    expect(await runtime.releaseAfterCatchup()).toBe(false);
    transactions.hasReceivedTransaction.mockReturnValue(true);
    expect(await runtime.releaseAfterCatchup()).toBe(true);
    expect(runtime.isDeliveryReleased()).toBe(true);
    runtime.rejectIngress('failed', 1);
    expect(runtime.isDeliveryReleased()).toBe(false);
    runtime.confirmIngress('failed');
    expect(runtime.isDeliveryReleased()).toBe(false);
    expect(await runtime.releaseAfterCatchup()).toBe(true);
    const restarted = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {} as PostgresRoomReminderStore,
    );
    expect(restarted.isDeliveryReleased()).toBe(false);
  });
});

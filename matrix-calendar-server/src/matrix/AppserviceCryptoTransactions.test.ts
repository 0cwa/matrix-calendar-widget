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
  AppserviceCryptoTransactions,
  AppserviceCryptoTransactionStore,
} from './AppserviceCryptoTransactions';

describe('AppserviceCryptoTransactions', () => {
  const user = '@service:example.test';
  const completed = new Set<string>();
  const crypto = {
    updateSyncData: jest.fn(async () => undefined),
    onRoomEvent: jest.fn(async () => undefined),
  };
  const store: AppserviceCryptoTransactionStore = {
    isComplete: jest.fn(async (id) => completed.has(id)),
    begin: jest.fn(async () => undefined),
    loadKeyState: jest.fn(async () => ({ counts: {}, fallback: [] })),
    complete: jest.fn(async (id) => {
      completed.add(id);
    }),
  };
  beforeEach(() => {
    completed.clear();
    jest.clearAllMocks();
    crypto.updateSyncData.mockResolvedValue(undefined);
    crypto.onRoomEvent.mockResolvedValue(undefined);
    (store.isComplete as jest.Mock).mockImplementation(async (id: string) =>
      completed.has(id),
    );
    (store.begin as jest.Mock).mockResolvedValue(undefined);
    (store.loadKeyState as jest.Mock).mockResolvedValue({
      counts: {},
      fallback: [],
    });
    (store.complete as jest.Mock).mockImplementation(async (id: string) => {
      completed.add(id);
    });
  });

  it('applies device-list-only updates and ignores completed transaction retries', async () => {
    const processor = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    const transaction = {
      events: [],
      'org.matrix.msc3202.device_lists': {
        changed: ['@member:example.test'],
        left: ['@former:example.test'],
      },
    };
    await processor.process('1', transaction);
    await processor.process('1', transaction);
    expect(crypto.updateSyncData).toHaveBeenCalledTimes(1);
    expect(crypto.updateSyncData).toHaveBeenCalledWith(
      [],
      {},
      [],
      ['@member:example.test'],
      ['@former:example.test'],
    );
    expect(store.complete).toHaveBeenCalledTimes(1);
  });

  it('does not use a completed replay as a new-process readiness signal', async () => {
    completed.add('old');
    const processor = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    await processor.process('old', { events: [] });
    expect(processor.hasReceivedTransaction()).toBe(false);
    await processor.process('new', { events: [] });
    expect(processor.hasReceivedTransaction()).toBe(true);
  });

  it('serializes crypto transactions with outgoing encryption', async () => {
    const processor = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = processor.runExclusive(() => blocked);
    const second = processor.process('2', { events: [] });
    await Promise.resolve();
    expect(crypto.updateSyncData).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second]);
    expect(crypto.updateSyncData).toHaveBeenCalledTimes(1);
  });

  it('does not replay a crypto update if durable completion fails', async () => {
    let inflight = false;
    (store.begin as jest.Mock).mockImplementation(async () => {
      if (inflight) throw new Error('recovery required');
      inflight = true;
    });
    (store.complete as jest.Mock).mockRejectedValue(
      new Error('database unavailable'),
    );
    const processor = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    await expect(
      processor.process('interrupted', { events: [] }),
    ).rejects.toThrow();
    const restarted = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    await expect(
      restarted.process('interrupted', { events: [] }),
    ).rejects.toThrow();
    expect(crypto.updateSyncData).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge a failed crypto update', async () => {
    const processor = new AppserviceCryptoTransactions(
      crypto,
      user,
      'DEVICE',
      store,
    );
    crypto.updateSyncData.mockRejectedValueOnce(new Error('failure'));
    await expect(processor.process('3', { events: [] })).rejects.toThrow();
    expect(store.complete).not.toHaveBeenCalled();
    await expect(processor.runExclusive(async () => undefined)).rejects.toThrow(
      'Crypto transaction pending retry',
    );
    await expect(processor.process('4', { events: [] })).rejects.toThrow(
      'Crypto transaction pending retry',
    );
    await processor.process('3', { events: [] });
    expect(store.complete).toHaveBeenCalledTimes(1);
  });
});

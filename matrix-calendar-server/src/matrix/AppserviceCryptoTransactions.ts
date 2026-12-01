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

import type { CryptoClient } from 'matrix-bot-sdk';

type SyncArgs = Parameters<CryptoClient['updateSyncData']>;
export interface AppserviceCryptoTransactionStore {
  isComplete(id: string): Promise<boolean>;
  begin(id: string): Promise<void>;
  loadKeyState(): Promise<{ counts: SyncArgs[1]; fallback: SyncArgs[2] }>;
  complete(
    id: string,
    counts: SyncArgs[1],
    fallback: SyncArgs[2],
  ): Promise<void>;
}

/** Serializes homeserver updates and outgoing encryption on one crypto machine. */
export class AppserviceCryptoTransactions {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private blockedTransaction?: string;
  private receivedTransaction = false;

  isIdle(): boolean {
    return this.pending === 0;
  }

  hasReceivedTransaction(): boolean {
    return this.receivedTransaction && !this.blockedTransaction;
  }
  constructor(
    private readonly crypto: Pick<
      CryptoClient,
      'updateSyncData' | 'onRoomEvent'
    >,
    private readonly userId: string,
    private readonly deviceId: string,
    private readonly store: AppserviceCryptoTransactionStore,
  ) {}

  runExclusive<T>(action: () => Promise<T>): Promise<T> {
    return this.enqueue(action);
  }

  private enqueue<T>(
    action: () => Promise<T>,
    transactionId?: string,
  ): Promise<T> {
    if (this.pending >= 32)
      return Promise.reject(new Error('Crypto queue full'));
    this.pending++;
    const result = this.tail.then(() => {
      if (
        this.blockedTransaction &&
        this.blockedTransaction !== transactionId
      ) {
        throw new Error('Crypto transaction pending retry');
      }
      return action();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result.finally(() => {
      this.pending--;
    });
  }

  async refreshDeviceLists(users: string[]): Promise<void> {
    const previous = await this.store.loadKeyState();
    await this.crypto.updateSyncData(
      [],
      previous.counts,
      previous.fallback,
      users,
      [],
    );
  }

  process(id: string, value: unknown): Promise<void> {
    return this.enqueue(async () => {
      try {
        const transaction = parseTransaction(
          id,
          value,
          this.userId,
          this.deviceId,
        );
        if (await this.store.isComplete(id)) {
          this.blockedTransaction = undefined;
          return;
        }
        await this.store.begin(id);
        const previous = await this.store.loadKeyState();
        const counts = transaction.counts ?? previous.counts;
        const fallback = transaction.fallback ?? previous.fallback;
        await this.crypto.updateSyncData(
          transaction.toDevice,
          counts,
          fallback,
          transaction.changed,
          transaction.removed,
        );
        for (const event of transaction.events) {
          await this.crypto.onRoomEvent(event.room_id, event);
        }
        await this.store.complete(id, counts, fallback);
        this.blockedTransaction = undefined;
        this.receivedTransaction = true;
      } catch (error) {
        this.blockedTransaction = id;
        throw error;
      }
    }, id);
  }
}

type Transaction = {
  toDevice: SyncArgs[0];
  counts?: SyncArgs[1];
  fallback?: SyncArgs[2];
  changed: string[];
  removed: string[];
  events: Array<Record<string, unknown> & { room_id: string }>;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function strings(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 20000 ||
    value.some((v) => typeof v !== 'string' || v.length > 255)
  )
    throw new Error('Invalid crypto transaction');
  return value;
}
function parseTransaction(
  id: string,
  value: unknown,
  userId: string,
  deviceId: string,
): Transaction {
  const root = object(value);
  if (
    !root ||
    !id ||
    id.length > 255 ||
    !Array.isArray(root.events) ||
    root.events.length > 20000
  )
    throw new Error('Invalid crypto transaction');
  const events = root.events.map(object);
  if (
    events.some(
      (e) =>
        !e ||
        typeof e.room_id !== 'string' ||
        e.room_id.length > 255 ||
        typeof e.type !== 'string',
    )
  )
    throw new Error('Invalid crypto transaction');
  const deviceLists = object(root['org.matrix.msc3202.device_lists']);
  if (root['org.matrix.msc3202.device_lists'] !== undefined && !deviceLists)
    throw new Error('Invalid crypto transaction');
  const rawMessages = root['de.sorunome.msc2409.to_device'];
  if (
    rawMessages !== undefined &&
    (!Array.isArray(rawMessages) || rawMessages.length > 20000)
  )
    throw new Error('Invalid crypto transaction');
  const messages = (rawMessages ?? []) as unknown[];
  if (messages.some((m) => !object(m)))
    throw new Error('Invalid crypto transaction');
  const toDevice = messages.filter((m) => {
    const e = object(m)!;
    return e.to_user_id === userId && e.to_device_id === deviceId;
  }) as SyncArgs[0];
  const countRoot =
    root['org.matrix.msc3202.device_one_time_keys_count'] ??
    root['org.matrix.msc3202.device_one_time_key_counts'];
  const counts =
    countRoot === undefined
      ? undefined
      : object(object(object(countRoot)?.[userId])?.[deviceId]);
  if (countRoot !== undefined && !object(countRoot))
    throw new Error('Invalid crypto transaction');
  if (
    counts &&
    Object.values(counts).some(
      (v) => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0,
    )
  )
    throw new Error('Invalid crypto transaction');
  const fallbackRoot =
    root['org.matrix.msc3202.device_unused_fallback_key_types'];
  if (fallbackRoot !== undefined && !object(fallbackRoot))
    throw new Error('Invalid crypto transaction');
  const fallbackValue = object(object(fallbackRoot)?.[userId])?.[deviceId];
  const fallback =
    fallbackValue === undefined
      ? undefined
      : (strings(fallbackValue) as SyncArgs[2]);
  return {
    toDevice,
    counts: counts as SyncArgs[1] | undefined,
    fallback,
    changed: strings(deviceLists?.changed),
    removed: strings(deviceLists?.left ?? deviceLists?.removed),
    events: events as Transaction['events'],
  };
}

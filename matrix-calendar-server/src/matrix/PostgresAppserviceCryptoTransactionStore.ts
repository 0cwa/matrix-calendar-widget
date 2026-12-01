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
import { createHash } from 'node:crypto';
import type { Sql } from 'postgres';
import type { AppserviceCryptoTransactionStore } from './AppserviceCryptoTransactions';

type SyncArgs = Parameters<CryptoClient['updateSyncData']>;

/** Shares the reminder database and its single-replica coordination boundary. */
export class PostgresAppserviceCryptoTransactionStore implements AppserviceCryptoTransactionStore {
  constructor(
    private readonly sql: Sql,
    private readonly deviceKey: string,
    private readonly deviceId: string,
    private readonly ownerId: string,
  ) {
    if (
      !/^[a-f0-9]{64}$/u.test(deviceKey) ||
      !deviceId ||
      deviceId.length > 255
    )
      throw new Error('Invalid crypto device');
  }

  async initialize(isNew: boolean): Promise<void> {
    if (isNew) {
      const rows = await this
        .sql`INSERT INTO matrix_calendar.appservice_crypto_devices (device_key, device_id)
        VALUES (${this.deviceKey}, ${this.deviceId}) ON CONFLICT DO NOTHING RETURNING device_key`;
      if (rows.length !== 1)
        throw new Error('Appservice crypto state already exists');
    } else {
      const rows = await this
        .sql`SELECT device_id FROM matrix_calendar.appservice_crypto_devices WHERE device_key = ${this.deviceKey}`;
      if (rows.length !== 1 || rows[0].device_id !== this.deviceId)
        throw new Error('Appservice crypto state unavailable');
    }
  }

  async isComplete(id: string): Promise<boolean> {
    const rows = await this
      .sql`SELECT 1 FROM matrix_calendar.appservice_crypto_transactions WHERE device_key = ${this.deviceKey} AND transaction_hash = ${hash(id)}`;
    return rows.length === 1;
  }

  async begin(id: string): Promise<void> {
    const rows = await this
      .sql`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET inflight_hash = ${hash(id)} WHERE device_key = ${this.deviceKey} AND dirty = true AND owner_id = ${this.ownerId} AND inflight_hash IS NULL RETURNING device_key`;
    if (rows.length !== 1)
      throw new Error('Appservice crypto update requires recovery');
  }

  async loadKeyState(): Promise<{
    counts: SyncArgs[1];
    fallback: SyncArgs[2];
  }> {
    const rows = await this
      .sql`SELECT counts, fallback FROM matrix_calendar.appservice_crypto_devices WHERE device_key = ${this.deviceKey} AND device_id = ${this.deviceId}`;
    if (rows.length !== 1 || !validKeyState(rows[0].counts, rows[0].fallback))
      throw new Error('Invalid appservice crypto state');
    return {
      counts: rows[0].counts as SyncArgs[1],
      fallback: rows[0].fallback as SyncArgs[2],
    };
  }

  async complete(
    id: string,
    counts: SyncArgs[1],
    fallback: SyncArgs[2],
  ): Promise<void> {
    if (!validKeyState(counts, fallback))
      throw new Error('Invalid appservice crypto state');
    await this.sql.begin(async (transaction) => {
      const updated =
        await transaction`UPDATE matrix_calendar.appservice_crypto_devices SET counts = ${transaction.json(counts)}, fallback = ${transaction.json(fallback)} WHERE device_key = ${this.deviceKey} AND device_id = ${this.deviceId} RETURNING device_key`;
      if (updated.length !== 1)
        throw new Error('Appservice crypto state unavailable');
      const fence =
        await transaction`UPDATE matrix_calendar.appservice_crypto_ingress_sessions SET inflight_hash = NULL WHERE device_key = ${this.deviceKey} AND dirty = true AND owner_id = ${this.ownerId} AND inflight_hash = ${hash(id)} RETURNING device_key`;
      if (fence.length !== 1)
        throw new Error('Appservice crypto update requires recovery');
      await transaction`INSERT INTO matrix_calendar.appservice_crypto_transactions (device_key, transaction_hash) VALUES (${this.deviceKey}, ${hash(id)}) ON CONFLICT DO NOTHING`;
    });
  }
}

function hash(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}
function validKeyState(counts: unknown, fallback: unknown): boolean {
  return (
    !!counts &&
    typeof counts === 'object' &&
    !Array.isArray(counts) &&
    Object.values(counts).every(
      (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0,
    ) &&
    Array.isArray(fallback) &&
    fallback.every((v) => typeof v === 'string')
  );
}

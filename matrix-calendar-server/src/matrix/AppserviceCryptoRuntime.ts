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
  private readonly rejectedIngress = new Map<string, number>();
  private ingressOverflow = false;
  private pendingIngress = 0;
  private deliveryReleased = false;

  isDeliveryReleased(): boolean {
    return this.deliveryReleased;
  }

  async releaseAfterCatchup(): Promise<boolean> {
    const { transactions } = await this.start();
    if (!this.isIngressHealthy() || !transactions.hasReceivedTransaction())
      return false;
    this.deliveryReleased = true;
    return true;
  }

  beginIngress(): void {
    this.pendingIngress++;
  }
  endIngress(): void {
    this.pendingIngress--;
  }

  rejectIngress(id: string, sequence: number): void {
    this.deliveryReleased = false;
    const existing = this.rejectedIngress.get(id);
    if (existing !== undefined)
      this.rejectedIngress.set(id, Math.min(existing, sequence));
    else if (this.rejectedIngress.size >= 128) this.ingressOverflow = true;
    else this.rejectedIngress.set(id, sequence);
  }

  canAdmitIngress(id: string): boolean {
    if (this.ingressOverflow) return false;
    const first = this.firstRejected();
    return !first || first.id === id;
  }

  canProcessIngress(id: string, sequence: number): boolean {
    if (this.ingressOverflow) return false;
    const first = this.firstRejected();
    return !first || first.id === id || sequence < first.sequence;
  }

  confirmIngress(id: string): void {
    this.rejectedIngress.delete(id);
  }

  private firstRejected(): { id: string; sequence: number } | undefined {
    let first: { id: string; sequence: number } | undefined;
    for (const [id, sequence] of this.rejectedIngress) {
      if (!first || sequence < first.sequence) first = { id, sequence };
    }
    return first;
  }

  isIngressHealthy(): boolean {
    return (
      !this.ingressOverflow &&
      this.pendingIngress === 0 &&
      this.rejectedIngress.size === 0
    );
  }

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
    if (!this.starting) {
      const task = this.prepare();
      this.starting = task;
      void task.catch(() => {
        if (this.starting === task) this.starting = undefined;
      });
    }
    return this.starting;
  }

  private async prepare(): Promise<{
    client: CryptoCompatibleMatrixClient;
    transactions: AppserviceCryptoTransactions;
  }> {
    try {
      const deviceKey = path.basename(this.device.directory);
      const storedDeviceId =
        await this.reminderStore.getAppserviceCryptoDeviceId(deviceKey);
      const hasCredential = await this.device.hasStoredCredential();
      let allowEnrollment = false;
      if (storedDeviceId === undefined) {
        if (hasCredential) throw new Error();
        await this.reminderStore.reserveAppserviceCryptoDevice(deviceKey);
        allowEnrollment = true;
      } else if (!hasCredential) {
        // The remote login may have succeeded before a crash; never repeat it blindly.
        throw new Error();
      }
      const credential = await this.device.credential(allowEnrollment);
      if (storedDeviceId && storedDeviceId !== credential.deviceId)
        throw new Error();
      const pending = storedDeviceId === undefined || storedDeviceId === '';
      const client = await this.client.start(pending);
      if (pending)
        await this.reminderStore.activateAppserviceCryptoDevice(
          deviceKey,
          credential.deviceId,
        );
      const store =
        await this.reminderStore.createAppserviceCryptoTransactionStore(
          deviceKey,
          credential.deviceId,
          false,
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

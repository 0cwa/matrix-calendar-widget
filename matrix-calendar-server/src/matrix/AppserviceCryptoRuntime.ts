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
  private fenceOpened = false;
  private recoveryRequired = true;
  private reconciling = false;
  private recoveryTransaction?: string;
  private shuttingDown = false;
  private preparedTransactions?: AppserviceCryptoTransactions;
  private finishing?: Promise<void>;

  async initializeIngressFence(): Promise<void> {
    this.fenceOpened =
      await this.reminderStore.beginAppserviceCryptoIngressSession(
        path.basename(this.device.directory),
      );
    this.recoveryRequired = !this.fenceOpened;
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    this.deliveryReleased = false;
  }

  onApplicationShutdown(): Promise<void> {
    if (!this.finishing) this.finishing = this.finishIngress();
    return this.finishing;
  }

  private async finishIngress(): Promise<void> {
    if (
      !this.fenceOpened ||
      this.recoveryRequired ||
      this.reconciling ||
      this.pendingIngress ||
      this.rejectedIngress.size ||
      this.ingressOverflow ||
      (this.starting &&
        (!this.preparedTransactions || !this.preparedTransactions.isIdle()))
    )
      return;
    try {
      await this.reminderStore.endAppserviceCryptoIngressSession(
        path.basename(this.device.directory),
      );
    } catch {
      /* Leave the durable fence dirty if the database is unavailable. */
    }
  }

  async beginSend(): Promise<void> {
    if (!this.isIngressHealthy() || !this.deliveryReleased)
      throw new Error('Crypto ingress unavailable');
    await this.reminderStore.beginAppserviceCryptoSend(
      path.basename(this.device.directory),
    );
  }

  async finishSend(): Promise<void> {
    await this.reminderStore.finishAppserviceCryptoSend(
      path.basename(this.device.directory),
    );
  }

  isDeliveryReleased(): boolean {
    return this.deliveryReleased;
  }

  async releaseAfterCatchup(): Promise<boolean> {
    if (!this.isIngressHealthy()) return false;
    const { transactions } = await this.start();
    if (!this.isIngressHealthy() || !transactions.hasReceivedTransaction())
      return false;
    this.deliveryReleased = true;
    return true;
  }

  /** Called only after an operator has reconciled the homeserver queue. */
  async recoverAfterUnclean(expectedId: string | null): Promise<boolean> {
    if (
      !this.recoveryRequired ||
      this.shuttingDown ||
      this.pendingIngress ||
      this.ingressOverflow ||
      (expectedId === null && this.rejectedIngress.size > 0) ||
      (expectedId !== null && !/^[A-Za-z0-9._~-]{1,255}$/u.test(expectedId))
    )
      return false;
    const canRecover =
      await this.reminderStore.canRecoverAppserviceCryptoIngress(
        path.basename(this.device.directory),
      );
    if (
      !canRecover ||
      !this.recoveryRequired ||
      this.shuttingDown ||
      this.pendingIngress
    )
      return false;
    if (expectedId !== null) {
      this.rejectIngress(expectedId, -1);
      this.reconciling = true;
      this.recoveryTransaction = expectedId;
    } else {
      this.reconciling = false;
      this.recoveryTransaction = undefined;
    }
    this.fenceOpened = true;
    this.recoveryRequired = false;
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
    if (this.ingressOverflow || this.recoveryRequired || this.shuttingDown)
      return false;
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
    if (this.reconciling && this.recoveryTransaction === id) {
      this.recoveryTransaction = undefined;
      this.recoveryRequired = true;
    }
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
      !this.recoveryRequired &&
      !this.shuttingDown &&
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
    const deviceKey = path.basename(this.device.directory);
    let guarded = false;
    try {
      await this.reminderStore.beginAppserviceCryptoSend(deviceKey);
      guarded = true;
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
      const transactions = new AppserviceCryptoTransactions(
        client.crypto,
        credential.userId,
        credential.deviceId,
        store,
      );
      this.preparedTransactions = transactions;
      await this.reminderStore.finishAppserviceCryptoSend(deviceKey);
      guarded = false;
      return { client, transactions };
    } catch {
      if (guarded) {
        try {
          await this.reminderStore.finishAppserviceCryptoSend(deviceKey);
        } catch {
          // A lost owner leaves the durable marker for recovery.
        }
      }
      throw new Error('Appservice crypto runtime unavailable');
    }
  }
}

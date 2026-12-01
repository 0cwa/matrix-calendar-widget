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

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import path from 'node:path';

interface DeviceCredential {
  userId: string;
  deviceId: string;
  accessToken: string;
}

/** Device credentials and the crypto store must be backed up and restored together. */
export class AppserviceCryptoDevice {
  readonly directory: string;
  private credentialTask?: Promise<DeviceCredential>;

  constructor(
    private readonly homeserverUrl: string,
    private readonly userId: string,
    private readonly appserviceToken: string,
    dataPath: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const base = new URL(homeserverUrl);
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !userId.startsWith('@') ||
      !userId.includes(':') ||
      !appserviceToken
    )
      throw new Error('Invalid appservice crypto configuration');
    const key = createHash('sha256')
      .update(`${base.toString()}\0${userId}`)
      .digest('hex');
    this.directory = path.join(dataPath, 'appservice-crypto', key);
  }

  async hasStoredCredential(): Promise<boolean> {
    try {
      await lstat(path.join(this.directory, 'device.json'));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  credential(allowEnrollment = false): Promise<DeviceCredential> {
    if (!this.credentialTask) {
      const task = this.loadCredential(allowEnrollment);
      this.credentialTask = task;
      void task.catch(() => {
        if (this.credentialTask === task) this.credentialTask = undefined;
      });
    }
    return this.credentialTask;
  }

  private async loadCredential(
    allowEnrollment: boolean,
  ): Promise<DeviceCredential> {
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const directory = await lstat(this.directory);
      if (!directory.isDirectory() || (directory.mode & 0o077) !== 0)
        throw new Error();
      const filename = path.join(this.directory, 'device.json');
      let credential: DeviceCredential;
      try {
        const file = await open(
          filename,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          const info = await file.stat();
          if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > 16384)
            throw new Error();
          credential = JSON.parse(
            await file.readFile('utf8'),
          ) as DeviceCredential;
        } finally {
          await file.close();
        }
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
          !allowEnrollment
        )
          throw error;
        // Never replace a missing credential alongside an existing crypto store.
        const existingCrypto = await lstat(
          path.join(this.directory, 'crypto'),
        ).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'ENOENT') throw e;
          return undefined;
        });
        if (existingCrypto) throw error;
        credential = await this.login();
        await this.verify(credential);
        await mkdir(path.join(this.directory, 'crypto'), { mode: 0o700 });
        const file = await open(filename, 'wx', 0o600);
        try {
          await file.writeFile(JSON.stringify(credential));
          await file.sync();
        } finally {
          await file.close();
        }
      }
      const cryptoDirectory = await lstat(path.join(this.directory, 'crypto'));
      if (
        !cryptoDirectory.isDirectory() ||
        (cryptoDirectory.mode & 0o077) !== 0
      )
        throw new Error();
      await this.verify(credential);
      return credential;
    } catch {
      throw new Error('Appservice crypto device unavailable');
    }
  }

  private async login(): Promise<DeviceCredential> {
    const body = await this.request(
      '/_matrix/client/v3/login',
      this.appserviceToken,
      {
        type: 'm.login.application_service',
        identifier: { type: 'm.id.user', user: this.userId },
      },
    );
    if (
      typeof body.user_id !== 'string' ||
      typeof body.device_id !== 'string' ||
      typeof body.access_token !== 'string'
    )
      throw new Error();
    return {
      userId: body.user_id,
      deviceId: body.device_id,
      accessToken: body.access_token,
    };
  }

  private async verify(credential: DeviceCredential): Promise<void> {
    if (
      !credential ||
      credential.userId !== this.userId ||
      typeof credential.deviceId !== 'string' ||
      !credential.deviceId ||
      typeof credential.accessToken !== 'string' ||
      !credential.accessToken
    )
      throw new Error();
    const identity = await this.request(
      '/_matrix/client/v3/account/whoami',
      credential.accessToken,
    );
    if (
      identity.user_id !== credential.userId ||
      identity.device_id !== credential.deviceId
    )
      throw new Error();
  }

  private async request(
    endpoint: string,
    token: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const base = new URL(this.homeserverUrl);
    const response = await this.fetchImpl(
      new URL(base.pathname.replace(/\/$/u, '') + endpoint, base.origin),
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok || Number(response.headers.get('content-length')) > 16384)
      throw new Error();
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 16384) throw new Error();
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new Error();
    return result as Record<string, unknown>;
  }
}

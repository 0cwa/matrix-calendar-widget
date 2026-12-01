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
import { AppserviceCryptoDevice } from './AppserviceCryptoDevice';

describe('AppserviceCryptoDevice', () => {
  let root: string;
  const userId = '@calendar:example.test';
  const credential = {
    user_id: userId,
    device_id: 'DEVICE',
    access_token: 'device-secret',
  };
  let matrix: jest.MockedFunction<typeof fetch>;
  function response(value: unknown): Response {
    const encoded = Buffer.from(JSON.stringify(value));
    let read = false;
    return {
      ok: true,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () =>
            read
              ? { done: true }
              : ((read = true), { done: false, value: encoded }),
          cancel: async () => undefined,
        }),
      },
    } as unknown as Response;
  }
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'appservice-device-'));
    matrix = jest.fn(async (input) =>
      response(
        String(input).endsWith('/login')
          ? credential
          : { user_id: userId, device_id: 'DEVICE' },
      ),
    );
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const make = () =>
    new AppserviceCryptoDevice(
      'https://matrix.example.test',
      userId,
      'appservice-secret',
      root,
      matrix,
    );

  it('persists a verified device and reuses it after restart', async () => {
    const first = make();
    const [a, b] = await Promise.all([
      first.credential(true),
      first.credential(true),
    ]);
    expect(a).toEqual(b);
    expect(
      matrix.mock.calls.filter(([url]) => String(url).endsWith('/login')),
    ).toHaveLength(1);
    await expect(make().credential()).resolves.toEqual(a);
    expect(
      matrix.mock.calls.filter(([url]) => String(url).endsWith('/login')),
    ).toHaveLength(1);
  });

  it('fails closed when the crypto store is missing rather than creating new keys for the device', async () => {
    const first = make();
    await first.credential(true);
    await rm(path.join(first.directory, 'crypto'), { recursive: true });
    await expect(make().credential()).rejects.toThrow(
      'Appservice crypto device unavailable',
    );
    expect(
      matrix.mock.calls.filter(([url]) => String(url).endsWith('/login')),
    ).toHaveLength(1);
  });

  it('does not persist an unverified identity', async () => {
    matrix.mockImplementation(async (input) =>
      response(
        String(input).endsWith('/login')
          ? credential
          : { user_id: userId, device_id: 'OTHER' },
      ),
    );
    await expect(make().credential(true)).rejects.toThrow(
      'Appservice crypto device unavailable',
    );
  });
  it('retries a transient verification failure without another login', async () => {
    await make().credential(true);
    const recovered = make();
    matrix.mockRejectedValueOnce(new Error('network unavailable'));
    await expect(recovered.credential()).rejects.toThrow(
      'Appservice crypto device unavailable',
    );
    await expect(recovered.credential()).resolves.toEqual({
      userId,
      deviceId: 'DEVICE',
      accessToken: 'device-secret',
    });
    expect(
      matrix.mock.calls.filter(([url]) => String(url).endsWith('/login')),
    ).toHaveLength(1);
  });
});

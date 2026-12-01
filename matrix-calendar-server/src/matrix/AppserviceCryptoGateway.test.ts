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

import express from 'express';
import type { Server } from 'node:http';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PostgresRoomReminderStore } from '../reminder/PostgresRoomReminderStore';
import { AppserviceCryptoGateway } from './AppserviceCryptoGateway';
import { AppserviceCryptoRuntime } from './AppserviceCryptoRuntime';

describe('AppserviceCryptoGateway', () => {
  let server: Server;
  let port: number;
  const process = jest.fn<Promise<void>, [string, unknown]>(
    async () => undefined,
  );
  const start = jest.fn(async () => ({ transactions: { process } }));
  const rejectIngress = jest.fn<void, [string, number]>();
  const confirmIngress = jest.fn<void, [string]>();
  const beginIngress = jest.fn();
  const endIngress = jest.fn();
  const canAdmitIngress = jest.fn(() => true);
  const canProcessIngress = jest.fn(() => true);
  const releaseAfterCatchup = jest.fn(async () => true);
  beforeAll(async () => {
    const gateway = new AppserviceCryptoGateway(
      'homeserver-test-token',
      'operator-test-token',
      {
        start,
        rejectIngress,
        confirmIngress,
        beginIngress,
        endIngress,
        canAdmitIngress,
        canProcessIngress,
        releaseAfterCatchup,
      } as unknown as AppserviceCryptoRuntime,
    );
    const app = express();
    app.use(gateway.use.bind(gateway));
    server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  beforeEach(() => {
    process.mockClear();
    rejectIngress.mockClear();
    confirmIngress.mockClear();
    beginIngress.mockClear();
    endIngress.mockClear();
    canAdmitIngress.mockReturnValue(true);
    canProcessIngress.mockReturnValue(true);
    releaseAfterCatchup.mockResolvedValue(true);
    start.mockImplementation(async () => ({ transactions: { process } }));
  });
  function send(
    token: string,
    body: string,
    suffix = '',
    id = '123',
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          method: 'PUT',
          path: '/_matrix/app/v1/transactions/' + id + suffix,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }
  it('requires the distinct operator token and an explicit successful release', async () => {
    const release = (token: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port,
            method: 'POST',
            path: '/_matrix/app/v1/crypto/release',
            headers: { authorization: `Bearer ${token}` },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode!));
          },
        );
        req.on('error', reject);
        req.end();
      });
    expect(await release('homeserver-test-token')).toBe(401);
    expect(await release('operator-test-token')).toBe(204);
    releaseAfterCatchup.mockResolvedValueOnce(false);
    expect(await release('operator-test-token')).toBe(409);
  });

  it('authenticates before initializing crypto or reading a transaction', async () => {
    expect(await send('wrong', '{"events":[]}')).toBe(401);
    expect(start).not.toHaveBeenCalled();
    expect(
      await send(
        'homeserver-test-token',
        '{"events":[]}',
        '?access_token=secret',
      ),
    ).toBe(404);
    expect(start).not.toHaveBeenCalled();
  });
  it('blocks crypto on oversized and malformed authenticated transactions', async () => {
    expect(await send('homeserver-test-token', '{')).toBe(503);
    expect(
      await send('homeserver-test-token', 'x'.repeat(2 * 1024 * 1024 + 1)),
    ).toBe(503);
    expect(process).toHaveBeenCalledWith('123', undefined);
  });
  it('processes requests in admission order even when the first body arrives slowly', async () => {
    let finishFirst!: () => void;
    const first = new Promise<number>((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          method: 'PUT',
          path: '/_matrix/app/v1/transactions/first',
          headers: {
            authorization: 'Bearer homeserver-test-token',
            'content-type': 'application/json',
            'content-length': '13',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        },
      );
      req.on('error', reject);
      req.flushHeaders();
      req.write('{');
      finishFirst = () => req.end('"events":[]}');
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = send('homeserver-test-token', '{"events":[]}');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(process).not.toHaveBeenCalled();
    finishFirst();
    expect(await Promise.all([first, second])).toEqual([200, 200]);
    expect(process.mock.calls.map(([id]) => id)).toEqual(['first', '123']);
  });

  it('marks an overloaded transaction unhealthy until its retry is accepted', async () => {
    let release!: () => void;
    let started!: () => void;
    const active = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    process.mockImplementationOnce(async () => {
      started();
      await held;
    });
    const first = send('homeserver-test-token', '{"events":[]}', '', 'held');
    await active;
    const rest = Array.from({ length: 32 }, (_, index) =>
      send('homeserver-test-token', '{"events":[]}', '', `queued-${index}`),
    );
    expect(await Promise.race(rest)).toBe(503);
    expect(rejectIngress).toHaveBeenCalledTimes(1);
    const rejectedId = rejectIngress.mock.calls[0][0] as string;
    release();
    expect(await first).toBe(200);
    const results = await Promise.all(rest);
    expect(results.filter((status) => status === 503)).toHaveLength(1);
    expect(
      await send('homeserver-test-token', '{"events":[]}', '', rejectedId),
    ).toBe(200);
    expect(confirmIngress).toHaveBeenCalledWith(rejectedId);
  });

  it('does not acknowledge C ahead of an earlier rejected B after saturation', async () => {
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const active = new Promise<void>((resolve) => {
      started = resolve;
    });
    const apply = jest
      .fn<Promise<void>, [string, unknown]>()
      .mockImplementationOnce(async () => {
        started();
        await held;
      })
      .mockResolvedValue(undefined);
    const runtime = new AppserviceCryptoRuntime(
      'https://matrix.example.test',
      '@service:example.test',
      'service-token',
      '/unused',
      {
        beginAppserviceCryptoIngressSession: async () => true,
      } as unknown as PostgresRoomReminderStore,
    );
    await runtime.initializeIngressFence();
    jest
      .spyOn(runtime, 'start')
      .mockResolvedValue({ transactions: { process: apply } } as never);
    const gateway = new AppserviceCryptoGateway(
      'homeserver-test-token',
      'operator-test-token',
      runtime,
    );
    const app = express();
    app.use(gateway.use.bind(gateway));
    const other: Server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const otherPort = (other.address() as AddressInfo).port;
    const sendTo = (id: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: otherPort,
            method: 'PUT',
            path: `/_matrix/app/v1/transactions/${id}`,
            headers: {
              authorization: 'Bearer homeserver-test-token',
              'content-type': 'application/json',
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode!));
          },
        );
        req.on('error', reject);
        req.end('{"events":[]}');
      });
    try {
      const first = sendTo('held');
      await active;
      const queued = Array.from({ length: 31 }, (_, index) =>
        sendTo(`earlier-${index}`),
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(await sendTo('B')).toBe(503);
      expect(await sendTo('C')).toBe(503);
      release();
      expect(await first).toBe(200);
      expect(
        (await Promise.all(queued)).every((status) => status === 200),
      ).toBe(true);
      expect(await sendTo('C')).toBe(503);
      expect(apply.mock.calls.some(([id]) => id === 'C')).toBe(false);
      expect(await sendTo('B')).toBe(200);
      expect(await sendTo('C')).toBe(200);
      expect(apply.mock.calls.slice(-2).map(([id]) => id)).toEqual(['B', 'C']);
    } finally {
      release();
      await new Promise<void>((resolve, reject) =>
        other.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('passes an authenticated transaction to the serialized processor', async () => {
    expect(await send('homeserver-test-token', '{"events":[]}')).toBe(200);
    expect(process).toHaveBeenCalledWith('123', { events: [] });
  });
});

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
import { request as httpRequest } from 'http';
import { AddressInfo } from 'net';
import { ReadableStream } from 'node:stream/web';
import { IAppConfiguration } from '../../IAppConfiguration';
import { PrivateCalendarClientDavGateway } from './PrivateCalendarClientDavGateway';
import { PrivateCalendarClientPolicy } from './PrivateCalendarClientPolicy';

const APP_ID = 'mcwpc~0123456789abcdef0123456789abcdef0123456789abcdef';
const SECRET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq';
const BASIC = `Basic ${Buffer.from(`${APP_ID}:${SECRET}`).toString('base64')}`;
const ORG = 'cal-aaaaaaaaaaaaaaaaaaaaaaaa';
const DESIGN = 'cal-bbbbbbbbbbbbbbbbbbbbbbbb';

describe('private CalDAV gateway for read-only accounts', () => {
  let server: ReturnType<express.Express['listen']>;
  let baseUrl: string;
  let fetchImpl: jest.MockedFunction<typeof fetch>;
  let reconciler: { reconcileForDiscovery: jest.Mock };
  let policy: {
    authenticate: jest.Mock;
    authorizeDavRequest: jest.Mock;
    activeAccount: jest.Mock;
    discoverableAccountAliases: jest.Mock;
  };

  beforeAll(async () => {
    fetchImpl = jest.fn() as jest.MockedFunction<typeof fetch>;
    reconciler = { reconcileForDiscovery: jest.fn() };
    policy = {
      authenticate: jest.fn(),
      authorizeDavRequest: jest.fn(),
      activeAccount: jest.fn(),
      discoverableAccountAliases: jest.fn(),
    };
    const gateway = new PrivateCalendarClientDavGateway(
      {
        private_calendar_clients_enabled: true,
        private_calendar_client_origin: 'https://calendar.example.test',
        radicale_url: 'http://radicale.internal/',
      } as IAppConfiguration,
      policy as unknown as PrivateCalendarClientPolicy,
      fetchImpl,
      reconciler,
    );
    const app = express();
    app.use(gateway.use.bind(gateway));
    app.use((_request, response) => response.status(404).end());
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', (error) =>
        error ? reject(error) : resolve(),
      );
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    fetchImpl.mockReset();
    reconciler.reconcileForDiscovery.mockReset().mockResolvedValue(undefined);
    policy.authenticate.mockReset().mockResolvedValue(true);
    policy.authorizeDavRequest
      .mockReset()
      .mockImplementation(
        async (_appId, method: string, _scope, alias?: string) =>
          !['PUT', 'DELETE'].includes(method) && alias !== DESIGN,
      );
    policy.activeAccount.mockReset().mockResolvedValue({ appId: APP_ID });
    policy.discoverableAccountAliases
      .mockReset()
      .mockResolvedValue(new Set([ORG]));
  });

  it('reconciles and then filters principal discovery to current aliases', async () => {
    fetchImpl.mockResolvedValueOnce(
      upstream(
        207,
        `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/${APP_ID}/</D:href></D:response><D:response><D:href>/${APP_ID}/${ORG}/</D:href><D:propstat><D:prop><D:displayname>All members</D:displayname></D:prop></D:propstat></D:response><D:response><D:href>/${APP_ID}/${DESIGN}/</D:href><D:propstat><D:prop><D:displayname>Design team</D:displayname></D:prop></D:propstat></D:response></D:multistatus>`,
      ),
    );
    const response = await send(
      'PROPFIND',
      `/${APP_ID}/`,
      Buffer.from(
        '<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:allprop/></D:propfind>',
      ),
      { Depth: '1' },
    );

    expect(response.status).toBe(207);
    expect(response.body).toContain('All members');
    expect(response.body).not.toContain('Design team');
    expect(reconciler.reconcileForDiscovery).toHaveBeenCalledWith(
      APP_ID,
      expect.anything(),
    );
    // The filter rechecks policy after the upstream response.
    expect(policy.discoverableAccountAliases).toHaveBeenCalledWith(APP_ID);
  });

  it('answers a client principal lookup whose properties carry hrefs', async () => {
    // DAVx5 and Thunderbird ask the principal for current-user-principal and
    // calendar-home-set; Radicale answers with nested DAV:href elements.
    const body = `<?xml version='1.0' encoding='utf-8'?>\n<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><response><href>/${APP_ID}/</href><propstat><prop><current-user-principal><href>/${APP_ID}/</href></current-user-principal><C:calendar-home-set><href>/${APP_ID}/</href></C:calendar-home-set><owner><href>/${APP_ID}/</href></owner></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;
    fetchImpl.mockResolvedValueOnce(upstream(207, body));
    const response = await send(
      'PROPFIND',
      `/${APP_ID}/`,
      Buffer.from(
        '<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:current-user-principal/><C:calendar-home-set/><D:owner/></D:prop></D:propfind>',
      ),
      { Depth: '0' },
    );
    expect(response.status).toBe(207);
    expect(response.body).toBe(body);
  });

  it('fails closed when the discovery response cannot be filtered', async () => {
    fetchImpl.mockResolvedValueOnce(
      upstream(207, '<D:multistatus><D:response>'),
    );
    const response = await send('PROPFIND', `/${APP_ID}/`, undefined, {
      Depth: '1',
    });
    expect(response.status).toBe(502);
  });

  it('never forwards writes or cross-alias multiget', async () => {
    const put = await send(
      'PUT',
      `/${APP_ID}/${ORG}/event.ics`,
      Buffer.from('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'),
      { 'Content-Type': 'text/calendar' },
    );
    const del = await send('DELETE', `/${APP_ID}/${ORG}/event.ics`);
    const departed = await send('GET', `/${APP_ID}/${DESIGN}/event.ics`);
    const crossAlias = await send(
      'REPORT',
      `/${APP_ID}/${ORG}/`,
      Buffer.from(
        `<?xml version="1.0"?><C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:href>/${APP_ID}/${DESIGN}/event.ics</D:href></C:calendar-multiget>`,
      ),
      { 'Content-Type': 'application/xml', Depth: '1' },
    );
    expect([
      put.status,
      del.status,
      departed.status,
      crossAlias.status,
    ]).toEqual([403, 403, 403, 403]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('forwards reads of a current alias unchanged', async () => {
    fetchImpl.mockResolvedValueOnce(
      upstream(200, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { ETag: '"one"' }),
    );
    const response = await send('GET', `/${APP_ID}/${ORG}/event.ics`);
    expect(response.status).toBe(200);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(
      `http://radicale.internal/${APP_ID}/${ORG}/event.ics`,
    );
  });

  it('rejects malformed and nested alias paths before authentication', async () => {
    for (const path of [
      `/${APP_ID}/cal-AAAA/`,
      `/${APP_ID}/${ORG}/nested/event.ics`,
      `/${APP_ID}/${ORG}/%2e%2e/event.ics`,
    ]) {
      expect((await send('GET', path)).status).toBe(404);
    }
    expect(policy.authenticate).not.toHaveBeenCalled();
  });

  function upstream(
    status: number,
    text: string,
    headers: Record<string, string> = {},
  ): globalThis.Response {
    const bytes = new TextEncoder().encode(text);
    return {
      status,
      headers: new Headers(headers),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    } as globalThis.Response;
  }

  function send(
    method: string,
    path: string,
    body?: Buffer,
    headers: Record<string, string> = {},
  ): Promise<{ status: number | undefined; body: string }> {
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        `${baseUrl}${path}`,
        {
          method,
          headers: {
            Authorization: BASIC,
            ...headers,
            ...(body ? { 'Content-Length': String(body.byteLength) } : {}),
          },
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
          incoming.on('end', () =>
            resolve({
              status: incoming.statusCode,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  }
});

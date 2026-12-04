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

import type { MatrixClient } from 'matrix-bot-sdk';
import type { RoomCalendarBindingRegistry } from './IRoomCalendarBindingRegistry';
import { MatrixSableCalendarMirrorPort } from './MatrixSableCalendarMirrorPort';
import type { PostgresSableCalendarMirrorStore } from './PostgresSableCalendarMirrorStore';
import { RoomCalendarCalDavAccess } from './RoomCalendarCalDavAccess';
import {
  SABLE_CALENDAR_CREATE_EVENT,
  SABLE_CALENDAR_EVENTS_EVENT,
  type SableCalendarMirrorPair,
} from './SableCalendarMirror';

jest.mock('../caldav/MatrixOpenIdCalDavCredentialProvider', () => ({
  MatrixOpenIdCalDavCredentialProvider: class {
    constructor(_userId: string, _credential: unknown) {}
    getRequestHeaders() {
      return Promise.resolve({ Authorization: 'Basic delegated' });
    }
  },
}));

const pair: SableCalendarMirrorPair = {
  destinationRoomId: '!sable:example.org',
  sourceRoomId: '!sable:example.org',
};

class MissingStateError extends Error {
  readonly errcode = 'M_NOT_FOUND';
}

function harness(fetchImpl: typeof fetch = fetch) {
  const matrix = {
    getUserId: jest.fn(async () => '@bot:example.org'),
    getRoomStateEvent: jest.fn(async (_room: string, type: string) => {
      if (type === 'm.room.create') return { type: 'chat.commet.calendar' };
      if (type === 'm.room.join_rules') return { join_rule: 'invite' };
      if (type === 'm.room.history_visibility')
        return { history_visibility: 'joined' };
      if (type === 'm.room.power_levels')
        return {
          users: { '@bot:example.org': 100 },
          events: {
            [SABLE_CALENDAR_EVENTS_EVENT]: 50,
            [SABLE_CALENDAR_CREATE_EVENT]: 50,
            'chat.commet.calendars': 50,
          },
          state_default: 50,
          redact: 50,
        };
      if (type === 'chat.commet.calendars') return { calendars: ['$anchor'] };
      throw new MissingStateError('missing');
    }),
    getDirectoryVisibility: jest.fn(async () => 'private'),
    getJoinedRoomMembers: jest.fn(async () => [
      '@alice:example.org',
      '@bot:example.org',
    ]),
    doRequest: jest.fn(async (_method: string, path: string) => {
      if (path === '/_matrix/client/v3/account/whoami')
        return { user_id: '@bot:example.org', device_id: 'DEVICE' };
      if (path.includes('/messages?')) return { chunk: [], start: 'boundary' };
      return { event_id: '$published' };
    }),
    getEvent: jest.fn(async (_room: string, eventId: string) => ({
      room_id: pair.destinationRoomId,
      sender: '@bot:example.org',
      type:
        eventId === '$anchor'
          ? SABLE_CALENDAR_CREATE_EVENT
          : SABLE_CALENDAR_EVENTS_EVENT,
    })),
    sendStateEvent: jest.fn(async () => '$index'),
  };
  const bindings = {
    resolve: jest.fn(async () => ({
      roomId: pair.sourceRoomId,
      calendarId: 'org-team',
    })),
  };
  const access = {
    forAuthorizedTarget: jest.fn(async () => ({
      userId: '@calendar-bot:example.org',
      calendarUrl: 'https://radicale.example.test/calendar-bot/org-team/',
      credential: {
        accessToken: 'short-lived',
        matrixServerName: 'example.org',
      },
    })),
  };
  const store = { list: jest.fn(), save: jest.fn() };
  const port = new MatrixSableCalendarMirrorPort(
    matrix as unknown as MatrixClient,
    access as unknown as RoomCalendarCalDavAccess,
    bindings as unknown as RoomCalendarBindingRegistry,
    store as unknown as PostgresSableCalendarMirrorStore,
    fetchImpl,
  );
  return { matrix, bindings, access, port };
}

describe('MatrixSableCalendarMirrorPort', () => {
  it('resolves a current room binding and checks fresh private joined-room audiences and power', async () => {
    const h = harness();
    const state = await h.port.inspectRooms(pair);
    expect(state).toMatchObject({
      destinationRoomType: 'chat.commet.calendar',
      destinationJoinRule: 'invite',
      destinationVisibility: 'private',
      destinationCanSendCalendarEvents: true,
      destinationCanRedactOwnEvents: true,
      sourceCalendarBindingExists: true,
    });
    expect(h.bindings.resolve).toHaveBeenCalledWith(
      pair.sourceRoomId,
      undefined,
      undefined,
    );
    expect(h.matrix.getJoinedRoomMembers).toHaveBeenCalledWith(
      pair.sourceRoomId,
    );
    expect(h.matrix.getJoinedRoomMembers).toHaveBeenCalledWith(
      pair.destinationRoomId,
    );
    expect(h.matrix.sendStateEvent).not.toHaveBeenCalled();
  });

  it('requires steward power for room policy state changes', async () => {
    const h = harness();
    h.matrix.getRoomStateEvent.mockImplementation(async (_room, type) => {
      if (type === 'm.room.create') return { type: 'chat.commet.calendar' };
      if (type === 'm.room.join_rules') return { join_rule: 'invite' };
      if (type === 'm.room.history_visibility')
        return { history_visibility: 'joined' };
      if (type === 'm.room.power_levels')
        return {
          users: { '@bot:example.org': 60 },
          events: {
            [SABLE_CALENDAR_EVENTS_EVENT]: 50,
            [SABLE_CALENDAR_CREATE_EVENT]: 50,
            'chat.commet.calendars': 50,
            'm.room.join_rules': 75,
          },
          state_default: 50,
          redact: 50,
        };
      if (type === 'chat.commet.calendars') return { calendars: ['$anchor'] };
      throw new MissingStateError('missing');
    });
    await expect(h.port.inspectRooms(pair)).resolves.toMatchObject({
      botIsSteward: false,
      destinationCanSendCalendarEvents: false,
    });
  });

  it('publishes with the supplied Matrix transaction endpoint and refuses foreign redactions', async () => {
    const h = harness();
    await h.port.inspectRooms(pair);
    await h.port.publish(
      pair,
      'uid-1',
      {
        event: {
          '@type': 'Event',
          uid: 'uid-1',
          start: '2026-12-01',
          duration: 'P1D',
        },
        revision: 'revision',
      },
      'stable-transaction',
      'unique-marker',
      '$anchor',
    );
    expect(h.matrix.doRequest).toHaveBeenCalledWith(
      'PUT',
      expect.stringContaining(
        '/send/chat.commet.calendar_events/stable-transaction',
      ),
      null,
      expect.objectContaining({
        'm.relates_to': { rel_type: 'm.reference', event_id: '$anchor' },
        'org.matrix-calendar-widget.sable_mirror': { marker: 'unique-marker' },
      }),
    );
    h.matrix.getEvent.mockResolvedValueOnce({
      room_id: pair.destinationRoomId,
      sender: '@alice:example.org',
      type: SABLE_CALENDAR_EVENTS_EVENT,
    } as never);
    await expect(
      h.port.redactOwnedEvent(pair, '$foreign', 'redaction-txn'),
    ).rejects.toThrow('not owned');
    expect(h.matrix.doRequest).toHaveBeenCalledTimes(1);
  });

  it('captures a send boundary and the authenticated Matrix user and device', async () => {
    const h = harness();
    await h.port.inspectRooms(pair);
    await expect(h.port.capturePublicationScope(pair)).resolves.toEqual({
      boundary: 'boundary',
      sender: '@bot:example.org',
      deviceId: 'DEVICE',
      anchorId: '$anchor',
    });
    expect(h.matrix.doRequest).toHaveBeenCalledWith(
      'GET',
      '/_matrix/client/v3/account/whoami',
    );
  });

  it('scans backward one page at a time from the captured timeline boundary', async () => {
    const h = harness();
    h.matrix.doRequest
      .mockResolvedValueOnce({
        chunk: Array.from({ length: 100 }, () => ({})),
        start: 'boundary',
        end: 'older-page-1',
      } as never)
      .mockResolvedValueOnce({
        chunk: Array.from({ length: 100 }, () => ({})),
        start: 'older-page-1',
        end: 'older-page-2',
      } as never)
      .mockResolvedValueOnce({
        chunk: Array.from({ length: 100 }, () => ({})),
        start: 'older-page-2',
        end: 'older-page-3',
      } as never)
      .mockResolvedValueOnce({
        chunk: [
          {
            event_id: '$late-marker',
            type: 'chat.commet.calendar_events',
            sender: '@bot:example.org',
            room_id: pair.destinationRoomId,
            content: {
              'org.matrix-calendar-widget.sable_mirror': { marker: 'marker' },
            },
          },
        ],
        start: 'older-page-3',
      } as never);
    let cursor: string | undefined;
    let result = await h.port.findPublishedEvent(
      pair,
      'marker',
      'boundary',
      cursor,
    );
    for (const token of ['older-page-1', 'older-page-2', 'older-page-3']) {
      expect(result).toEqual({ complete: false, cursor: token });
      cursor = result.cursor;
      result = await h.port.findPublishedEvent(
        pair,
        'marker',
        'boundary',
        cursor,
      );
    }
    expect(result).toEqual({ complete: true, eventId: '$late-marker' });
    expect(
      h.matrix.doRequest.mock.calls.filter((call) =>
        String(call[1]).includes('/messages?'),
      ),
    ).toHaveLength(4);
    expect(h.matrix.doRequest.mock.calls.at(-1)?.[1]).toContain('to=boundary');
    expect(h.matrix.doRequest.mock.calls.at(-1)?.[1]).toContain(
      'from=older-page-3',
    );
  });

  it('denies dispatch without the existing valid calendar anchor and never provisions room state', async () => {
    const h = harness();
    const original = h.matrix.getRoomStateEvent.getMockImplementation()!;
    h.matrix.getRoomStateEvent.mockImplementation(async (room, type) => {
      if (type === 'chat.commet.calendars')
        throw new MissingStateError('missing');
      return original(room, type);
    });
    await expect(h.port.inspectRooms(pair)).resolves.toMatchObject({
      destinationCanSendCalendarEvents: false,
      safeForOwnedCleanup: true,
    });
    expect(h.matrix.sendStateEvent).not.toHaveBeenCalled();
    expect(h.matrix.doRequest).not.toHaveBeenCalled();
  });

  it('uses the exact bound service collection and excludes CLASS:PRIVATE before decoding', async () => {
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(
        new Response(
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/calendar-bot/org-team/private.ics</d:href><d:propstat><d:prop><d:getetag>"v1"</d:getetag><c:calendar-data><![CDATA[BEGIN:VCALENDAR
BEGIN:VEVENT
UID:private
CLASS:PRIVATE
DTSTART:20261201T100000Z
DTEND:20261201T110000Z
END:VEVENT
END:VCALENDAR]]></c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`,
          { status: 207 },
        ),
      );
    const h = harness(fetchMock);
    const snapshot = await h.port.readCanonicalSource(pair);
    expect(snapshot).toEqual({ authoritative: true, events: [] });
    expect(h.access.forAuthorizedTarget).toHaveBeenCalledWith(
      {
        roomId: pair.sourceRoomId,
        calendarId: 'org-team',
        principal: { kind: 'service' },
      },
      'read',
      undefined,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://radicale.example.test/calendar-bot/org-team/',
    );
    expect(fetchMock.mock.calls[0][1]?.body).not.toContain('time-range');
  });
});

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

import type { CalendarEvent } from '@matrix-calendar-widget/calendar';
import {
  containsPrivateSableSourceEvent,
  createSableCalendarIndexContent,
  createSableCalendarTimelineContent,
  parseSableCalendarMirrorPairs,
  projectSableCalendarEvent,
  runSableCalendarMirrorOnce,
  SABLE_CALENDAR_EVENT_FORMAT,
  SABLE_CALENDAR_EVENTS_EVENT,
  SABLE_CALENDAR_ROOM_TYPE,
  SableCalendarMirrorError,
  sableMirrorTransactionId,
  type SableCalendarMirrorPair,
  type SableCalendarMirrorPort,
  type SableCalendarMirrorRecord,
} from './SableCalendarMirror';

const pair: SableCalendarMirrorPair = {
  sourceRoomId: '!source:example.org',
  destinationRoomId: '!sable:example.org',
};

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'resource.ics',
    calendarId: 'team-calendar',
    uid: 'event-uid',
    title: 'Team meeting',
    timing: {
      type: 'timed',
      start: { type: 'zoned', local: '2026-12-01T10:00:00', timezone: 'UTC' },
      end: { type: 'zoned', local: '2026-12-01T11:00:00', timezone: 'UTC' },
    },
    ...overrides,
  };
}

type TestPort = SableCalendarMirrorPort & {
  records: Map<string, SableCalendarMirrorRecord>;
  published: Array<{ uid: string; event: unknown; txn: string }>;
  redacted: string[];
  snapshot: { authoritative: boolean; events: readonly CalendarEvent[] };
  rooms: Awaited<ReturnType<SableCalendarMirrorPort['inspectRooms']>>;
  failSave: boolean;
  failRedact: boolean;
  transactionEvents: Map<string, string>;
};

function createPort(): TestPort {
  const port = {} as TestPort;
  Object.assign(port, {
    records: new Map<string, SableCalendarMirrorRecord>(),
    published: [] as Array<{ uid: string; event: unknown; txn: string }>,
    redacted: [] as string[],
    snapshot: { authoritative: true, events: [event()] },
    rooms: {
      destinationRoomType: SABLE_CALENDAR_ROOM_TYPE,
      destinationJoinRule: 'invite',
      destinationVisibility: 'private',
      destinationCanSendCalendarEvents: true,
      destinationCanRedactOwnEvents: true,
      sourceAudience: ['@alice:example.org', '@bot:example.org'],
      destinationAudience: ['@alice:example.org', '@bot:example.org'],
      sourceCalendarBindingExists: true,
    },
    failSave: false,
    failRedact: false,
    transactionEvents: new Map<string, string>(),
    inspectRooms: jest.fn(async () => port.rooms),
    readCanonicalSource: jest.fn(async () => port.snapshot),
    listOwnedProjections: jest.fn(async () =>
      [...port.records.values()].filter(
        (record) =>
          record.sourceRoomId === pair.sourceRoomId &&
          record.destinationRoomId === pair.destinationRoomId,
      ),
    ),
    publish: jest.fn(async (_pair, uid, projection, txn) => {
      port.published.push({ uid, event: projection.event, txn });
      const previous = port.transactionEvents.get(txn);
      if (previous) return previous;
      const eventId = `$owned-${port.transactionEvents.size + 1}`;
      port.transactionEvents.set(txn, eventId);
      return eventId;
    }),
    redactOwnedEvent: jest.fn(async (_pair, eventId, _transactionId) => {
      if (port.failRedact) throw new Error('redact failed');
      port.redacted.push(eventId);
    }),
    save: jest.fn(async (record) => {
      if (port.failSave) throw new Error('save failed');
      port.records.set(record.uid, record);
    }),
  });
  return port;
}

describe('Sable calendar mirror', () => {
  it.each(['PRIVATE', 'CONFIDENTIAL', 'PERSONAL'])(
    'recognizes CLASS:%s in raw iCalendar even though the event codec drops CLASS',
    (classification) => {
      expect(
        containsPrivateSableSourceEvent(
          `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:private\r\nCLASS:${classification}\r\nEND:VEVENT\r\nEND:VCALENDAR`,
        ),
      ).toBe(true);
      expect(
        containsPrivateSableSourceEvent(
          'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:team\nCLASS:PUBLIC\nEND:VEVENT\nEND:VCALENDAR',
        ),
      ).toBe(false);
    },
  );

  it('parses explicit pairs and rejects duplicate or malformed mappings', () => {
    expect(parseSableCalendarMirrorPairs(undefined)).toEqual([]);
    expect(parseSableCalendarMirrorPairs(JSON.stringify([pair]))).toEqual([
      pair,
    ]);
    expect(() =>
      parseSableCalendarMirrorPairs(JSON.stringify([pair, pair])),
    ).toThrow('invalid or duplicate pair');
    expect(() => parseSableCalendarMirrorPairs('{')).toThrow('valid JSON');
  });

  it('projects a supported event in the Sable RFC 8984 event shape', () => {
    const result = projectSableCalendarEvent(event({ location: 'Room 4' }));
    expect(result.kind).toBe('project');
    if (result.kind !== 'project') throw new Error('expected projection');
    expect(result.projection.event).toMatchObject({
      '@type': 'Event',
      uid: 'event-uid',
      start: '2026-12-01T10:00:00',
      duration: 'PT1H',
      timeZone: 'Etc/UTC',
      locations: {
        'urn:matrix-calendar-widget:location': { name: 'Room 4' },
      },
    });
  });

  it('holds recurrence and floating or non-UTC timing without changing source events', () => {
    const recurring = event({ recurrence: { rrule: 'FREQ=DAILY' } as never });
    const before = structuredClone(recurring);
    expect(projectSableCalendarEvent(recurring)).toEqual({
      kind: 'hold',
      reason: 'recurrence',
    });
    expect(recurring).toEqual(before);
    expect(
      projectSableCalendarEvent(
        event({
          timing: {
            type: 'timed',
            start: { type: 'floating', local: '2026-12-01T10:00:00' },
            end: { type: 'floating', local: '2026-12-01T11:00:00' },
          },
        }),
      ),
    ).toEqual({ kind: 'hold', reason: 'timezone' });
  });

  it('publishes a create with the Commet event type and a stable transaction id', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(1);
    expect(port.published[0].event).toMatchObject({ uid: 'event-uid' });
    expect(port.published[0].txn).toBe(
      sableMirrorTransactionId(
        pair,
        'event-uid',
        port.records.get('event-uid')!.revision,
      ),
    );
    expect(SABLE_CALENDAR_EVENTS_EVENT).toBe('chat.commet.calendar_events');
    expect(SABLE_CALENDAR_EVENT_FORMAT).toBe(
      'chat.commet.calendar.event.rfc8984',
    );
    expect(
      createSableCalendarTimelineContent(
        '$anchor',
        port.published[0].event as never,
      ),
    ).toEqual({
      'm.relates_to': { rel_type: 'm.reference', event_id: '$anchor' },
      format: SABLE_CALENDAR_EVENT_FORMAT,
      events: [{ event: port.published[0].event }],
    });
    expect(createSableCalendarIndexContent('$anchor')).toEqual({
      calendars: ['$anchor'],
    });
  });

  it('replaces a changed event under the same UID and retires only its owned revision', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = {
      authoritative: true,
      events: [event({ title: 'Rescheduled' })],
    };
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(2);
    expect(port.redacted).toEqual(['$owned-1']);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-2');
  });

  it('persists pending cleanup across a redaction failure and resumes it on retry', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = {
      authoritative: true,
      events: [event({ title: 'Rescheduled' })],
    };
    port.failRedact = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'redact failed',
    );
    const txns = port.published.map(({ txn }) => txn);
    port.failRedact = false;
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published.map(({ txn }) => txn)).toEqual(txns);
    expect(port.redacted).toEqual(['$owned-1']);
  });

  it('reuses the same Matrix transaction ID after publish succeeds but checkpoint save fails', async () => {
    const port = createPort();
    port.failSave = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'save failed',
    );
    const firstTransactionId = port.published[0].txn;
    port.failSave = false;
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published.map(({ txn }) => txn)).toEqual([
      firstTransactionId,
      firstTransactionId,
    ]);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-1');
  });

  it('cancels only owned events after a complete source observation', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = { authoritative: true, events: [] };
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.redacted).toEqual(['$owned-1']);
    expect(port.records.get('event-uid')?.cancelled).toBe(true);
    expect(port.records.get('event-uid')?.pendingRedactionEventIds).toEqual([]);
  });

  it('does not infer cancellation from an incomplete snapshot', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = { authoritative: false, events: [] };
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toBeInstanceOf(
      SableCalendarMirrorError,
    );
    expect(port.redacted).toEqual([]);
  });

  it.each([
    ['wrong room type', { destinationRoomType: 'm.room' }],
    ['public join rule', { destinationJoinRule: 'public' }],
    ['public visibility', { destinationVisibility: 'public' }],
    ['missing send access', { destinationCanSendCalendarEvents: false }],
    ['missing redaction access', { destinationCanRedactOwnEvents: false }],
    ['personal source', { sourceCalendarBindingExists: false }],
    ['unauthorized member', { destinationAudience: ['@outsider:example.org'] }],
  ])('rejects an ineligible destination: %s', async (_label, change) => {
    const port = createPort();
    Object.assign(port.rooms, change);
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'ineligible',
    );
    expect(port.readCanonicalSource).not.toHaveBeenCalled();
    expect(port.published).toEqual([]);
  });

  it('does not redact incoming event IDs because cleanup uses checkpoint-owned IDs only', async () => {
    const port = createPort();
    port.records.set('event-uid', {
      sourceRoomId: pair.sourceRoomId,
      destinationRoomId: pair.destinationRoomId,
      uid: 'event-uid',
      revision: 'old',
      currentEventId: '$mirror-owned',
      pendingRedactionEventIds: ['$earlier-owned'],
      cancelled: false,
    });
    port.snapshot = { authoritative: true, events: [] };
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.redacted).toEqual(['$earlier-owned', '$mirror-owned']);
    expect(port.redacted).not.toContain('$foreign-native-event');
  });
});

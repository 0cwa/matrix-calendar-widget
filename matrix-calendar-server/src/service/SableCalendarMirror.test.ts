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
  SABLE_CALENDAR_MIRROR_MAX_RECOVERY_LOOKUPS_PER_POLL,
  SABLE_CALENDAR_ROOM_TYPE,
  SableCalendarMirrorError,
  type SableCalendarMirrorPair,
  type SableCalendarMirrorPort,
  type SableCalendarMirrorRecord,
} from './SableCalendarMirror';

const pair: SableCalendarMirrorPair = {
  destinationRoomId: '!sable:example.org',
  sourceRoomId: '!sable:example.org',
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
  published: Array<{
    uid: string;
    event: unknown;
    txn: string;
    marker: string;
    eventId?: string;
  }>;
  redacted: string[];
  snapshot: { authoritative: boolean; events: readonly CalendarEvent[] };
  rooms: Awaited<ReturnType<SableCalendarMirrorPort['inspectRooms']>>;
  failSave: boolean;
  failSaveAt: number;
  saveCalls: number;
  failRedact: boolean;
  failPublishAfterAccept: boolean;
  failPublishBeforeAccept: boolean;
  transactionEvents: Map<string, string>;
  checkedMarkers: string[];
};

function createPort(): TestPort {
  const port = {} as TestPort;
  Object.assign(port, {
    records: new Map<string, SableCalendarMirrorRecord>(),
    published: [] as Array<{
      uid: string;
      event: unknown;
      txn: string;
      marker: string;
      eventId?: string;
    }>,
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
      sameRoom: true,
      destinationHistoryVisibility: 'joined',
      botIsSteward: true,
      safeForOwnedCleanup: true,
    },
    failSave: false,
    failSaveAt: -1,
    saveCalls: 0,
    failRedact: false,
    failPublishAfterAccept: false,
    failPublishBeforeAccept: false,
    transactionEvents: new Map<string, string>(),
    checkedMarkers: [] as string[],
    withRoomLock: jest.fn(async (_pair, action) => action()),
    findPublishedEvent: jest.fn(async (_pair, marker) => {
      port.checkedMarkers.push(marker);
      const match = port.published.find((item) => item.marker === marker);
      return { eventId: match?.eventId, complete: true };
    }),
    capturePublicationScope: jest.fn(async () => ({
      boundary: 'boundary',
      sender: '@bot:example.org',
      deviceId: 'DEVICE',
      anchorId: '$anchor',
    })),
    inspectRooms: jest.fn(async () => port.rooms),
    readCanonicalSource: jest.fn(async () => port.snapshot),
    listOwnedProjections: jest.fn(async () =>
      [...port.records.values()].filter(
        (record) =>
          record.sourceRoomId === pair.sourceRoomId &&
          record.destinationRoomId === pair.destinationRoomId,
      ),
    ),
    publish: jest.fn(async (_pair, uid, projection, txn, marker) => {
      if (port.failPublishBeforeAccept) {
        port.failPublishBeforeAccept = false;
        throw new Error('Matrix rejected before accepting');
      }
      const previous = port.transactionEvents.get(txn);
      if (previous) {
        port.published.push({
          uid,
          event: projection.event,
          txn,
          marker,
          eventId: previous,
        });
        return previous;
      }
      const eventId = `$owned-${port.transactionEvents.size + 1}`;
      port.published.push({
        uid,
        event: projection.event,
        txn,
        marker,
        eventId,
      });
      port.transactionEvents.set(txn, eventId);
      if (port.failPublishAfterAccept) {
        port.failPublishAfterAccept = false;
        throw new Error('Matrix response lost');
      }
      return eventId;
    }),
    redactOwnedEvent: jest.fn(async (_pair, eventId, _transactionId) => {
      if (port.failRedact) throw new Error('redact failed');
      port.redacted.push(eventId);
    }),
    save: jest.fn(async (record) => {
      port.saveCalls += 1;
      if (port.failSave) throw new Error('save failed');
      if (port.saveCalls === port.failSaveAt) throw new Error('save failed');
      port.records.delete(record.uid);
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

  it('publishes a create with the Commet event type and a fresh transaction id', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(1);
    expect(port.published[0].event).toMatchObject({ uid: 'event-uid' });
    expect(port.published[0].txn).toMatch(/^sable-calendar-[0-9a-f-]{36}$/u);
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
    expect(port.published[1].txn).not.toBe(port.published[0].txn);
    expect(port.redacted).toEqual(['$owned-1']);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-2');
  });

  it('persists pending cleanup across a redaction failure and resumes it on retry', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = {
      authoritative: true,
      events: [
        event({ title: 'Rescheduled' }),
        event({ uid: 'another-event' }),
      ],
    };
    port.failRedact = true;
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.records.get('event-uid')?.pendingRedactionEventIds).toEqual([
      '$owned-1',
    ]);
    expect(port.records.get('another-event')?.currentEventId).toBe('$owned-3');
    const txns = port.published.map(({ txn }) => txn);
    port.failRedact = false;
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published.map(({ txn }) => txn)).toEqual(txns);
    expect(port.redacted).toEqual(['$owned-1']);
  });

  it('recovers an accepted publication from its marker after the response is lost', async () => {
    const port = createPort();
    port.failPublishAfterAccept = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'Matrix response lost',
    );
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(1);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-1');
  });

  it('makes a recovered accepted replacement current and retires the prior owned event', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.snapshot = {
      authoritative: true,
      events: [event({ title: 'Changed' })],
    };
    port.failPublishAfterAccept = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'Matrix response lost',
    );
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-2');
    expect(port.redacted).toEqual(['$owned-1']);
  });

  it('advances one lookup page for every pending UID in the same poll', async () => {
    const port = createPort();
    port.snapshot = {
      authoritative: true,
      events: [event(), event({ uid: 'event-two' })],
    };
    for (const uid of ['event-uid', 'event-two']) {
      port.records.set(uid, {
        sourceRoomId: pair.sourceRoomId,
        destinationRoomId: pair.destinationRoomId,
        uid,
        revision: '',
        currentEventId: '',
        pendingRedactionEventIds: [],
        cancelled: false,
        pendingPublications: [
          {
            revision: 'lost',
            transactionId: `txn-${uid}`,
            marker: `marker-${uid}`,
            boundary: 'start',
            cursor: 'older',
            sender: '@bot:example.org',
            deviceId: 'DEVICE',
          },
        ],
      });
    }
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.checkedMarkers).toHaveLength(2);
    expect(port.checkedMarkers).toEqual(
      expect.arrayContaining(['marker-event-uid', 'marker-event-two']),
    );
  });

  it('caps recovery work per poll and advances the backlog fairly', async () => {
    const port = createPort();
    const count = SABLE_CALENDAR_MIRROR_MAX_RECOVERY_LOOKUPS_PER_POLL + 1;
    port.snapshot = { authoritative: true, events: [] };
    const lookup = port.findPublishedEvent;
    port.findPublishedEvent = jest.fn(async (...args) => {
      if (args[1] !== 'marker-0') return lookup(...args);
      port.checkedMarkers.push(args[1]);
      throw new Error('one lookup failed');
    });
    for (let index = 0; index < count; index += 1) {
      const sourceEvent = event({ uid: `uid-${index}` });
      const projected = projectSableCalendarEvent(sourceEvent);
      if (projected.kind !== 'project') throw new Error('expected projection');
      port.records.set(sourceEvent.uid, {
        sourceRoomId: pair.sourceRoomId,
        destinationRoomId: pair.destinationRoomId,
        uid: sourceEvent.uid,
        revision: '',
        currentEventId: '',
        pendingRedactionEventIds: [],
        cancelled: false,
        pendingPublications: [
          {
            revision: projected.projection.revision,
            transactionId: `txn-${index}`,
            marker: `marker-${index}`,
            boundary: 'start',
            sender: '@bot:example.org',
            deviceId: 'DEVICE',
          },
        ],
      });
    }
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.checkedMarkers).toHaveLength(
      SABLE_CALENDAR_MIRROR_MAX_RECOVERY_LOOKUPS_PER_POLL,
    );
    await runSableCalendarMirrorOnce(pair, port);
    expect(new Set(port.checkedMarkers).size).toBe(count);
    expect(port.published).toHaveLength(0);
  });

  it('scans from the head again for a late-visible publication after cancellation', async () => {
    const port = createPort();
    port.failPublishAfterAccept = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'Matrix response lost',
    );
    port.snapshot = { authoritative: true, events: [] };
    const lookup = jest
      .fn(port.findPublishedEvent)
      .mockResolvedValueOnce({ complete: false, cursor: 'older' })
      .mockResolvedValueOnce({ complete: true });
    port.findPublishedEvent = lookup;
    await runSableCalendarMirrorOnce(pair, port);
    await runSableCalendarMirrorOnce(pair, port);
    expect(lookup.mock.calls[1][3]).toBe('older');
    expect(port.redacted).toHaveLength(0);
    await runSableCalendarMirrorOnce(pair, port);
    expect(lookup.mock.calls[2][3]).toBeUndefined();
    expect(port.redacted).toEqual(['$owned-1']);
    expect(port.published).toHaveLength(1);
  });

  it('retries an unaccepted unchanged intent with the same transaction after a complete lookup', async () => {
    const port = createPort();
    port.failPublishBeforeAccept = true;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'Matrix rejected before accepting',
    );
    const firstIntent = port.records.get('event-uid')?.pendingPublications?.[0];
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(1);
    expect(port.published[0].txn).toBe(firstIntent?.transactionId);
    expect(port.published[0].marker).toBe(firstIntent?.marker);
  });

  it.each([{ deviceId: 'NEW-DEVICE' }, { anchorId: '$new-anchor' }])(
    'holds a retry when its Matrix publication scope changed: %j',
    async (changedScope) => {
      const port = createPort();
      port.failPublishBeforeAccept = true;
      await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
        'Matrix rejected before accepting',
      );
      const firstIntent =
        port.records.get('event-uid')?.pendingPublications?.[0];
      port.capturePublicationScope = jest.fn(async () => ({
        boundary: 'boundary',
        sender: '@bot:example.org',
        deviceId: 'DEVICE',
        anchorId: '$anchor',
        ...changedScope,
      }));
      await runSableCalendarMirrorOnce(pair, port);
      expect(port.published).toHaveLength(0);
      port.capturePublicationScope = jest.fn(async () => ({
        boundary: 'boundary',
        sender: '@bot:example.org',
        deviceId: 'DEVICE',
        anchorId: '$anchor',
      }));
      await runSableCalendarMirrorOnce(pair, port);
      expect(port.published[0].txn).toBe(firstIntent?.transactionId);
    },
  );

  it('recovers an accepted publication when its follow-up checkpoint fails', async () => {
    const port = createPort();
    port.failSaveAt = 2;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'save failed',
    );
    port.failSaveAt = -1;
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.published).toHaveLength(1);
    expect(port.records.get('event-uid')?.currentEventId).toBe('$owned-1');
  });

  it.each([
    ['changed', [event({ title: 'Changed' })]],
    ['cancelled', [event({ status: 'cancelled' })]],
    ['absent or private', []],
  ])(
    'does not replay a pending old payload after source becomes %s',
    async (_label, events) => {
      const port = createPort();
      port.failPublishAfterAccept = true;
      await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
        'Matrix response lost',
      );
      port.snapshot = { authoritative: true, events };
      await runSableCalendarMirrorOnce(pair, port);
      expect(port.published).toHaveLength(
        events.length && events[0].title !== 'Team meeting' ? 2 : 1,
      );
      if (port.published[1]) {
        expect(port.published[1].event).not.toMatchObject({
          title: 'Team meeting',
        });
      }
      expect(port.redacted).toContain('$owned-1');
    },
  );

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
  ])('rejects an ineligible destination: %s', async (_label, change) => {
    const port = createPort();
    Object.assign(port.rooms, change);
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'ineligible',
    );
    expect(port.readCanonicalSource).not.toHaveBeenCalled();
    expect(port.published).toEqual([]);
  });

  it('rejects cross-room projection despite a subset audience snapshot', async () => {
    const port = createPort();
    port.rooms.sameRoom = false;
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'ineligible',
    );
    expect(port.readCanonicalSource).not.toHaveBeenCalled();
  });

  it.each([
    ['shared history', { destinationHistoryVisibility: 'shared' }],
    ['ordinary power', { botIsSteward: false }],
  ])('rejects dispatch without %s', async (_label, change) => {
    const port = createPort();
    Object.assign(port.rooms, change);
    await expect(runSableCalendarMirrorOnce(pair, port)).rejects.toThrow(
      'ineligible',
    );
    expect(port.readCanonicalSource).not.toHaveBeenCalled();
  });

  it('revalidates room policy after the authoritative CalDAV read', async () => {
    const port = createPort();
    const readCanonicalSource = port.readCanonicalSource as jest.Mock;
    port.inspectRooms = jest.fn(async () =>
      readCanonicalSource.mock.calls.length > 0
        ? { ...port.rooms, destinationCanSendCalendarEvents: false }
        : port.rooms,
    );
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.readCanonicalSource).toHaveBeenCalledTimes(1);
    expect(port.published).toEqual([]);
  });

  it('cleans checkpoint-owned events when source binding is unavailable but room authority remains safe', async () => {
    const port = createPort();
    await runSableCalendarMirrorOnce(pair, port);
    port.rooms.sourceCalendarBindingExists = false;
    port.snapshot = { authoritative: false, events: [] };
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.redacted).toEqual(['$owned-1']);
    expect(port.readCanonicalSource).toHaveBeenCalledTimes(1);
  });

  it('skips reconciliation when another replica holds the PostgreSQL room lock', async () => {
    const port = createPort();
    port.withRoomLock = jest.fn(async () => undefined);
    await runSableCalendarMirrorOnce(pair, port);
    expect(port.inspectRooms).not.toHaveBeenCalled();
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

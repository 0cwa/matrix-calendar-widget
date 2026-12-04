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
import { createHash, randomUUID } from 'node:crypto';

export const SABLE_CALENDAR_ROOM_TYPE = 'chat.commet.calendar';
export const SABLE_CALENDAR_CREATE_EVENT = 'chat.commet.calendar_create';
export const SABLE_CALENDARS_STATE_EVENT = 'chat.commet.calendars';
export const SABLE_CALENDAR_EVENTS_EVENT = 'chat.commet.calendar_events';
export const SABLE_CALENDAR_EVENT_FORMAT = 'chat.commet.calendar.event.rfc8984';
export const SABLE_CALENDAR_MIRROR_MAX_RECOVERY_LOOKUPS_PER_POLL = 32;

export type SableCalendarMirrorPair = Readonly<{
  sourceRoomId: string;
  destinationRoomId: string;
}>;

export type SableCalendarEvent = Readonly<Record<string, unknown>> & {
  '@type': 'Event';
  uid: string;
  start: string;
  duration: string;
};

export type SableCalendarEventProjection = Readonly<{
  event: SableCalendarEvent;
  revision: string;
}>;

export type SableCalendarMirrorHoldReason =
  | 'invalid-uid'
  | 'unsupported-status'
  | 'recurrence'
  | 'timezone'
  | 'invalid-timing';

export type SableCalendarEventProjectionResult =
  | { kind: 'project'; projection: SableCalendarEventProjection }
  | { kind: 'cancel'; uid: string }
  | { kind: 'hold'; reason: SableCalendarMirrorHoldReason };

export type SableCalendarMirrorRecord = Readonly<{
  sourceRoomId: string;
  destinationRoomId: string;
  uid: string;
  revision: string;
  currentEventId: string;
  pendingRedactionEventIds: readonly string[];
  cancelled: boolean;
  pendingPublications?: readonly {
    revision: string;
    transactionId: string;
    marker: string;
    boundary?: string;
    cursor?: string;
    lookupComplete?: boolean;
    sender?: string;
    deviceId?: string;
  }[];
}>;

export type SableCalendarMirrorSnapshot = Readonly<{
  /** False means the scan was bounded, incomplete, or otherwise non-authoritative. */
  authoritative: boolean;
  events: readonly CalendarEvent[];
}>;

/** True when any VEVENT in the raw resource is explicitly private/confidential. */
export function containsPrivateSableSourceEvent(icalendar: string): boolean {
  const unfolded = icalendar.replace(/\r?\n[ \t]/gu, '');
  const components = unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/giu) ?? [];
  return components.some((component) =>
    component.split(/\r?\n/u).some((line) => {
      const property = /^CLASS(?:;[^:]*)?:(.*)$/iu.exec(line);
      if (!property) return false;
      const value = property[1].trim().replace(/^"|"$/gu, '').toUpperCase();
      return (
        value === 'PRIVATE' || value === 'CONFIDENTIAL' || value === 'PERSONAL'
      );
    }),
  );
}

export interface SableCalendarMirrorPort {
  inspectRooms(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ): Promise<{
    destinationRoomType?: string;
    destinationJoinRule?: string;
    destinationVisibility?: string;
    destinationHistoryVisibility?: string;
    destinationCanSendCalendarEvents: boolean;
    destinationCanRedactOwnEvents: boolean;
    sourceAudience: readonly string[];
    destinationAudience: readonly string[];
    /** A server-side binding must resolve the source to an app-owned room calendar. */
    sourceCalendarBindingExists: boolean;
    sameRoom: boolean;
    botIsSteward: boolean;
    safeForOwnedCleanup: boolean;
  }>;
  readCanonicalSource(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ): Promise<SableCalendarMirrorSnapshot>;
  listOwnedProjections(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ): Promise<readonly SableCalendarMirrorRecord[]>;
  publish(
    pair: SableCalendarMirrorPair,
    uid: string,
    projection: SableCalendarEventProjection,
    transactionId: string,
    marker: string,
    signal?: AbortSignal,
  ): Promise<string>;
  capturePublicationScope(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ): Promise<{ boundary: string; sender: string; deviceId: string }>;
  redactOwnedEvent(
    pair: SableCalendarMirrorPair,
    eventId: string,
    transactionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  findPublishedEvent(
    pair: SableCalendarMirrorPair,
    marker: string,
    boundary: string,
    cursor: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ eventId?: string; cursor?: string; complete: boolean }>;
  withRoomLock<T>(
    pair: SableCalendarMirrorPair,
    action: () => Promise<T>,
  ): Promise<T | undefined>;
  save(record: SableCalendarMirrorRecord, signal?: AbortSignal): Promise<void>;
}

export class SableCalendarMirrorError extends Error {
  constructor(readonly code: 'ineligible' | 'source-unavailable') {
    super(`Sable calendar mirror ${code.replaceAll('-', ' ')}`);
    this.name = 'SableCalendarMirrorError';
  }
}

/**
 * Serialize explicit pairs from server configuration. Duplicate rooms are
 * rejected so a collection cannot be silently mirrored to multiple audiences.
 */
export function parseSableCalendarMirrorPairs(
  serialized: string | undefined,
): readonly SableCalendarMirrorPair[] {
  if (!serialized) return Object.freeze([]);

  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error('SABLE_CALENDAR_MIRRORS must be valid JSON');
  }
  if (!Array.isArray(value)) {
    throw new Error('SABLE_CALENDAR_MIRRORS must be an array');
  }

  const sourceRooms = new Set<string>();
  const destinationRooms = new Set<string>();
  const allRooms = new Set<string>();
  const pairs: SableCalendarMirrorPair[] = [];
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      Object.getPrototypeOf(entry) !== Object.prototype
    ) {
      throw new Error('SABLE_CALENDAR_MIRRORS contains an invalid pair');
    }
    const record = entry as Record<string, unknown>;
    if (
      Reflect.ownKeys(record).length !== 2 ||
      typeof record.sourceRoomId !== 'string' ||
      typeof record.destinationRoomId !== 'string' ||
      !record.sourceRoomId.startsWith('!') ||
      !record.destinationRoomId.startsWith('!') ||
      sourceRooms.has(record.sourceRoomId) ||
      destinationRooms.has(record.destinationRoomId) ||
      allRooms.has(record.sourceRoomId) ||
      allRooms.has(record.destinationRoomId)
    ) {
      throw new Error(
        'SABLE_CALENDAR_MIRRORS contains an invalid or duplicate pair',
      );
    }
    sourceRooms.add(record.sourceRoomId);
    destinationRooms.add(record.destinationRoomId);
    allRooms.add(record.sourceRoomId);
    allRooms.add(record.destinationRoomId);
    pairs.push(
      Object.freeze({
        sourceRoomId: record.sourceRoomId,
        destinationRoomId: record.destinationRoomId,
      }),
    );
  }
  return Object.freeze(pairs);
}

/**
 * Project only VEVENT shapes whose time semantics have an exact supported
 * JSCalendar representation. Floating, recurrence, and non-UTC zoned times
 * stay in CalDAV and are held instead of being assigned a guessed instant.
 */
export function projectSableCalendarEvent(
  source: CalendarEvent,
): SableCalendarEventProjectionResult {
  if (!isValidUid(source.uid)) return { kind: 'hold', reason: 'invalid-uid' };
  if (source.status === 'cancelled') return { kind: 'cancel', uid: source.uid };
  if (
    source.status &&
    source.status !== 'confirmed' &&
    source.status !== 'tentative'
  ) {
    return { kind: 'hold', reason: 'unsupported-status' };
  }
  if (source.recurrence || source.unsupportedRecurrence) {
    return { kind: 'hold', reason: 'recurrence' };
  }
  if (source.unsupportedTimezone) return { kind: 'hold', reason: 'timezone' };

  let start: string;
  let duration: string;
  let timeZone: string | undefined;
  let showWithoutTime: boolean | undefined;
  if (source.timing.type === 'all-day') {
    const days = daysBetween(source.timing.startDate, source.timing.endDate);
    if (days === undefined || days < 1) {
      return { kind: 'hold', reason: 'invalid-timing' };
    }
    start = source.timing.startDate;
    duration = `P${days}D`;
    showWithoutTime = true;
  } else {
    const { start: startValue, end: endValue } = source.timing;
    if (startValue.type !== 'zoned' || endValue.type !== 'zoned') {
      return { kind: 'hold', reason: 'timezone' };
    }
    if (
      !isSupportedUtcZone(startValue.timezone) ||
      startValue.timezone !== endValue.timezone
    ) {
      return { kind: 'hold', reason: 'timezone' };
    }
    const startMs = parseUtcLocalDateTime(startValue.local);
    const endMs = parseUtcLocalDateTime(endValue.local);
    if (startMs === undefined || endMs === undefined || endMs <= startMs) {
      return { kind: 'hold', reason: 'invalid-timing' };
    }
    const seconds = Math.floor((endMs - startMs) / 1000);
    if (seconds < 1) return { kind: 'hold', reason: 'invalid-timing' };
    start = startValue.local;
    duration = durationFromSeconds(seconds);
    timeZone = 'Etc/UTC';
  }

  const event: SableCalendarEvent = Object.freeze({
    '@type': 'Event',
    uid: source.uid,
    start,
    duration,
    ...(timeZone ? { timeZone } : {}),
    ...(showWithoutTime ? { showWithoutTime } : {}),
    ...(source.title ? { title: source.title } : {}),
    ...(source.description ? { description: source.description } : {}),
    ...(source.location
      ? {
          locations: {
            'urn:matrix-calendar-widget:location': { name: source.location },
          },
        }
      : {}),
    ...(source.status === 'tentative' ? { status: 'tentative' } : {}),
  });
  return {
    kind: 'project',
    projection: {
      event,
      revision: createHash('sha256')
        .update(JSON.stringify(event))
        .digest('hex'),
    },
  };
}

/** Commet's documented timeline event envelope, anchored to its calendar ID. */
export function createSableCalendarTimelineContent(
  anchorEventId: string,
  event: SableCalendarEvent,
  marker?: string,
): Readonly<Record<string, unknown>> {
  if (!anchorEventId.startsWith('$')) {
    throw new Error('Sable calendar anchor event ID is invalid');
  }
  return Object.freeze({
    'm.relates_to': { rel_type: 'm.reference', event_id: anchorEventId },
    format: SABLE_CALENDAR_EVENT_FORMAT,
    events: [{ event }],
    ...(marker
      ? { 'org.matrix-calendar-widget.sable_mirror': { marker } }
      : {}),
  });
}

/** State binding used by Sable to discover its calendar timeline anchor. */
export function createSableCalendarIndexContent(
  anchorEventId: string,
): Readonly<{ calendars: readonly [string] }> {
  if (!anchorEventId.startsWith('$')) {
    throw new Error('Sable calendar anchor event ID is invalid');
  }
  return Object.freeze({ calendars: [anchorEventId] });
}

export function isEligibleSableCalendarMirrorRooms(
  result: Awaited<ReturnType<SableCalendarMirrorPort['inspectRooms']>>,
): boolean {
  return (
    result.sameRoom &&
    result.destinationRoomType === SABLE_CALENDAR_ROOM_TYPE &&
    result.destinationJoinRule === 'invite' &&
    result.destinationVisibility === 'private' &&
    result.destinationHistoryVisibility === 'joined' &&
    result.destinationCanSendCalendarEvents &&
    result.destinationCanRedactOwnEvents &&
    result.sourceCalendarBindingExists &&
    result.botIsSteward
  );
}

/** One non-overlapping poll run; every side effect is keyed to owned state. */
export async function runSableCalendarMirrorOnce(
  pair: SableCalendarMirrorPair,
  port: SableCalendarMirrorPort,
  signal?: AbortSignal,
): Promise<void> {
  const result = await port.withRoomLock(pair, () =>
    runLocked(pair, port, signal),
  );
  if (result === undefined) return;
}

async function runLocked(
  pair: SableCalendarMirrorPair,
  port: SableCalendarMirrorPort,
  signal?: AbortSignal,
): Promise<void> {
  const initialRoomState = await port.inspectRooms(pair, signal);
  if (!isEligibleSableCalendarMirrorRooms(initialRoomState)) {
    if (initialRoomState.safeForOwnedCleanup) {
      const cleanupRecords = await port.listOwnedProjections(pair, signal);
      if (cleanupRecords.length > 0) {
        const recovered = await recoverPendingPublications(
          pair,
          cleanupRecords,
          port,
          signal,
        );
        for (const record of recovered) {
          await retireProjectionIfNeeded(pair, record, port, signal);
        }
        return;
      }
    }
    throw new SableCalendarMirrorError('ineligible');
  }

  let records = await port.listOwnedProjections(pair, signal);
  const byUid = new Map(records.map((record) => [record.uid, record]));

  const source = await port.readCanonicalSource(pair, signal);
  if (!source.authoritative)
    throw new SableCalendarMirrorError('source-unavailable');
  const roomState = await port.inspectRooms(pair, signal);
  const eligibleAfterRead = isEligibleSableCalendarMirrorRooms(roomState);
  records = await recoverPendingPublications(pair, records, port, signal);
  for (const record of records) byUid.set(record.uid, record);
  if (!eligibleAfterRead) {
    if (roomState.safeForOwnedCleanup) {
      for (const record of records)
        await retireProjectionIfNeeded(pair, record, port, signal);
      return;
    }
    throw new SableCalendarMirrorError('ineligible');
  }
  const observed = new Set<string>();
  const held = new Set<string>();

  for (const event of source.events) {
    const result = projectSableCalendarEvent(event);
    const uid =
      result.kind === 'project'
        ? result.projection.event.uid
        : result.kind === 'cancel'
          ? result.uid
          : event.uid;
    if (result.kind === 'hold') {
      held.add(uid);
      continue;
    }
    observed.add(uid);
    const existing = byUid.get(uid);
    if (result.kind === 'cancel') {
      if (existing)
        await retireProjectionIfNeeded(pair, existing, port, signal);
      continue;
    }
    if (
      existing?.revision === result.projection.revision &&
      !existing.cancelled
    ) {
      await flushPendingRedactions(pair, existing, port, signal);
      continue;
    }

    const pending = existing?.pendingPublications?.find(
      (item) => item.revision === result.projection.revision,
    );
    let intent = pending;
    if (intent) {
      if (!intent.boundary || !intent.sender || !intent.deviceId) continue;
      if (!intent.lookupComplete) continue;
      const currentScope = await port
        .capturePublicationScope(pair, signal)
        .catch(() => undefined);
      if (
        !currentScope ||
        currentScope.sender !== intent.sender ||
        currentScope.deviceId !== intent.deviceId
      )
        continue;
      intent = { ...intent, lookupComplete: false };
      const prepared = {
        ...(existing as SableCalendarMirrorRecord),
        pendingPublications: (existing?.pendingPublications ?? []).map(
          (item) => (item.marker === pending?.marker ? intent! : item),
        ),
      };
      await port.save(prepared, signal);
      byUid.set(uid, prepared);
    } else {
      const scope = await port.capturePublicationScope(pair, signal);
      intent = {
        revision: result.projection.revision,
        transactionId: `sable-calendar-${randomUUID()}`,
        marker: randomUUID(),
        ...scope,
      };
    }
    const dispatchRoomState = await port.inspectRooms(pair, signal);
    if (!isEligibleSableCalendarMirrorRooms(dispatchRoomState)) {
      if (dispatchRoomState.safeForOwnedCleanup) {
        if (existing)
          await retireProjectionIfNeeded(pair, existing, port, signal);
        return;
      }
      throw new SableCalendarMirrorError('ineligible');
    }
    const intentRecord = {
      sourceRoomId: pair.sourceRoomId,
      destinationRoomId: pair.destinationRoomId,
      uid,
      revision: existing?.revision ?? '',
      currentEventId: existing?.currentEventId ?? '',
      pendingRedactionEventIds: existing?.pendingRedactionEventIds ?? [],
      cancelled: false,
      pendingPublications: [
        ...(existing?.pendingPublications ?? []).filter(
          (item) => item.marker !== intent.marker,
        ),
        intent,
      ],
    };
    await port.save(intentRecord, signal);
    const eventId = await port.publish(
      pair,
      uid,
      result.projection,
      intent.transactionId,
      intent.marker,
      signal,
    );
    const replacement: SableCalendarMirrorRecord = {
      sourceRoomId: pair.sourceRoomId,
      destinationRoomId: pair.destinationRoomId,
      uid,
      revision: result.projection.revision,
      currentEventId: eventId,
      pendingRedactionEventIds: existing
        ? uniqueEventIds([
            ...existing.pendingRedactionEventIds,
            ...(existing.currentEventId ? [existing.currentEventId] : []),
          ]).filter((id) => id !== eventId)
        : [],
      cancelled: false,
      pendingPublications: (intentRecord.pendingPublications ?? []).filter(
        (item) => item.marker !== intent.marker,
      ),
    };
    await port.save(replacement, signal);
    await flushPendingRedactions(pair, replacement, port, signal);
  }

  if (!source.authoritative) return;
  for (const record of records) {
    if (observed.has(record.uid)) continue;
    if (held.has(record.uid)) {
      if (record.pendingRedactionEventIds.length > 0)
        await flushPendingRedactions(pair, record, port, signal);
      continue;
    }
    if (record.cancelled) {
      await flushPendingRedactions(pair, record, port, signal);
      continue;
    }
    await retireProjectionIfNeeded(pair, record, port, signal);
  }
}

async function recoverPendingPublications(
  pair: SableCalendarMirrorPair,
  records: readonly SableCalendarMirrorRecord[],
  port: SableCalendarMirrorPort,
  signal?: AbortSignal,
): Promise<SableCalendarMirrorRecord[]> {
  const recovered: SableCalendarMirrorRecord[] = [];
  let lookupCount = 0;
  for (const initial of records) {
    let record = initial;
    for (const pending of [...(record.pendingPublications ?? [])]) {
      const current =
        recovered.find((item) => item.uid === initial.uid) ?? record;
      if (
        !current.pendingPublications?.some(
          (item) => item.marker === pending.marker,
        )
      )
        continue;
      if (!pending.boundary) continue;
      if (lookupCount >= SABLE_CALENDAR_MIRROR_MAX_RECOVERY_LOOKUPS_PER_POLL)
        break;
      lookupCount += 1;
      const lookup = await port.findPublishedEvent(
        pair,
        pending.marker,
        pending.boundary,
        pending.cursor,
        signal,
      );
      const eventId = lookup.eventId;
      if (!eventId) {
        if (!lookup.complete) {
          record = {
            ...current,
            pendingPublications: (current.pendingPublications ?? []).map(
              (item) =>
                item.marker === pending.marker
                  ? { ...item, cursor: lookup.cursor, lookupComplete: false }
                  : item,
            ),
          };
          await port.save(record, signal);
        } else {
          record = {
            ...current,
            pendingPublications: (current.pendingPublications ?? []).map(
              (item) =>
                item.marker === pending.marker
                  ? { ...item, lookupComplete: true }
                  : item,
            ),
          };
          await port.save(record, signal);
        }
        continue;
      }
      record = {
        ...current,
        currentEventId: eventId,
        revision: pending.revision,
        pendingRedactionEventIds: uniqueEventIds([
          ...current.pendingRedactionEventIds,
          ...(current.currentEventId && current.currentEventId !== eventId
            ? [current.currentEventId]
            : []),
        ]),
        pendingPublications: (current.pendingPublications ?? []).filter(
          (item) => item.marker !== pending.marker,
        ),
      };
      await port.save(record, signal);
      const existing = recovered.findIndex((item) => item.uid === initial.uid);
      if (existing < 0) recovered.push(record);
      else recovered[existing] = record;
    }
    const existing = recovered.findIndex((item) => item.uid === initial.uid);
    if (existing < 0) recovered.push(record);
    else recovered[existing] = record;
  }
  return recovered;
}

async function retireProjection(
  pair: SableCalendarMirrorPair,
  record: SableCalendarMirrorRecord,
  port: SableCalendarMirrorPort,
  signal: AbortSignal | undefined,
  cancelled: boolean,
): Promise<void> {
  const pending = uniqueEventIds([
    ...record.pendingRedactionEventIds,
    ...(record.currentEventId ? [record.currentEventId] : []),
  ]);
  const updated = { ...record, pendingRedactionEventIds: pending, cancelled };
  await port.save(updated, signal);
  await flushPendingRedactions(pair, updated, port, signal);
}

async function retireProjectionIfNeeded(
  pair: SableCalendarMirrorPair,
  record: SableCalendarMirrorRecord,
  port: SableCalendarMirrorPort,
  signal?: AbortSignal,
): Promise<void> {
  if (
    record.cancelled &&
    !record.currentEventId &&
    record.pendingRedactionEventIds.length === 0
  )
    return;
  await retireProjection(pair, record, port, signal, true);
}

async function flushPendingRedactions(
  pair: SableCalendarMirrorPair,
  record: SableCalendarMirrorRecord,
  port: SableCalendarMirrorPort,
  signal?: AbortSignal,
): Promise<void> {
  let pending = [...record.pendingRedactionEventIds];
  for (const eventId of pending) {
    const transactionId = `sable-calendar-redact-${createHash('sha256')
      .update(`${pair.sourceRoomId}\n${pair.destinationRoomId}\n${eventId}`)
      .digest('hex')}`;
    await port.redactOwnedEvent(pair, eventId, transactionId, signal);
    pending = pending.filter((candidate) => candidate !== eventId);
    await port.save(
      {
        ...record,
        currentEventId: record.cancelled ? '' : record.currentEventId,
        pendingRedactionEventIds: pending,
      },
      signal,
    );
  }
}

function uniqueEventIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => id.length > 0))];
}

function isValidUid(uid: string): boolean {
  return (
    typeof uid === 'string' &&
    Buffer.byteLength(uid, 'utf8') <= 255 &&
    uid.length > 0
  );
}

function isSupportedUtcZone(zone: string): boolean {
  return zone === 'UTC' || zone === 'Etc/UTC' || zone === 'Etc/GMT';
}

function parseUtcLocalDateTime(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u.test(value)) return undefined;
  const timestamp = Date.parse(`${value}Z`);
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().startsWith(value)
    ? timestamp
    : undefined;
}

function durationFromSeconds(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds ? `${seconds}S` : ''}`;
}

function daysBetween(start: string, end: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(start) || !/^\d{4}-\d{2}-\d{2}$/u.test(end))
    return undefined;
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    new Date(startMs).toISOString().slice(0, 10) !== start ||
    new Date(endMs).toISOString().slice(0, 10) !== end
  ) {
    return undefined;
  }
  return (endMs - startMs) / 86_400_000;
}

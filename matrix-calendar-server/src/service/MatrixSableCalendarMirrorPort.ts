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
import { CalDavEventClient } from '../caldav/CalDavEventClient';
import { ICalendarEventCodec } from '../caldav/ICalendarEventCodecImplementation';
import { MatrixOpenIdCalDavCredentialProvider } from '../caldav/MatrixOpenIdCalDavCredentialProvider';
import type { RoomCalendarBindingRegistry } from './IRoomCalendarBindingRegistry';
import type { PostgresSableCalendarMirrorStore } from './PostgresSableCalendarMirrorStore';
import { RoomCalendarCalDavAccess } from './RoomCalendarCalDavAccess';
import {
  containsPrivateSableSourceEvent,
  createSableCalendarIndexContent,
  createSableCalendarTimelineContent,
  isEligibleSableCalendarMirrorRooms,
  SABLE_CALENDAR_CREATE_EVENT,
  SABLE_CALENDAR_EVENTS_EVENT,
  SABLE_CALENDARS_STATE_EVENT,
  sableMirrorTransactionId,
  type SableCalendarMirrorPair,
  type SableCalendarMirrorPort,
  type SableCalendarMirrorRecord,
} from './SableCalendarMirror';

const codec = new ICalendarEventCodec();
type PowerLevels = {
  users?: Record<string, unknown>;
  users_default?: unknown;
  events?: Record<string, unknown>;
  events_default?: unknown;
  state_default?: unknown;
  redact?: unknown;
};

/** Bridges the mirror engine to the existing room binding, OpenID and Matrix clients. */
export class MatrixSableCalendarMirrorPort implements SableCalendarMirrorPort {
  private readonly anchors = new Map<string, string>();

  constructor(
    private readonly matrix: MatrixClient,
    private readonly access: RoomCalendarCalDavAccess,
    private readonly bindings: RoomCalendarBindingRegistry,
    private readonly store: PostgresSableCalendarMirrorStore,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly maxResponseBytes?: number,
  ) {}

  async inspectRooms(pair: SableCalendarMirrorPair, signal?: AbortSignal) {
    assertNotAborted(signal);
    let binding;
    try {
      binding = await this.bindings.resolve(
        pair.sourceRoomId,
        undefined,
        signal,
      );
    } catch {
      assertNotAborted(signal);
      return deniedRooms();
    }
    const sender = await this.matrix.getUserId();
    const [
      create,
      joinRule,
      visibility,
      sourceAudience,
      destinationAudience,
      levels,
      encryption,
    ] = await Promise.all([
      this.matrix.getRoomStateEvent(
        pair.destinationRoomId,
        'm.room.create',
        '',
      ),
      this.matrix.getRoomStateEvent(
        pair.destinationRoomId,
        'm.room.join_rules',
        '',
      ),
      this.matrix.getDirectoryVisibility(pair.destinationRoomId),
      this.matrix.getJoinedRoomMembers(pair.sourceRoomId),
      this.matrix.getJoinedRoomMembers(pair.destinationRoomId),
      this.getPowerLevels(pair.destinationRoomId),
      optionalState(this.matrix, pair.destinationRoomId, 'm.room.encryption'),
    ]);
    assertNotAborted(signal);
    if (
      !isRecord(create) ||
      typeof create.type !== 'string' ||
      !isRecord(joinRule) ||
      typeof joinRule.join_rule !== 'string' ||
      !levels
    )
      return deniedRooms();
    const senderPower = effectivePower(
      levels.users?.[sender],
      levels.users_default,
    );
    const eventThreshold = effectivePower(
      levels.events?.[SABLE_CALENDAR_EVENTS_EVENT],
      levels.events_default,
    );
    const redactThreshold = effectivePower(levels.redact, undefined);
    const canSend = senderPower >= eventThreshold;
    const canRedactOwn =
      destinationAudience.includes(sender) && senderPower >= redactThreshold;
    const eligible = {
      destinationRoomType: create.type,
      destinationJoinRule: joinRule.join_rule,
      destinationVisibility: visibility,
      destinationCanSendCalendarEvents: canSend && encryption === undefined,
      destinationCanRedactOwnEvents: canRedactOwn,
      sourceAudience,
      destinationAudience,
      sourceCalendarBindingExists:
        binding.roomId === pair.sourceRoomId && sourceAudience.includes(sender),
    };
    if (isEligibleSableCalendarMirrorRooms(eligible)) {
      await this.ensureAnchor(
        pair,
        senderPower,
        effectivePower(levels.state_default, 50),
        eventThreshold,
        signal,
      );
    }
    return eligible;
  }

  async readCanonicalSource(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ): Promise<{
    authoritative: boolean;
    events: readonly import('@matrix-calendar-widget/calendar').CalendarEvent[];
  }> {
    assertNotAborted(signal);
    const binding = await this.bindings.resolve(
      pair.sourceRoomId,
      undefined,
      signal,
    );
    const principal = await this.access.forAuthorizedTarget(
      {
        roomId: pair.sourceRoomId,
        calendarId: binding.calendarId,
        principal: { kind: 'service' },
      },
      'read',
      signal,
    );
    const client = new CalDavEventClient(
      new MatrixOpenIdCalDavCredentialProvider(
        principal.userId,
        principal.credential,
      ),
      this.fetchImpl,
      this.maxResponseBytes,
    );
    const resources = await client.listAllEvents(principal.calendarUrl, signal);
    assertNotAborted(signal);
    const events = [];
    const seen = new Set<string>();
    for (const resource of resources) {
      if (containsPrivateSableSourceEvent(resource.icalendar)) continue;
      const event = codec.parse(
        binding.calendarId,
        resource.href,
        resource.icalendar,
      ).event;
      if (seen.has(event.uid))
        throw new Error('Ambiguous UID in complete CalDAV scan');
      seen.add(event.uid);
      events.push(event);
    }
    return { authoritative: true, events };
  }

  async listOwnedProjections(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ) {
    assertNotAborted(signal);
    const records = await this.store.list(pair);
    assertNotAborted(signal);
    return records;
  }
  async save(record: SableCalendarMirrorRecord, signal?: AbortSignal) {
    assertNotAborted(signal);
    await this.store.save(record);
    assertNotAborted(signal);
  }

  async publish(
    pair: SableCalendarMirrorPair,
    _uid: string,
    projection: import('./SableCalendarMirror').SableCalendarEventProjection,
    transactionId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    assertNotAborted(signal);
    const anchor = this.anchors.get(pairKey(pair));
    if (!anchor) throw new Error('Sable calendar anchor unavailable');
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/send/${encodeURIComponent(SABLE_CALENDAR_EVENTS_EVENT)}/${encodeURIComponent(transactionId)}`;
    const result = await this.matrix.doRequest(
      'PUT',
      path,
      null,
      createSableCalendarTimelineContent(anchor, projection.event),
    );
    assertNotAborted(signal);
    if (
      !isRecord(result) ||
      typeof result.event_id !== 'string' ||
      !result.event_id.startsWith('$')
    )
      throw new Error('Matrix event publication failed');
    return result.event_id;
  }

  async redactOwnedEvent(
    pair: SableCalendarMirrorPair,
    eventId: string,
    transactionId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    assertNotAborted(signal);
    const event = await this.matrix.getEvent(pair.destinationRoomId, eventId);
    assertNotAborted(signal);
    const sender = await this.matrix.getUserId();
    if (
      !isRecord(event) ||
      event.sender !== sender ||
      event.type !== SABLE_CALENDAR_EVENTS_EVENT ||
      event.room_id !== pair.destinationRoomId
    ) {
      throw new Error('Refusing to redact an event not owned by this mirror');
    }
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/redact/${encodeURIComponent(eventId)}/${encodeURIComponent(transactionId)}`;
    await this.matrix.doRequest('PUT', path, null, {});
    assertNotAborted(signal);
  }

  private async ensureAnchor(
    pair: SableCalendarMirrorPair,
    senderPower: number,
    stateThreshold: number,
    eventThreshold: number,
    signal?: AbortSignal,
  ): Promise<void> {
    assertNotAborted(signal);
    const current = await optionalState(
      this.matrix,
      pair.destinationRoomId,
      SABLE_CALENDARS_STATE_EVENT,
    );
    if (
      isRecord(current) &&
      Array.isArray(current.calendars) &&
      current.calendars.length === 1 &&
      typeof current.calendars[0] === 'string' &&
      current.calendars[0].startsWith('$')
    ) {
      const anchorId = current.calendars[0];
      const anchor = await this.matrix.getEvent(
        pair.destinationRoomId,
        anchorId,
      );
      assertNotAborted(signal);
      if (
        !isRecord(anchor) ||
        anchor.type !== SABLE_CALENDAR_CREATE_EVENT ||
        (anchor.room_id !== undefined &&
          anchor.room_id !== pair.destinationRoomId)
      ) {
        throw new Error('Sable calendar anchor is invalid');
      }
      this.anchors.set(pairKey(pair), anchorId);
      return;
    }
    if (current !== undefined) {
      throw new Error('Sable calendar index is malformed');
    }
    // Provisioning writes room state and is restricted to room stewards.
    if (senderPower < Math.max(50, stateThreshold, eventThreshold))
      throw new Error('Sable calendar provisioning requires a steward');
    const txn = sableMirrorTransactionId(pair, 'anchor', 'v1');
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/send/${encodeURIComponent(SABLE_CALENDAR_CREATE_EVENT)}/${encodeURIComponent(txn)}`;
    const result = await this.matrix.doRequest('PUT', path, null, {});
    assertNotAborted(signal);
    if (!isRecord(result) || typeof result.event_id !== 'string')
      throw new Error('Sable calendar anchor creation failed');
    await this.matrix.sendStateEvent(
      pair.destinationRoomId,
      SABLE_CALENDARS_STATE_EVENT,
      '',
      createSableCalendarIndexContent(result.event_id),
    );
    assertNotAborted(signal);
    this.anchors.set(pairKey(pair), result.event_id);
  }

  private async getPowerLevels(
    roomId: string,
  ): Promise<PowerLevels | undefined> {
    try {
      const value: unknown = await this.matrix.getRoomStateEvent(
        roomId,
        'm.room.power_levels',
        '',
      );
      if (!isRecord(value)) return undefined;
      for (const key of ['users', 'events'] as const)
        if (value[key] !== undefined && !isRecord(value[key])) return undefined;
      return value as PowerLevels;
    } catch (error) {
      if (isMissingState(error)) return {};
      throw error;
    }
  }
}

function deniedRooms() {
  return {
    destinationCanSendCalendarEvents: false,
    destinationCanRedactOwnEvents: false,
    sourceAudience: [],
    destinationAudience: [],
    sourceCalendarBindingExists: false,
  };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function effectivePower(value: unknown, fallback: unknown): number {
  const selected = value ?? fallback ?? 0;
  return typeof selected === 'number' && Number.isSafeInteger(selected)
    ? selected
    : -1;
}
function pairKey(pair: SableCalendarMirrorPair): string {
  return `${pair.sourceRoomId}\n${pair.destinationRoomId}`;
}
function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new DOMException('The operation was aborted', 'AbortError');
}
async function optionalState(
  matrix: MatrixClient,
  roomId: string,
  type: string,
): Promise<unknown> {
  try {
    return await matrix.getRoomStateEvent(roomId, type, '');
  } catch (error) {
    if (isMissingState(error)) return undefined;
    throw error;
  }
}
function isMissingState(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'errcode' in error &&
    error.errcode === 'M_NOT_FOUND'
  );
}

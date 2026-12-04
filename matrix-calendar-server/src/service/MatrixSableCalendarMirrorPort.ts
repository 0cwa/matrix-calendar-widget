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

import { Logger } from '@nestjs/common';
import type { MatrixClient } from 'matrix-bot-sdk';
import { CalDavEventClient } from '../caldav/CalDavEventClient';
import { ICalendarEventCodec } from '../caldav/ICalendarEventCodecImplementation';
import { MatrixOpenIdCalDavCredentialProvider } from '../caldav/MatrixOpenIdCalDavCredentialProvider';
import type { RoomCalendarBindingRegistry } from './IRoomCalendarBindingRegistry';
import type { PostgresSableCalendarMirrorStore } from './PostgresSableCalendarMirrorStore';
import { RoomCalendarCalDavAccess } from './RoomCalendarCalDavAccess';
import {
  containsPrivateSableSourceEvent,
  createSableCalendarTimelineContent,
  isEligibleSableCalendarMirrorRooms,
  SABLE_CALENDAR_CREATE_EVENT,
  SABLE_CALENDAR_EVENTS_EVENT,
  SABLE_CALENDAR_ROOM_TYPE,
  SABLE_CALENDARS_STATE_EVENT,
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
  private readonly logger = new Logger(MatrixSableCalendarMirrorPort.name);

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
    let binding:
      Awaited<ReturnType<RoomCalendarBindingRegistry['resolve']>> | undefined;
    try {
      binding = await this.bindings.resolve(
        pair.sourceRoomId,
        undefined,
        signal,
      );
    } catch {
      assertNotAborted(signal);
      binding = undefined;
    }
    const sender = await this.matrix.getUserId();
    const [
      create,
      joinRule,
      visibility,
      historyVisibility,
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
      optionalState(
        this.matrix,
        pair.destinationRoomId,
        'm.room.history_visibility',
      ),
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
    const createThreshold = effectivePower(
      levels.events?.[SABLE_CALENDAR_CREATE_EVENT],
      levels.events_default,
    );
    const indexThreshold = effectivePower(
      levels.events?.[SABLE_CALENDARS_STATE_EVENT],
      levels.state_default,
    );
    const policyThresholds = [
      'm.room.join_rules',
      'm.room.history_visibility',
      'm.room.encryption',
      'm.room.power_levels',
    ].map((type) =>
      effectivePower(levels.events?.[type], levels.state_default),
    );
    const stewardThreshold = Math.max(
      50,
      eventThreshold,
      redactThreshold,
      createThreshold,
      indexThreshold,
      ...policyThresholds,
    );
    const botIsSteward = senderPower >= stewardThreshold;
    const canSend =
      botIsSteward &&
      eventThreshold >= 50 &&
      createThreshold >= 50 &&
      indexThreshold >= 50;
    const canRedactOwn =
      destinationAudience.includes(sender) &&
      senderPower >= redactThreshold &&
      redactThreshold >= 50;
    const eligible = {
      destinationRoomType: create.type,
      destinationJoinRule: joinRule.join_rule,
      destinationVisibility: visibility,
      destinationHistoryVisibility:
        isRecord(historyVisibility) &&
        typeof historyVisibility.history_visibility === 'string'
          ? historyVisibility.history_visibility
          : undefined,
      destinationCanSendCalendarEvents: canSend && encryption === undefined,
      destinationCanRedactOwnEvents: canRedactOwn,
      sourceAudience,
      destinationAudience,
      sourceCalendarBindingExists:
        binding?.roomId === pair.sourceRoomId &&
        sourceAudience.includes(sender),
      sameRoom: pair.sourceRoomId === pair.destinationRoomId,
      botIsSteward,
      safeForOwnedCleanup:
        pair.sourceRoomId === pair.destinationRoomId &&
        create.type === SABLE_CALENDAR_ROOM_TYPE &&
        joinRule.join_rule === 'invite' &&
        visibility === 'private' &&
        isRecord(historyVisibility) &&
        historyVisibility.history_visibility === 'joined' &&
        canRedactOwn,
    };
    if (isEligibleSableCalendarMirrorRooms(eligible)) {
      try {
        await this.ensureAnchor(pair, signal);
      } catch {
        assertNotAborted(signal);
        return { ...eligible, destinationCanSendCalendarEvents: false };
      }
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
    marker: string,
    anchorId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    assertNotAborted(signal);
    if (this.anchors.get(pairKey(pair)) !== anchorId)
      throw new Error('Sable calendar anchor changed before publication');
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/send/${encodeURIComponent(SABLE_CALENDAR_EVENTS_EVENT)}/${encodeURIComponent(transactionId)}`;
    const result = await this.matrix.doRequest(
      'PUT',
      path,
      null,
      createSableCalendarTimelineContent(anchorId, projection.event, marker),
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

  async capturePublicationScope(
    pair: SableCalendarMirrorPair,
    signal?: AbortSignal,
  ) {
    assertNotAborted(signal);
    const anchorId = this.anchors.get(pairKey(pair));
    if (!anchorId) throw new Error('Sable calendar anchor unavailable');
    const identity: unknown = await this.matrix.doRequest(
      'GET',
      '/_matrix/client/v3/account/whoami',
    );
    if (
      !isRecord(identity) ||
      typeof identity.user_id !== 'string' ||
      typeof identity.device_id !== 'string' ||
      !identity.device_id
    )
      throw new Error('Matrix publication device scope is unavailable');
    const sender = await this.matrix.getUserId();
    if (identity.user_id !== sender)
      throw new Error('Matrix publication sender scope changed');
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/messages?${new URLSearchParams({ dir: 'b', limit: '1' })}`;
    const page: unknown = await this.matrix.doRequest('GET', path);
    assertNotAborted(signal);
    if (!isRecord(page) || typeof page.start !== 'string')
      throw new Error('Matrix timeline boundary is unavailable');
    return {
      boundary: page.start,
      sender,
      deviceId: identity.device_id,
      anchorId,
    };
  }

  async redactOwnedEvent(
    pair: SableCalendarMirrorPair,
    eventId: string,
    transactionId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    assertNotAborted(signal);
    const event = await this.matrix
      .getEvent(pair.destinationRoomId, eventId)
      .catch((error: unknown) => {
        this.logger.warn(
          'Sable mirror redaction deferred during event verification',
        );
        throw error;
      });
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
    await this.matrix
      .doRequest('PUT', path, null, {})
      .catch((error: unknown) => {
        this.logger.warn('Sable mirror redaction deferred by Matrix');
        throw error;
      });
    assertNotAborted(signal);
  }

  async findPublishedEvent(
    pair: SableCalendarMirrorPair,
    marker: string,
    boundary: string,
    cursor: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ eventId?: string; cursor?: string; complete: boolean }> {
    const sender = await this.matrix.getUserId();
    assertNotAborted(signal);
    const query = new URLSearchParams({ dir: 'b', limit: '100', to: boundary });
    if (cursor) query.set('from', cursor);
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(pair.destinationRoomId)}/messages?${query}`;
    const result: unknown = await this.matrix
      .doRequest('GET', path)
      .catch((error: unknown) => {
        this.logger.warn('Sable mirror publication lookup deferred by Matrix');
        throw error;
      });
    if (
      !isRecord(result) ||
      !Array.isArray(result.chunk) ||
      typeof result.start !== 'string'
    )
      return { complete: false, cursor };
    for (const candidate of result.chunk) {
      if (
        isRecord(candidate) &&
        typeof candidate.event_id === 'string' &&
        candidate.type === SABLE_CALENDAR_EVENTS_EVENT &&
        candidate.sender === sender &&
        candidate.room_id === pair.destinationRoomId &&
        isRecord(candidate.content) &&
        isRecord(
          candidate.content['org.matrix-calendar-widget.sable_mirror'],
        ) &&
        candidate.content['org.matrix-calendar-widget.sable_mirror'].marker ===
          marker
      )
        return { eventId: candidate.event_id, complete: true };
    }
    if (typeof result.end !== 'string' || result.end === boundary)
      return { complete: true };
    if (result.end === cursor) return { complete: false, cursor };
    return { complete: false, cursor: result.end };
  }

  withRoomLock<T>(pair: SableCalendarMirrorPair, action: () => Promise<T>) {
    return this.store.withRoomLock(pair, action);
  }

  private async ensureAnchor(
    pair: SableCalendarMirrorPair,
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
    throw new Error(
      current === undefined
        ? 'Sable calendar anchor is missing'
        : 'Sable calendar index is malformed',
    );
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
    sameRoom: false,
    botIsSteward: false,
    safeForOwnedCleanup: false,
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

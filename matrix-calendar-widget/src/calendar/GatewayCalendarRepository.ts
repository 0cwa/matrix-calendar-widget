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

import {
  Calendar,
  CalendarEvent,
  CalendarEventDiagnosticsRepository,
  CalendarEventId,
  CalendarEventInput,
  CalendarEventListResult,
  CalendarEventPatch,
  CalendarId,
  CalendarRepository,
  CalendarRepositoryError,
  CalendarTimeRange,
  type CalendarEventProjectionDiagnosticSummary,
} from '@matrix-calendar-widget/calendar';
import { DateTime } from 'luxon';
import type {
  CalendarAppAccount,
  CalendarAppAccountOverview,
  CalendarAppAccountRepository,
  CreatedCalendarAppAccount,
} from './CalendarAppAccountRepository';
import type { CalendarDiagnostics } from './CalendarDiagnosticsRepository';
import type {
  CalendarPrivateClientRepository,
  CreatedPrivateCalendarClient,
  PrivateCalendarClientMetadata,
  PrivateCalendarClientTarget,
} from './CalendarPrivateClientRepository';
import type {
  CalendarPublicFeedPublication,
  CalendarPublicFeedRepository,
} from './CalendarPublicFeedRepository';
import type {
  CalendarRoomReminderAlarmOption,
  CalendarRoomReminderAllDaySchedule,
  CalendarRoomReminderConfiguration,
  CalendarRoomReminderIdentity,
  CalendarRoomReminderRecipient,
  CalendarRoomReminderRepository,
  CalendarRoomReminderTarget,
} from './CalendarRoomReminderRepository';
import type {
  CalendarEventsWithAvailability,
  CalendarListWithAvailability,
  CalendarRoomCapabilities,
  CalendarTargetAvailabilityRepository,
} from './CalendarTargetAvailabilityRepository';
import {
  GatewayCalendarTransport,
  isRoomCalendarAccessDenied,
  RoomCalendarBindingMissingError,
} from './GatewayCalendarTransport';
import {
  parseCalendarAppAccount,
  parseCalendarAppAccountOverview,
  parseCreatedCalendarAppAccount,
} from './gatewayCalendarAppAccountParsers';
import { isRecord, isSafeMatrixRoomId } from './gatewayParserUtils';
import {
  invalidPrivateCalendarClients,
  isPrivateClientGatewayUrl,
  validatePrivateCalendarClientMetadata,
} from './gatewayPrivateClientParsers';
import {
  parseRoomReminderConfiguration,
  parseRoomReminderConfigurationPage,
  parseRoomReminderOptions,
  parseRoomReminderRecipients,
} from './gatewayReminderParsers';

type CalendarTarget = 'personal' | 'room';

type CalendarReference = {
  target: CalendarTarget;
  calendarId: CalendarId;
  publicCalendarId: CalendarId;
};

type EventReference = CalendarReference & {
  eventId: CalendarEventId;
  publicEventId: CalendarEventId;
  etag?: string;
};

const PUBLIC_CALENDAR_ID_PREFIX = 'matrix-calendar-target://';
const PUBLIC_EVENT_ID_PREFIX = 'matrix-calendar-event://';

type CalendarGatewayContextResource = {
  roomId?: unknown;
  roomCalendar?: unknown;
};

type CalendarGatewayEventResource = {
  event: CalendarEvent;
  etag: string;
};

type CalendarGatewayEventListResource = {
  events: CalendarGatewayEventResource[];
  diagnostics: CalendarEventProjectionDiagnosticSummary[];
};

export type GatewayCalendarRepositoryOptions = {
  baseUrl: string;
  roomId: string;
  getAuthorizationHeader: () => Promise<string | undefined>;
  getViewerTimezone?: () => string;
  getRoomCalendarCapabilities?: () => Promise<
    CalendarRoomCapabilities | undefined
  >;
  fetchImpl?: typeof fetch;
};

export class GatewayCalendarRepository
  implements
    CalendarRepository,
    CalendarEventDiagnosticsRepository,
    CalendarTargetAvailabilityRepository,
    CalendarRoomReminderRepository,
    CalendarPublicFeedRepository,
    CalendarPrivateClientRepository,
    CalendarAppAccountRepository
{
  private readonly calendarReferences = new Map<
    CalendarId,
    CalendarReference
  >();
  private readonly eventReferencesByPublicId = new Map<
    CalendarEventId,
    EventReference
  >();
  private readonly transport: GatewayCalendarTransport;

  constructor(private readonly options: GatewayCalendarRepositoryOptions) {
    this.transport = new GatewayCalendarTransport(options);
  }

  get roomNameRefreshRoomId(): string {
    return this.options.roomId;
  }

  async refreshRoomCalendarName(): Promise<Calendar> {
    const calendars = await this.transport.requestJson<Calendar[]>(
      this.transport.url('/v1/calendar/calendars', {
        roomId: this.options.roomId,
        target: 'room',
      }),
    );
    if (calendars.length !== 1 || !calendars[0]?.id) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Room calendar unavailable',
      );
    }
    return {
      ...calendars[0],
      id: this.publicCalendarId('room', calendars[0].id),
      operatorManaged: true,
    };
  }

  async listCalendars(): Promise<Calendar[]> {
    return (await this.listCalendarsWithAvailability()).calendars;
  }

  async listCalendarsWithAvailability(
    onRoomReady?: (result: CalendarListWithAvailability) => void,
  ): Promise<CalendarListWithAvailability> {
    const personalPromise = this.transport.requestJson<Calendar[]>(
      this.transport.url('/v1/calendar/calendars', {
        roomId: this.options.roomId,
        target: 'personal',
      }),
    );
    // Attach a rejection handler immediately while room context is loading.
    const personalSettled = Promise.allSettled([personalPromise]);
    const capabilitiesResult = await Promise.allSettled([
      this.loadRawRoomCalendarCapabilities(),
    ]).then(([result]) => result);
    const calendars: Calendar[] = [];
    let partialAvailability = false;
    let canManageCalendarCollections = false;
    let roomCapabilities: CalendarRoomCapabilities | undefined;
    let roomAvailability: CalendarListWithAvailability['roomAvailability'] =
      'unavailable';

    if (capabilitiesResult.status === 'rejected') {
      const error = capabilitiesResult.reason;
      if (error instanceof RoomCalendarBindingMissingError) {
        roomAvailability = 'unconfigured';
      } else if (
        error instanceof CalendarRepositoryError &&
        error.message === 'Calendar gateway request failed with status 404'
      ) {
        roomAvailability = 'unknown';
      } else if (isRoomCalendarAccessDenied(error)) {
        roomAvailability = 'access-denied';
      }
    } else if (capabilitiesResult.value) {
      const capabilities = capabilitiesResult.value;
      if (capabilities.canReadEvents) {
        try {
          const roomCalendars = await this.transport.requestJson<Calendar[]>(
            this.transport.url('/v1/calendar/calendars', {
              roomId: this.options.roomId,
              target: 'room',
            }),
          );
          if (
            roomCalendars.length !== 1 ||
            roomCalendars[0]?.id !== capabilities.calendarId
          ) {
            throw new CalendarRepositoryError(
              'request-failed',
              'Room calendar target did not match the validated context',
            );
          }
          roomCapabilities = capabilities;
          roomAvailability = 'ready';
          calendars.push(
            ...roomCalendars.map((calendar) =>
              this.rememberCalendar('room', {
                ...calendar,
                operatorManaged: true,
                canManagePublicFeed: capabilities.canManagePublicFeed === true,
                canManagePrivateClients:
                  capabilities.canManagePrivateClients === true,
              }),
            ),
          );
        } catch (error) {
          if (error instanceof RoomCalendarBindingMissingError) {
            roomAvailability = 'unconfigured';
          } else if (isRoomCalendarAccessDenied(error)) {
            roomAvailability = 'access-denied';
          } else {
            roomAvailability = 'unavailable';
          }
        }
      } else {
        roomAvailability = 'unknown';
        roomCapabilities = capabilities;
      }
    }

    if (
      onRoomReady &&
      (calendars.length > 0 ||
        ['access-denied', 'unconfigured', 'unknown'].includes(roomAvailability))
    ) {
      onRoomReady({
        calendars: [...calendars],
        partialAvailability,
        canManageCalendarCollections: false,
        roomAvailability,
        roomCapabilities: roomCapabilities
          ? this.toPublicRoomCapabilities(roomCapabilities)
          : undefined,
      });
    }

    const [personalResult] = await personalSettled;
    if (personalResult.status === 'fulfilled') {
      canManageCalendarCollections = true;
      calendars.unshift(
        ...personalResult.value.map((calendar) =>
          this.rememberCalendar('personal', calendar),
        ),
      );
    } else if (!(
      (calendars.length > 0 ||
        ['access-denied', 'unconfigured', 'disabled', 'unknown'].includes(
          roomAvailability,
        )) &&
      personalResult.reason instanceof CalendarRepositoryError &&
      (personalResult.reason.code === 'authentication-required' ||
        personalResult.reason.message ===
          'Calendar gateway request failed with status 403')
    )) {
      partialAvailability = true;
    }

    const hasRoomCalendar = calendars.some(
      (calendar) => this.calendarReferences.get(calendar.id)?.target === 'room',
    );
    if (
      personalResult.status === 'rejected' &&
      !hasRoomCalendar &&
      !(
        ['access-denied', 'unconfigured', 'disabled', 'unknown'].includes(
          roomAvailability,
        ) &&
        personalResult.reason instanceof CalendarRepositoryError &&
        personalResult.reason.message ===
          'Calendar gateway request failed with status 403'
      )
    ) {
      throw personalResult.reason;
    }

    return {
      calendars,
      partialAvailability,
      canManageCalendarCollections,
      roomAvailability,
      roomCapabilities: roomCapabilities
        ? this.toPublicRoomCapabilities(roomCapabilities)
        : undefined,
    };
  }

  async getRoomCalendarCapabilities(): Promise<
    CalendarRoomCapabilities | undefined
  > {
    const capabilities = await this.loadRawRoomCalendarCapabilities();
    return capabilities
      ? this.toPublicRoomCapabilities(capabilities)
      : undefined;
  }

  private async loadRawRoomCalendarCapabilities(): Promise<
    CalendarRoomCapabilities | undefined
  > {
    if (this.options.getRoomCalendarCapabilities) {
      return validateRoomCapabilities(
        await this.options.getRoomCalendarCapabilities(),
      );
    }

    const context =
      await this.transport.requestJson<CalendarGatewayContextResource>(
        this.transport.url('/v1/calendar/context', {
          roomId: this.options.roomId,
        }),
      );
    const capabilities = validateRoomCapabilities(context?.roomCalendar);
    if (!capabilities) {
      return undefined;
    }
    if (
      !isSafeMatrixRoomId(context?.roomId) ||
      context.roomId !== this.options.roomId
    ) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Calendar gateway returned an invalid authorized room context',
      );
    }
    return { ...capabilities, roomId: context.roomId };
  }

  private toPublicRoomCapabilities(
    capabilities: CalendarRoomCapabilities,
  ): CalendarRoomCapabilities {
    return {
      ...capabilities,
      // Calendar/event IDs exposed to the widget are target-scoped.
      // Keep room capabilities in that same namespace so callers can compare
      // them with projected event and calendar IDs.
      calendarId: this.publicCalendarId('room', capabilities.calendarId),
    };
  }

  async getPublicCalendarFeedPublication(
    calendarId: CalendarId,
  ): Promise<CalendarPublicFeedPublication> {
    const reference = this.referenceForCalendar(calendarId);
    return this.transport.requestJson<CalendarPublicFeedPublication>(
      this.transport.url('/v1/calendar-feeds/publication', {
        target: reference.target,
        calendarId: reference.calendarId,
        ...(reference.target === 'room' ? { roomId: this.options.roomId } : {}),
      }),
      { cache: 'no-store' },
    );
  }

  async publishPublicCalendarFeed(
    calendarId: CalendarId,
    confirmed: boolean,
  ): Promise<CalendarPublicFeedPublication> {
    const reference = this.referenceForCalendar(calendarId);
    return this.transport.requestJson<CalendarPublicFeedPublication>(
      this.transport.url('/v1/calendar-feeds/publication', {}),
      {
        method: 'PUT',
        body: JSON.stringify({
          target: reference.target,
          calendarId: reference.calendarId,
          ...(reference.target === 'room'
            ? { roomId: this.options.roomId }
            : {}),
          confirmed,
        }),
      },
    );
  }

  async unpublishPublicCalendarFeed(
    calendarId: CalendarId,
  ): Promise<CalendarPublicFeedPublication> {
    const reference = this.referenceForCalendar(calendarId);
    return this.transport.requestJson<CalendarPublicFeedPublication>(
      this.transport.url('/v1/calendar-feeds/publication', {}),
      {
        method: 'DELETE',
        body: JSON.stringify({
          target: reference.target,
          calendarId: reference.calendarId,
          ...(reference.target === 'room'
            ? { roomId: this.options.roomId }
            : {}),
        }),
      },
    );
  }

  async listPrivateCalendarClients(
    calendarId: CalendarId,
  ): Promise<readonly PrivateCalendarClientMetadata[]> {
    const target = this.privateClientTargetForCalendar(calendarId);
    const clients = await this.transport.requestJson<unknown>(
      this.transport.url('/v1/calendar/private-clients', {
        target: target.target,
        calendarId: target.calendarId,
        ...(target.target === 'room' ? { roomId: target.roomId } : {}),
      }),
      { cache: 'no-store' },
    );
    if (!Array.isArray(clients)) throw invalidPrivateCalendarClients();
    return Object.freeze(
      clients.map((client) =>
        validatePrivateCalendarClientMetadata(client, target),
      ),
    );
  }

  async createPrivateCalendarClient(
    calendarId: CalendarId,
  ): Promise<CreatedPrivateCalendarClient> {
    const target = this.privateClientTargetForCalendar(calendarId);
    const result = await this.transport.requestJson<unknown>(
      this.transport.url('/v1/calendar/private-clients', {}),
      {
        method: 'POST',
        body: JSON.stringify(target),
      },
    );
    if (!isRecord(result) || !('client' in result)) {
      throw invalidPrivateCalendarClients();
    }
    const client = validatePrivateCalendarClientMetadata(result.client, target);
    if (
      typeof result.secret !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/u.test(result.secret) ||
      typeof result.calendarUrl !== 'string' ||
      !isPrivateClientGatewayUrl(
        result.calendarUrl,
        client.appId,
        this.options.baseUrl,
      )
    ) {
      throw invalidPrivateCalendarClients();
    }
    return Object.freeze({
      client,
      secret: result.secret,
      calendarUrl: result.calendarUrl,
    });
  }

  async revokePrivateCalendarClient(
    appId: string,
  ): Promise<PrivateCalendarClientMetadata> {
    if (!/^mcwpc~[a-f0-9]{48}$/u.test(appId)) {
      throw invalidPrivateCalendarClients();
    }
    const result = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/private-clients/${encodeURIComponent(appId)}`,
        {},
      ),
      { method: 'DELETE' },
    );
    if (!isRecord(result) || !('target' in result)) {
      throw invalidPrivateCalendarClients();
    }
    const metadata = validatePrivateCalendarClientMetadata(result);
    if (metadata.appId !== appId) throw invalidPrivateCalendarClients();
    return metadata;
  }

  async getCalendarAppAccountOverview(): Promise<CalendarAppAccountOverview> {
    const roomId = this.options.roomId;
    const result = await this.transport.requestJson<unknown>(
      this.transport.url(
        '/v1/calendar/private-accounts',
        roomId ? { roomId } : {},
      ),
      { cache: 'no-store' },
    );
    return parseCalendarAppAccountOverview(result, roomId);
  }

  async createCalendarAppAccount(): Promise<CreatedCalendarAppAccount> {
    const roomId = this.options.roomId;
    const result = await this.transport.requestJson<unknown>(
      this.transport.url('/v1/calendar/private-accounts', {}),
      { method: 'POST', body: JSON.stringify(roomId ? { roomId } : {}) },
    );
    return parseCreatedCalendarAppAccount(result, this.options.baseUrl);
  }

  async refreshCalendarAppAccount(appId: string): Promise<CalendarAppAccount> {
    if (!/^mcwpc~[a-f0-9]{48}$/u.test(appId)) {
      throw invalidPrivateCalendarClients();
    }
    const roomId = this.options.roomId;
    const result = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/private-accounts/${encodeURIComponent(appId)}/refresh`,
        {},
      ),
      { method: 'POST', body: JSON.stringify(roomId ? { roomId } : {}) },
    );
    const account = parseCalendarAppAccount(result);
    if (account.appId !== appId) throw invalidPrivateCalendarClients();
    return account;
  }

  async revokeCalendarAppAccount(appId: string): Promise<CalendarAppAccount> {
    if (!/^mcwpc~[a-f0-9]{48}$/u.test(appId)) {
      throw invalidPrivateCalendarClients();
    }
    const result = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/private-accounts/${encodeURIComponent(appId)}`,
        {},
      ),
      { method: 'DELETE' },
    );
    const account = parseCalendarAppAccount(result);
    if (account.appId !== appId) throw invalidPrivateCalendarClients();
    return account;
  }

  async setRoomCalendarAppSharing(enabled: boolean): Promise<boolean> {
    const roomId = this.options.roomId;
    if (!roomId) throw invalidPrivateCalendarClients();
    const result = await this.transport.requestJson<unknown>(
      this.transport.url(
        '/v1/calendar/private-accounts/room-subscriptions',
        {},
      ),
      { method: 'PUT', body: JSON.stringify({ roomId, enabled }) },
    );
    if (
      !isRecord(result) ||
      result.roomId !== roomId ||
      typeof result.enabled !== 'boolean'
    ) {
      throw invalidPrivateCalendarClients();
    }
    return result.enabled;
  }

  async listRoomReminderAlarmOptions(
    calendarId: CalendarId,
    eventId: CalendarEventId,
  ): Promise<CalendarRoomReminderAlarmOption[]> {
    const reference = this.roomEventReference(calendarId, eventId);
    const response = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/rooms/${encodePathSegment(this.options.roomId)}/reminders/options`,
        { eventId: reference.eventId },
      ),
      { cache: 'no-store' },
    );
    return parseRoomReminderOptions(response);
  }

  async listRoomReminderRecipients(): Promise<CalendarRoomReminderRecipient[]> {
    const response = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/rooms/${encodePathSegment(this.options.roomId)}/reminders/recipients`,
        {},
      ),
      { cache: 'no-store' },
    );
    return parseRoomReminderRecipients(response);
  }

  async listRoomReminderConfigurations(): Promise<
    CalendarRoomReminderConfiguration[]
  > {
    const configurations: CalendarRoomReminderConfiguration[] = [];
    let cursor: string | undefined;
    const maxPages = 20;
    for (let page = 0; page < maxPages; page += 1) {
      const response = await this.transport.requestJson<unknown>(
        this.transport.url(
          `/v1/calendar/rooms/${encodePathSegment(this.options.roomId)}/reminders`,
          { limit: '100', ...(cursor ? { cursor } : {}) },
        ),
        { cache: 'no-store' },
      );
      const parsed = parseRoomReminderConfigurationPage(response);
      configurations.push(...parsed.items);
      if (!parsed.nextCursor) {
        return configurations;
      }
      cursor = parsed.nextCursor;
    }
    throw new CalendarRepositoryError(
      'request-failed',
      'Room reminder settings are unavailable',
    );
  }

  async enableRoomReminder(
    calendarId: CalendarId,
    eventId: CalendarEventId,
    alarmUid: string,
    recurrenceId: string | null,
    target: CalendarRoomReminderTarget,
    allDaySchedule: CalendarRoomReminderAllDaySchedule | null,
  ): Promise<CalendarRoomReminderConfiguration> {
    const reference = this.roomEventReference(calendarId, eventId);
    const response = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/rooms/${encodePathSegment(this.options.roomId)}/reminders`,
        {},
      ),
      {
        method: 'PUT',
        cache: 'no-store',
        body: JSON.stringify({
          eventId: reference.eventId,
          recurrenceId,
          alarmUid,
          target,
          allDaySchedule,
        }),
      },
    );
    return parseRoomReminderConfiguration(response);
  }

  async disableRoomReminder(
    identity: CalendarRoomReminderIdentity,
  ): Promise<void> {
    const response = await this.transport.requestJson<unknown>(
      this.transport.url(
        `/v1/calendar/rooms/${encodePathSegment(this.options.roomId)}/reminders`,
        {},
      ),
      {
        method: 'DELETE',
        cache: 'no-store',
        body: JSON.stringify(identity),
      },
    );
    if (
      !response ||
      typeof response !== 'object' ||
      !('deleted' in response) ||
      response.deleted !== true
    ) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Room reminder settings are unavailable',
      );
    }
  }

  async getCalendarDiagnostics(): Promise<CalendarDiagnostics> {
    return this.transport.requestJson<CalendarDiagnostics>(
      this.transport.url('/v1/calendar/calendars/diagnostics', {
        roomId: this.options.roomId,
        target: 'personal',
      }),
    );
  }

  async createCalendar(name: string): Promise<Calendar> {
    return this.rememberCalendar(
      'personal',
      await this.transport.requestJson<Calendar>(
        this.transport.url('/v1/calendar/calendars', {
          roomId: this.options.roomId,
          target: 'personal',
        }),
        {
          method: 'POST',
          body: JSON.stringify({ name }),
        },
      ),
    );
  }

  async renameCalendar(calendarId: CalendarId, name: string): Promise<void> {
    const reference = this.managedCalendarReference(calendarId);
    await this.transport.requestVoid(
      this.transport.url('/v1/calendar/calendars', {
        roomId: this.options.roomId,
        target: reference.target,
        calendarId: reference.calendarId,
      }),
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      },
    );
  }

  async updateCalendarDescription(
    calendarId: CalendarId,
    description: string,
  ): Promise<void> {
    const reference = this.managedCalendarReference(calendarId);
    await this.transport.requestVoid(
      this.transport.url('/v1/calendar/calendars/description', {
        roomId: this.options.roomId,
        target: reference.target,
        calendarId: reference.calendarId,
      }),
      {
        method: 'PATCH',
        body: JSON.stringify({ description }),
      },
    );
  }

  async updateCalendarColor(
    calendarId: CalendarId,
    color: string,
  ): Promise<void> {
    const reference = this.managedCalendarReference(calendarId);
    await this.transport.requestVoid(
      this.transport.url('/v1/calendar/calendars/color', {
        roomId: this.options.roomId,
        target: reference.target,
        calendarId: reference.calendarId,
      }),
      {
        method: 'PATCH',
        body: JSON.stringify({ color }),
      },
    );
  }

  async deleteCalendar(calendarId: CalendarId): Promise<void> {
    const reference = this.managedCalendarReference(calendarId);
    try {
      await this.transport.requestVoid(
        this.transport.url('/v1/calendar/calendars', {
          roomId: this.options.roomId,
          target: reference.target,
          calendarId: reference.calendarId,
        }),
        { method: 'DELETE' },
      );
    } catch (error) {
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'event-conflict'
      ) {
        throw new CalendarRepositoryError(
          'request-failed',
          'Calendar deletion was rejected by the gateway',
        );
      }
      throw error;
    }
  }

  async listEvents(
    calendarIds: CalendarId[],
    range: CalendarTimeRange,
  ): Promise<CalendarEvent[]> {
    return (await this.listEventsWithDiagnostics(calendarIds, range)).events;
  }

  async listEventsWithDiagnostics(
    calendarIds: CalendarId[],
    range: CalendarTimeRange,
  ): Promise<CalendarEventListResult> {
    const { partialAvailability: _partialAvailability, ...result } =
      await this.listEventsWithAvailability(calendarIds, range);
    return result;
  }

  async listEventsWithAvailability(
    calendarIds: CalendarId[],
    range: CalendarTimeRange,
  ): Promise<CalendarEventsWithAvailability> {
    const viewerTimezone =
      this.options.getViewerTimezone?.() ?? DateTime.local().zoneName ?? 'UTC';
    const results = await Promise.allSettled(
      calendarIds.map((publicCalendarId) => {
        const reference = this.referenceForCalendar(publicCalendarId);
        return this.transport
          .requestJson<CalendarGatewayEventListResource>(
            this.transport.url('/v1/calendar/events', {
              roomId: this.options.roomId,
              target: reference.target,
              calendarId: reference.calendarId,
              start: range.start,
              end: range.end,
              timezone: viewerTimezone,
            }),
          )
          .then((result) => ({ publicCalendarId, reference, result }));
      }),
    );
    const successfulResults = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    const failedResults = results.filter(
      (result) => result.status === 'rejected',
    );
    if (failedResults.length > 0 && successfulResults.length === 0) {
      throw failedResults[0].reason;
    }

    return {
      events: successfulResults.flatMap(({ reference, result }) =>
        result.events.map((resource) => this.remember(reference, resource)),
      ),
      diagnostics: successfulResults
        .flatMap(({ publicCalendarId, result }) =>
          result.diagnostics.map((diagnostic) => ({
            ...diagnostic,
            calendarId: publicCalendarId,
          })),
        )
        .sort(
          (left, right) =>
            left.calendarId.localeCompare(right.calendarId) ||
            left.reason.localeCompare(right.reason),
        ),
      partialAvailability: failedResults.length > 0,
    };
  }

  async getEvent(
    calendarId: CalendarId,
    eventId: CalendarEventId,
  ): Promise<CalendarEvent> {
    const calendarReference = this.referenceForCalendar(calendarId);
    const reference = this.referenceForEvent(calendarReference, eventId);
    return this.remember(
      calendarReference,
      await this.transport.requestJson<CalendarGatewayEventResource>(
        this.transport.url('/v1/calendar/event', {
          roomId: this.options.roomId,
          target: reference.target,
          calendarId: reference.calendarId,
          eventId: reference.eventId,
        }),
      ),
    );
  }

  async createEvent(
    calendarId: CalendarId,
    input: CalendarEventInput,
  ): Promise<CalendarEvent> {
    const reference = this.referenceForCalendar(calendarId);
    return this.remember(
      reference,
      await this.transport.requestJson<CalendarGatewayEventResource>(
        this.transport.url('/v1/calendar/events', {
          roomId: this.options.roomId,
          target: reference.target,
          calendarId: reference.calendarId,
        }),
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      ),
    );
  }

  async updateEvent(
    calendarId: CalendarId,
    eventId: CalendarEventId,
    patch: CalendarEventPatch,
  ): Promise<CalendarEvent> {
    const calendarReference = this.referenceForCalendar(calendarId);
    const reference = this.referenceForEvent(calendarReference, eventId);
    const etag = await this.etagFor(reference);

    try {
      return this.remember(
        calendarReference,
        await this.transport.requestJson<CalendarGatewayEventResource>(
          this.transport.url('/v1/calendar/events', {
            roomId: this.options.roomId,
            target: reference.target,
            calendarId: reference.calendarId,
            eventId: reference.eventId,
          }),
          {
            method: 'PATCH',
            headers: { 'If-Match': etag },
            body: JSON.stringify(patch),
          },
        ),
      );
    } catch (error) {
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'event-conflict'
      ) {
        reference.etag = undefined;
      }
      throw error;
    }
  }

  async deleteEvent(
    calendarId: CalendarId,
    eventId: CalendarEventId,
  ): Promise<void> {
    const calendarReference = this.referenceForCalendar(calendarId);
    const reference = this.referenceForEvent(calendarReference, eventId);
    const etag = await this.etagFor(reference);

    try {
      await this.transport.requestVoid(
        this.transport.url('/v1/calendar/events', {
          roomId: this.options.roomId,
          target: reference.target,
          calendarId: reference.calendarId,
          eventId: reference.eventId,
        }),
        {
          method: 'DELETE',
          headers: { 'If-Match': etag },
        },
      );
      reference.etag = undefined;
      this.eventReferencesByPublicId.delete(reference.publicEventId);
    } catch (error) {
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'event-conflict'
      ) {
        reference.etag = undefined;
      }
      throw error;
    }
  }

  private async etagFor(reference: EventReference): Promise<string> {
    if (reference.etag) {
      return reference.etag;
    }

    await this.getEvent(reference.publicCalendarId, reference.publicEventId);
    const refreshedReference = this.eventReferencesByPublicId.get(
      this.publicEventId(reference, reference.eventId),
    );
    if (refreshedReference?.etag) {
      reference.etag = refreshedReference.etag;
    }
    if (!reference.etag) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Calendar gateway event response did not include an ETag',
      );
    }

    return reference.etag;
  }

  private remember(
    calendarReference: CalendarReference,
    resource: CalendarGatewayEventResource,
  ): CalendarEvent {
    if (
      !resource?.event ||
      typeof resource.etag !== 'string' ||
      resource.event.calendarId !== calendarReference.calendarId
    ) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Calendar gateway returned an invalid event resource',
      );
    }

    const publicEventId = this.publicEventId(
      calendarReference,
      resource.event.id,
    );
    const reference: EventReference = {
      ...calendarReference,
      eventId: resource.event.id,
      publicEventId,
      etag: resource.etag,
    };
    const currentReference = this.eventReferencesByPublicId.get(publicEventId);
    if (currentReference) {
      currentReference.etag = resource.etag;
    } else {
      this.eventReferencesByPublicId.set(publicEventId, reference);
    }
    return {
      ...resource.event,
      id: publicEventId,
      calendarId: calendarReference.publicCalendarId,
    };
  }

  private rememberCalendar(
    target: CalendarTarget,
    calendar: Calendar,
  ): Calendar {
    if (!calendar || typeof calendar.id !== 'string' || !calendar.id) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Calendar gateway returned an invalid calendar resource',
      );
    }
    const publicCalendarId = this.publicCalendarId(target, calendar.id);
    this.calendarReferences.set(publicCalendarId, {
      target,
      calendarId: calendar.id,
      publicCalendarId,
    });
    return { ...calendar, id: publicCalendarId };
  }

  private referenceForCalendar(
    publicCalendarId: CalendarId,
  ): CalendarReference {
    const reference = this.calendarReferences.get(publicCalendarId);
    if (reference) {
      return reference;
    }
    if (publicCalendarId.startsWith(PUBLIC_CALENDAR_ID_PREFIX)) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Calendar target is no longer available; reload the calendar',
      );
    }
    return {
      target: 'personal',
      calendarId: publicCalendarId,
      publicCalendarId,
    };
  }

  private privateClientTargetForCalendar(
    publicCalendarId: CalendarId,
  ): PrivateCalendarClientTarget {
    const reference = this.referenceForCalendar(publicCalendarId);
    if (reference.target === 'room') {
      return {
        target: 'room',
        roomId: this.options.roomId,
        calendarId: reference.calendarId,
      };
    }
    return {
      target: 'personal',
      calendarId: reference.calendarId,
    };
  }

  private referenceForEvent(
    calendarReference: CalendarReference,
    publicEventId: CalendarEventId,
  ): EventReference {
    const reference = this.eventReferencesByPublicId.get(publicEventId);
    if (reference) {
      if (
        reference.target !== calendarReference.target ||
        reference.calendarId !== calendarReference.calendarId
      ) {
        throw new CalendarRepositoryError(
          'request-failed',
          'Event does not belong to the selected calendar target',
        );
      }
      return reference;
    }
    if (publicEventId.startsWith(PUBLIC_EVENT_ID_PREFIX)) {
      throw new CalendarRepositoryError(
        'request-failed',
        'Event target is no longer available; reload the calendar',
      );
    }
    for (const candidate of this.eventReferencesByPublicId.values()) {
      if (
        candidate.target === calendarReference.target &&
        candidate.calendarId === calendarReference.calendarId &&
        candidate.eventId === publicEventId
      ) {
        return candidate;
      }
    }
    return {
      ...calendarReference,
      eventId: publicEventId,
      publicEventId,
    };
  }

  private publicCalendarId(
    target: CalendarTarget,
    calendarId: CalendarId,
  ): CalendarId {
    return `${PUBLIC_CALENDAR_ID_PREFIX}${target}/${encodeURIComponent(calendarId)}`;
  }

  private publicEventId(
    reference: CalendarReference,
    eventId: CalendarEventId,
  ): CalendarEventId {
    return `${PUBLIC_EVENT_ID_PREFIX}${reference.target}/${encodeURIComponent(reference.calendarId)}/${encodeURIComponent(eventId)}`;
  }

  private managedCalendarReference(
    publicCalendarId: CalendarId,
  ): CalendarReference {
    const reference = this.referenceForCalendar(publicCalendarId);
    if (reference.target !== 'personal') {
      throw new CalendarRepositoryError(
        'request-failed',
        'Room calendar collections are managed outside the widget',
      );
    }
    return reference;
  }

  private roomEventReference(
    publicCalendarId: CalendarId,
    publicEventId: CalendarEventId,
  ): EventReference {
    const calendarReference = this.referenceForCalendar(publicCalendarId);
    if (calendarReference.target !== 'room') {
      throw new CalendarRepositoryError(
        'request-failed',
        'Room reminders are available only for the room calendar',
      );
    }
    return this.referenceForEvent(calendarReference, publicEventId);
  }
}

function validateRoomCapabilities(
  value: unknown,
): CalendarRoomCapabilities | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (
    typeof value !== 'object' ||
    !('calendarId' in value) ||
    typeof value.calendarId !== 'string' ||
    value.calendarId.length === 0 ||
    !('canReadEvents' in value) ||
    typeof value.canReadEvents !== 'boolean' ||
    !('canWriteEvents' in value) ||
    typeof value.canWriteEvents !== 'boolean'
  ) {
    throw new CalendarRepositoryError(
      'request-failed',
      'Calendar gateway returned invalid room calendar capabilities',
    );
  }

  return {
    calendarId: value.calendarId,
    canReadEvents: value.canReadEvents,
    canWriteEvents: value.canWriteEvents,
    canManageReminders:
      'canManageReminders' in value && value.canManageReminders === true,
    ...('canManagePublicFeed' in value &&
      typeof value.canManagePublicFeed === 'boolean' && {
        canManagePublicFeed: value.canManagePublicFeed,
      }),
    ...('canManagePrivateClients' in value &&
      typeof value.canManagePrivateClients === 'boolean' && {
        canManagePrivateClients: value.canManagePrivateClients,
      }),
    ...('canUsePrivateCalendarAccount' in value &&
      typeof value.canUsePrivateCalendarAccount === 'boolean' && {
        canUsePrivateCalendarAccount: value.canUsePrivateCalendarAccount,
      }),
  };
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

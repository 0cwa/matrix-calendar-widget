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

import fetchMock from 'jest-fetch-mock';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { IAppConfiguration } from '../../src/IAppConfiguration';
import { CalDavEventClient } from '../../src/caldav/CalDavEventClient';
import { MatrixOpenIdCalDavCredentialProviderFactory } from '../../src/caldav/MatrixOpenIdCalDavCredentialProviderFactory';
import type { RoomCalendarBinding } from '../../src/model/IRoomCalendarBinding';
import type { RoomCalendarBindingStore } from '../../src/model/IRoomCalendarBindingStore';
import { CanonicalRoomReminderSchedulerSource } from '../../src/reminder/CanonicalRoomReminderSchedulerSource';
import { MatrixAppServiceReminderTransport } from '../../src/reminder/MatrixAppServiceReminderTransport';
import {
  ROOM_REMINDER_SCHEDULER_LIMITS,
  RoomReminderScheduler,
  RoomReminderSchedulerSender,
} from '../../src/reminder/RoomReminderScheduler';
import { ConfiguredReminderSchedulerRuntimeSource } from '../../src/reminder/RoomReminderSchedulerRuntime';
import {
  createReminderDeliveryKey,
  RoomReminderConfiguration,
} from '../../src/reminder/RoomReminderStore';
import { DisabledRoomCalendarBindingStore } from '../../src/service/DisabledRoomCalendarBindingStore';
import type { RoomCalendarBindingRegistry } from '../../src/service/IRoomCalendarBindingRegistry';
import { RoomCalendarBindingRegistryAdapter } from '../../src/service/RoomCalendarBindingRegistryAdapter';
import { RoomCalendarCalDavAccess } from '../../src/service/RoomCalendarCalDavAccess';
import type {
  RoomCalendarPrincipalIdentity,
  RoomCalendarPrincipalIdentityProvider,
} from '../../src/service/RoomCalendarPrincipalIdentity';
import { MatrixRoomCalendarPrincipalOpenIdProofProvider } from '../../src/service/RoomCalendarPrincipalOpenIdProofProvider';
import { InMemoryRoomReminderStore } from '../util/InMemoryRoomReminderStore';
import {
  MatrixApplicationServiceFixtureError,
  obtainMatrixApplicationServiceFixtureUserToken,
} from '../util/MatrixApplicationServiceFixtureUser';

const describeContract =
  process.env.CALDAV_CONTRACT === '1' ? describe : describe.skip;
const serviceToken = process.env.MATRIX_APPLICATION_SERVICE_TOKEN ?? '';
const serviceUserId =
  process.env.MATRIX_APPLICATION_SERVICE_USER_ID ??
  '@_matrix_calendar_service:localhost';
const radicaleBaseUrl = process.env.CALDAV_BASE_URL ?? 'http://localhost:5232/';
const homeserverUrl =
  process.env.MATRIX_CALENDAR_DEV_HOMESERVER_URL ?? 'http://localhost:8008';

const testConfiguration = {
  homeserver_url: homeserverUrl,
  radicale_url: radicaleBaseUrl,
  room_calendar_access_enabled: true,
  room_calendar_principal_mode: 'appservice',
  room_calendar_event_writes_enabled: true,
  room_reminder_configuration_enabled: true,
  room_reminder_delivery_enabled: true,
  application_service_token: serviceToken,
  application_service_user_id: serviceUserId,
  room_calendar_bindings: [],
  caldav_max_event_response_bytes: 4 * 1024 * 1024,
} as unknown as IAppConfiguration;
const serviceIdentity: RoomCalendarPrincipalIdentity = Object.freeze({
  mode: 'appservice',
  userId: serviceUserId,
});
const principalIdentityProvider: RoomCalendarPrincipalIdentityProvider = {
  resolve: async () => serviceIdentity,
};

type MatrixEvent = {
  event_id?: unknown;
  type?: unknown;
  content?: Record<string, unknown>;
};

type ReminderSetupStage =
  | 'fixture-input-check'
  | 'register-service-user'
  | 'create-room'
  | 'configure-calendar-target'
  | 'mint-service-proof'
  | 'create-calendar'
  | 'seed-event'
  | 'initialize-scheduler';

type ReminderSetupFailure =
  'transport' | 'http-status' | 'invalid-response' | 'other';

const REMINDER_MATRIX_ERROR_CODES = new Set([
  'M_BAD_JSON',
  'M_FORBIDDEN',
  'M_INVALID_PARAM',
  'M_INVALID_PASSWORD',
  'M_INVALID_USERNAME',
  'M_LIMIT_EXCEEDED',
  'M_MISSING_PARAM',
  'M_NOT_FOUND',
  'M_THREEPID_AUTH_FAILED',
  'M_UNAUTHORIZED',
  'M_UNKNOWN',
  'M_UNKNOWN_TOKEN',
  'M_USER_DEACTIVATED',
  'M_USER_IN_USE',
]);

let nativeFetch: typeof fetch;
let serviceUserAccessToken: string;
let roomId: string;
let calendarId: string;
let eventUid: string;
let alarmUid: string;
let scanNow: Date;
let configuration: RoomReminderConfiguration;
let store: InMemoryRoomReminderStore;
let access: RoomCalendarCalDavAccess;
let bindingRegistry: RoomCalendarBindingRegistry;
let activeRoomBindings: readonly RoomCalendarBinding[] = [];
let credentialFactory: MatrixOpenIdCalDavCredentialProviderFactory;
let canonicalSource: CanonicalRoomReminderSchedulerSource;
let matrixTransport: MatrixAppServiceReminderTransport;
let runtime: ConfiguredReminderSchedulerRuntimeSource;
let reminderSetupActive = false;
let reminderSetupFailureRecorded = false;
let uidReportCount = 0;
let uidQueryIncludedExpectedValue = false;
let openIdRequestCount = 0;
let transactionIds: string[] = [];
let transactionEventIds: string[] = [];

describeContract(
  'room reminder delivery against real Synapse and Radicale',
  () => {
    beforeAll(async () => {
      appendReminderSetupMarker('room-reminder-setup-start');
      reminderSetupActive = true;
      reminderSetupFailureRecorded = false;
      markReminderSetupStage('fixture-input-check');
      try {
        fetchMock.disableMocks();
        nativeFetch = globalThis.fetch.bind(globalThis);
        if (!serviceToken) {
          throw new Error(
            'Synthetic application-service fixture is unavailable',
          );
        }

        markReminderSetupStage('register-service-user');
        serviceUserAccessToken =
          await obtainMatrixApplicationServiceFixtureUserToken({
            fetchImpl: nativeFetch,
            homeserverUrl,
            applicationServiceToken: serviceToken,
            userId: serviceUserId,
          });

        markReminderSetupStage('create-room');
        const createdRoom = await matrixRequest<{ room_id?: unknown }>(
          '/_matrix/client/v3/createRoom',
          {
            method: 'POST',
            token: serviceUserAccessToken,
            body: {
              name: 'M6 room reminder delivery contract',
              preset: 'private_chat',
            },
          },
        );
        if (typeof createdRoom.room_id !== 'string') {
          throw new Error('Synthetic reminder room is unavailable');
        }
        roomId = createdRoom.room_id;
        calendarId = `reminder-contract-${randomUUID()}`;
        eventUid = `reminder-${randomUUID()}@example.test`;
        alarmUid = `alarm-${randomUUID()}@example.test`;
        scanNow = new Date(Math.floor(Date.now() / 1_000) * 1_000);

        markReminderSetupStage('configure-calendar-target');
        const binding = { roomId, calendarId };
        testConfiguration.room_calendar_bindings = [binding];
        activeRoomBindings = [binding];
        bindingRegistry = {
          getSnapshot: (signal) =>
            new RoomCalendarBindingRegistryAdapter(
              activeRoomBindings,
              new DisabledRoomCalendarBindingStore(),
            ).getSnapshot(signal),
          resolve: (targetRoomId, targetCalendarId, signal) =>
            new RoomCalendarBindingRegistryAdapter(
              activeRoomBindings,
              new DisabledRoomCalendarBindingStore(),
            ).resolve(targetRoomId, targetCalendarId, signal),
        };
        const proofProvider =
          new MatrixRoomCalendarPrincipalOpenIdProofProvider(
            testConfiguration,
            principalIdentityProvider,
            recordOpenIdCredentialRequest,
          );
        access = new RoomCalendarCalDavAccess(
          testConfiguration,
          bindingRegistry,
          proofProvider,
        );
        credentialFactory = new MatrixOpenIdCalDavCredentialProviderFactory();
        markReminderSetupStage('mint-service-proof');
        const principal = await access.forAuthorizedTarget(
          { roomId, calendarId, principal: { kind: 'service' } },
          'write',
        );
        const credentialProvider = credentialFactory.forPrincipal(
          principal.userId,
          principal.credential,
        );
        const credentials = await credentialProvider.getRequestHeaders();
        markReminderSetupStage('create-calendar');
        const createdCalendar = await nativeFetch(principal.calendarUrl, {
          method: 'MKCALENDAR',
          headers: {
            ...credentials,
            'Content-Type': 'application/xml; charset=utf-8',
          },
          body: '<C:mkcalendar xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:set><D:prop><D:displayname>Reminder contract</D:displayname><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></D:prop></D:set></C:mkcalendar>',
        });
        if (!createdCalendar.ok) {
          markReminderSetupFailure('http-status', createdCalendar.status);
          throw new Error('Synthetic reminder calendar is unavailable');
        }

        markReminderSetupStage('seed-event');
        const eventStart = new Date(scanNow.getTime() + 10 * 60 * 1_000);
        const eventEnd = new Date(eventStart.getTime() + 60 * 60 * 1_000);
        const eventResourceUrl = new URL(
          'reminder.ics',
          principal.calendarUrl,
        ).toString();
        await new CalDavEventClient(
          credentialProvider,
          nativeFetch,
        ).createEvent(
          eventResourceUrl,
          reminderCalendar(eventUid, alarmUid, scanNow, eventStart, eventEnd),
        );

        markReminderSetupStage('initialize-scheduler');
        configuration = {
          roomId,
          calendarId,
          eventUid,
          recurrenceId: null,
          alarmUid,
        };
        store = new InMemoryRoomReminderStore();
        await store.upsertConfiguration(configuration);
        runtime = new ConfiguredReminderSchedulerRuntimeSource(
          testConfiguration,
          store,
          principalIdentityProvider,
          bindingRegistry,
        );
        canonicalSource = new CanonicalRoomReminderSchedulerSource(
          testConfiguration,
          access,
          credentialFactory,
          { fetchImpl: recordCalDavRequest },
        );
        matrixTransport = new MatrixAppServiceReminderTransport(
          {
            homeserverUrl,
            applicationServiceToken: serviceToken,
            applicationServiceSenderUserId: serviceUserId,
            principalIdentityProvider,
          },
          runtime,
          recordMatrixRequest,
        );
        appendReminderSetupMarker('room-reminder-setup-complete');
      } catch (error) {
        if (error instanceof MatrixApplicationServiceFixtureError) {
          markReminderSetupFailure(
            error.category,
            error.status,
            error.matrixErrcode,
          );
        } else if (!reminderSetupFailureRecorded) {
          markReminderSetupFailure('other');
        }
        throw error;
      } finally {
        reminderSetupActive = false;
      }
    }, 30_000);

    beforeEach(() => {
      activeRoomBindings = [{ roomId, calendarId }];
      uidReportCount = 0;
      uidQueryIncludedExpectedValue = false;
      openIdRequestCount = 0;
      transactionIds = [];
      transactionEventIds = [];
      canonicalSource = new CanonicalRoomReminderSchedulerSource(
        testConfiguration,
        access,
        credentialFactory,
        { fetchImpl: recordCalDavRequest },
      );
    });

    afterAll(() => {
      fetchMock.enableMocks();
      fetchMock.dontMock();
    });

    it('claims a canonical due alarm, sends it, and deduplicates repeated stable transactions', async () => {
      const window = schedulerWindow();
      const [candidate] = await canonicalSource.listDueCandidates(
        configuration,
        window,
        undefined,
        1,
        new AbortController().signal,
      );
      expect(candidate).toBeDefined();
      expect(candidate.dueAt.getTime()).toBeGreaterThanOrEqual(
        window.notBefore.getTime(),
      );
      expect(candidate.dueAt.getTime()).toBeLessThanOrEqual(
        window.through.getTime(),
      );
      expect(JSON.parse(candidate.identity.recurrenceId)).toEqual([
        'date-time',
        'utc',
        '',
        formatLocal(eventStartForScan()),
      ]);

      let acknowledgedSends = 0;
      const sender: RoomReminderSchedulerSender = {
        sendRoomMention: async (...args) => {
          const result = await matrixTransport.sendRoomMention(...args);
          acknowledgedSends += 1;
          if (acknowledgedSends < 3) {
            // The homeserver accepted the event, but the scheduler did not
            // receive confirmation and must retry under its durable claim.
            throw new Error('Synthetic lost response');
          }
          return result;
        },
      };
      const scheduler = createScheduler(sender);
      const first = await scheduler.runOnce();
      const second = await scheduler.runOnce();
      const third = await scheduler.runOnce();
      expect(first.deliveryClaimsAcquired).toBe(1);
      expect(first.deliveryFailures).toBe(1);
      expect(second.deliveryClaimsAcquired).toBe(1);
      expect(second.deliveryFailures).toBe(1);
      expect(third.deliveryClaimsAcquired).toBe(1);
      expect(third.deliveriesSent).toBe(1);
      expect(uidReportCount).toBeGreaterThanOrEqual(2);
      expect(uidQueryIncludedExpectedValue).toBe(true);

      const transactionId = `mcal-reminder-${createReminderDeliveryKey(candidate.identity)}`;
      expect(transactionIds).toEqual([
        transactionId,
        transactionId,
        transactionId,
      ]);
      expect(transactionEventIds).toHaveLength(3);
      expect(new Set(transactionEventIds).size).toBe(1);

      const timeline = await matrixRequest<{ chunk?: MatrixEvent[] }>(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=100`,
        { method: 'GET', token: serviceUserAccessToken },
      );
      const matchingEvents = (timeline.chunk ?? []).filter(
        (event) =>
          event.type === 'm.room.message' &&
          event.content?.body === 'Reminder: Synthetic reminder event',
      );
      expect(matchingEvents).toHaveLength(1);
      expect(matchingEvents[0].content?.['m.mentions']).toEqual({ room: true });

      const retryReport = await scheduler.runOnce();
      expect(retryReport.deliveriesSent).toBe(0);
      expect(transactionIds).toHaveLength(3);
    }, 30_000);

    it('denies a changed room binding before making a UID REPORT request', async () => {
      const currentBinding = { roomId, calendarId };
      const changedBinding = {
        roomId,
        calendarId: `${calendarId}-different`,
      };

      // A changed current registry view must stop enumeration of old settings.
      activeRoomBindings = [changedBinding];
      const emptyScan = await createScheduler().runOnce();

      expect(emptyScan.configurationsVisited).toBe(0);
      expect(emptyScan.candidatePagesRead).toBe(0);
      expect(emptyScan.deliveryClaimAttempts).toBe(0);
      expect(emptyScan.deliveriesSent).toBe(0);
      expect(openIdRequestCount).toBe(0);
      expect(uidReportCount).toBe(0);

      // Simulate a registry changing after a stored setting page was read.
      // Access must resolve the exact current binding again before OpenID or REPORT.
      activeRoomBindings = [currentBinding];
      const listConfigurationPage = store.listConfigurationPage.bind(store);
      const pageSpy = jest
        .spyOn(store, 'listConfigurationPage')
        .mockImplementation(async (...args) => {
          const page = await listConfigurationPage(...args);
          activeRoomBindings = [changedBinding];
          return page;
        });
      try {
        const changedDuringScan = await createScheduler().runOnce();

        expect(changedDuringScan.configurationsVisited).toBe(1);
        expect(changedDuringScan.candidatePagesRead).toBe(1);
        expect(changedDuringScan.candidatesInspected).toBe(0);
        expect(changedDuringScan.candidateSourceFailures).toBe(1);
        expect(changedDuringScan.deliveryClaimAttempts).toBe(0);
        expect(changedDuringScan.deliveriesSent).toBe(0);
        expect(openIdRequestCount).toBe(0);
        expect(uidReportCount).toBe(0);
      } finally {
        pageSpy.mockRestore();
        activeRoomBindings = [currentBinding];
      }
    }, 30_000);

    it('fails closed on binding-store read failure before UID REPORT', async () => {
      const previousRuntime = runtime;
      const failingStore: RoomCalendarBindingStore = {
        enabled: true,
        listAll: async () => {
          throw new Error('synthetic binding-store failure');
        },
        reserve: async () => {
          throw new Error('synthetic binding-store failure');
        },
        markReady: async () => {
          throw new Error('synthetic binding-store failure');
        },
      };
      runtime = new ConfiguredReminderSchedulerRuntimeSource(
        testConfiguration,
        store,
        principalIdentityProvider,
        new RoomCalendarBindingRegistryAdapter(
          [{ roomId, calendarId }],
          failingStore,
        ),
      );
      try {
        const report = await createScheduler().runOnce();

        expect(report.configurationsVisited).toBe(0);
        expect(report.candidatePagesRead).toBe(0);
        expect(report.deliveryClaimAttempts).toBe(0);
        expect(report.deliveriesSent).toBe(0);
        expect(openIdRequestCount).toBe(0);
        expect(uidReportCount).toBe(0);
      } finally {
        runtime = previousRuntime;
      }
    }, 30_000);

    it('denies an encrypted room before making a UID REPORT request', async () => {
      await matrixRequest(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.encryption`,
        {
          method: 'PUT',
          token: serviceUserAccessToken,
          body: { algorithm: 'm.megolm.v1.aes-sha2' },
        },
      );
      const report = await createScheduler().runOnce();

      expect(report.deliveriesDenied).toBeGreaterThan(0);
      expect(report.candidatePagesRead).toBe(0);
      expect(uidReportCount).toBe(0);
    }, 30_000);
  },
);

function createScheduler(
  sender: RoomReminderSchedulerSender = matrixTransport,
): RoomReminderScheduler {
  return new RoomReminderScheduler({
    store,
    runtime,
    canonical: canonicalSource,
    matrixState: matrixTransport,
    sender,
    now: () => new Date(scanNow.getTime()),
  });
}

function schedulerWindow() {
  return {
    notBefore: new Date(
      scanNow.getTime() - ROOM_REMINDER_SCHEDULER_LIMITS.maxLatenessMs,
    ),
    through: new Date(scanNow.getTime()),
  };
}

function eventStartForScan(): Date {
  return new Date(scanNow.getTime() + 10 * 60 * 1_000);
}

function reminderCalendar(
  uid: string,
  selectedAlarmUid: string,
  timestamp: Date,
  start: Date,
  end: Date,
): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Matrix Calendar Widget//Reminder Contract//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatUtc(timestamp)}`,
    `DTSTART:${formatUtc(start)}`,
    `DTEND:${formatUtc(end)}`,
    'SUMMARY:Synthetic reminder event',
    'BEGIN:VALARM',
    `UID:${selectedAlarmUid}`,
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'DESCRIPTION:Synthetic reminder contract',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

function formatUtc(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function formatLocal(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '');
}

async function recordCalDavRequest(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === 'string' ? new URL(input) : new URL(input.toString());
  const method = init?.method ?? 'GET';
  if (url.origin === new URL(radicaleBaseUrl).origin && method === 'REPORT') {
    uidReportCount += 1;
    const body = typeof init?.body === 'string' ? init.body : '';
    if (
      body.includes(
        `<C:text-match collation="i;octet" match-type="equals">${eventUid}</C:text-match>`,
      )
    ) {
      uidQueryIncludedExpectedValue = true;
    }
  }
  return nativeFetch(input, init);
}

async function recordOpenIdCredentialRequest(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === 'string' ? new URL(input) : new URL(input.toString());
  if (
    url.origin === new URL(homeserverUrl).origin &&
    url.pathname.endsWith('/openid/request_token')
  ) {
    openIdRequestCount += 1;
  }
  return nativeFetch(input, init);
}

async function recordMatrixRequest(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const url =
    typeof input === 'string' ? new URL(input) : new URL(input.toString());
  const response = await nativeFetch(input, init);
  const match = /\/send\/m\.room\.message\/(mcal-reminder-[a-f0-9]{64})$/.exec(
    url.pathname,
  );
  if (init?.method === 'PUT' && match) {
    transactionIds.push(match[1]);
    if (response.ok) {
      let body: { event_id?: unknown } | undefined;
      try {
        body = (await response.clone().json()) as { event_id?: unknown };
      } catch {
        body = undefined;
      }
      if (typeof body?.event_id === 'string') {
        transactionEventIds.push(body.event_id);
      }
    }
  }
  return response;
}

function appendReminderSetupMarker(marker: string): void {
  const stageFile = process.env.CALDAV_CONTRACT_STAGE_FILE;
  if (process.env.CALDAV_CONTRACT !== '1' || !stageFile) return;

  try {
    appendFileSync(stageFile, `${marker}\n`, 'utf8');
  } catch {
    // Diagnostics must not change contract-test behavior.
  }
}

function markReminderSetupStage(stage: ReminderSetupStage): void {
  appendReminderSetupMarker(`room-reminder-setup-stage-${stage}`);
}

function markReminderSetupFailure(
  category: ReminderSetupFailure,
  status?: number,
  matrixErrorCode?: unknown,
): void {
  const markers = [`room-reminder-setup-failure-${category}`];
  if (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  ) {
    markers.push(`room-reminder-http-status-${status}`);
  }
  if (
    typeof matrixErrorCode === 'string' &&
    REMINDER_MATRIX_ERROR_CODES.has(matrixErrorCode)
  ) {
    markers.push(`room-reminder-matrix-error-${matrixErrorCode}`);
  }
  for (const marker of markers) appendReminderSetupMarker(marker);
  reminderSetupFailureRecorded = true;
}

async function matrixRequest<T = unknown>(
  path: string,
  options: { method: string; token?: string; body?: unknown },
): Promise<T> {
  let response: Response;
  try {
    response = await nativeFetch(new URL(path, homeserverUrl), {
      method: options.method,
      headers: {
        'Content-Type': 'application/json',
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
  } catch (error) {
    if (reminderSetupActive) markReminderSetupFailure('transport');
    throw error;
  }
  if (!response.ok) {
    if (reminderSetupActive) {
      let matrixErrorCode: unknown;
      try {
        const body = (await response.clone().json()) as {
          errcode?: unknown;
        };
        matrixErrorCode = body?.errcode;
      } catch {
        matrixErrorCode = undefined;
      }
      markReminderSetupFailure('http-status', response.status, matrixErrorCode);
    }
    throw new Error(
      `Matrix contract fixture request failed (${response.status})`,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    if (reminderSetupActive) {
      markReminderSetupFailure('invalid-response');
    }
    throw new Error('Synthetic reminder Matrix response is invalid');
  }
}

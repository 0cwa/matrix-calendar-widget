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
import type { AppserviceCryptoRuntime } from '../matrix/AppserviceCryptoRuntime';
import { isCanonicalMatrixRoomId } from '../service/RoomCalendarBindingResolver';
import type {
  RoomCalendarPrincipalIdentity,
  RoomCalendarPrincipalIdentityProvider,
} from '../service/RoomCalendarPrincipalIdentity';
import {
  buildUserMentionMessage,
  MAX_REMINDER_MENTION_USER_IDS,
  type RoomMentionMessage,
} from './RoomMentionMessage';
import {
  authorizeRoomMentionDeliveryWithEncryption,
  normalizeRoomMentionDisplayName,
  RoomMentionMatrixState,
  RoomMentionPowerLevels,
  RoomMentionRecipient,
} from './RoomMentionPolicy';
import type {
  ReminderSchedulerRuntimeSource,
  RoomReminderSchedulerSender,
} from './RoomReminderScheduler';
import type {
  ReminderDeliveryEventType,
  ReminderDeliverySendResult,
} from './RoomReminderStore';
import { ReminderEventTypeReservationDenied } from './RoomReminderStore';

const MAX_MATRIX_STATE_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_MATRIX_SEND_RESPONSE_BYTES = 16 * 1024;
const MAX_ROOM_MEMBERS = 20_000;
const MATRIX_REMINDER_REQUEST_TIMEOUT_MS = 2_000;
const RESPONSE_CANCEL_TIMEOUT_MS = 100;

export type MatrixAppServiceReminderTransportOptions = Readonly<{
  homeserverUrl: string;
  applicationServiceToken: string;
  applicationServiceSenderUserId: string;
  appserviceCrypto?: AppserviceCryptoRuntime;
  /** Supplied by the shared room-principal provider in the runtime factory. */
  principalIdentityProvider?: RoomCalendarPrincipalIdentityProvider;
}>;

export type MatrixReminderTransportBaseOptions =
  | Readonly<{
      mode: 'appservice';
      homeserverUrl: string;
      bearerToken: string;
      expectedUserId: string;
      appserviceCrypto?: AppserviceCryptoRuntime;
      principalIdentityProvider: RoomCalendarPrincipalIdentityProvider;
    }>
  | Readonly<{
      mode: 'bot-account';
      homeserverUrl: string;
      bearerToken: string;
      principalIdentityProvider: RoomCalendarPrincipalIdentityProvider;
      matrixClient?: MatrixClient;
    }>;

export type MatrixReminderTransportErrorCode =
  | 'invalid-configuration'
  | 'authorization-denied'
  | 'request-failed'
  | 'invalid-response'
  | 'response-too-large';

/** Fixed-text failure: never includes a URL, token, or homeserver body. */
export class MatrixReminderTransportError extends Error {
  constructor(public readonly code: MatrixReminderTransportErrorCode) {
    super(`Matrix reminder transport failed (${code})`);
    this.name = 'MatrixReminderTransportError';
  }
}

/** Shared bounded Matrix Client-Server API adapter for reminder state/sends. */
export class MatrixReminderTransportBase
  implements RoomMentionMatrixState, RoomReminderSchedulerSender
{
  private readonly homeserverBase: URL;

  constructor(
    private readonly options: MatrixReminderTransportBaseOptions,
    private readonly runtime: ReminderSchedulerRuntimeSource,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    try {
      const base = new URL(options.homeserverUrl);
      if (
        (base.protocol !== 'http:' && base.protocol !== 'https:') ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        options.bearerToken.trim().length === 0 ||
        (options.mode === 'appservice' &&
          !isCanonicalMatrixUserId(options.expectedUserId))
      ) {
        throw new Error('invalid configuration');
      }
      this.homeserverBase = base;
    } catch {
      throw new MatrixReminderTransportError('invalid-configuration');
    }
  }

  async isRoomEncrypted(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const response = await this.requestState(
      roomId,
      'm.room.encryption',
      signal,
    );
    if (
      response.status === 404 &&
      getErrcode(response.body) === 'M_NOT_FOUND'
    ) {
      return false;
    }
    if (response.status !== 200) {
      throw new MatrixReminderTransportError('request-failed');
    }
    const content = getStateEventContent(response.body);
    if (
      typeof content.algorithm !== 'string' ||
      content.algorithm.length === 0
    ) {
      throw new MatrixReminderTransportError('invalid-response');
    }
    return true;
  }

  async canSendEncryptedRoom(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      const identity = await this.resolveTransportIdentity(signal);
      let client: MatrixClient | undefined;
      if (this.options.mode === 'bot-account') {
        client = this.options.matrixClient;
      } else {
        if (
          !this.options.appserviceCrypto ||
          !this.options.appserviceCrypto.isIngressHealthy() ||
          !this.options.appserviceCrypto.isDeliveryReleased()
        )
          return false;
        const ready = await resolveWithAbort(
          this.options.appserviceCrypto.start(),
          signal,
        );
        if (!ready.transactions.hasReceivedTransaction()) return false;
        client = ready.client;
      }
      return (
        !!client?.crypto &&
        (await resolveWithAbort(client.getUserId(), signal)) ===
          identity.userId &&
        (await resolveWithAbort(client.crypto.isRoomEncrypted(roomId), signal))
      );
    } catch {
      return false;
    }
  }

  async getJoinedRoomMembers(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<readonly string[]> {
    const response = await this.requestJson(
      this.roomPath(roomId, '/joined_members'),
      signal,
      MAX_MATRIX_STATE_RESPONSE_BYTES,
    );
    if (response.status !== 200) {
      throw new MatrixReminderTransportError('request-failed');
    }
    const root = asRecord(response.body);
    const joined = asRecord(root?.joined);
    if (!joined) throw new MatrixReminderTransportError('invalid-response');
    const members = Object.keys(joined);
    if (
      members.length > MAX_ROOM_MEMBERS ||
      members.some((id) => !isCanonicalMatrixUserId(id))
    ) {
      throw new MatrixReminderTransportError('invalid-response');
    }
    return members;
  }

  async getJoinedRoomRecipients(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<readonly RoomMentionRecipient[]> {
    const response = await this.requestJson(
      this.roomPath(roomId, '/joined_members'),
      signal,
      MAX_MATRIX_STATE_RESPONSE_BYTES,
    );
    if (response.status !== 200) {
      throw new MatrixReminderTransportError('request-failed');
    }
    const root = asRecord(response.body);
    const joined = asRecord(root?.joined);
    if (!joined) throw new MatrixReminderTransportError('invalid-response');
    const members = Object.entries(joined);
    if (
      members.length > MAX_ROOM_MEMBERS ||
      members.some(([id]) => !isCanonicalMatrixUserId(id))
    ) {
      throw new MatrixReminderTransportError('invalid-response');
    }
    return members.map(([userId, profile]) => ({
      userId,
      displayName: normalizeRoomMentionDisplayName(
        asRecord(profile)?.display_name,
      ),
    }));
  }

  async getPowerLevels(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<RoomMentionPowerLevels | undefined> {
    const response = await this.requestState(
      roomId,
      'm.room.power_levels',
      signal,
    );
    if (
      response.status === 404 &&
      getErrcode(response.body) === 'M_NOT_FOUND'
    ) {
      return undefined;
    }
    if (response.status !== 200) {
      throw new MatrixReminderTransportError('request-failed');
    }
    const content = getStateEventContent(response.body);
    const users = readOptionalObjectMap(content, 'users');
    const events = readOptionalObjectMap(content, 'events');
    const notifications = readOptionalObjectMap(content, 'notifications');
    return {
      ...(users === undefined
        ? {}
        : { users: users as RoomMentionPowerLevels['users'] }),
      ...(hasOwn(content, 'users_default')
        ? {
            users_default:
              content.users_default as RoomMentionPowerLevels['users_default'],
          }
        : {}),
      ...(events === undefined
        ? {}
        : { events: events as RoomMentionPowerLevels['events'] }),
      ...(hasOwn(content, 'events_default')
        ? {
            events_default:
              content.events_default as RoomMentionPowerLevels['events_default'],
          }
        : {}),
      ...(hasOwn(content, 'state_default')
        ? {
            state_default:
              content.state_default as RoomMentionPowerLevels['state_default'],
          }
        : {}),
      ...(notifications === undefined
        ? {}
        : {
            notifications:
              notifications as RoomMentionPowerLevels['notifications'],
          }),
    };
  }

  async getRoomVersion(
    roomId: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const response = await this.requestState(roomId, 'm.room.create', signal);
    if (response.status !== 200) {
      throw new MatrixReminderTransportError('request-failed');
    }
    const content = getStateEventContent(response.body);
    const version = content.room_version;
    if (version === undefined) return '1';
    if (typeof version !== 'string' || version.length === 0) {
      throw new MatrixReminderTransportError('invalid-response');
    }
    return version;
  }

  async sendRoomMention(
    roomId: string,
    calendarId: string,
    message: RoomMentionMessage,
    transactionId: string,
    signal: AbortSignal,
    reserveEventType?: (
      eventType: ReminderDeliveryEventType,
      signal: AbortSignal,
    ) => Promise<boolean>,
  ): Promise<ReminderDeliverySendResult> {
    throwIfAborted(signal);
    validateMessage(message);
    if (!/^mcal-reminder-[a-f0-9]{64}$/.test(transactionId)) {
      throw new MatrixReminderTransportError('invalid-response');
    }

    const identity = await this.resolveTransportIdentity(signal);
    const current = await this.runtime.getCurrentConfiguration(signal);
    if (
      current.roomCalendarPrincipalIdentity !== identity ||
      current.roomCalendarAccessEnabled !== true ||
      current.roomReminderDeliveryEnabled !== true ||
      current.reminderStoreEnabled !== true
    ) {
      throw new MatrixReminderTransportError('authorization-denied');
    }
    const mentionMetadata = message.content['m.mentions'];
    const mentionTarget = 'room' in mentionMetadata ? 'room' : 'users';
    const authorization = await authorizeRoomMentionDeliveryWithEncryption(
      {
        roomId,
        calendarId,
        roomCalendarPrincipalIdentity: identity,
        configuredBindings: current.roomCalendarBindings,
        mentionTarget,
      },
      this,
      signal,
    );
    if (!authorization)
      throw new MatrixReminderTransportError('authorization-denied');

    let outboundMessage = message;
    if (!('room' in mentionMetadata) && 'user_ids' in mentionMetadata) {
      const currentMembers = new Set(
        await this.getJoinedRoomMembers(roomId, signal),
      );
      const currentRecipients = mentionMetadata.user_ids.filter((userId) =>
        currentMembers.has(userId),
      );
      if (currentRecipients.length === 0) return 'no-current-recipients';
      outboundMessage = buildUserMentionMessage(
        message.content.body,
        currentRecipients,
      );
    }

    throwIfAborted(signal);
    const encrypted = await this.isRoomEncrypted(roomId, signal);
    if (encrypted !== authorization.encrypted) {
      throw new MatrixReminderTransportError('authorization-denied');
    }
    let guardedCrypto: AppserviceCryptoRuntime | undefined;
    let cryptoSettled = true;
    let encryptionSettled: Promise<void> | undefined;
    let putStarted = false;
    try {
      let sendToken = this.options.bearerToken;
      let sendAsDevice = false;
      let eventType: ReminderDeliveryEventType = 'm.room.message';
      let content: unknown = outboundMessage.content;
      if (encrypted) {
        if (!(await this.canSendEncryptedRoom(roomId, signal))) {
          throw new MatrixReminderTransportError('authorization-denied');
        }
        try {
          if (this.options.mode === 'appservice') {
            const cryptoRuntime = this.options.appserviceCrypto;
            if (!cryptoRuntime) throw new Error();
            const { client, transactions } = await resolveWithAbort(
              cryptoRuntime.start(),
              signal,
            );
            const members = await this.getJoinedRoomMembers(roomId, signal);
            await cryptoRuntime.beginSend();
            guardedCrypto = cryptoRuntime;
            cryptoSettled = false;
            const encryption = transactions
              .runExclusive(async () => {
                if (
                  !cryptoRuntime.isIngressHealthy() ||
                  !cryptoRuntime.isDeliveryReleased()
                )
                  throw new Error();
                await transactions.refreshDeviceLists([...members]);
                const roomCrypto = await client.cryptoStore.getRoom(roomId);
                if (
                  !roomCrypto ||
                  roomCrypto.algorithm !== 'm.megolm.v1.aes-sha2' ||
                  [
                    roomCrypto.rotation_period_ms,
                    roomCrypto.rotation_period_msgs,
                  ].some(
                    (value) =>
                      value !== undefined &&
                      (!Number.isSafeInteger(value) || value <= 0),
                  )
                )
                  throw new Error();
                // One message per session prevents a departed device from using an earlier room key.
                await client.cryptoStore.storeRoom(roomId, {
                  ...roomCrypto,
                  rotation_period_msgs: 1,
                });
                if (!client.crypto) throw new Error();
                return client.crypto.encryptRoomEvent(
                  roomId,
                  eventType,
                  content,
                );
              })
              .finally(() => {
                cryptoSettled = true;
              });
            encryptionSettled = encryption.then(
              () => undefined,
              () => undefined,
            );
            content = await resolveWithAbort(encryption, signal);
            sendToken = client.accessToken;
            sendAsDevice = true;
          } else {
            if (!this.options.matrixClient?.crypto) throw new Error();
            content = await resolveWithAbort(
              this.options.matrixClient.crypto.encryptRoomEvent(
                roomId,
                eventType,
                content,
              ),
              signal,
            );
          }
        } catch {
          if (signal.aborted) throw abortError();
          throw new MatrixReminderTransportError('request-failed');
        }
        eventType = 'm.room.encrypted';
      }
      throwIfAborted(signal);
      if (
        sendAsDevice &&
        this.options.mode === 'appservice' &&
        (!this.options.appserviceCrypto?.isIngressHealthy() ||
          !this.options.appserviceCrypto?.isDeliveryReleased())
      ) {
        throw new MatrixReminderTransportError('authorization-denied');
      }
      if (!reserveEventType || !(await reserveEventType(eventType, signal))) {
        throw new ReminderEventTypeReservationDenied();
      }
      throwIfAborted(signal);
      const url = this.clientUrl(
        `/rooms/${encodeURIComponent(roomId)}/send/${eventType}/${encodeURIComponent(transactionId)}`,
      );
      if (!sendAsDevice) this.addPrincipalQuery(url, identity);
      if (
        sendAsDevice &&
        this.options.mode === 'appservice' &&
        (!this.options.appserviceCrypto?.isIngressHealthy() ||
          !this.options.appserviceCrypto?.isDeliveryReleased())
      ) {
        throw new MatrixReminderTransportError('authorization-denied');
      }
      const requestSignal = createRequestSignal(signal);
      let response: Response;
      try {
        putStarted = true;
        response = await this.fetchImpl(url, {
          method: 'PUT',
          headers: this.headers(sendToken),
          body: JSON.stringify(content),
          redirect: 'manual',
          signal: requestSignal,
        });
      } catch {
        throw requestError(signal, requestSignal);
      }
      if (isRedirect(response.status)) {
        await cancelResponseBody(response);
        throw new MatrixReminderTransportError('request-failed');
      }
      const result = await readResponseJson(
        response,
        MAX_MATRIX_SEND_RESPONSE_BYTES,
        requestSignal,
        signal,
      );
      if (response.status !== 200) {
        throw new MatrixReminderTransportError('request-failed');
      }
      const eventId = asRecord(result)?.event_id;
      if (
        typeof eventId !== 'string' ||
        eventId.length === 0 ||
        eventId.length > 1024
      ) {
        throw new MatrixReminderTransportError('invalid-response');
      }
      if (guardedCrypto) {
        await guardedCrypto.finishSend();
        guardedCrypto = undefined;
      }
      return 'sent';
    } finally {
      if (guardedCrypto && !putStarted) {
        const runtime = guardedCrypto;
        if (cryptoSettled) {
          try {
            await runtime.finishSend();
          } catch {
            /* Retain the fence if ownership was lost. */
          }
        } else if (encryptionSettled) {
          void encryptionSettled
            .then(() => runtime.finishSend())
            .catch(() => {
              /* Retain the fence if ownership was lost. */
            });
        }
      }
    }
  }

  private async requestState(
    roomId: string,
    eventType: string,
    signal?: AbortSignal,
  ): Promise<JsonResponse> {
    return this.requestJson(
      this.roomPath(roomId, `/state/${encodeURIComponent(eventType)}/`),
      signal,
      MAX_MATRIX_STATE_RESPONSE_BYTES,
    );
  }

  private async requestJson(
    path: string,
    signal: AbortSignal | undefined,
    maxBytes: number,
  ): Promise<JsonResponse> {
    throwIfAborted(signal);
    const identity = await this.resolveTransportIdentity(signal);
    throwIfAborted(signal);
    const url = this.clientUrl(path);
    this.addPrincipalQuery(url, identity);
    const requestSignal = createRequestSignal(signal);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: this.headers(),
        redirect: 'manual',
        signal: requestSignal,
      });
    } catch {
      throw requestError(signal, requestSignal);
    }
    if (isRedirect(response.status)) {
      await cancelResponseBody(response);
      throw new MatrixReminderTransportError('request-failed');
    }
    const body = await readResponseJson(
      response,
      maxBytes,
      requestSignal,
      signal,
    );
    return { status: response.status, body };
  }

  private roomPath(roomId: string, suffix: string): string {
    if (!isCanonicalMatrixRoomId(roomId)) {
      throw new MatrixReminderTransportError('authorization-denied');
    }
    return `/rooms/${encodeURIComponent(roomId)}${suffix}`;
  }

  private clientUrl(path: string): URL {
    const prefix = this.homeserverBase.pathname.endsWith('/')
      ? this.homeserverBase.pathname.slice(0, -1)
      : this.homeserverBase.pathname;
    const result = new URL(
      `${prefix}/_matrix/client/v3${path}`,
      this.homeserverBase.origin,
    );
    return result;
  }

  private headers(token = this.options.bearerToken): Headers {
    return new Headers({
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    });
  }

  private async resolveTransportIdentity(
    signal?: AbortSignal,
  ): Promise<RoomCalendarPrincipalIdentity> {
    throwIfAborted(signal);
    let identity: RoomCalendarPrincipalIdentity;
    try {
      identity = await resolveWithAbort(
        this.options.principalIdentityProvider.resolve(),
        signal,
      );
    } catch {
      if (signal?.aborted) throw abortError();
      throw new MatrixReminderTransportError('authorization-denied');
    }
    throwIfAborted(signal);
    if (
      identity === null ||
      typeof identity !== 'object' ||
      !Object.isFrozen(identity) ||
      typeof identity.userId !== 'string' ||
      !isCanonicalMatrixUserId(identity.userId) ||
      identity.mode !== this.options.mode ||
      (this.options.mode === 'appservice' &&
        identity.userId !== this.options.expectedUserId)
    ) {
      throw new MatrixReminderTransportError('authorization-denied');
    }
    return identity;
  }

  private addPrincipalQuery(
    url: URL,
    identity: RoomCalendarPrincipalIdentity,
  ): void {
    if (identity.mode === 'appservice') {
      url.searchParams.set('user_id', identity.userId);
    }
  }
}

/**
 * Native reminder adapter retaining the established appservice wire format.
 * Runtime-created instances receive the shared principal provider; the
 * fallback only keeps direct legacy constructor callers source-compatible.
 */
export class MatrixAppServiceReminderTransport extends MatrixReminderTransportBase {
  constructor(
    options: MatrixAppServiceReminderTransportOptions,
    runtime: ReminderSchedulerRuntimeSource,
    fetchImpl: typeof fetch = fetch,
  ) {
    super(
      {
        mode: 'appservice',
        homeserverUrl: options.homeserverUrl,
        bearerToken: options.applicationServiceToken,
        expectedUserId: options.applicationServiceSenderUserId,
        appserviceCrypto: options.appserviceCrypto,
        principalIdentityProvider:
          options.principalIdentityProvider ??
          createRuntimeBackedAppServiceIdentityProvider(
            options.applicationServiceSenderUserId,
            runtime,
          ),
      },
      runtime,
      fetchImpl,
    );
  }
}

function createRuntimeBackedAppServiceIdentityProvider(
  userId: string,
  runtime: ReminderSchedulerRuntimeSource,
): RoomCalendarPrincipalIdentityProvider {
  return {
    resolve: async () => {
      const current = await runtime.getCurrentConfiguration(
        new AbortController().signal,
      );
      const identity = current.roomCalendarPrincipalIdentity;
      if (
        identity?.mode !== 'appservice' ||
        identity.userId !== userId ||
        !Object.isFrozen(identity)
      ) {
        throw new MatrixReminderTransportError('authorization-denied');
      }
      return identity;
    },
  };
}

type JsonResponse = { status: number; body: unknown };

async function readJsonResponse(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<unknown> {
  throwIfAborted(signal);
  const contentLength = response.headers.get('Content-Length');
  if (
    contentLength !== null &&
    /^\d+$/.test(contentLength) &&
    BigInt(contentLength) > BigInt(maxBytes)
  ) {
    await cancelResponseBody(response);
    throw new MatrixReminderTransportError('response-too-large');
  }

  const body = response.body as
    | (AsyncIterable<Uint8Array> & {
        cancel?: () => Promise<void>;
        destroy?: () => unknown;
        getReader?: () => ReadableStreamDefaultReader<Uint8Array>;
      })
    | null;
  if (!body) {
    throw new MatrixReminderTransportError('invalid-response');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (typeof body === 'string' || body instanceof Uint8Array) {
    const bytes =
      typeof body === 'string' ? new TextEncoder().encode(body) : body;
    if (bytes.byteLength > maxBytes) {
      throw new MatrixReminderTransportError('response-too-large');
    }
    try {
      return JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      );
    } catch {
      throw new MatrixReminderTransportError('invalid-response');
    }
  }
  const reader = body.getReader?.();
  try {
    if (reader) {
      while (true) {
        const { done, value } = await readWithAbort(reader.read(), signal);
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          throw new MatrixReminderTransportError('response-too-large');
        }
        chunks.push(value);
      }
    } else if (body[Symbol.asyncIterator]) {
      const iterator = body[Symbol.asyncIterator]();
      while (true) {
        const next = await readWithAbort(
          Promise.resolve(iterator.next()),
          signal,
        );
        if (next.done) break;
        const value = next.value;
        size += value.byteLength;
        if (size > maxBytes) {
          throw new MatrixReminderTransportError('response-too-large');
        }
        chunks.push(value);
      }
    } else {
      throw new MatrixReminderTransportError('invalid-response');
    }
  } catch (error) {
    try {
      if (reader) {
        await cancelWithinLimit(() => reader.cancel());
      } else if (body.cancel) {
        await cancelWithinLimit(() => body.cancel!());
      } else {
        body.destroy?.();
      }
    } catch {
      // The stream may already be cancelled by fetch abort.
    }
    if (error instanceof MatrixReminderTransportError) throw error;
    if (signal?.aborted) throw abortError();
    throw new MatrixReminderTransportError('invalid-response');
  } finally {
    try {
      reader?.releaseLock();
    } catch {
      // A failed reader can remain locked after cancellation.
    }
  }

  throwIfAborted(signal);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new MatrixReminderTransportError('invalid-response');
  }
}

async function readWithAbort<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  if (!signal) return work;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await cancelWithinLimit(() => response.body?.cancel());
  } catch {
    // The response body is discarded; it is never included in an error.
  }
}

async function readResponseJson(
  response: Response,
  maxBytes: number,
  requestSignal: AbortSignal,
  callerSignal?: AbortSignal,
): Promise<unknown> {
  try {
    return await readJsonResponse(response, maxBytes, requestSignal);
  } catch (error) {
    if (callerSignal?.aborted) throw abortError();
    if (requestSignal.aborted) {
      throw new MatrixReminderTransportError('request-failed');
    }
    if (error instanceof MatrixReminderTransportError) throw error;
    throw new MatrixReminderTransportError('invalid-response');
  }
}

function createRequestSignal(callerSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(MATRIX_REMINDER_REQUEST_TIMEOUT_MS);
  return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
}

function requestError(
  callerSignal: AbortSignal | undefined,
  requestSignal: AbortSignal,
): MatrixReminderTransportError | Error {
  if (callerSignal?.aborted) return abortError();
  if (requestSignal.aborted) {
    return new MatrixReminderTransportError('request-failed');
  }
  return new MatrixReminderTransportError('request-failed');
}

async function cancelWithinLimit(
  cancel: () => Promise<unknown> | undefined,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.resolve()
        .then(cancel)
        .then(
          () => undefined,
          () => undefined,
        ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RESPONSE_CANCEL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function validateMessage(message: RoomMentionMessage): void {
  const content = message?.content;
  const mentions = content?.['m.mentions'];
  const isRoomMention =
    mentions !== undefined &&
    Object.keys(mentions).length === 1 &&
    'room' in mentions &&
    mentions.room === true;
  const userIds =
    mentions !== undefined &&
    'user_ids' in mentions &&
    Array.isArray(mentions.user_ids)
      ? mentions.user_ids
      : undefined;
  const isUserMention =
    userIds !== undefined &&
    Object.keys(mentions).length === 1 &&
    userIds.length > 0 &&
    userIds.length <= MAX_REMINDER_MENTION_USER_IDS &&
    userIds.every(
      (userId, index) =>
        typeof userId === 'string' &&
        isCanonicalMatrixUserId(userId) &&
        userIds.indexOf(userId) === index,
    );
  if (
    !message ||
    message.type !== 'm.room.message' ||
    !content ||
    content.msgtype !== 'm.text' ||
    typeof content.body !== 'string' ||
    content.body.trim().length === 0 ||
    Buffer.byteLength(content.body, 'utf8') > 4_096 ||
    (!isRoomMention && !isUserMention) ||
    Object.keys(content).some(
      (key) => !['msgtype', 'body', 'm.mentions'].includes(key),
    )
  ) {
    throw new MatrixReminderTransportError('invalid-response');
  }
}

function isCanonicalMatrixUserId(value: string): boolean {
  return /^@[^\s:#?]+:[^\s?#]+$/.test(value);
}

function getErrcode(value: unknown): string | undefined {
  const object = asRecord(value);
  return typeof object?.errcode === 'string' ? object.errcode : undefined;
}

function getStateEventContent(value: unknown): Record<string, unknown> {
  const content = asRecord(value);
  if (!content) throw new MatrixReminderTransportError('invalid-response');
  return content;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalObjectMap(
  content: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  if (!hasOwn(content, key)) return undefined;
  const map = asRecord(content[key]);
  if (!map) throw new MatrixReminderTransportError('invalid-response');
  return map;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function resolveWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError());
    };

    signal.addEventListener('abort', onAbort, { once: true });
    return promise
      .then(
        (value) => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(value);
          }
          return undefined;
        },
        (error) => {
          if (!settled) {
            settled = true;
            cleanup();
            reject(error);
          }
          return undefined;
        },
      )
      .catch(() => undefined);
  });
}

function abortError(): Error {
  return new DOMException('The operation was aborted', 'AbortError');
}

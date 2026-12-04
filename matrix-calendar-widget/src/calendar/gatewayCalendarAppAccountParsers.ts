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

import type {
  CalendarAppAccount,
  CalendarAppAccountOverview,
  CalendarAppAccountSource,
  CreatedCalendarAppAccount,
} from './CalendarAppAccountRepository';
import {
  containsControlCharacters,
  isBoundedString,
  isRecord,
  isSafeMatrixRoomId,
} from './gatewayParserUtils';
import { invalidPrivateCalendarClients } from './gatewayPrivateClientParsers';

const APP_ID_PATTERN = /^mcwpc~[a-f0-9]{48}$/u;
const MAX_SOURCES = 128;
const MAX_ACCOUNTS = 64;

export function parseCalendarAppAccount(value: unknown): CalendarAppAccount {
  if (
    !isRecord(value) ||
    typeof value.appId !== 'string' ||
    !APP_ID_PATTERN.test(value.appId) ||
    (value.state !== 'pending' &&
      value.state !== 'active' &&
      value.state !== 'revoked') ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.expiresAt) ||
    (value.revokedAt !== undefined && !isTimestamp(value.revokedAt))
  ) {
    throw invalidPrivateCalendarClients();
  }
  return Object.freeze({
    appId: value.appId,
    state: value.state,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    ...(value.revokedAt ? { revokedAt: value.revokedAt as string } : {}),
  });
}

function parseSource(value: unknown): CalendarAppAccountSource {
  if (
    !isRecord(value) ||
    (value.target !== 'personal' && value.target !== 'room') ||
    !isBoundedString(value.name, 256) ||
    containsControlCharacters(value.name) ||
    (value.target === 'room' && !isSafeMatrixRoomId(value.roomId)) ||
    (value.target === 'personal' && value.roomId !== undefined)
  ) {
    throw invalidPrivateCalendarClients();
  }
  return Object.freeze({
    target: value.target,
    name: value.name,
    ...(value.target === 'room' ? { roomId: value.roomId as string } : {}),
  });
}

function parseSources(value: unknown): readonly CalendarAppAccountSource[] {
  if (!Array.isArray(value) || value.length > MAX_SOURCES) {
    throw invalidPrivateCalendarClients();
  }
  return Object.freeze(value.map(parseSource));
}

export function parseCalendarAppAccountOverview(
  value: unknown,
  expectedRoomId: string | undefined,
): CalendarAppAccountOverview {
  if (
    !isRecord(value) ||
    !Array.isArray(value.accounts) ||
    value.accounts.length > MAX_ACCOUNTS
  ) {
    throw invalidPrivateCalendarClients();
  }
  let roomSubscriptions: CalendarAppAccountOverview['roomSubscriptions'];
  if (value.roomSubscriptions !== undefined) {
    const room = value.roomSubscriptions;
    if (
      !isRecord(room) ||
      room.roomId !== expectedRoomId ||
      typeof room.enabled !== 'boolean' ||
      typeof room.canManage !== 'boolean'
    ) {
      throw invalidPrivateCalendarClients();
    }
    roomSubscriptions = Object.freeze({
      roomId: room.roomId as string,
      enabled: room.enabled,
      canManage: room.canManage,
    });
  }
  return Object.freeze({
    sources: parseSources(value.sources),
    accounts: Object.freeze(value.accounts.map(parseCalendarAppAccount)),
    ...(roomSubscriptions ? { roomSubscriptions } : {}),
  });
}

export function parseCreatedCalendarAppAccount(
  value: unknown,
  gatewayBaseUrl: string,
): CreatedCalendarAppAccount {
  if (!isRecord(value)) throw invalidPrivateCalendarClients();
  const account = parseCalendarAppAccount(value.account);
  if (
    value.username !== account.appId ||
    typeof value.secret !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/u.test(value.secret) ||
    typeof value.setupUrl !== 'string' ||
    !isAccountSetupUrl(value.setupUrl, account.appId, gatewayBaseUrl)
  ) {
    throw invalidPrivateCalendarClients();
  }
  return Object.freeze({
    account,
    secret: value.secret,
    username: account.appId,
    setupUrl: value.setupUrl,
    sources: parseSources(value.sources),
  });
}

function isAccountSetupUrl(
  value: string,
  appId: string,
  baseUrl: string,
): boolean {
  try {
    const url = new URL(value);
    const gateway = new URL(baseUrl);
    const secureOrLocal =
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
    return (
      secureOrLocal &&
      url.origin === gateway.origin &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === `/${appId}/`
    );
  } catch {
    return false;
  }
}

function isTimestamp(value: unknown): value is string {
  return (
    isBoundedString(value, 64) &&
    Number.isFinite(Date.parse(value)) &&
    !containsControlCharacters(value)
  );
}

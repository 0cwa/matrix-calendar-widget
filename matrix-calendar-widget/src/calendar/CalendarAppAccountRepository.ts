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

import type { CalendarRepository } from '@matrix-calendar-widget/calendar';

/** One calendar that syncs through a read-only calendar app account. */
export type CalendarAppAccountSource = Readonly<{
  target: 'personal' | 'room';
  name: string;
  roomId?: string;
}>;

/** Non-secret metadata of one read-only calendar app account (ADR049). */
export type CalendarAppAccount = Readonly<{
  appId: string;
  state: 'pending' | 'active' | 'revoked';
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}>;

export type CalendarAppAccountOverview = Readonly<{
  sources: readonly CalendarAppAccountSource[];
  accounts: readonly CalendarAppAccount[];
  roomSubscriptions?: Readonly<{
    roomId: string;
    enabled: boolean;
    canManage: boolean;
  }>;
}>;

/** The password is shown once and never stored by the widget. */
export type CreatedCalendarAppAccount = Readonly<{
  account: CalendarAppAccount;
  secret: string;
  username: string;
  setupUrl: string;
  sources: readonly CalendarAppAccountSource[];
}>;

export interface CalendarAppAccountRepository {
  getCalendarAppAccountOverview(): Promise<CalendarAppAccountOverview>;
  createCalendarAppAccount(): Promise<CreatedCalendarAppAccount>;
  refreshCalendarAppAccount(appId: string): Promise<CalendarAppAccount>;
  revokeCalendarAppAccount(appId: string): Promise<CalendarAppAccount>;
  setRoomCalendarAppSharing(enabled: boolean): Promise<boolean>;
}

export function isCalendarAppAccountRepository(
  repository: CalendarRepository,
): repository is CalendarRepository & CalendarAppAccountRepository {
  return (
    'getCalendarAppAccountOverview' in repository &&
    typeof repository.getCalendarAppAccountOverview === 'function' &&
    'createCalendarAppAccount' in repository &&
    typeof repository.createCalendarAppAccount === 'function' &&
    'refreshCalendarAppAccount' in repository &&
    typeof repository.refreshCalendarAppAccount === 'function' &&
    'revokeCalendarAppAccount' in repository &&
    typeof repository.revokeCalendarAppAccount === 'function' &&
    'setRoomCalendarAppSharing' in repository &&
    typeof repository.setRoomCalendarAppSharing === 'function'
  );
}

/**
 * Client setup links. DAVx⁵ accepts a `caldavs:` setup address; the app
 * password stays out of every URI.
 */
export function davx5SetupUri(setupUrl: string): string | undefined {
  try {
    const url = new URL(setupUrl);
    if (url.username || url.password || url.search || url.hash) {
      return undefined;
    }
    if (url.protocol === 'https:')
      return `caldavs://${url.host}${url.pathname}`;
    if (url.protocol === 'http:') return `caldav://${url.host}${url.pathname}`;
    return undefined;
  } catch {
    return undefined;
  }
}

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
import type {
  PrivateCalendarAccountAlias,
  PrivateCalendarAccountSource,
  PrivateCalendarClientRecord,
  PrivateCalendarClientStore,
} from '../../model/IPrivateCalendarClientStore';
import { isMatrixUserId } from '../MatrixIdentifiers';
import type { RoomCalendarCalDavAccess } from '../RoomCalendarCalDavAccess';

/**
 * Per-evaluation memo so one discovery request checks each room once. Never
 * reuse a memo across requests: every request must observe current policy.
 */
export type AccountEligibilityMemo = Map<string, Promise<boolean>>;

/**
 * Current-policy check for one source of a read-only multi-calendar account.
 * Personal sources follow the account owner. Room sources require the owner's
 * current joined membership, the exact current binding, and the room's
 * explicit external-subscription policy. Unknown state denies.
 */
export class PrivateCalendarAccountEligibility {
  constructor(
    private readonly store: PrivateCalendarClientStore,
    private readonly matrixClient: MatrixClient,
    private readonly roomCalendarCalDavAccess: RoomCalendarCalDavAccess,
  ) {}

  async isAliasEligible(
    account: PrivateCalendarClientRecord,
    alias: PrivateCalendarAccountAlias,
    memo: AccountEligibilityMemo = new Map(),
  ): Promise<boolean> {
    if (
      account.target.target !== 'account' ||
      alias.appId !== account.appId ||
      alias.state === 'removed'
    ) {
      return false;
    }
    if (alias.source.target === 'personal') {
      return isOwnPersonalCollection(
        account.createdBy,
        alias.canonicalPath,
        alias.nativeOwner,
      );
    }
    return this.isRoomSourceEligible(
      account.createdBy,
      alias.source,
      alias.canonicalPath,
      memo,
    );
  }

  /** Room eligibility for enrollment, before any alias exists. */
  async isRoomSourceEligible(
    userId: string,
    source: Extract<PrivateCalendarAccountSource, { target: 'room' }>,
    expectedCanonicalPath?: string,
    memo: AccountEligibilityMemo = new Map(),
  ): Promise<boolean> {
    const key = `${source.roomId}\0${source.calendarId}\0${expectedCanonicalPath ?? ''}`;
    let pending = memo.get(key);
    if (!pending) {
      pending = this.checkRoomSource(userId, source, expectedCanonicalPath);
      memo.set(key, pending);
    }
    return pending;
  }

  private async checkRoomSource(
    userId: string,
    source: Extract<PrivateCalendarAccountSource, { target: 'room' }>,
    expectedCanonicalPath: string | undefined,
  ): Promise<boolean> {
    try {
      const [joined, policy] = await Promise.all([
        this.isJoined(userId, source.roomId),
        this.store.getRoomSubscriptionPolicy(source.roomId, source.calendarId),
      ]);
      if (!joined || policy.enabled !== true) return false;
      const current = await this.roomCalendarCalDavAccess.forAuthorizedTarget(
        {
          roomId: source.roomId,
          calendarId: source.calendarId,
          principal: { kind: 'service' },
        },
        'read',
      );
      if (expectedCanonicalPath === undefined) return true;
      return new URL(current.calendarUrl).pathname === expectedCanonicalPath;
    } catch {
      return false;
    }
  }

  private async isJoined(userId: string, roomId: string): Promise<boolean> {
    const members: unknown =
      await this.matrixClient.getJoinedRoomMembers(roomId);
    if (
      !Array.isArray(members) ||
      !members.every((value) => typeof value === 'string')
    ) {
      return false;
    }
    return members.includes(userId);
  }
}

/** True when the canonical path is a direct child of the user's own home. */
export function isOwnPersonalCollection(
  userId: string,
  canonicalPath: string,
  nativeOwner: string,
): boolean {
  if (!isMatrixUserId(userId, true)) return false;
  const localpart = userId.slice(1, userId.indexOf(':', 1));
  if (nativeOwner !== localpart) return false;
  const segments = canonicalPath.split('/');
  if (
    segments.length !== 4 ||
    segments[0] !== '' ||
    segments[3] !== '' ||
    !segments[1] ||
    !segments[2]
  ) {
    return false;
  }
  try {
    return decodeURIComponent(segments[1]) === localpart;
  } catch {
    return false;
  }
}

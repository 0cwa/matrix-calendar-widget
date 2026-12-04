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

import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  runSableCalendarMirrorOnce,
  type SableCalendarMirrorPair,
  type SableCalendarMirrorPort,
} from './SableCalendarMirror';

export const SABLE_CALENDAR_MIRROR_MAX_PAIRS = 32;
export const SABLE_CALENDAR_MIRROR_MIN_POLL_MS = 30_000;
export const SABLE_CALENDAR_MIRROR_MAX_POLL_MS = 300_000;

/** Default-off, bounded, sequential poll lifecycle. */
export class SableCalendarMirrorPoller
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(SableCalendarMirrorPoller.name);
  private timer?: ReturnType<typeof setInterval>;
  private controller?: AbortController;
  private running = false;
  private stopped = false;

  constructor(
    private readonly pairs: readonly SableCalendarMirrorPair[],
    private readonly port: SableCalendarMirrorPort,
    private readonly pollIntervalMs: number,
  ) {
    if (pairs.length > SABLE_CALENDAR_MIRROR_MAX_PAIRS) {
      throw new Error(
        'SABLE_CALENDAR_MIRRORS exceeds the configured pair limit',
      );
    }
    if (
      pairs.length > 0 &&
      (!Number.isSafeInteger(pollIntervalMs) ||
        pollIntervalMs < SABLE_CALENDAR_MIRROR_MIN_POLL_MS ||
        pollIntervalMs > SABLE_CALENDAR_MIRROR_MAX_POLL_MS)
    ) {
      throw new Error(
        'SABLE_CALENDAR_MIRROR_POLL_INTERVAL_MS is out of bounds',
      );
    }
  }

  onModuleInit(): void {
    if (this.pairs.length === 0) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollIntervalMs);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.controller?.abort();
    while (this.running)
      await new Promise((resolve) => setTimeout(resolve, 10));
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;
    try {
      for (const pair of this.pairs) {
        if (controller.signal.aborted) break;
        try {
          await runSableCalendarMirrorOnce(pair, this.port, controller.signal);
        } catch {
          // Avoid emitting event data, URLs, credentials, or Matrix errors.
          this.logger.warn('Sable calendar mirror poll was deferred');
        }
      }
    } finally {
      this.controller = undefined;
      this.running = false;
    }
  }
}

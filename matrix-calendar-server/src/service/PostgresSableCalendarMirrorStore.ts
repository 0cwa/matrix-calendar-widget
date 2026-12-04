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

import type postgres from 'postgres';
import type {
  SableCalendarMirrorPair,
  SableCalendarMirrorRecord,
} from './SableCalendarMirror';

type Sql = ReturnType<typeof postgres>;

/** Durable ownership checkpoints for projections created by this mirror. */
export class PostgresSableCalendarMirrorStore {
  constructor(private readonly sql: Sql) {}

  async migrate(): Promise<void> {
    await this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(1464097347, 49)`;
      await transaction`CREATE SCHEMA IF NOT EXISTS matrix_calendar`;
      await transaction`
        CREATE TABLE IF NOT EXISTS matrix_calendar.sable_calendar_mirror (
          source_room_id text NOT NULL,
          destination_room_id text NOT NULL,
          event_uid text NOT NULL,
          revision text NOT NULL,
          current_event_id text NOT NULL,
          pending_redaction_event_ids jsonb NOT NULL,
          cancelled boolean NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
          PRIMARY KEY (source_room_id, destination_room_id, event_uid),
          CHECK (jsonb_typeof(pending_redaction_event_ids) = 'array')
        )
      `;
    });
  }

  async list(
    pair: SableCalendarMirrorPair,
  ): Promise<readonly SableCalendarMirrorRecord[]> {
    const rows = await this.sql<
      {
        source_room_id: string;
        destination_room_id: string;
        event_uid: string;
        revision: string;
        current_event_id: string;
        pending_redaction_event_ids: string[];
        cancelled: boolean;
      }[]
    >`
      SELECT source_room_id, destination_room_id, event_uid, revision,
        current_event_id, pending_redaction_event_ids, cancelled
      FROM matrix_calendar.sable_calendar_mirror
      WHERE source_room_id = ${pair.sourceRoomId}
        AND destination_room_id = ${pair.destinationRoomId}
    `;
    return rows.map((row) => ({
      sourceRoomId: row.source_room_id,
      destinationRoomId: row.destination_room_id,
      uid: row.event_uid,
      revision: row.revision,
      currentEventId: row.current_event_id,
      pendingRedactionEventIds: row.pending_redaction_event_ids,
      cancelled: row.cancelled,
    }));
  }

  async save(record: SableCalendarMirrorRecord): Promise<void> {
    await this.sql`
      INSERT INTO matrix_calendar.sable_calendar_mirror (
        source_room_id, destination_room_id, event_uid, revision,
        current_event_id, pending_redaction_event_ids, cancelled, updated_at
      ) VALUES (
        ${record.sourceRoomId}, ${record.destinationRoomId}, ${record.uid},
        ${record.revision}, ${record.currentEventId},
        ${this.sql.json(record.pendingRedactionEventIds)}, ${record.cancelled},
        clock_timestamp()
      )
      ON CONFLICT (source_room_id, destination_room_id, event_uid) DO UPDATE SET
        revision = EXCLUDED.revision,
        current_event_id = EXCLUDED.current_event_id,
        pending_redaction_event_ids = EXCLUDED.pending_redaction_event_ids,
        cancelled = EXCLUDED.cancelled,
        updated_at = clock_timestamp()
    `;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}

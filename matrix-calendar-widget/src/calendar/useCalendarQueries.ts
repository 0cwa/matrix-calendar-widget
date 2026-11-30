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
  CalendarEventId,
  CalendarEventListDiagnostic,
  CalendarEventListResult,
  CalendarId,
  CalendarRepository,
  CalendarTimeRange,
} from '@matrix-calendar-widget/calendar';
import { useEffect, useRef, useState } from 'react';
import { isCalendarEventDiagnosticsRepository } from './CalendarEventListDiagnosticsRepository';
import {
  useCalendarRepository,
  useCalendarRepositoryRevision,
  useRoomNameUpdate,
} from './CalendarRepositoryProvider';
import {
  isCalendarTargetAvailabilityRepository,
  type CalendarListWithAvailability,
  type CalendarRoomCapabilities,
} from './CalendarTargetAvailabilityRepository';

export type CalendarQueryState<T> = {
  data: T;
  loading: boolean;
  error?: Error;
};

/**
 * Tells a surface whether `data` answers the query it is asking now. It stays
 * true while the same query refreshes, so the loaded content can remain on
 * screen, and turns false as soon as the query itself changes.
 */
type CurrentQueryData = {
  hasCurrentData: boolean;
};

export type CalendarListQueryState = CalendarQueryState<Calendar[]> & {
  partialAvailability: boolean;
  canManageCalendarCollections: boolean;
  roomCapabilities?: CalendarRoomCapabilities;
  roomAvailability?: CalendarListWithAvailability['roomAvailability'];
};

export type CalendarEventsQueryState = CalendarQueryState<CalendarEvent[]> & {
  diagnostics: CalendarEventListDiagnostic[];
  partialAvailability: boolean;
};

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function useCalendars(): CalendarListQueryState & CurrentQueryData {
  const repository = useCalendarRepository();
  const revision = useCalendarRepositoryRevision();
  const roomNameUpdate = useRoomNameUpdate();
  const latestRoomNameUpdate = useRef(roomNameUpdate);
  latestRoomNameUpdate.current = roomNameUpdate;
  const [state, setState] = useState<
    CalendarListQueryState & {
      source?: CalendarRepository;
      hasData?: boolean;
      updateAtLoad?: typeof roomNameUpdate;
    }
  >({
    data: [],
    loading: true,
    partialAvailability: false,
    canManageCalendarCollections: false,
  });

  useEffect(() => {
    let ignore = false;
    const updateAtLoad = latestRoomNameUpdate.current;

    setState((current) =>
      current.source === repository
        ? { ...current, loading: true, error: undefined }
        : {
            data: [],
            loading: true,
            partialAvailability: false,
            canManageCalendarCollections: false,
          },
    );

    async function loadCalendars() {
      try {
        const result = isCalendarTargetAvailabilityRepository(repository)
          ? await repository.listCalendarsWithAvailability((result) => {
              if (!ignore) {
                setState({
                  data: result.calendars,
                  loading: false,
                  partialAvailability: result.partialAvailability,
                  canManageCalendarCollections:
                    result.canManageCalendarCollections,
                  roomCapabilities: result.roomCapabilities,
                  roomAvailability: result.roomAvailability,
                  source: repository,
                  updateAtLoad,
                  hasData: true,
                });
              }
            })
          : {
              calendars: await repository.listCalendars(),
              partialAvailability: false,
              canManageCalendarCollections: true,
            };
        if (!ignore) {
          setState({
            data: result.calendars,
            loading: false,
            partialAvailability: result.partialAvailability,
            canManageCalendarCollections: result.canManageCalendarCollections,
            roomCapabilities: result.roomCapabilities,
            roomAvailability: result.roomAvailability,
            source: repository,
            updateAtLoad,
            hasData: true,
          });
        }
      } catch (error: unknown) {
        if (!ignore) {
          setState({
            data: [],
            loading: false,
            error: asError(error),
            partialAvailability: false,
            canManageCalendarCollections: false,
            roomCapabilities: undefined,
            source: repository,
          });
        }
      }
    }

    void loadCalendars();

    return () => {
      ignore = true;
    };
  }, [repository, revision]);

  const { source, hasData, updateAtLoad, ...result } = state;
  if (source !== repository) {
    return {
      data: [],
      loading: true,
      partialAvailability: false,
      canManageCalendarCollections: false,
      hasCurrentData: false,
    };
  }
  const hasCurrentData = hasData === true;
  let data = result.data;
  if (
    hasCurrentData &&
    roomNameUpdate?.repository === repository &&
    roomNameUpdate !== updateAtLoad
  ) {
    const updated = roomNameUpdate.calendar;
    data = data.map((calendar) =>
      calendar.id === updated.id
        ? { ...calendar, name: updated.name }
        : calendar,
    );
  }
  return { ...result, data, hasCurrentData };
}

export function useCalendarEvents(
  calendarIds: CalendarId[],
  range: CalendarTimeRange,
): CalendarEventsQueryState & CurrentQueryData {
  const repository = useCalendarRepository();
  const revision = useCalendarRepositoryRevision();
  const calendarIdsKey = JSON.stringify(calendarIds);
  const queryKey = JSON.stringify([calendarIds, range.start, range.end]);
  const [state, setState] = useState<
    CalendarEventsQueryState & {
      source?: { repository: CalendarRepository; queryKey: string };
    }
  >({
    data: [],
    diagnostics: [],
    loading: true,
    partialAvailability: false,
  });

  useEffect(() => {
    let ignore = false;
    const requestedCalendarIds = JSON.parse(calendarIdsKey) as CalendarId[];
    const requestedRange: CalendarTimeRange = {
      start: range.start,
      end: range.end,
    };
    const source = {
      repository,
      queryKey: JSON.stringify([
        requestedCalendarIds,
        requestedRange.start,
        requestedRange.end,
      ]),
    };

    setState((current) =>
      current.source?.repository === repository &&
      current.source.queryKey === source.queryKey
        ? { ...current, loading: true, error: undefined }
        : {
            data: [],
            diagnostics: [],
            loading: true,
            partialAvailability: false,
          },
    );

    async function loadEvents() {
      try {
        const result: CalendarEventListResult & {
          partialAvailability: boolean;
        } = isCalendarTargetAvailabilityRepository(repository)
          ? await repository.listEventsWithAvailability(
              requestedCalendarIds,
              requestedRange,
            )
          : isCalendarEventDiagnosticsRepository(repository)
            ? {
                ...(await repository.listEventsWithDiagnostics(
                  requestedCalendarIds,
                  requestedRange,
                )),
                partialAvailability: false,
              }
            : {
                events: await repository.listEvents(
                  requestedCalendarIds,
                  requestedRange,
                ),
                diagnostics: [],
                partialAvailability: false,
              };
        if (!ignore) {
          setState({
            data: result.events,
            diagnostics: result.diagnostics,
            loading: false,
            partialAvailability: result.partialAvailability,
            source,
          });
        }
      } catch (error: unknown) {
        if (!ignore) {
          setState({
            data: [],
            diagnostics: [],
            loading: false,
            error: asError(error),
            partialAvailability: false,
          });
        }
      }
    }

    void loadEvents();

    return () => {
      ignore = true;
    };
  }, [calendarIdsKey, range.end, range.start, repository, revision]);

  const { source, ...result } = state;

  // An empty selection has no events and needs no repository response. Mask
  // the previous query immediately when access removes the last calendar.
  if (calendarIds.length === 0) {
    return {
      data: [],
      diagnostics: [],
      loading: false,
      partialAvailability: false,
      hasCurrentData: true,
    };
  }

  return {
    ...result,
    hasCurrentData:
      source?.repository === repository && source.queryKey === queryKey,
  };
}

export function useCalendarEvent(
  calendarId: CalendarId,
  eventId: CalendarEventId,
): CalendarQueryState<CalendarEvent | undefined> {
  const repository = useCalendarRepository();
  const revision = useCalendarRepositoryRevision();
  const [state, setState] = useState<
    CalendarQueryState<CalendarEvent | undefined>
  >({
    data: undefined,
    loading: true,
  });

  useEffect(() => {
    let ignore = false;

    setState((current) => ({ ...current, loading: true, error: undefined }));

    async function loadEvent() {
      try {
        const data = await repository.getEvent(calendarId, eventId);
        if (!ignore) {
          setState({ data, loading: false });
        }
      } catch (error: unknown) {
        if (!ignore) {
          setState({ data: undefined, loading: false, error: asError(error) });
        }
      }
    }

    void loadEvent();

    return () => {
      ignore = true;
    };
  }, [calendarId, eventId, repository, revision]);

  return state;
}

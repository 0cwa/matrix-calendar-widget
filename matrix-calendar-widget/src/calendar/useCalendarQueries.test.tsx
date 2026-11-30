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
  CalendarRepository,
  CalendarTimeRange,
} from '@matrix-calendar-widget/calendar';
import { act, renderHook } from '@testing-library/react-hooks';
import { PropsWithChildren } from 'react';
import { vi } from 'vitest';
import {
  CalendarRepositoryProvider,
  useCalendarRepository,
  useInvalidateCalendarRepository,
} from './CalendarRepositoryProvider';
import type { CalendarListWithAvailability } from './CalendarTargetAvailabilityRepository';
import {
  useCalendarEvent,
  useCalendarEvents,
  useCalendars,
} from './useCalendarQueries';

const calendar: Calendar = {
  id: 'team',
  name: 'Team calendar',
  timezone: 'Europe/Stockholm',
};

const event: CalendarEvent = {
  id: 'planning',
  calendarId: 'team',
  uid: 'planning@example.test',
  title: 'Planning',
  timing: {
    type: 'timed',
    start: {
      type: 'zoned',
      local: '2026-09-23T09:00:00',
      timezone: 'Europe/Stockholm',
    },
    end: {
      type: 'zoned',
      local: '2026-09-23T10:00:00',
      timezone: 'Europe/Stockholm',
    },
  },
};

function createRepository(
  overrides: Partial<CalendarRepository> = {},
): CalendarRepository {
  return {
    listCalendars: vi.fn().mockResolvedValue([]),
    createCalendar: vi.fn().mockRejectedValue(new Error('not configured')),
    renameCalendar: vi.fn().mockRejectedValue(new Error('not configured')),
    updateCalendarDescription: vi
      .fn()
      .mockRejectedValue(new Error('not configured')),
    updateCalendarColor: vi.fn().mockRejectedValue(new Error('not configured')),
    deleteCalendar: vi.fn().mockRejectedValue(new Error('not configured')),
    listEvents: vi.fn().mockResolvedValue([]),
    getEvent: vi.fn().mockRejectedValue(new Error('not configured')),
    createEvent: vi.fn().mockRejectedValue(new Error('not configured')),
    updateEvent: vi.fn().mockRejectedValue(new Error('not configured')),
    deleteEvent: vi.fn().mockRejectedValue(new Error('not configured')),
    ...overrides,
  };
}

function createWrapper(repository: CalendarRepository) {
  return function Wrapper({ children }: PropsWithChildren<{}>) {
    return (
      <CalendarRepositoryProvider repository={repository}>
        {children}
      </CalendarRepositoryProvider>
    );
  };
}

describe('calendar repository hooks', () => {
  it('throws a clear error when the provider is missing', () => {
    const { result } = renderHook(() => useCalendarRepository());

    expect(result.error).toEqual(
      new Error(
        'useCalendarRepository must be used inside CalendarRepositoryProvider',
      ),
    );
  });

  it('loads calendars', async () => {
    const repository = createRepository({
      listCalendars: vi.fn().mockResolvedValue([calendar]),
    });
    const { result, waitForValueToChange } = renderHook(() => useCalendars(), {
      wrapper: createWrapper(repository),
    });

    expect(result.current).toEqual({
      data: [],
      loading: true,
      hasCurrentData: false,
      error: undefined,
      partialAvailability: false,
      canManageCalendarCollections: false,
    });

    await waitForValueToChange(() => result.current.loading);

    expect(result.current).toEqual({
      data: [calendar],
      loading: false,
      hasCurrentData: true,
      error: undefined,
      partialAvailability: false,
      canManageCalendarCollections: true,
      roomCapabilities: undefined,
    });
  });

  it('exposes repository errors', async () => {
    const repository = createRepository({
      listCalendars: vi.fn().mockRejectedValue(new Error('calendar failure')),
    });
    const { result, waitForValueToChange } = renderHook(() => useCalendars(), {
      wrapper: createWrapper(repository),
    });

    await waitForValueToChange(() => result.current.loading);

    expect(result.current).toEqual({
      data: [],
      loading: false,
      hasCurrentData: false,
      error: expect.objectContaining({ message: 'calendar failure' }),
      partialAvailability: false,
      canManageCalendarCollections: false,
      roomCapabilities: undefined,
    });
  });

  it('masks the previous repository on the first render while retaining data on a same-repository refresh', async () => {
    const oldRoom: CalendarListWithAvailability = {
      calendars: [calendar],
      partialAvailability: true,
      canManageCalendarCollections: true,
      roomCapabilities: {
        calendarId: calendar.id,
        roomId: '!old:example.test',
        canReadEvents: true,
        canWriteEvents: true,
        canManageReminders: true,
      },
      roomAvailability: 'ready',
    };
    let resolveOldRefresh!: (value: CalendarListWithAvailability) => void;
    let resolveNew!: (value: CalendarListWithAvailability) => void;
    const oldRefresh = new Promise<CalendarListWithAvailability>((resolve) => {
      resolveOldRefresh = resolve;
    });
    const newLoad = new Promise<CalendarListWithAvailability>((resolve) => {
      resolveNew = resolve;
    });
    const capableRepository = (
      listCalendarsWithAvailability: () => Promise<CalendarListWithAvailability>,
    ) =>
      Object.assign(createRepository(), {
        listCalendarsWithAvailability,
        listEventsWithAvailability: vi.fn(),
        getRoomCalendarCapabilities: vi.fn(),
      });
    const oldRepository = capableRepository(
      vi.fn().mockResolvedValueOnce(oldRoom).mockReturnValueOnce(oldRefresh),
    );
    const newRepository = capableRepository(vi.fn().mockReturnValue(newLoad));
    let repository = oldRepository;
    const wrapper = ({ children }: PropsWithChildren<{}>) => (
      <CalendarRepositoryProvider repository={repository}>
        {children}
      </CalendarRepositoryProvider>
    );
    const renders: ReturnType<typeof useCalendars>[] = [];
    const { result, rerender, waitFor } = renderHook(
      () => {
        const calendars = useCalendars();
        renders.push(calendars);
        return { calendars, invalidate: useInvalidateCalendarRepository() };
      },
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.calendars.data).toEqual([calendar]),
    );
    act(() => result.current.invalidate());
    expect(result.current.calendars).toMatchObject({
      data: [calendar],
      loading: true,
      hasCurrentData: true,
      roomCapabilities: oldRoom.roomCapabilities,
      roomAvailability: 'ready',
    });

    repository = newRepository;
    const firstNewRender = renders.length;
    rerender();
    expect(renders[firstNewRender]).toEqual({
      data: [],
      loading: true,
      hasCurrentData: false,
      partialAvailability: false,
      canManageCalendarCollections: false,
    });
    await act(async () => resolveOldRefresh(oldRoom));
    expect(result.current.calendars).toEqual(renders[firstNewRender]);

    const newRoom: CalendarListWithAvailability = {
      calendars: [{ ...calendar, id: 'new', name: 'New room' }],
      partialAvailability: false,
      canManageCalendarCollections: false,
      roomAvailability: 'unconfigured',
    };
    await act(async () => resolveNew(newRoom));
    expect(result.current.calendars).toMatchObject({
      data: newRoom.calendars,
      loading: false,
      hasCurrentData: true,
      roomAvailability: 'unconfigured',
    });
  });

  it('reloads event ranges and ignores stale responses', async () => {
    let resolveFirst: ((events: CalendarEvent[]) => void) | undefined;
    let resolveSecond: ((events: CalendarEvent[]) => void) | undefined;

    const first = new Promise<CalendarEvent[]>((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise<CalendarEvent[]>((resolve) => {
      resolveSecond = resolve;
    });
    const listEvents = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const repository = createRepository({ listEvents });

    const firstRange: CalendarTimeRange = {
      start: '2026-09-01T00:00:00Z',
      end: '2026-10-01T00:00:00Z',
    };
    const secondRange: CalendarTimeRange = {
      start: '2026-10-01T00:00:00Z',
      end: '2026-11-01T00:00:00Z',
    };

    let range = firstRange;
    const { result, rerender, waitForValueToChange } = renderHook(
      () => useCalendarEvents(['team'], range),
      { wrapper: createWrapper(repository) },
    );

    range = secondRange;
    rerender();

    resolveFirst?.([{ ...event, id: 'stale', title: 'Stale event' }]);
    await Promise.resolve();

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toEqual([]);

    resolveSecond?.([event]);
    await waitForValueToChange(() => result.current.loading);

    expect(result.current).toEqual({
      data: [event],
      diagnostics: [],
      loading: false,
      hasCurrentData: true,
      error: undefined,
      partialAvailability: false,
    });
    expect(listEvents).toHaveBeenNthCalledWith(2, ['team'], secondRange);
  });

  it('retains current calendars and events during invalidation and clears them on failure', async () => {
    let rejectRefresh: (error: Error) => void = () => {};
    const refresh = new Promise<Calendar[]>((_resolve, reject) => {
      rejectRefresh = reject;
    });
    const repository = createRepository({
      listCalendars: vi
        .fn()
        .mockResolvedValueOnce([calendar])
        .mockReturnValueOnce(refresh),
      listEvents: vi.fn().mockResolvedValue([event]),
    });
    const { result, waitFor } = renderHook(
      () => ({
        calendars: useCalendars(),
        events: useCalendarEvents(['team'], {
          start: '2026-09-01',
          end: '2026-10-01',
        }),
        invalidate: useInvalidateCalendarRepository(),
      }),
      { wrapper: createWrapper(repository) },
    );
    await waitFor(() => expect(result.current.events.data).toEqual([event]));
    act(() => result.current.invalidate());
    expect(result.current.calendars.data).toEqual([calendar]);
    expect(result.current.events.data).toEqual([event]);
    act(() => rejectRefresh(new Error('denied')));
    await waitFor(() => expect(result.current.calendars.data).toEqual([]));
    expect(result.current.calendars.hasCurrentData).toBe(false);
  });

  it('loads privacy-safe event diagnostics from capable repositories', async () => {
    const listEventsWithDiagnostics = vi.fn().mockResolvedValue({
      events: [event],
      diagnostics: [
        {
          calendarId: 'team',
          reason: 'unsupported-timezone',
          count: 1,
        },
      ],
    });
    const repository = Object.assign(createRepository(), {
      listEventsWithDiagnostics,
    });
    const { result, waitForValueToChange } = renderHook(
      () =>
        useCalendarEvents(['team'], {
          start: '2026-09-01T00:00:00Z',
          end: '2026-10-01T00:00:00Z',
        }),
      { wrapper: createWrapper(repository) },
    );

    await waitForValueToChange(() => result.current.loading);

    expect(result.current).toEqual({
      data: [event],
      diagnostics: [
        {
          calendarId: 'team',
          reason: 'unsupported-timezone',
          count: 1,
        },
      ],
      loading: false,
      hasCurrentData: true,
      error: undefined,
      partialAvailability: false,
    });
    expect(listEventsWithDiagnostics).toHaveBeenCalledTimes(1);
  });

  it('loads an event by calendar and event id', async () => {
    const getEvent = vi.fn().mockResolvedValue(event);
    const repository = createRepository({ getEvent });
    const { result, waitForValueToChange } = renderHook(
      () => useCalendarEvent('team', 'planning'),
      { wrapper: createWrapper(repository) },
    );

    await waitForValueToChange(() => result.current.loading);

    expect(result.current).toEqual({
      data: event,
      loading: false,
      error: undefined,
    });
    expect(getEvent).toHaveBeenCalledWith('team', 'planning');
  });
});

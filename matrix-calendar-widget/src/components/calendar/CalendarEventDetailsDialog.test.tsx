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
  CalendarEventExternalLink,
  CalendarRepositoryError,
  InMemoryCalendarRepository,
} from '@matrix-calendar-widget/calendar';
import type { WidgetApi } from '@matrix-widget-toolkit/api';
import { WidgetApiMockProvider } from '@matrix-widget-toolkit/react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Settings } from 'luxon';
import { PropsWithChildren } from 'react';
import { of, Subject } from 'rxjs';
import { vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  CalendarRepositoryProvider,
  useInvalidateCalendarRepository,
  type CalendarRoomCapabilities,
  type CalendarRoomReminderAlarmOption,
} from '../../calendar';
import { CalendarMuiThemeProvider } from '../common/CalendarMuiThemeProvider';
import {
  CalendarEventDetailsDialog,
  formatCalendarEventTime,
} from './CalendarEventDetailsDialog';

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
      local: '2026-09-23T09:00',
      timezone: 'Europe/Stockholm',
    },
    end: {
      type: 'zoned',
      local: '2026-09-23T10:00',
      timezone: 'Europe/Stockholm',
    },
  },
};

const floatingEvent: CalendarEvent = {
  id: 'floating',
  calendarId: 'team',
  uid: 'floating@example.test',
  title: 'Floating planning',
  timing: {
    type: 'timed',
    start: { type: 'floating', local: '2026-09-23T09:00:00' },
    end: { type: 'floating', local: '2026-09-23T10:00:00' },
  },
};

const newYorkEvent: CalendarEvent = {
  ...event,
  id: 'new-york',
  uid: 'new-york@example.test',
  title: 'New York planning',
  timing: {
    type: 'timed',
    start: {
      type: 'zoned',
      local: '2026-09-23T09:00:00',
      timezone: 'America/New_York',
    },
    end: {
      type: 'zoned',
      local: '2026-09-23T10:00:00',
      timezone: 'America/New_York',
    },
  },
};

const eventWithExternalLinks = {
  ...event,
  url: 'javascript:alert(1)',
  externalLinks: [
    {
      kind: 'event',
      href: 'HTTPS://EVENTS.EXAMPLE.TEST:443/agenda',
    },
    {
      kind: 'conference',
      href: 'https://matrix.to/#/!room:example.org',
      label: '<img src=x onerror=alert(1)>',
    },
    { kind: 'attachment', href: 'javascript:alert(2)' },
    { kind: 'attachment', href: '//files.example.test/agenda.pdf' },
    { kind: 'conference', href: 'https://user:secret@meet.example.test/' },
  ],
} satisfies CalendarEvent & {
  externalLinks: readonly CalendarEventExternalLink[];
};

function createWrapper(repository: InMemoryCalendarRepository) {
  return function Wrapper({ children }: PropsWithChildren<{}>) {
    return (
      <WidgetApiMockProvider
        value={
          {
            receiveStateEvents: vi.fn().mockResolvedValue([]),
            observeStateEvents: vi.fn().mockReturnValue(of()),
          } as unknown as WidgetApi
        }
      >
        <CalendarRepositoryProvider repository={repository}>
          {children}
        </CalendarRepositoryProvider>
      </WidgetApiMockProvider>
    );
  };
}

function createWidgetModalPortalThemeWrapper(
  repository: InMemoryCalendarRepository,
) {
  const RepositoryWrapper = createWrapper(repository);
  return function ProductionThemeWrapper({ children }: PropsWithChildren<{}>) {
    return (
      <CalendarMuiThemeProvider>
        <RepositoryWrapper>{children}</RepositoryWrapper>
      </CalendarMuiThemeProvider>
    );
  };
}

function createRoomCalendarRepository(
  roomCapabilities?: CalendarRoomCapabilities,
) {
  const publicRoomCalendarId = 'matrix-calendar-target://room/room-calendar';
  const roomCalendar: Calendar = {
    ...calendar,
    id: publicRoomCalendarId,
    name: 'Room calendar',
    operatorManaged: true,
  };
  const roomEvent: CalendarEvent = {
    ...event,
    id: 'room-planning',
    calendarId: roomCalendar.id,
  };
  const repository = Object.assign(
    new InMemoryCalendarRepository({
      calendars: [roomCalendar],
      events: [roomEvent],
    }),
    {
      getRoomCalendarCapabilities: vi.fn().mockResolvedValue(roomCapabilities),
      listCalendarsWithAvailability: vi.fn().mockResolvedValue({
        calendars: [roomCalendar],
        partialAvailability: false,
        canManageCalendarCollections: false,
        roomCapabilities: roomCapabilities && {
          ...roomCapabilities,
          calendarId: publicRoomCalendarId,
        },
      }),
      listEventsWithAvailability: vi.fn().mockResolvedValue({
        events: [roomEvent],
        diagnostics: [],
        partialAvailability: false,
      }),
      listRoomReminderRecipients: vi.fn().mockResolvedValue([]),
      listRoomReminderAlarmOptions: vi.fn().mockResolvedValue([]),
      listRoomReminderConfigurations: vi.fn().mockResolvedValue([]),
      enableRoomReminder: vi.fn(),
      disableRoomReminder: vi.fn().mockResolvedValue(undefined),
    },
  );
  return { repository, roomEvent };
}

describe('<CalendarEventDetailsDialog />', () => {
  it('opens room notifications and names the saved room after the create handoff', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',

      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    render(
      <CalendarEventDetailsDialog
        event={roomEvent}
        onClose={vi.fn()}
        openRoomReminderSettings
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByText('Event saved in Room calendar.'),
    ).toBeVisible();
    const details = screen.getByRole('dialog', { name: roomEvent.title });
    await waitFor(() =>
      expect(
        within(details).getByTestId('event-details-content'),
      ).toHaveFocus(),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Close Matrix room notifications',
      }),
    ).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not reuse the Surface snapshot after its own calendar read fails', async () => {
    const capabilities: CalendarRoomCapabilities = {
      calendarId: 'matrix-calendar-target://room/room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    };
    const { repository, roomEvent } =
      createRoomCalendarRepository(capabilities);
    let rejectCalendarRead!: (error: Error) => void;
    repository.listCalendarsWithAvailability.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectCalendarRead = reject;
        }),
    );
    const onClose = vi.fn();
    render(
      <CalendarEventDetailsDialog
        event={roomEvent}
        expectedRoomId={capabilities.roomId}
        calendarSnapshot={{
          repository,
          state: {
            data: [
              {
                ...calendar,
                id: capabilities.calendarId,
                name: 'Room calendar',
                operatorManaged: true,
              },
            ],
            loading: false,
            partialAvailability: false,
            canManageCalendarCollections: false,
            roomCapabilities: capabilities,
            hasCurrentData: true,
          },
        }}
        onClose={onClose}
        openRoomReminderSettings
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByText('Event saved in Room calendar.'),
    ).toBeVisible();
    await act(async () => {
      rejectCalendarRead(new Error('calendar access denied'));
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('keeps an open reminder draft through a delayed same-room calendar refresh', async () => {
    const capabilities: CalendarRoomCapabilities = {
      calendarId: 'matrix-calendar-target://room/room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    };
    const { repository, roomEvent } =
      createRoomCalendarRepository(capabilities);
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'handoff-alarm',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([option]);
    let invalidateCalendars: (() => void) | undefined;
    let releaseRefresh!: (result: {
      calendars: Calendar[];
      partialAvailability: boolean;
      canManageCalendarCollections: boolean;
      roomCapabilities: CalendarRoomCapabilities;
    }) => void;

    function RefreshableHandoff() {
      invalidateCalendars = useInvalidateCalendarRepository();
      return (
        <>
          <CalendarEventDetailsDialog
            event={roomEvent}
            expectedRoomId={capabilities.roomId}
            onClose={vi.fn()}
            openRoomReminderSettings
          />
        </>
      );
    }

    render(<RefreshableHandoff />, { wrapper: createWrapper(repository) });
    const details = await screen.findByRole('dialog', {
      name: roomEvent.title,
    });
    const destination = await within(details).findByRole('combobox', {
      name: 'Who to notify in this room',
    });
    await userEvent.click(destination);
    await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    expect(
      within(details).getByTestId('room-reminder-status'),
    ).toHaveTextContent(/Unsaved change: Matrix will ping/);

    repository.listCalendarsWithAvailability.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRefresh = resolve;
        }),
    );
    act(() => invalidateCalendars?.());
    await waitFor(() => expect(releaseRefresh).toBeDefined());
    expect(
      within(details).getByTestId('room-reminder-status'),
    ).toHaveTextContent(/Unsaved change: Matrix will ping/);
    releaseRefresh({
      calendars: [
        {
          ...calendar,
          id: capabilities.calendarId,
          name: 'Room calendar',
          operatorManaged: true,
        },
      ],
      partialAvailability: false,
      canManageCalendarCollections: false,
      roomCapabilities: capabilities,
    });
    await waitFor(() =>
      expect(
        within(details).getByTestId('room-reminder-status'),
      ).toHaveTextContent(/Unsaved change: Matrix will ping/),
    );
  });

  it('closes a create handoff when refreshed room capabilities deny reminder access', async () => {
    const capabilities: CalendarRoomCapabilities = {
      calendarId: 'matrix-calendar-target://room/room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    };
    const { repository, roomEvent } =
      createRoomCalendarRepository(capabilities);
    const onClose = vi.fn();
    const deniedCapabilities = {
      ...capabilities,
      canManageReminders: false,
    };
    let invalidateCalendars: (() => void) | undefined;

    function RefreshableHandoff() {
      invalidateCalendars = useInvalidateCalendarRepository();
      return (
        <>
          <CalendarEventDetailsDialog
            event={roomEvent}
            expectedRoomId={capabilities.roomId}
            onClose={onClose}
            openRoomReminderSettings
          />
        </>
      );
    }

    render(<RefreshableHandoff />, { wrapper: createWrapper(repository) });
    await screen.findByRole('button', {
      name: 'Close Matrix room notifications',
    });
    repository.listCalendarsWithAvailability.mockResolvedValueOnce({
      calendars: [
        {
          ...calendar,
          id: capabilities.calendarId,
          name: 'Room calendar',
          operatorManaged: true,
        },
      ],
      partialAvailability: false,
      canManageCalendarCollections: false,
      roomCapabilities: deniedCapabilities,
    });
    act(() => invalidateCalendars?.());
    await waitFor(() =>
      expect(repository.listCalendarsWithAvailability).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('keeps an unsaved notification draft when the room is renamed', async () => {
    const roomId = '!authorized-room:example.test';
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId,
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    repository.listRoomReminderAlarmOptions.mockResolvedValue([
      {
        eventUid: roomEvent.uid,
        recurrenceId: null,
        alarmUid: 'one',
        timingType: 'timed',
        supported: true,
        requiresAllDaySchedule: false,
        relatedTo: 'start',
        trigger: {
          weeks: 0,
          days: 0,
          hours: 0,
          minutes: 15,
          seconds: 0,
          isNegative: true,
        },
      },
    ]);
    const signals = new Subject<{ room_id: string; state_key: string }>();
    const api = {
      receiveStateEvents: vi.fn().mockResolvedValue([]),
      observeStateEvents: vi.fn((type: string) =>
        type === 'm.room.name' ? signals : of(),
      ),
    } as unknown as WidgetApi;
    Object.assign(repository, {
      roomNameRefreshRoomId: roomId,
      refreshRoomCalendarName: vi.fn().mockResolvedValue({
        id: roomEvent.calendarId,
        name: 'Renamed',
        operatorManaged: true,
      }),
    });
    const widgetApiPromise = Promise.resolve(api);
    function Wrapper({ children }: PropsWithChildren<{}>) {
      return (
        <WidgetApiMockProvider value={api}>
          <CalendarRepositoryProvider
            repository={repository}
            widgetApiPromise={widgetApiPromise}
          >
            {children}
          </CalendarRepositoryProvider>
        </WidgetApiMockProvider>
      );
    }
    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: Wrapper,
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await userEvent.click(
      await screen.findByRole('combobox', {
        name: 'Who to notify in this room',
      }),
    );
    await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    expect(
      screen.getByText('Save each changed room notification below.'),
    ).toBeVisible();
    await act(async () => {
      signals.next({ room_id: roomId, state_key: '' });
    });
    await screen.findByText('Renamed');
    expect(
      screen.getByText('Save each changed room notification below.'),
    ).toBeVisible();
    expect(
      screen.getByRole('combobox', { name: 'Who to notify in this room' }),
    ).toHaveTextContent('Whole room');
  });

  it('clears draft protection when the selected event changes', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([option]);
    const onClose = vi.fn();
    const { rerender } = render(
      <CalendarEventDetailsDialog event={roomEvent} onClose={onClose} />,
      { wrapper: createWrapper(repository) },
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await userEvent.click(
      await screen.findByRole('combobox', {
        name: 'Who to notify in this room',
      }),
    );
    await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    expect(
      screen.getByText('Save each changed room notification below.'),
    ).toBeVisible();
    rerender(
      <CalendarEventDetailsDialog
        event={{
          ...roomEvent,
          id: 'other-event',
          uid: 'other-event',
          title: 'Other event',
        }}
        onClose={onClose}
      />,
    );
    await screen.findByRole('dialog', { name: 'Other event' });
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('dialog', { name: 'Discard notification changes?' }),
    ).not.toBeInTheDocument();
  });
  it('does not report a departed saved recipient as an unsaved edit', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([option]);
    repository.listRoomReminderConfigurations.mockResolvedValue([
      {
        eventUid: roomEvent.uid,
        recurrenceId: null,
        alarmUid: 'one',
        target: {
          kind: 'users',
          userIds: ['@alice:example.test', '@departed:example.test'],
        },
        allDaySchedule: null,
        revision: 1,
      },
    ]);
    repository.listRoomReminderRecipients.mockResolvedValue([
      { userId: '@alice:example.test', displayName: 'Alice' },
    ]);
    const onClose = vi.fn();
    render(<CalendarEventDetailsDialog event={roomEvent} onClose={onClose} />, {
      wrapper: createWrapper(repository),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    expect(
      await screen.findByText(/saved recipient\(s\) are no longer joined/),
    ).toBeVisible();
    expect(
      screen.queryByText('Save each changed room notification below.'),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('room-reminder-status')).not.toHaveTextContent(
      /unsaved/i,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('retains a successful save when discarding another notification draft', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([
      option,
      { ...option, alarmUid: 'two' },
    ]);
    repository.enableRoomReminder.mockResolvedValue({
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      target: { kind: 'room' },
      allDaySchedule: null,
      revision: 1,
    });
    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    for (const select of await screen.findAllByRole('combobox', {
      name: 'Who to notify in this room',
    })) {
      await userEvent.click(select);
      await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    }
    await userEvent.click(
      screen.getAllByRole('button', { name: 'Save room notification' })[0],
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: 'Save room notification' })[0],
      ).toBeDisabled(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Discard changes' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Cancel' }),
    );
    const selects = await screen.findAllByRole('combobox', {
      name: 'Who to notify in this room',
    });
    expect(selects[0]).toHaveTextContent('Whole room');
    expect(selects[1]).toHaveTextContent('Off');
    expect(
      screen.queryByText('Save each changed room notification below.'),
    ).not.toBeInTheDocument();
  });

  it('preserves multiple notification drafts across collapse and guards exits after a failed save', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([
      option,
      { ...option, alarmUid: 'two' },
    ]);
    let rejectSave!: (error: Error) => void;
    repository.enableRoomReminder.mockImplementation(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const onClose = vi.fn();
    render(<CalendarEventDetailsDialog event={roomEvent} onClose={onClose} />, {
      wrapper: createWrapper(repository),
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    const selects = await screen.findAllByRole('combobox', {
      name: 'Who to notify in this room',
    });
    for (const select of selects) {
      await userEvent.click(select);
      await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    }
    expect(
      screen.getByText('Save each changed room notification below.'),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Close Matrix room notifications' }),
    );
    expect(screen.getByText('Unsaved room notification changes')).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Matrix room notifications' }),
    );
    for (const select of await screen.findAllByRole('combobox', {
      name: 'Who to notify in this room',
    })) {
      expect(select).toHaveTextContent('Whole room');
    }
    await userEvent.click(
      screen.getAllByRole('button', { name: 'Save room notification' })[0],
    );
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('dialog', { name: 'Discard notification changes?' }),
    ).not.toBeInTheDocument();
    rejectSave(new Error('failed'));
    expect(
      await screen.findByText(
        /Matrix room notification settings were not saved/,
      ),
    ).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(
      await screen.findByRole('dialog', {
        name: 'Discard notification changes?',
      }),
    ).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Discard changes' }),
    );
    expect(
      await screen.findByRole('dialog', { name: 'Edit event' }),
    ).toBeVisible();
  });

  it('retries only room notification settings after a failed save', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const createEvent = vi.spyOn(repository, 'createEvent');
    const option: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'one',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([option]);
    repository.enableRoomReminder
      .mockRejectedValueOnce(new Error('temporary notification failure'))
      .mockResolvedValueOnce({
        eventUid: roomEvent.uid,
        alarmUid: option.alarmUid,
        recurrenceId: null,
        target: { kind: 'room' },
        allDaySchedule: null,
        revision: 1,
      });
    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await userEvent.click(
      await screen.findByRole('combobox', {
        name: 'Who to notify in this room',
      }),
    );
    await userEvent.click(screen.getByRole('option', { name: 'Whole room' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Save room notification' }),
    );
    await screen.findByText(/Matrix room notification settings were not saved/);
    await userEvent.click(
      screen.getByRole('button', { name: 'Retry notification' }),
    );

    await waitFor(() =>
      expect(repository.enableRoomReminder).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.getByTestId('room-reminder-status')).toHaveTextContent(
        /Saved: Matrix pings/,
      ),
    );
    expect(createEvent).not.toHaveBeenCalled();
  });
  it.each([
    ['#123456ff', true],
    [undefined, false],
    ['invalid', false],
  ])(
    'shows a color dot for a single calendar with color %s',
    async (color, expected) => {
      const repository = new InMemoryCalendarRepository({
        calendars: [{ ...calendar, color }],
        events: [event],
      });
      render(<CalendarEventDetailsDialog event={event} onClose={vi.fn()} />, {
        wrapper: createWrapper(repository),
      });
      await screen.findByText('Team calendar');
      expect(Boolean(screen.queryByTestId('calendar-color-dot'))).toBe(
        expected,
      );
    },
  );

  it('keeps the room reminder autocomplete popup accessible with the widget modal portal', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const targetUserId = '@alice:example.test';
    const timedOption: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'production-theme-probe',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockResolvedValue([timedOption]);
    Object.assign(repository, {
      listRoomReminderRecipients: vi.fn().mockResolvedValue([
        { userId: targetUserId, displayName: 'Alice' },
        { userId: '@bob:example.test', displayName: 'Bob' },
      ]),
    });

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWidgetModalPortalThemeWrapper(repository),
    });
    const documentRoot = within(document.documentElement);
    await documentRoot.findByRole('dialog', { name: roomEvent.title });
    expect(document.body).not.toHaveAttribute('aria-hidden', 'true');
    await userEvent.click(
      await documentRoot.findByRole('button', {
        name: 'Matrix room notifications',
      }),
    );
    await documentRoot.findByText(
      'Calendar app alert 1: 15 minutes before the event starts',
    );
    await userEvent.click(
      documentRoot.getByRole('combobox', {
        name: 'Who to notify in this room',
      }),
    );
    await userEvent.click(
      await documentRoot.findByRole('option', { name: 'Selected people' }),
    );
    const recipients = await documentRoot.findByRole('combobox', {
      name: 'Selected people',
    });
    await userEvent.click(recipients);
    await userEvent.type(recipients, targetUserId);

    const listbox = await documentRoot.findByRole('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(1);
    expect(listbox).toBeVisible();
  });

  it('renders only revalidated external links as explicit safe anchors', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [eventWithExternalLinks],
    });
    const fetch = vi.spyOn(globalThis, 'fetch');
    const { container } = render(
      <CalendarEventDetailsDialog
        event={eventWithExternalLinks}
        onClose={vi.fn()}
      />,
      { wrapper: createWrapper(repository) },
    );

    const eventWebsite = screen.getByRole('link', { name: 'Event website' });
    const conference = screen.getByRole('link', {
      name: '<img src=x onerror=alert(1)>',
    });
    expect(eventWebsite).toHaveAttribute(
      'href',
      'https://events.example.test/agenda',
    );
    expect(conference).toHaveAttribute(
      'href',
      'https://matrix.to/#/!room:example.org',
    );
    for (const link of [eventWebsite, conference]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(screen.queryByRole('img')).toBeNull();
    expect(
      screen.queryByRole('link', { name: 'Open Matrix room' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /javascript/i })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
    fetch.mockRestore();
  });

  it('offers the authorized current Matrix room as an explicit safe link', async () => {
    const roomId = '!authorized-room:example.test';
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId,
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: false,
    });

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    const roomLink = await screen.findByRole('link', {
      name: 'Open Matrix room',
    });
    expect(roomLink).toHaveAttribute(
      'href',
      'https://matrix.to/#/%21authorized-room%3Aexample.test',
    );
    expect(roomLink).toHaveAttribute('target', '_blank');
    expect(roomLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('opens CalDAV alarm editing from reminder settings in event details', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit calendar app alert' }),
    );

    expect(
      await screen.findByRole('dialog', { name: 'Edit event' }),
    ).toBeInTheDocument();
  });

  it('uses ordinary Save on Enter without reopening Matrix reminder settings', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await screen.findByText(/There is no calendar app alert on this event yet/);
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit calendar app alert' }),
    );

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      '{Enter}',
    );

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Edit event' }),
      ).not.toBeInTheDocument(),
    );
    expect(repository.listRoomReminderAlarmOptions).toHaveBeenCalledTimes(2);
    expect(repository.listRoomReminderRecipients).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Matrix room notifications' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(repository.enableRoomReminder).not.toHaveBeenCalled();
  });

  it('saves a CalDAV alarm before opening Matrix reminder settings', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    const savedAlarmOption: CalendarRoomReminderAlarmOption = {
      eventUid: roomEvent.uid,
      recurrenceId: null,
      alarmUid: 'saved-alarm-1',
      timingType: 'timed',
      supported: true,
      requiresAllDaySchedule: false,
      relatedTo: 'start',
      trigger: {
        weeks: 0,
        days: 0,
        hours: 0,
        minutes: 15,
        seconds: 0,
        isNegative: true,
      },
    };
    repository.listRoomReminderAlarmOptions.mockImplementation(
      async (calendarId, eventId) => {
        const savedEvent = await repository.getEvent(calendarId, eventId);
        return savedEvent.alarm ? [savedAlarmOption] : [];
      },
    );

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await screen.findByText(/There is no calendar app alert on this event yet/);
    expect(
      screen.getByText(
        'Calendar app alerts stay on the event. Matrix room notifications are sent separately by the room bot and require current room permissions.',
      ),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit calendar app alert' }),
    );
    await userEvent.click(await screen.findByLabelText('Calendar app alert'));
    expect(
      await screen.findByRole('button', {
        name: 'Save and set up room notifications',
      }),
    ).toBeEnabled();

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    expect(
      await screen.findByText(
        'Calendar app alert 1: 15 minutes before the event starts',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Who to notify in this room'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Calendar app alerts stay on the event. Matrix room notifications are sent separately by the room bot and require current room permissions.',
      ),
    ).toBeInTheDocument();
    expect(repository.listRoomReminderAlarmOptions).toHaveBeenCalledTimes(2);
    expect(repository.enableRoomReminder).not.toHaveBeenCalled();
  });

  it('keeps the editor open and does not load Matrix settings when the CalDAV save conflicts', async () => {
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId: '!authorized-room:example.test',
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: true,
    });
    vi.spyOn(repository, 'updateEvent').mockRejectedValue(
      new CalendarRepositoryError('event-conflict', 'stale event'),
    );

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'Matrix room notifications' }),
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit calendar app alert' }),
    );
    await userEvent.click(await screen.findByLabelText('Calendar app alert'));
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    expect(
      await screen.findByText(
        'This event changed elsewhere. Reload the latest version before retrying.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: 'Edit event' }),
    ).toBeInTheDocument();
    expect(repository.listRoomReminderAlarmOptions).toHaveBeenCalledTimes(1);
    expect(repository.enableRoomReminder).not.toHaveBeenCalled();
  });

  it('links canonical domainless room IDs used by newer Matrix rooms', async () => {
    const roomId = `!${'A'.repeat(43)}`;
    const { repository, roomEvent } = createRoomCalendarRepository({
      calendarId: 'room-calendar',
      roomId,
      canReadEvents: true,
      canWriteEvents: true,
      canManageReminders: false,
    });

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    const roomLink = await screen.findByRole('link', {
      name: 'Open Matrix room',
    });
    expect(roomLink).toHaveAttribute(
      'href',
      `https://matrix.to/#/%21${'A'.repeat(43)}`,
    );
  });

  it.each([
    ['unknown room context', undefined],
    [
      'denied room read capability',
      {
        calendarId: 'room-calendar',
        roomId: '!denied-room:example.test',
        canReadEvents: false,
        canWriteEvents: false,
        canManageReminders: false,
      },
    ],
    [
      'malformed room ID in a stale context',
      {
        calendarId: 'room-calendar',
        roomId: 'https://example.test/room',
        canReadEvents: true,
        canWriteEvents: false,
        canManageReminders: false,
      },
    ],
  ])('does not offer a room link with %s', async (_caseName, capabilities) => {
    const { repository, roomEvent } = createRoomCalendarRepository(
      capabilities as CalendarRoomCapabilities | undefined,
    );

    render(<CalendarEventDetailsDialog event={roomEvent} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: 'Open Matrix room' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('edits the selected occurrence timing and keeps the series resource separate', async () => {
    const originalZone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Stockholm';

    try {
      const sourceEvent: CalendarEvent = {
        ...event,
        id: 'series-resource',
        uid: 'series@example.test',
        title: 'Weekly planning',
        recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=8' },
      };
      const recurrenceId = {
        type: 'date-time' as const,
        value: {
          local: '2026-10-07T09:00:00',
          timezone: 'Europe/Stockholm',
        },
      };
      const occurrence: CalendarEvent = {
        ...sourceEvent,
        id: 'series-resource::occurrence::2026-10-07',
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-10-07T09:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-10-07T10:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      };
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [sourceEvent],
      });
      const onSourceEventChange = vi.fn();

      render(
        <CalendarEventDetailsDialog
          event={occurrence}
          onClose={vi.fn()}
          onSourceEventChange={onSourceEventChange}
          recurrenceId={recurrenceId}
          sourceEvent={sourceEvent}
        />,
        { wrapper: createWrapper(repository) },
      );

      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'This occurrence only' }),
      );
      fireEvent.change(screen.getByLabelText(/^Start/), {
        target: { value: '2026-10-07T11:00' },
      });
      fireEvent.change(screen.getByLabelText(/^End/), {
        target: { value: '2026-10-07T12:00' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(async () => {
        const savedSource = await repository.getEvent('team', sourceEvent.id);
        expect(savedSource.timing).toEqual(sourceEvent.timing);
        expect(savedSource.recurrence?.overrides).toHaveLength(1);
        expect(onSourceEventChange).toHaveBeenCalledWith(savedSource);
      });

      const updatedOccurrence: CalendarEvent = {
        ...occurrence,
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-10-07T11:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-10-07T12:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      };
      expect(
        screen.getByText(
          formatCalendarEventTime(updatedOccurrence, 'en', 'All day'),
        ),
      ).toBeInTheDocument();
    } finally {
      Settings.defaultZone = originalZone;
    }
  });

  it('reprojects the selected occurrence after reloading a conflict', async () => {
    const originalZone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Stockholm';

    try {
      const sourceEvent: CalendarEvent = {
        ...event,
        id: 'reload-series',
        uid: 'reload-series@example.test',
        title: 'Reload planning',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
      };
      const recurrenceId = {
        type: 'date-time' as const,
        value: {
          local: '2026-09-24T09:00:00',
          timezone: 'Europe/Stockholm',
        },
      };
      const occurrence: CalendarEvent = {
        ...sourceEvent,
        id: 'reload-series::occurrence::2026-09-24',
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-09-24T09:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-09-24T10:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      };
      const latestSourceEvent: CalendarEvent = {
        ...sourceEvent,
        title: 'Reload planning changed',
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-09-23T09:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-09-23T10:30:00',
            timezone: 'Europe/Stockholm',
          },
        },
      };
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [sourceEvent],
      });
      vi.spyOn(repository, 'updateEvent').mockRejectedValueOnce(
        new CalendarRepositoryError('event-conflict', 'Conflict'),
      );
      vi.spyOn(repository, 'getEvent').mockResolvedValueOnce(latestSourceEvent);

      render(
        <CalendarEventDetailsDialog
          event={occurrence}
          onClose={vi.fn()}
          recurrenceId={recurrenceId}
          sourceEvent={sourceEvent}
        />,
        { wrapper: createWrapper(repository) },
      );

      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'This occurrence only' }),
      );
      fireEvent.change(screen.getByLabelText(/^End/), {
        target: { value: '2026-09-24T11:00' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'Reload latest' }),
      );

      const chooseOccurrence = await screen.findByRole('button', {
        name: 'This occurrence only',
      });
      await userEvent.click(chooseOccurrence);
      expect(screen.getByLabelText(/^End/)).toHaveValue('2026-09-24T10:30');
    } finally {
      Settings.defaultZone = originalZone;
    }
  });

  it('blocks editing when the selected occurrence disappears during reload', async () => {
    const originalZone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Stockholm';

    try {
      const sourceEvent: CalendarEvent = {
        ...event,
        id: 'removed-series',
        uid: 'removed-series@example.test',
        title: 'Removed planning',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
      };
      const recurrenceId = {
        type: 'date-time' as const,
        value: {
          local: '2026-09-24T09:00:00',
          timezone: 'Europe/Stockholm',
        },
      };
      const occurrence: CalendarEvent = {
        ...sourceEvent,
        id: 'removed-series::occurrence::2026-09-24',
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-09-24T09:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-09-24T10:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      };
      const latestSourceEvent: CalendarEvent = {
        ...sourceEvent,
        title: 'Latest removed planning',
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-09-23T09:00:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-09-23T10:30:00',
            timezone: 'Europe/Stockholm',
          },
        },
        recurrence: { rrule: 'FREQ=DAILY;COUNT=1' },
      };
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [sourceEvent],
      });
      vi.spyOn(repository, 'updateEvent').mockRejectedValueOnce(
        new CalendarRepositoryError('event-conflict', 'Conflict'),
      );
      vi.spyOn(repository, 'getEvent').mockResolvedValueOnce(latestSourceEvent);

      render(
        <CalendarEventDetailsDialog
          event={occurrence}
          onClose={vi.fn()}
          recurrenceId={recurrenceId}
          sourceEvent={sourceEvent}
        />,
        { wrapper: createWrapper(repository) },
      );

      await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'This occurrence only' }),
      );
      fireEvent.change(screen.getByLabelText(/^End/), {
        target: { value: '2026-09-24T11:00' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await userEvent.click(
        await screen.findByRole('button', { name: 'Reload latest' }),
      );

      const editor = await screen.findByRole('dialog', { name: 'Edit event' });
      expect(
        await within(editor).findByText(
          'The selected occurrence is no longer available or cannot be safely projected after reload. Close the editor and select a current occurrence before editing.',
        ),
      ).toBeVisible();
      expect(screen.getByLabelText(/^End/)).toHaveValue('2026-09-24T11:00');
      expect(
        within(editor).getByRole('button', { name: 'Save' }),
      ).toBeDisabled();

      await userEvent.click(
        within(editor).getByRole('button', { name: 'Close' }),
      );
      expect(
        await screen.findByText(
          'This occurrence no longer matches the latest series. Close and select a current occurrence before editing.',
        ),
      ).toBeVisible();
      expect(
        screen.getByRole('heading', { name: 'Latest removed planning' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Delete series' }),
      ).toBeDisabled();
      expect(
        screen.queryByRole('button', { name: 'Skip this occurrence' }),
      ).toBeNull();
    } finally {
      Settings.defaultZone = originalZone;
    }
  });

  it('names the dialog after the event and has no accessibility violations', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });

    render(<CalendarEventDetailsDialog event={event} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    expect(
      screen.getByRole('dialog', { name: 'Planning' }),
    ).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('formats floating detail times in the viewer local zone', () => {
    const originalZone = Settings.defaultZone;
    Settings.defaultZone = 'Europe/Stockholm';

    try {
      expect(
        formatCalendarEventTime(
          floatingEvent,
          'en',
          'All day',
          'Europe/Stockholm',
        ).replace(/\u202f/g, ' '),
      ).toBe('September 23, 2026 · 9:00 AM–10:00 AM');
    } finally {
      Settings.defaultZone = originalZone;
    }
  });

  it('formats named-zone detail times in the viewer local zone', () => {
    expect(
      formatCalendarEventTime(
        newYorkEvent,
        'en',
        'All day',
        'Europe/Stockholm',
      ).replace(/\u202f/g, ' '),
    ).toBe('September 23, 2026 · 3:00 PM–4:00 PM');
  });

  it('passes the selected occurrence and viewer zone into timing scope edits', async () => {
    const recurringEvent: CalendarEvent = {
      ...event,
      id: 'series-resource',
      uid: 'series@example.test',
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=3' },
    };
    const occurrence: CalendarEvent = {
      ...recurringEvent,
      id: 'series-resource::occurrence::2026-10-07',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-07T09:00:00',
          timezone: 'Europe/Stockholm',
        },
        end: {
          type: 'zoned',
          local: '2026-10-07T10:00:00',
          timezone: 'Europe/Stockholm',
        },
      },
    };
    const recurrenceId = {
      type: 'date-time' as const,
      value: {
        local: '2026-10-07T09:00:00',
        timezone: 'Europe/Stockholm',
      },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [recurringEvent],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const onSourceEventChange = vi.fn();

    render(
      <CalendarEventDetailsDialog
        event={occurrence}
        sourceEvent={recurringEvent}
        recurrenceId={recurrenceId}
        onSourceEventChange={onSourceEventChange}
        onClose={vi.fn()}
        viewerTimezone="America/Los_Angeles"
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'This and following' }),
    );
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-07T11:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-07T12:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent).toHaveBeenCalledWith(
      'team',
      recurringEvent.id,
      expect.objectContaining({
        recurrence: {
          following: expect.objectContaining({
            recurrenceId,
            viewerTimezone: 'America/Los_Angeles',
          }),
        },
      }),
    );
    await waitFor(() => expect(onSourceEventChange).toHaveBeenCalled());
    expect(onSourceEventChange).toHaveBeenCalledWith(
      expect.objectContaining({
        recurrence: expect.objectContaining({ overrides: expect.any(Array) }),
      }),
    );
  });

  it('deletes an event after confirmation', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const onClose = vi.fn();

    render(<CalendarEventDetailsDialog event={event} onClose={onClose} />, {
      wrapper: createWrapper(repository),
    });

    const deleteButton = screen.getByRole('button', { name: 'Delete' });
    await waitFor(() => expect(deleteButton).toBeEnabled());
    await userEvent.click(deleteButton);

    const confirmDialog = screen.getByRole('dialog', {
      name: 'Delete event',
    });
    await userEvent.click(
      within(confirmDialog).getByRole('button', { name: 'Delete' }),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalled());

    await expect(repository.getEvent('team', 'planning')).rejects.toMatchObject(
      {
        code: 'event-not-found',
      },
    );
  });

  it('reloads a stale event and allows delete retry after a conflict', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const latestEvent: CalendarEvent = {
      ...event,
      title: 'Planning changed elsewhere',
    };
    vi.spyOn(repository, 'deleteEvent').mockRejectedValueOnce(
      new CalendarRepositoryError(
        'event-conflict',
        'The event changed on the server',
      ),
    );
    vi.spyOn(repository, 'getEvent').mockResolvedValueOnce(latestEvent);
    const onClose = vi.fn();

    render(<CalendarEventDetailsDialog event={event} onClose={onClose} />, {
      wrapper: createWrapper(repository),
    });

    const deleteButton = screen.getByRole('button', { name: 'Delete' });
    await waitFor(() => expect(deleteButton).toBeEnabled());
    await userEvent.click(deleteButton);

    const confirmDialog = screen.getByRole('dialog', {
      name: 'Delete event',
    });
    const confirmDelete = within(confirmDialog).getByRole('button', {
      name: 'Delete',
    });
    await userEvent.click(confirmDelete);

    expect(
      await within(confirmDialog).findByText(
        'This event changed elsewhere. The latest version was reloaded; review it and retry if you still want to delete it.',
      ),
    ).toBeInTheDocument();

    await userEvent.click(confirmDelete);
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(repository.deleteEvent).toHaveBeenCalledTimes(2);
  });

  it('separates delete from the safe actions and returns focus after cancelling', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });

    render(<CalendarEventDetailsDialog event={event} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    const edit = screen.getByRole('button', { name: 'Edit' });
    await waitFor(() => expect(edit).toBeEnabled());
    const remove = screen.getByRole('button', { name: 'Delete' });
    const close = screen.getByRole('button', { name: 'Close' });
    expect(remove.compareDocumentPosition(close)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(close.compareDocumentPosition(edit)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(remove).toHaveStyle({ marginRight: 'auto' });
    expect(edit).toHaveClass('MuiButton-contained');
    expect(close).not.toHaveClass('MuiButton-contained');

    await userEvent.click(remove);
    await userEvent.click(
      within(screen.getByRole('dialog', { name: 'Delete event' })).getByRole(
        'button',
        { name: 'Cancel' },
      ),
    );
    await waitFor(() => expect(remove).toHaveFocus());
  });

  it('shows the calendar and both clocks when the viewer zone differs', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });

    render(
      <CalendarEventDetailsDialog
        event={event}
        onClose={vi.fn()}
        viewerTimezone="America/New_York"
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(await screen.findByText('Team calendar')).toBeVisible();
    const dialog = screen.getByRole('dialog', { name: 'Planning' });
    const text = (dialog.textContent ?? '').replace(/\u202f/g, ' ');
    expect(text).toContain(
      'September 23, 2026 · 3:00 AM–4:00 AMYour time: America/New_York (UTC-04:00)',
    );
    expect(text).toContain(
      'September 23, 2026 · 9:00 AM–10:00 AMEvent time zone: Europe/Stockholm (UTC+02:00)',
    );
    expect(screen.queryByText('Repeats')).not.toBeInTheDocument();
  });

  it.each([
    {
      name: 'a plain occurrence',
      source: {},
      expected:
        'Edit can change this occurrence, this and following, or the entire series.',
    },
    {
      name: 'an endless series',
      source: { recurrence: { rrule: 'FREQ=WEEKLY' } },
      expected: 'Edit can change this occurrence or the entire series.',
    },
    {
      name: 'a series with a reminder',
      source: {
        alarm: {
          action: 'display' as const,
          trigger: {
            weeks: 0,
            days: 0,
            hours: 0,
            minutes: 15,
            seconds: 0,
          },
        },
      },
      expected:
        'Edit changes the entire series because it contains calendar app alert data. Matrix room notifications are managed separately.',
    },
  ])('words the edit scopes for $name', async ({ source, expected }) => {
    const series: CalendarEvent = {
      ...event,
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=3' },
      ...source,
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [series],
    });

    render(
      <CalendarEventDetailsDialog
        event={{ ...series, id: 'planning::occurrence' }}
        onClose={vi.fn()}
        recurrenceId={{
          type: 'date-time',
          value: {
            local: '2026-09-30T09:00:00',
            timezone: 'Europe/Stockholm',
          },
        }}
        sourceEvent={series}
        viewerTimezone="Europe/Stockholm"
      />,
      { wrapper: createWrapper(repository) },
    );

    const dialog = screen.getByRole('dialog', { name: 'Planning' });
    await waitFor(() => expect(dialog).toHaveTextContent(expected));
    expect(dialog).toHaveTextContent('Repeats weekly on Wednesday.');
    expect(dialog).toHaveTextContent('Skip removes only this date.');
    expect(screen.getByRole('button', { name: 'Delete series' })).toBeEnabled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('promises no actions on a read-only series and makes Close primary', async () => {
    const series: CalendarEvent = {
      ...event,
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=3' },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [{ ...calendar, readOnly: true }],
      events: [series],
    });

    render(<CalendarEventDetailsDialog event={series} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    await screen.findByText('This calendar is read-only.');
    const dialog = screen.getByRole('dialog', { name: 'Planning' });
    expect(dialog).toHaveTextContent('Repeats weekly on Wednesday.');
    expect(dialog).not.toHaveTextContent('removes every occurrence');
    expect(dialog).not.toHaveTextContent('Edit changes');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Delete series' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'MuiButton-contained',
    );
  });

  it('disables edit and delete for a read-only calendar', async () => {
    const readOnlyCalendar: Calendar = {
      ...calendar,
      readOnly: true,
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [readOnlyCalendar],
      events: [event],
    });

    render(<CalendarEventDetailsDialog event={event} onClose={vi.fn()} />, {
      wrapper: createWrapper(repository),
    });

    expect(
      await screen.findByText('This calendar is read-only.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});

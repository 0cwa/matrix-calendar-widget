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
  CalendarRepositoryError,
  InMemoryCalendarRepository,
} from '@matrix-calendar-widget/calendar';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DateTime } from 'luxon';
import { type ComponentProps, PropsWithChildren, useState } from 'react';
import { vi } from 'vitest';
import { CalendarRepositoryProvider } from '../../calendar';
import i18n from '../../i18n';
import { CalendarEventEditorDialog } from './CalendarEventEditorDialog';
import { createEventUid } from './useCalendarEventEditor';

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
  description: 'Original description',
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

const recurringEvent: CalendarEvent = {
  ...event,
  id: 'series-resource',
  uid: 'series@example.test',
  title: 'Weekly planning',
  recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=8' },
};

const everyOtherWeekdayEvent: CalendarEvent = {
  ...recurringEvent,
  id: 'weekly-days',
  uid: 'weekly-days@example.test',
  title: 'Weekly planning',
  description: undefined,
  timing: {
    type: 'timed',
    start: {
      type: 'zoned',
      local: '2026-10-23T09:00',
      timezone: 'Europe/Stockholm',
    },
    end: {
      type: 'zoned',
      local: '2026-10-23T10:00',
      timezone: 'Europe/Stockholm',
    },
  },
  recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR' },
};

const complexRecurringEvent: CalendarEvent = {
  ...recurringEvent,
  id: 'complex-series-resource',
  recurrence: {
    rrule: 'FREQ=WEEKLY;COUNT=8',
    exdates: [
      {
        type: 'date-time',
        value: { local: '2026-10-07T09:00:00', timezone: 'Europe/Stockholm' },
      },
    ],
  },
};

function createWrapper(repository: InMemoryCalendarRepository) {
  return function Wrapper({ children }: PropsWithChildren<{}>) {
    return (
      <CalendarRepositoryProvider repository={repository}>
        {children}
      </CalendarRepositoryProvider>
    );
  };
}

function renderEditorScenario({
  repositoryOptions,
  editorProps,
}: {
  repositoryOptions: ConstructorParameters<
    typeof InMemoryCalendarRepository
  >[0];
  editorProps: ComponentProps<typeof CalendarEventEditorDialog>;
}) {
  const repository = new InMemoryCalendarRepository(repositoryOptions);
  render(<CalendarEventEditorDialog {...editorProps} />, {
    wrapper: createWrapper(repository),
  });
  return { repository };
}

async function revealLinkFields() {
  await userEvent.click(
    await screen.findByRole('button', {
      name: 'Add conference or attachment link',
    }),
  );
}

describe('<CalendarEventEditorDialog />', () => {
  it('uses crypto.randomUUID when available', () => {
    const crypto = {
      randomUUID: vi.fn(() => 'secure-uuid'),
      getRandomValues: vi.fn(),
    } as unknown as Crypto;
    vi.stubGlobal('crypto', crypto);

    try {
      expect(createEventUid()).toBe('secure-uuid@matrix-calendar-widget');
      expect(crypto.randomUUID).toHaveBeenCalledOnce();
      expect(crypto.getRandomValues).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses secure random bytes when randomUUID is unavailable', () => {
    const crypto = {
      getRandomValues: vi.fn((bytes: Uint8Array) => {
        bytes.set([
          0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa,
          0xbb, 0xcc, 0xdd, 0xee, 0xff,
        ]);
        return bytes;
      }),
    } as unknown as Crypto;
    vi.stubGlobal('crypto', crypto);

    try {
      expect(createEventUid()).toBe(
        '00112233445566778899aabbccddeeff@matrix-calendar-widget',
      );
      expect(crypto.getRandomValues).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails closed when secure cryptographic randomness is unavailable', () => {
    vi.stubGlobal('crypto', undefined);

    try {
      expect(() => createEventUid()).toThrow(
        'Secure cryptographic randomness is unavailable',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns focus to the invoking control after closing', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
    });

    function EditorWithOpener() {
      const [open, setOpen] = useState(false);

      return (
        <>
          <button onClick={() => setOpen(true)}>Open event editor</button>
          <CalendarEventEditorDialog
            calendars={[calendar]}
            onClose={() => setOpen(false)}
            open={open}
          />
        </>
      );
    }

    render(<EditorWithOpener />, { wrapper: createWrapper(repository) });

    const opener = screen.getByRole('button', { name: 'Open event editor' });
    await userEvent.click(opener);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('keeps configure intent out of an ordinary save when native validation blocks it', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const onClose = vi.fn();
    const onSaveAndConfigureRoomReminders = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={event}
        roomCalendarId={calendar.id}
        onClose={onClose}
        onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    const title = (await screen.findByRole('textbox', {
      name: /Title/i,
    })) as HTMLInputElement;
    title.setCustomValidity('The title is temporarily invalid.');
    const reportValidity = vi.spyOn(
      HTMLFormElement.prototype,
      'reportValidity',
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    expect(reportValidity).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaveAndConfigureRoomReminders).not.toHaveBeenCalled();

    title.setCustomValidity('');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSaveAndConfigureRoomReminders).not.toHaveBeenCalled();
    reportValidity.mockRestore();
  });

  it.each([
    { timingType: 'timed' as const, expected: { days: 0, minutes: 15 } },
    { timingType: 'all-day' as const, expected: { days: 1, minutes: 0 } },
  ])(
    'adds a visible relative app alert when explicit notification setup has none ($timingType)',
    async ({ timingType, expected }) => {
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [],
      });
      const onClose = vi.fn();
      const onSaveAndConfigureRoomReminders = vi.fn();
      render(
        <CalendarEventEditorDialog
          calendars={[calendar]}
          onClose={onClose}
          onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
          open
          roomCalendarId={calendar.id}
        />,
        { wrapper: createWrapper(repository) },
      );

      const title = await screen.findByRole('textbox', { name: /Title/i });
      await userEvent.type(title, 'Notification handoff');
      if (timingType === 'all-day') {
        await userEvent.click(
          screen.getByRole('checkbox', { name: 'All day' }),
        );
      }
      expect(
        screen.getByText(
          timingType === 'all-day'
            ? 'This will add a Calendar app alert one day before the all-day event.'
            : 'This will add a Calendar app alert 15 minutes before the event.',
        ),
      ).toBeVisible();
      await userEvent.click(
        screen.getByRole('button', {
          name: 'Save and set up room notifications',
        }),
      );

      await waitFor(() =>
        expect(onSaveAndConfigureRoomReminders).toHaveBeenCalledOnce(),
      );
      const savedEvent = onSaveAndConfigureRoomReminders.mock.calls[0][0];
      expect(savedEvent.alarm).toMatchObject({
        action: 'display',
        trigger: {
          weeks: 0,
          days: expected.days,
          hours: 0,
          minutes: expected.minutes,
          seconds: 0,
        },
      });
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it('keeps a selected calendar app alert when handing an existing event to room notifications', async () => {
    const eventWithAlert: CalendarEvent = {
      ...event,
      alarm: {
        action: 'display',
        trigger: {
          weeks: 0,
          days: 0,
          hours: 1,
          minutes: 0,
          seconds: 0,
        },
      },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [eventWithAlert],
    });
    const onSaveAndConfigureRoomReminders = vi.fn();
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={eventWithAlert}
        onClose={vi.fn()}
        onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
        open
        roomCalendarId={calendar.id}
      />,
      { wrapper: createWrapper(repository) },
    );

    await screen.findByRole('dialog', { name: 'Edit event' });
    expect(
      screen.getByText(
        'The selected Calendar app alert and its timing will be kept.',
      ),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    await waitFor(() =>
      expect(onSaveAndConfigureRoomReminders).toHaveBeenCalledOnce(),
    );
    expect(onSaveAndConfigureRoomReminders.mock.calls[0][0].alarm).toEqual(
      eventWithAlert.alarm,
    );
  });

  it('requires a saved alert before handing an existing event to room notifications', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const onSaveAndConfigureRoomReminders = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={event}
        onClose={vi.fn()}
        onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
        open
        roomCalendarId={calendar.id}
      />,
      { wrapper: createWrapper(repository) },
    );

    await screen.findByRole('dialog', { name: 'Edit event' });
    expect(
      screen.getByText(
        'Save a Calendar app alert first. Room notifications use a saved alert as their timing source.',
      ),
    ).toBeVisible();
    await userEvent.clear(screen.getByRole('textbox', { name: /Title/i }));
    await userEvent.type(
      screen.getByRole('textbox', { name: /Title/i }),
      'Updated planning',
    );
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    await waitFor(() =>
      expect(onSaveAndConfigureRoomReminders).toHaveBeenCalledOnce(),
    );
    expect(updateEvent.mock.calls[0][2]).not.toHaveProperty('alarm');
    expect(
      onSaveAndConfigureRoomReminders.mock.calls[0][0].alarm,
    ).toBeUndefined();
  });

  it('does not offer alarm setup for an unsupported existing alert or send an alarm operation', async () => {
    const opaqueAlarmEvent: CalendarEvent = {
      ...event,
      id: 'opaque-alarm-handoff',
      unsupportedAlarm: true,
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [opaqueAlarmEvent],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const onSaveAndConfigureRoomReminders = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={opaqueAlarmEvent}
        onClose={vi.fn()}
        onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
        open
        roomCalendarId={calendar.id}
      />,
      { wrapper: createWrapper(repository) },
    );

    await screen.findByRole('dialog', { name: 'Edit event' });
    expect(screen.getByLabelText('Calendar app alert')).toBeDisabled();
    expect(
      screen.queryByRole('button', {
        name: 'Save and set up room notifications',
      }),
    ).not.toBeInTheDocument();
    await userEvent.clear(screen.getByRole('textbox', { name: /Title/i }));
    await userEvent.type(
      screen.getByRole('textbox', { name: /Title/i }),
      'Updated opaque alarm event',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateEvent).toHaveBeenCalledOnce());
    expect(updateEvent.mock.calls[0][2]).not.toHaveProperty('alarm');
    expect(onSaveAndConfigureRoomReminders).not.toHaveBeenCalled();
    await expect(
      repository.getEvent('team', opaqueAlarmEvent.id),
    ).resolves.toMatchObject({
      title: 'Updated opaque alarm event',
      unsupportedAlarm: true,
    });
  });

  it('keeps actions and blocking reasons outside the scrolling fields', async () => {
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar] },
      editorProps: { calendars: [calendar], onClose: vi.fn(), open: true },
    });

    const content = await screen.findByTestId('calendar-event-editor-fields');
    const create = screen.getByRole('button', { name: 'Create event' });

    // The form must be a shrinkable column, or the whole dialog scrolls and
    // carries the actions out of view.
    expect(screen.getByRole('form', { name: 'Create event' })).toHaveStyle({
      display: 'flex',
      flexDirection: 'column',
      minHeight: '0',
    });

    expect(content).not.toContainElement(create);
    expect(content).not.toContainElement(
      screen.getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription('A title is required.');
    fireEvent.blur(screen.getByRole('textbox', { name: /Title/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('A title is required.');
  });

  it('orders recurrence with timing, ahead of the optional details', async () => {
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar] },
      editorProps: { calendars: [calendar], onClose: vi.fn(), open: true },
    });

    const optional = await screen.findByRole('group', {
      name: 'Optional details',
    });
    const repeats = screen.getByRole('checkbox', { name: 'Repeats' });

    expect(
      screen.getByLabelText(/^Time zone/).compareDocumentPosition(repeats),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(repeats.compareDocumentPosition(optional)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(optional).toContainElement(
      screen.getByRole('textbox', { name: 'Location' }),
    );
    expect(optional).toContainElement(
      screen.getByRole('textbox', { name: 'Description' }),
    );
    expect(optional).toContainElement(
      screen.getByRole('checkbox', { name: 'Calendar app alert' }),
    );
  });

  it('submits the form with Enter from a field', async () => {
    const onClose = vi.fn();
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar] },
      editorProps: { calendars: [calendar], onClose, open: true },
    });
    const createEvent = vi.spyOn(repository, 'createEvent');

    const title = await screen.findByRole('textbox', { name: /Title/i });
    expect(title).toHaveFocus();
    await userEvent.type(title, 'Entered{Enter}');

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(createEvent).toHaveBeenCalledOnce();
  });

  it('reveals empty link fields on request with create wording and focus', async () => {
    const onClose = vi.fn();
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar] },
      editorProps: { calendars: [calendar], onClose, open: true },
    });
    const createEvent = vi.spyOn(repository, 'createEvent');

    await screen.findByRole('textbox', { name: /Title/i });
    expect(
      screen.queryByRole('textbox', { name: 'Conference URL' }),
    ).not.toBeInTheDocument();

    screen
      .getByRole('button', { name: 'Add conference or attachment link' })
      .focus();
    await userEvent.keyboard('{Enter}');

    const conference = screen.getByRole('textbox', { name: 'Conference URL' });
    expect(conference).toHaveFocus();
    expect(conference).toHaveAccessibleDescription(
      'Optional. Use an HTTP(S) link.',
    );
    expect(
      screen.getByRole('combobox', { name: 'Attachment link' }),
    ).toHaveTextContent('No attachment');
    expect(screen.queryByText('No change')).not.toBeInTheDocument();
    // Revealing the fields is not a form submission.
    expect(createEvent).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole('combobox', { name: 'Attachment link' }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Add link' }),
    );
    expect(
      screen.getByText('The link will be added when you create the event.'),
    ).toBeInTheDocument();
  });

  it('shows stored link values without asking and keeps cleared fields open', async () => {
    const linkedEvent: CalendarEvent = {
      ...event,
      externalLinks: [
        { kind: 'conference', href: 'https://meet.example.test/room' },
      ],
    };
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [linkedEvent] },
      editorProps: {
        calendars: [calendar],
        event: linkedEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    const conference = await screen.findByRole('textbox', {
      name: 'Conference URL',
    });
    expect(conference).toHaveValue('https://meet.example.test/room');
    expect(conference).toHaveAccessibleDescription(
      'Use an HTTP(S) link. Clear the URL to remove the conference link.',
    );

    await userEvent.clear(conference);

    expect(conference).toBeInTheDocument();
    expect(conference).toHaveFocus();
    expect(
      screen.queryByRole('button', {
        name: 'Add conference or attachment link',
      }),
    ).not.toBeInTheDocument();
  });

  it('marks the field behind a blocking time zone error', async () => {
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [event] },
      editorProps: {
        calendars: [calendar],
        event,
        onClose: vi.fn(),
        open: true,
      },
    });

    const timezone = await screen.findByRole('combobox', { name: /Time zone/ });
    await userEvent.clear(timezone);
    await userEvent.type(timezone, 'Nowhere/Invalid');

    expect(timezone).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByRole('button', { name: 'Save' }),
    ).toHaveAccessibleDescription('Enter a valid IANA time zone.');
  });

  it('searches IANA zones by words and saves the chosen identifier', async () => {
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [event] },
      editorProps: {
        calendars: [calendar],
        event,
        onClose: vi.fn(),
        open: true,
        viewerTimezone: 'Europe/Stockholm',
      },
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');

    const timezone = await screen.findByRole('combobox', { name: /Time zone/ });
    expect(timezone).toHaveAccessibleDescription(/UTC\+02:00/);
    await userEvent.clear(timezone);
    await userEvent.type(timezone, 'new york');
    await userEvent.click(
      within(screen.getByRole('listbox')).getByText('America/New_York'),
    );

    expect(timezone).toHaveValue('America/New_York');
    expect(timezone).toHaveAccessibleDescription(/UTC-04:00/);
    expect(screen.getByText(/^Your time \(Europe\/Stockholm\):/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls[0][2].timing).toMatchObject({
      start: { timezone: 'America/New_York' },
      end: { timezone: 'America/New_York' },
    });
  });

  it.each([
    ['spring clock change', '2026-03-29T01:30', '2026-03-29T04:30'],
    ['autumn clock change', '2026-10-25T01:30', '2026-10-25T04:30'],
  ])('shows the viewer time across the %s', async (_, start, end) => {
    const transitionEvent: CalendarEvent = {
      ...event,
      timing: {
        type: 'timed',
        start: { type: 'zoned', local: start, timezone: 'Europe/Stockholm' },
        end: { type: 'zoned', local: end, timezone: 'Europe/Stockholm' },
      },
    };
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [transitionEvent] },
      editorProps: {
        calendars: [calendar],
        event: transitionEvent,
        onClose: vi.fn(),
        open: true,
        viewerTimezone: 'Africa/Lagos',
      },
    });

    expect(
      await screen.findByText(/^Your time \(Africa\/Lagos\):/),
    ).toBeVisible();
  });

  it('warns that following edits cannot use a repeated time', async () => {
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [recurringEvent] },
      editorProps: {
        calendars: [calendar],
        event: recurringEvent,
        occurrence: {
          recurrenceId: {
            type: 'date-time',
            value: {
              local: '2026-10-07T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          event: {
            ...recurringEvent,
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
          },
        },
        onClose: vi.fn(),
        open: true,
      },
    });

    await userEvent.click(
      await screen.findByRole('button', { name: 'This and following' }),
    );
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-25T02:30' },
    });

    expect(
      screen.getByText(/This and following edits cannot use it\.$/),
    ).toBeVisible();
    expect(
      screen.queryByText(/The first one is used\.$/),
    ).not.toBeInTheDocument();
  });

  it('filters a zone search pasted into the closed picker', async () => {
    renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [event] },
      editorProps: {
        calendars: [calendar],
        event,
        onClose: vi.fn(),
        open: true,
      },
    });

    const timezone = await screen.findByRole('combobox', { name: /Time zone/ });
    fireEvent.focus(timezone);
    fireEvent.change(timezone, { target: { value: 'new york' } });

    expect(screen.getByRole('listbox')).toHaveTextContent(
      /^America\/New_York$/,
    );
  });

  it('keeps a saved alias and untouched timing when the zone is re-chosen', async () => {
    const aliased: CalendarEvent = {
      ...event,
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-09-23T09:00:00',
          timezone: 'Europe/Kiev',
        },
        end: {
          type: 'zoned',
          local: '2026-09-23T10:00:00',
          timezone: 'Europe/Kiev',
        },
      },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [aliased] },
      editorProps: {
        calendars: [calendar],
        event: aliased,
        onClose: vi.fn(),
        open: true,
      },
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');

    const timezone = await screen.findByRole('combobox', { name: /Time zone/ });
    expect(timezone).toHaveValue('Europe/Kiev');
    await userEvent.click(timezone);
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.click(
      within(await screen.findByRole('listbox')).getByText('Europe/Kiev'),
    );
    expect(timezone).toHaveValue('Europe/Kiev');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateEvent).toHaveBeenCalled());
    expect(updateEvent.mock.calls[0][2]).not.toHaveProperty('timing');
  });

  it('creates one attachment link and exposes accessible edit controls', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'created-with-attachment',
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'attachment@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      'Attachment event',
    );
    await revealLinkFields();
    await userEvent.click(
      screen.getByRole('combobox', { name: 'Attachment link' }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Add link' }),
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Attachment URL' }),
      'https://files.example.test/agenda.pdf',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', 'created-with-attachment'),
    ).resolves.toMatchObject({
      attachments: [{ url: 'https://files.example.test/agenda.pdf' }],
      externalLinks: [
        { kind: 'attachment', href: 'https://files.example.test/agenda.pdf' },
      ],
    });
  });

  it('replaces one selected attachment URL through the editor', async () => {
    const attachmentEvent: CalendarEvent = {
      ...event,
      attachments: [{ url: 'https://files.example.test/old.pdf' }],
      externalLinks: [
        {
          kind: 'attachment',
          href: 'https://files.example.test/old.pdf',
        },
      ],
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [attachmentEvent],
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={attachmentEvent}
        onClose={onClose}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Attachment link' }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Replace link' }),
    );
    const urlInput = await screen.findByRole('textbox', {
      name: 'Attachment URL',
    });
    expect(urlInput).toHaveValue('https://files.example.test/old.pdf');
    await userEvent.clear(urlInput);
    await userEvent.type(urlInput, 'https://files.example.test/new.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', attachmentEvent.id),
    ).resolves.toMatchObject({
      attachments: [{ url: 'https://files.example.test/new.pdf' }],
      externalLinks: [
        { kind: 'attachment', href: 'https://files.example.test/new.pdf' },
      ],
    });
  });

  it('removes the selected attachment URL through the editor', async () => {
    const attachmentEvent: CalendarEvent = {
      ...event,
      attachments: [{ url: 'https://files.example.test/old.pdf' }],
      externalLinks: [
        {
          kind: 'attachment',
          href: 'https://files.example.test/old.pdf',
        },
      ],
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [attachmentEvent],
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={attachmentEvent}
        onClose={onClose}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Attachment link' }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Remove link' }),
    );
    expect(
      await screen.findByRole('combobox', { name: 'Existing attachment link' }),
    ).toHaveTextContent('https://files.example.test/old.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', attachmentEvent.id),
    ).resolves.toMatchObject({
      attachments: undefined,
      externalLinks: undefined,
    });
  });

  it('keeps unsupported attachment authoring disabled while saving ordinary fields', async () => {
    const unsupportedEvent: CalendarEvent = {
      ...event,
      unsupportedAttachment: true,
      attachments: [{ url: 'https://files.example.test/visible.pdf' }],
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [unsupportedEvent] },
      editorProps: {
        calendars: [calendar],
        event: unsupportedEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByText(
        'Attachment editing is unavailable for source data this editor cannot safely reconcile. Other edits will preserve it.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Attachment link' }),
    ).toHaveAttribute('aria-disabled', 'true');
    await userEvent.clear(screen.getByRole('textbox', { name: /Title/i }));
    await userEvent.type(
      screen.getByRole('textbox', { name: /Title/i }),
      'Updated title',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      await expect(
        repository.getEvent('team', event.id),
      ).resolves.toMatchObject({
        title: 'Updated title',
        unsupportedAttachment: true,
        attachments: [{ url: 'https://files.example.test/visible.pdf' }],
      });
    });
  });

  it('creates an event through CalendarRepository', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'created',
    });
    const createEvent = vi.spyOn(repository, 'createEvent');
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'created@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      'Created event',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createEvent).toHaveBeenCalledWith(
      'team',
      expect.objectContaining({
        uid: 'created@example.test',
        title: 'Created event',
      }),
    );
    expect(createEvent.mock.calls[0][1]).not.toHaveProperty('alarm');

    await expect(repository.getEvent('team', 'created')).resolves.toMatchObject(
      {
        uid: 'created@example.test',
        title: 'Created event',
        calendarId: 'team',
      },
    );
    await expect(repository.getEvent('team', 'created')).resolves.toMatchObject(
      { alarm: undefined },
    );
  });

  it('creates events in the preferred writable room calendar by default', async () => {
    const personal = { id: 'personal', name: 'Personal calendar' };
    const repository = new InMemoryCalendarRepository({
      calendars: [personal, calendar],
      idFactory: () => 'created',
    });
    const createEvent = vi.spyOn(repository, 'createEvent');

    render(
      <CalendarEventEditorDialog
        calendars={[personal, calendar]}
        onClose={vi.fn()}
        open
        preferredCalendarId="team"
        uidFactory={() => 'created@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByRole('combobox', { name: 'Calendar' }),
    ).toHaveValue('team');
    await userEvent.type(
      screen.getByRole('textbox', { name: /Title/i }),
      'Room event',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() =>
      expect(createEvent).toHaveBeenCalledWith(
        'team',
        expect.objectContaining({ title: 'Room event' }),
      ),
    );
  });

  it.each([
    ['missing', 'missing', false],
    ['read-only', 'team', true],
  ])(
    'falls back to the first writable calendar when the preference is %s',
    async (_label, preferredCalendarId, readOnly) => {
      const personal = { id: 'personal', name: 'Personal calendar' };
      const room = { ...calendar, readOnly };
      const repository = new InMemoryCalendarRepository({
        calendars: [personal, room],
      });
      render(
        <CalendarEventEditorDialog
          calendars={[personal, room]}
          onClose={vi.fn()}
          open
          preferredCalendarId={preferredCalendarId}
        />,
        { wrapper: createWrapper(repository) },
      );
      expect(
        await screen.findByRole('combobox', { name: 'Calendar' }),
      ).toHaveValue('personal');
    },
  );

  it('keeps the event calendar when editing despite a different preference', async () => {
    const personal = { id: 'personal', name: 'Personal calendar' };
    const repository = new InMemoryCalendarRepository({
      calendars: [personal, calendar],
      events: [event],
    });
    render(
      <CalendarEventEditorDialog
        calendars={[personal, calendar]}
        event={event}
        onClose={vi.fn()}
        open
        preferredCalendarId="personal"
      />,
      { wrapper: createWrapper(repository) },
    );
    expect(
      await screen.findByRole('combobox', { name: 'Calendar' }),
    ).toHaveValue('team');
  });

  it('keeps create enabled and saves the representable default during a DST fold', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'created-dst',
    });
    const createEvent = vi.spyOn(repository, 'createEvent');
    const onClose = vi.fn();
    const localNow = DateTime.fromISO('2026-10-25T00:11:00Z', {
      zone: 'UTC',
    });
    const localClock = vi.spyOn(DateTime, 'local').mockReturnValue(localNow);

    try {
      render(
        <CalendarEventEditorDialog
          calendars={[calendar]}
          onClose={onClose}
          open
          uidFactory={() => 'created-dst@example.test'}
        />,
        { wrapper: createWrapper(repository) },
      );

      fireEvent.change(await screen.findByRole('textbox', { name: /Title/i }), {
        target: { value: 'Created during the rollback hour' },
      });
      expect(screen.getByLabelText(/^Start/)).toHaveValue('2026-10-25T03:00');
      expect(screen.getByLabelText(/^End/)).toHaveValue('2026-10-25T04:00');
      expect(
        screen.getByRole('button', { name: 'Create event' }),
      ).toBeEnabled();

      fireEvent.click(screen.getByRole('button', { name: 'Create event' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(createEvent).toHaveBeenCalledWith(
        'team',
        expect.objectContaining({
          uid: 'created-dst@example.test',
          title: 'Created during the rollback hour',
          timing: {
            type: 'timed',
            start: {
              type: 'zoned',
              local: '2026-10-25T03:00',
              timezone: 'Europe/Stockholm',
            },
            end: {
              type: 'zoned',
              local: '2026-10-25T04:00',
              timezone: 'Europe/Stockholm',
            },
          },
        }),
      );
    } finally {
      localClock.mockRestore();
    }
  });

  it('creates a conference link with an accessible URL and label', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'created-conference',
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'created-conference@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    fireEvent.change(await screen.findByRole('textbox', { name: /Title/i }), {
      target: { value: 'Planning call' },
    });
    await revealLinkFields();
    fireEvent.change(screen.getByRole('textbox', { name: 'Conference URL' }), {
      target: { value: 'https://meet.example.test/planning' },
    });
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Conference label' }),
      { target: { value: 'Planning room' } },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', 'created-conference'),
    ).resolves.toMatchObject({
      externalLinks: [
        {
          kind: 'conference',
          href: 'https://meet.example.test/planning',
          label: 'Planning room',
        },
      ],
    });
  });

  it('edits one existing conference link', async () => {
    const conferenceEvent: CalendarEvent = {
      ...event,
      externalLinks: [
        {
          kind: 'conference',
          href: 'https://meet.example.test/old',
          label: 'Old room',
        },
      ],
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [conferenceEvent],
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={conferenceEvent}
        onClose={onClose}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    const url = await screen.findByRole('textbox', { name: 'Conference URL' });
    const label = screen.getByRole('textbox', { name: 'Conference label' });
    fireEvent.change(url, {
      target: { value: 'https://meet.example.test/new' },
    });
    fireEvent.change(label, { target: { value: 'New room' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(repository.getEvent('team', event.id)).resolves.toMatchObject({
      externalLinks: [
        {
          kind: 'conference',
          href: 'https://meet.example.test/new',
          label: 'New room',
        },
      ],
    });
  });

  it('removes an existing conference link when its URL is cleared', async () => {
    const conferenceEvent: CalendarEvent = {
      ...event,
      externalLinks: [
        {
          kind: 'conference',
          href: 'https://meet.example.test/old',
          label: 'Old room',
        },
      ],
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [conferenceEvent] },
      editorProps: {
        calendars: [calendar],
        event: conferenceEvent,
        onClose: vi.fn(),
        open: true,
      },
    });
    fireEvent.change(
      await screen.findByRole('textbox', { name: 'Conference URL' }),
      { target: { value: '' } },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      await expect(
        repository.getEvent('team', event.id),
      ).resolves.toMatchObject({ externalLinks: undefined });
    });
  });

  it('blocks an unsafe conference URL with a visible form error', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
    });
    const onClose = vi.fn();
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'unsafe-conference@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      'Unsafe meeting',
    );
    await revealLinkFields();
    fireEvent.change(screen.getByRole('textbox', { name: 'Conference URL' }), {
      target: { value: 'javascript:alert(1)' },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter a safe HTTP(S) conference URL and a label of at most 120 characters.',
    );
    expect(screen.getByRole('button', { name: 'Create event' })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps unsupported conference data read-only while saving ordinary fields', async () => {
    const unsupportedEvent: CalendarEvent = {
      ...event,
      unsupportedConference: true,
      externalLinks: [
        {
          kind: 'conference',
          href: 'https://meet.example.test/opaque',
        },
      ],
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [unsupportedEvent],
    });
    const onClose = vi.fn();
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={unsupportedEvent}
        onClose={onClose}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByText(
        'Conference editing is unavailable for source data this editor cannot safely reconcile. Other edits will preserve it.',
      ),
    ).toBeVisible();
    expect(
      screen.getByRole('textbox', { name: 'Conference URL' }),
    ).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: /Title/i }), {
      target: { value: 'Ordinary update' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(repository.getEvent('team', event.id)).resolves.toMatchObject({
      title: 'Ordinary update',
      unsupportedConference: true,
      externalLinks: unsupportedEvent.externalLinks,
    });
  });

  it('creates a supported recurring event through CalendarRepository', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'created-series',
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'created-series@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      'Created series',
    );
    await userEvent.click(screen.getByLabelText('Repeats'));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Frequency' }),
      'WEEKLY',
    );
    fireEvent.change(screen.getByLabelText(/^Repeat every/), {
      target: { value: '2' },
    });
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Ends' }),
      'count',
    );
    fireEvent.change(screen.getByLabelText(/^Number of occurrences/), {
      target: { value: '5' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', 'created-series'),
    ).resolves.toMatchObject({
      uid: 'created-series@example.test',
      recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=5' },
    });
  });

  it('offers a timing-only instance scope and leaves the series timing intact', async () => {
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
    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={recurringEvent}
        occurrence={{ recurrenceId, event: occurrence }}
        onClose={onClose}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(
      await screen.findByRole('button', { name: 'This occurrence only' }),
    );
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeDisabled();
    expect(
      screen.queryByRole('textbox', { name: 'Conference URL' }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-07T11:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-07T12:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const saved = await repository.getEvent('team', recurringEvent.id);
    expect(saved.timing).toEqual(recurringEvent.timing);
    expect(saved.recurrence?.overrides).toMatchObject([
      {
        recurrenceId,
        timing: {
          type: 'end',
          start: {
            type: 'date-time',
            value: {
              local: '2026-10-07T11:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          end: {
            type: 'date-time',
            value: {
              local: '2026-10-07T12:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
        },
      },
    ]);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ recurrence: saved.recurrence }),
      expect.objectContaining({ timing: expect.any(Object) }),
    );
  });

  it('edits selected-occurrence text sparsely and keeps blank text explicit', async () => {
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
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={recurringEvent}
        occurrence={{ recurrenceId, event: occurrence }}
        onClose={onClose}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(
      await screen.findByRole('button', { name: 'This occurrence only' }),
    );
    const title = screen.getByRole('textbox', { name: 'Title' });
    expect(title).toBeDisabled();
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Use series title' }),
    );
    await userEvent.clear(title);
    await userEvent.type(title, 'One instance');
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Use series description' }),
    );
    const description = screen.getByRole('textbox', {
      name: 'Description',
    });
    await userEvent.clear(description);

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const saved = await repository.getEvent('team', recurringEvent.id);
    expect(saved.recurrence?.overrides).toMatchObject([
      {
        recurrenceId,
        title: 'One instance',
        description: '',
      },
    ]);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ recurrence: saved.recurrence }),
      expect.objectContaining({
        title: 'One instance',
        description: '',
      }),
    );
  });

  it('saves this and following occurrences with explicit viewer timezone', async () => {
    const boundedEvent: CalendarEvent = {
      ...recurringEvent,
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=3' },
    };
    const occurrence: CalendarEvent = {
      ...boundedEvent,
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
      events: [boundedEvent],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const onSaved = vi.fn();
    const onSaveAndConfigureRoomReminders = vi.fn();
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={boundedEvent}
        occurrence={{ recurrenceId, event: occurrence }}
        onClose={onClose}
        onSaved={onSaved}
        onSaveAndConfigureRoomReminders={onSaveAndConfigureRoomReminders}
        open
        roomCalendarId={calendar.id}
        viewerTimezone="America/Los_Angeles"
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(
      await screen.findByRole('button', { name: 'This and following' }),
    );
    expect(
      await screen.findByText(/every later occurrence will use the start/),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Save a Calendar app alert first. Room notifications use a saved alert as their timing source.',
      ),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-07T11:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-07T12:00' },
    });
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Save and set up room notifications',
      }),
    );

    await waitFor(() =>
      expect(onSaveAndConfigureRoomReminders).toHaveBeenCalledOnce(),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(updateEvent).toHaveBeenCalledWith(
      'team',
      boundedEvent.id,
      expect.objectContaining({
        recurrence: {
          following: expect.objectContaining({
            action: 'set-timing',
            recurrenceId,
            viewerTimezone: 'America/Los_Angeles',
            timing: {
              type: 'end',
              start: {
                type: 'date-time',
                value: {
                  local: '2026-10-07T11:00:00',
                  timezone: 'Europe/Stockholm',
                },
              },
              end: {
                type: 'date-time',
                value: {
                  local: '2026-10-07T12:00:00',
                  timezone: 'Europe/Stockholm',
                },
              },
            },
          }),
        },
      }),
    );
    expect(updateEvent.mock.calls[0][2]).not.toHaveProperty('alarm');
    const saved = await repository.getEvent('team', boundedEvent.id);
    expect(saved.alarm).toBeUndefined();
    expect(saved.timing).toEqual(boundedEvent.timing);
    expect(saved.recurrence?.overrides).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ recurrence: saved.recurrence }),
      expect.objectContaining({
        id: occurrence.id,
        timing: {
          type: 'timed',
          start: {
            type: 'zoned',
            local: '2026-10-07T11:00',
            timezone: 'Europe/Stockholm',
          },
          end: {
            type: 'zoned',
            local: '2026-10-07T12:00',
            timezone: 'Europe/Stockholm',
          },
        },
      }),
    );
  });

  it('disables following timing for unsupported recurrence sources', async () => {
    const unsupportedSeries = {
      ...recurringEvent,
      recurrence: { rrule: 'FREQ=WEEKLY' },
    } satisfies CalendarEvent;
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [unsupportedSeries],
    });
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={unsupportedSeries}
        occurrence={{
          recurrenceId: {
            type: 'date-time',
            value: {
              local: '2026-10-07T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          event: recurringEvent,
        }}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(await screen.findByText(/outside the bounded rules/)).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'This and following' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Entire series' })).toBeEnabled();
  });

  it.each(['unsupported-patch', 'event-conflict'] as const)(
    'shows an occurrence save %s',
    async (code) => {
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [recurringEvent],
      });
      vi.spyOn(repository, 'updateEvent').mockRejectedValueOnce(
        new CalendarRepositoryError(code, 'Occurrence timing is unsupported.'),
      );
      const onClose = vi.fn();
      render(
        <CalendarEventEditorDialog
          calendars={[calendar]}
          event={recurringEvent}
          occurrence={{
            recurrenceId: {
              type: 'date-time',
              value: {
                local: '2026-09-23T09:00:00',
                timezone: 'Europe/Stockholm',
              },
            },
            event: recurringEvent,
          }}
          onClose={onClose}
          open
        />,
        { wrapper: createWrapper(repository) },
      );
      await userEvent.click(
        await screen.findByRole('button', { name: 'This occurrence only' }),
      );
      fireEvent.change(screen.getByLabelText(/^Start/), {
        target: { value: '2026-09-23T11:00' },
      });
      fireEvent.change(screen.getByLabelText(/^End/), {
        target: { value: '2026-09-23T12:00' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        await screen.findByText(
          code === 'unsupported-patch'
            ? 'Occurrence timing is unsupported.'
            : 'This event changed elsewhere. Reload the latest version before retrying.',
        ),
      ).toBeVisible();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it('requires a fresh scope choice after reloading an occurrence conflict', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [recurringEvent],
    });
    vi.spyOn(repository, 'updateEvent').mockRejectedValueOnce(
      new CalendarRepositoryError('event-conflict', 'Conflict'),
    );
    const onClose = vi.fn();
    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={recurringEvent}
        occurrence={{
          recurrenceId: {
            type: 'date-time',
            value: {
              local: '2026-09-23T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          event: recurringEvent,
        }}
        onClose={onClose}
        open
      />,
      { wrapper: createWrapper(repository) },
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'This occurrence only' }),
    );
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-09-23T11:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-09-23T12:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reload latest' }),
    );
    expect(
      await screen.findByRole('button', { name: 'This occurrence only' }),
    ).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains why an alarm-bearing series cannot use occurrence or following scopes', async () => {
    const alarmSeries: CalendarEvent = {
      ...recurringEvent,
      alarm: {
        action: 'display',
        trigger: {
          weeks: 0,
          days: 0,
          hours: 0,
          minutes: 15,
          seconds: 0,
        },
      },
    };
    const occurrence: CalendarEvent = {
      ...alarmSeries,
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
      events: [alarmSeries],
    });

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={alarmSeries}
        occurrence={{
          recurrenceId: {
            type: 'date-time',
            value: {
              local: '2026-10-07T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          event: occurrence,
        }}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByText(
        'This series contains calendar app alert data, so edits to individual or following occurrences are unavailable. Edit the entire series instead. Matrix room notifications are managed separately.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'This occurrence only' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'This and following' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Entire series' })).toBeEnabled();
  });

  it('creates and reloads an every-other-week weekday set', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'weekly-days',
    });
    const onClose = vi.fn();
    const props = {
      calendars: [calendar],
      onClose,
      open: true,
      uidFactory: () => 'weekly-days@example.test',
    };
    const view = render(<CalendarEventEditorDialog {...props} />, {
      wrapper: createWrapper(repository),
    });

    await userEvent.type(
      await screen.findByRole('textbox', { name: /Title/i }),
      'Weekly planning',
    );
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-23T09:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-23T10:00' },
    });
    await userEvent.click(screen.getByLabelText('Repeats'));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Frequency' }),
      'WEEKLY',
    );
    const interval = screen.getByRole('spinbutton', { name: 'Repeat every' });
    expect(interval).toBeEnabled();
    fireEvent.change(interval, { target: { value: '2' } });
    await userEvent.click(screen.getByLabelText('Choose weekdays'));
    expect(screen.getByRole('checkbox', { name: 'Friday' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Friday' })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const created = await repository.getEvent('team', 'weekly-days');
    expect(created.recurrence).toEqual({
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={created} />);
    expect(
      await screen.findByRole('checkbox', { name: 'Choose weekdays' }),
    ).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Friday' })).toBeChecked();
  });

  it('edits and reloads an every-other-week weekday set', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [everyOtherWeekdayEvent],
    });
    const onClose = vi.fn();
    const props = {
      calendars: [calendar],
      onClose,
      open: true,
      uidFactory: () => 'weekly-days@example.test',
    };
    const view = render(
      <CalendarEventEditorDialog {...props} event={everyOtherWeekdayEvent} />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByRole('checkbox', { name: 'Choose weekdays' }),
    ).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Friday' })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tuesday' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'weekly-days'),
    ).resolves.toMatchObject({
      recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU,FR' },
    });
    const updated = await repository.getEvent('team', 'weekly-days');
    view.rerender(<CalendarEventEditorDialog {...props} event={updated} />);
    expect(
      await screen.findByRole('checkbox', { name: 'Choose weekdays' }),
    ).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Tuesday' })).toBeChecked();
  });

  it('creates a bounded weekly weekday rule with an interval and occurrence count', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'bounded-weekly-days',
    });
    const onClose = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        onClose={onClose}
        open
        uidFactory={() => 'bounded-weekly-days@example.test'}
      />,
      { wrapper: createWrapper(repository) },
    );

    fireEvent.change(screen.getByRole('textbox', { name: /Title/i }), {
      target: { value: 'Weekly planning' },
    });
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-23T09:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-23T10:00' },
    });
    fireEvent.click(screen.getByLabelText('Repeats'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Frequency' }), {
      target: { value: 'WEEKLY' },
    });

    const interval = screen.getByRole('spinbutton', { name: 'Repeat every' });
    fireEvent.change(interval, { target: { value: '3' } });
    fireEvent.click(screen.getByLabelText('Choose weekdays'));
    expect(interval).toBeEnabled();
    const ends = screen.getByRole('combobox', { name: 'Ends' });
    expect(ends).toBeEnabled();
    fireEvent.change(ends, { target: { value: 'count' } });
    fireEvent.change(
      screen.getByRole('spinbutton', { name: 'Number of occurrences' }),
      { target: { value: '5' } },
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Monday' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await expect(
      repository.getEvent('team', 'bounded-weekly-days'),
    ).resolves.toMatchObject({
      recurrence: {
        rrule: 'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR;COUNT=5',
      },
    });
  });

  it('creates and edits a monthly ordinal weekday rule', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'monthly-ordinal',
    });
    const onClose = vi.fn();
    const props = {
      calendars: [calendar],
      onClose,
      open: true,
      uidFactory: () => 'monthly-ordinal@example.test',
    };
    const view = render(<CalendarEventEditorDialog {...props} />, {
      wrapper: createWrapper(repository),
    });

    fireEvent.change(screen.getByRole('textbox', { name: /Title/i }), {
      target: { value: 'Monthly planning' },
    });
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-12T09:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/), {
      target: { value: '2026-10-12T10:00' },
    });
    fireEvent.click(screen.getByLabelText('Repeats'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Frequency' }), {
      target: { value: 'MONTHLY' },
    });
    fireEvent.click(screen.getByLabelText('Repeat by weekday'));
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Week of the month' }),
      '2',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Weekday' }),
      'MO',
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Ends' }), {
      target: { value: 'count' },
    });
    fireEvent.change(
      screen.getByRole('spinbutton', { name: 'Number of occurrences' }),
      { target: { value: '5' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create event' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const created = await repository.getEvent('team', 'monthly-ordinal');
    expect(created.recurrence).toEqual({
      rrule: 'FREQ=MONTHLY;BYDAY=2MO;COUNT=5',
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={created} />);
    expect(
      await screen.findByRole('checkbox', { name: 'Repeat by weekday' }),
    ).toBeChecked();
    expect(
      screen.getByRole('combobox', { name: 'Week of the month' }),
    ).toHaveValue('2');
    expect(screen.getByRole('combobox', { name: 'Weekday' })).toHaveValue('MO');
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Week of the month' }),
      '-1',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Weekday' }),
      'FR',
    );
    fireEvent.change(screen.getByLabelText(/^Start/), {
      target: { value: '2026-10-30T09:00' },
    });
    fireEvent.change(screen.getByLabelText(/^End/, { selector: 'input' }), {
      target: { value: '2026-10-30T10:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'monthly-ordinal'),
    ).resolves.toMatchObject({
      recurrence: { rrule: 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=5' },
    });
  });

  it('updates the entire selected source series with its current UID and resource id', async () => {
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [recurringEvent] },
      editorProps: {
        calendars: [calendar],
        event: recurringEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByText('Changes apply to the entire series.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Frequency' })).toHaveValue(
      'WEEKLY',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Frequency' }),
      'MONTHLY',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'series-resource'),
    ).resolves.toMatchObject({
      id: 'series-resource',
      uid: 'series@example.test',
      recurrence: { rrule: 'FREQ=MONTHLY;INTERVAL=2;COUNT=8' },
    });
  });

  it('removes one existing EXDATE identity and preserves its siblings', async () => {
    const exdateEvent: CalendarEvent = {
      ...recurringEvent,
      id: 'exdate-series-resource',
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        exdates: [
          {
            type: 'date-time',
            value: {
              local: '2026-10-05T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          {
            type: 'date-time',
            value: {
              local: '2026-10-07T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
        ],
      },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [exdateEvent] },
      editorProps: {
        calendars: [calendar],
        event: exdateEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Remove excluded date: 2026-10-07T09:00:00 Europe/Stockholm',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'exdate-series-resource'),
    ).resolves.toMatchObject({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        exdates: [
          {
            type: 'date-time',
            value: {
              local: '2026-10-05T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
        ],
      },
    });
  });

  it('adds one typed RDATE while keeping PERIOD values intact', async () => {
    const rdateEvent: CalendarEvent = {
      ...recurringEvent,
      id: 'rdate-series-resource',
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [
          {
            type: 'date-time',
            value: {
              local: '2026-10-26T14:00:00',
              timezone: 'America/New_York',
            },
          },
          {
            type: 'period',
            timing: {
              type: 'duration',
              start: {
                type: 'date-time',
                value: {
                  local: '2026-10-28T14:00:00',
                  timezone: 'Europe/Stockholm',
                },
              },
              duration: {
                weeks: 0,
                days: 0,
                hours: 1,
                minutes: 0,
                seconds: 0,
                isNegative: false,
              },
            },
          },
        ],
      },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [rdateEvent],
    });

    const view = render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={rdateEvent}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByRole('button', {
        name: 'Remove period date: 2026-10-28T14:00:00 Europe/Stockholm (1h)',
      }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('rdate-draft'), {
      target: { value: '2026-10-05T09:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Add date' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const added = await repository.getEvent('team', 'rdate-series-resource');
    expect(added).toMatchObject({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [
          {
            type: 'date-time',
            value: {
              local: '2026-10-26T14:00:00',
              timezone: 'America/New_York',
            },
          },
          { type: 'period' },
          {
            type: 'date-time',
            value: {
              local: '2026-10-05T09:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
        ],
      },
    });

    view.rerender(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={added}
        onClose={vi.fn()}
        open
      />,
    );
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Remove additional date: 2026-10-05T09:00:00 Europe/Stockholm',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'rdate-series-resource'),
    ).resolves.toMatchObject({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [
          {
            type: 'date-time',
            value: {
              local: '2026-10-26T14:00:00',
              timezone: 'America/New_York',
            },
          },
          { type: 'period' },
        ],
      },
    });
  });

  it('adds a duration PERIOD from the selected start and validates its units', async () => {
    const periodEvent: CalendarEvent = {
      ...recurringEvent,
      id: 'duration-rdate-resource',
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=8' },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [periodEvent],
    });

    const view = render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={periodEvent}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByRole('group', {
        name: 'Additional recurrence dates',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'Duration of added period' }),
    ).toBeInTheDocument();

    const addPeriod = screen.getByRole('button', { name: 'Add period' });
    const weeks = screen.getByRole('spinbutton', { name: 'Weeks' });
    const days = screen.getByRole('spinbutton', { name: 'Days' });
    const hours = screen.getByRole('spinbutton', { name: 'Hours' });
    expect(addPeriod).toBeDisabled();

    fireEvent.change(screen.getByTestId('rdate-draft'), {
      target: { value: '2026-10-12T11:30' },
    });
    await userEvent.type(weeks, '1');
    await userEvent.type(days, '1');
    expect(addPeriod).toBeDisabled();
    expect(
      screen.getByText(
        'Enter a positive duration using whole-number units. Weeks cannot be combined with other units.',
      ),
    ).toBeInTheDocument();

    await userEvent.clear(weeks);
    await userEvent.type(hours, '2');
    expect(addPeriod).toBeEnabled();
    await userEvent.click(addPeriod);
    expect(
      await screen.findByText('The period will be added when you save.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'duration-rdate-resource'),
    ).resolves.toMatchObject({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [
          {
            type: 'period',
            timing: {
              type: 'duration',
              start: {
                type: 'date-time',
                value: {
                  local: '2026-10-12T11:30:00',
                  timezone: 'Europe/Stockholm',
                },
              },
              duration: {
                weeks: 0,
                days: 1,
                hours: 2,
                minutes: 0,
                seconds: 0,
                isNegative: false,
              },
            },
          },
        ],
      },
    });

    const savedPeriod = await repository.getEvent(
      'team',
      'duration-rdate-resource',
    );
    view.rerender(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={savedPeriod}
        onClose={vi.fn()}
        open
      />,
    );
    expect(
      await screen.findByRole('button', {
        name: 'Remove period date: 2026-10-12T11:30:00 Europe/Stockholm (1d 2h)',
      }),
    ).toBeInTheDocument();
  });

  it('translates all PERIOD duration units in English and German', async () => {
    try {
      await i18n.changeLanguage('en');
      const periodEvent: CalendarEvent = {
        ...recurringEvent,
        id: 'localized-duration-rdate-resource',
        recurrence: { rrule: 'FREQ=WEEKLY;COUNT=8' },
      };
      const repository = new InMemoryCalendarRepository({
        calendars: [calendar],
        events: [periodEvent],
      });

      render(
        <CalendarEventEditorDialog
          calendars={[calendar]}
          event={periodEvent}
          onClose={vi.fn()}
          open
        />,
        { wrapper: createWrapper(repository) },
      );

      for (const label of ['Weeks', 'Days', 'Hours', 'Minutes', 'Seconds']) {
        expect(
          await screen.findByRole('spinbutton', { name: label }),
        ).toBeInTheDocument();
      }

      await i18n.changeLanguage('de');
      for (const label of [
        'Wochen',
        'Tage',
        'Stunden',
        'Minuten',
        'Sekunden',
      ]) {
        expect(
          await screen.findByRole('spinbutton', { name: label }),
        ).toBeInTheDocument();
      }
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('keeps all-day RDATE entry as a point date without period controls', async () => {
    const allDayEvent: CalendarEvent = {
      id: 'all-day-rdate-resource',
      calendarId: 'team',
      uid: 'all-day-rdate@example.test',
      title: 'All-day series',
      timing: {
        type: 'all-day',
        startDate: '2026-10-05',
        endDate: '2026-10-06',
      },
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=4' },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [allDayEvent] },
      editorProps: {
        calendars: [calendar],
        event: allDayEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByRole('button', { name: 'Add date' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('group', { name: 'Duration of added period' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add period' })).toBeNull();

    fireEvent.change(screen.getByTestId('rdate-draft'), {
      target: { value: '2026-10-13' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Add date' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'all-day-rdate-resource'),
    ).resolves.toMatchObject({
      recurrence: {
        rdates: [{ type: 'date', value: '2026-10-13' }],
      },
    });
  });

  it('offers accessible removal of one existing PERIOD and preserves its siblings', async () => {
    const point = {
      type: 'date-time' as const,
      value: {
        local: '2026-10-30T09:00:00',
        timezone: 'Europe/Stockholm',
      },
    };
    const byEnd = {
      type: 'period' as const,
      timing: {
        type: 'end' as const,
        start: {
          type: 'date-time' as const,
          value: {
            local: '2026-11-01T09:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
        end: {
          type: 'date-time' as const,
          value: {
            local: '2026-11-01T10:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      },
    };
    const byDuration = {
      type: 'period' as const,
      timing: {
        type: 'duration' as const,
        start: {
          type: 'date-time' as const,
          value: {
            local: '2026-11-08T09:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
        duration: {
          weeks: 0,
          days: 0,
          hours: 1,
          minutes: 30,
          seconds: 0,
          isNegative: false,
        },
      },
    };
    const periodEvent: CalendarEvent = {
      ...recurringEvent,
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [point, byEnd, byDuration],
      },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [periodEvent] },
      editorProps: {
        calendars: [calendar],
        event: periodEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByRole('button', {
        name: 'Remove period date: 2026-11-01T09:00:00 Europe/Stockholm – 2026-11-01T10:00:00 Europe/Stockholm',
      }),
    ).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Remove period date: 2026-11-08T09:00:00 Europe/Stockholm (1h 30m)',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => {
      await expect(
        repository.getEvent('team', periodEvent.id),
      ).resolves.toMatchObject({
        recurrence: { rdates: [point, byEnd] },
      });
    });
  });

  it('edits an explicit-end PERIOD in place and preserves typed endpoint identities', async () => {
    const point = {
      type: 'date-time' as const,
      value: {
        local: '2026-11-03T09:00:00',
        timezone: 'America/New_York',
      },
    };
    const period = {
      type: 'period' as const,
      timing: {
        type: 'end' as const,
        start: {
          type: 'date-time' as const,
          value: {
            local: '2026-11-01T09:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
        end: {
          type: 'date-time' as const,
          value: {
            local: '2026-11-01T10:00:00',
            timezone: 'Europe/Stockholm',
          },
        },
      },
    };
    const byDuration = {
      type: 'period' as const,
      timing: {
        type: 'duration' as const,
        start: {
          type: 'floating-date-time' as const,
          value: '2026-11-08T09:00:00',
        },
        duration: {
          weeks: 0,
          days: 1,
          hours: 0,
          minutes: 0,
          seconds: 0,
          isNegative: false,
        },
      },
    };
    const periodEvent: CalendarEvent = {
      ...recurringEvent,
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
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=8',
        rdates: [point, period, byDuration],
      },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [periodEvent] },
      editorProps: {
        calendars: [calendar],
        event: periodEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit period: 2026-11-01T09:00:00 Europe/Stockholm – 2026-11-01T10:00:00 Europe/Stockholm',
      }),
    );
    const startDraft = screen.getByTestId('rdate-draft');
    expect(startDraft).toBeEnabled();
    expect(startDraft).toHaveAttribute('step', '1');
    await userEvent.clear(startDraft);
    await userEvent.type(startDraft, '2026-11-01T11:15:30');
    expect(startDraft).toHaveValue('2026-11-01T11:15:30');
    fireEvent.change(screen.getByTestId('rdate-period-end'), {
      target: { value: '2026-11-01T11:00:00' },
    });
    expect(
      screen.getByText(
        'The end must be later than the start and keep its saved date-time kind and time zone.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save period changes' }),
    ).toBeDisabled();
    fireEvent.change(screen.getByTestId('rdate-period-end'), {
      target: { value: '2026-11-01T12:45:30' },
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Save period changes' }),
    );
    expect(
      await screen.findByText('The period will be updated when you save.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', periodEvent.id),
    ).resolves.toMatchObject({
      recurrence: {
        rdates: [
          point,
          {
            type: 'period',
            timing: {
              type: 'end',
              start: {
                type: 'date-time',
                value: {
                  local: '2026-11-01T11:15:30',
                  timezone: 'Europe/Stockholm',
                },
              },
              end: {
                type: 'date-time',
                value: {
                  local: '2026-11-01T12:45:30',
                  timezone: 'Europe/Stockholm',
                },
              },
            },
          },
          byDuration,
        ],
      },
    });
  });

  it('edits duration PERIOD units without converting nominal days to exact hours', async () => {
    const period = {
      type: 'period' as const,
      timing: {
        type: 'duration' as const,
        start: {
          type: 'floating-date-time' as const,
          value: '2026-10-24T09:00:00',
        },
        duration: {
          weeks: 0,
          days: 1,
          hours: 0,
          minutes: 0,
          seconds: 0,
          isNegative: false,
        },
      },
    };
    const periodEvent: CalendarEvent = {
      ...recurringEvent,
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=8', rdates: [period] },
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [periodEvent] },
      editorProps: {
        calendars: [calendar],
        event: periodEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Edit period: 2026-10-24T09:00:00 (1d)',
      }),
    );
    expect(screen.getByRole('spinbutton', { name: 'Days' })).toHaveValue(1);
    expect(screen.getByRole('spinbutton', { name: 'Hours' })).toHaveValue(0);
    await userEvent.clear(screen.getByRole('spinbutton', { name: 'Days' }));
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Days' }), '2');
    await userEvent.click(
      screen.getByRole('button', { name: 'Save period changes' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', periodEvent.id),
    ).resolves.toMatchObject({
      recurrence: {
        rdates: [
          {
            type: 'period',
            timing: {
              type: 'duration',
              start: {
                type: 'floating-date-time',
                value: '2026-10-24T09:00:00',
              },
              duration: {
                weeks: 0,
                days: 2,
                hours: 0,
                minutes: 0,
                seconds: 0,
                isNegative: false,
              },
            },
          },
        ],
      },
    });
  });

  it('disables recurrence editing for complex sources and preserves them on other edits', async () => {
    const { repository } = renderEditorScenario({
      repositoryOptions: {
        calendars: [calendar],
        events: [complexRecurringEvent],
      },
      editorProps: {
        calendars: [calendar],
        event: complexRecurringEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByText(
        'This event includes additional dates or exceptions. Recurrence editing is disabled, and other changes will preserve them.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Repeats')).toBeDisabled();
    const title = screen.getByRole('textbox', { name: /Title/i });
    await userEvent.clear(title);
    await userEvent.type(title, 'Updated complex series');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'complex-series-resource'),
    ).resolves.toMatchObject({
      title: 'Updated complex series',
      recurrence: complexRecurringEvent.recurrence,
    });
  });

  it('edits an event through CalendarRepository', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const onSaved = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={event}
        onClose={vi.fn()}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    const title = await screen.findByRole('textbox', { name: /Title/i });
    await userEvent.clear(title);
    await userEvent.type(title, 'Updated planning');
    await userEvent.clear(
      await screen.findByRole('textbox', { name: /Description/i }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(updateEvent).toHaveBeenCalledWith(
      'team',
      'planning',
      expect.objectContaining({
        title: 'Updated planning',
        description: undefined,
      }),
    );

    await expect(
      repository.getEvent('team', 'planning'),
    ).resolves.toMatchObject({
      title: 'Updated planning',
      description: undefined,
    });
  });

  it('preserves floating timing on a title-only save', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [floatingEvent],
    });
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={floatingEvent}
        onClose={onClose}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(
      await screen.findByText('Floating time (shown in your local time zone)'),
    ).toBeInTheDocument();
    const title = screen.getByRole('textbox', { name: /Title/i });
    await userEvent.clear(title);
    await userEvent.type(title, 'Floating planning renamed');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
    await expect(
      repository.getEvent('team', 'floating'),
    ).resolves.toMatchObject({
      title: 'Floating planning renamed',
      timing: floatingEvent.timing,
    });
  });

  it('saves floating timing edits without adding a zone', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [floatingEvent],
    });
    const onSaved = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={floatingEvent}
        onClose={vi.fn()}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    const start = await screen.findByLabelText(/^Start/);
    const end = await screen.findByLabelText(/^End/);
    fireEvent.change(start, { target: { value: '2026-09-23T11:30' } });
    fireEvent.change(end, { target: { value: '2026-09-23T12:15' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => {
      expect(onSaved).toHaveBeenCalled();
      await expect(
        repository.getEvent('team', 'floating'),
      ).resolves.toMatchObject({
        timing: {
          type: 'timed',
          start: { type: 'floating', local: '2026-09-23T11:30' },
          end: { type: 'floating', local: '2026-09-23T12:15' },
        },
      });
    });
  });

  it('reloads the latest event after an optimistic concurrency conflict', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [event],
    });
    const latestEvent: CalendarEvent = {
      ...event,
      title: 'Planning changed elsewhere',
      description: 'Latest server description',
    };
    vi.spyOn(repository, 'updateEvent').mockRejectedValueOnce(
      new CalendarRepositoryError(
        'event-conflict',
        'The event changed on the server',
      ),
    );
    vi.spyOn(repository, 'getEvent').mockResolvedValueOnce(latestEvent);
    const onSaved = vi.fn();

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={event}
        onClose={vi.fn()}
        onSaved={onSaved}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    const title = await screen.findByRole('textbox', { name: /Title/i });
    await userEvent.clear(title);
    await userEvent.type(title, 'My stale change');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'This event changed elsewhere. Reload the latest version before retrying.',
      ),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: 'Reload latest' }),
    );

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(latestEvent));
    expect(screen.getByRole('textbox', { name: /Title/i })).toHaveValue(
      'Planning changed elsewhere',
    );
    expect(
      screen.queryByText(
        'This event changed elsewhere. Reload the latest version before retrying.',
      ),
    ).not.toBeInTheDocument();
  });

  it('does not mutate a read-only calendar when the form is submitted', () => {
    const readOnlyCalendar: Calendar = {
      ...calendar,
      readOnly: true,
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [readOnlyCalendar],
      events: [event],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');

    render(
      <CalendarEventEditorDialog
        calendars={[readOnlyCalendar]}
        event={event}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(screen.getByText('This calendar is read-only.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: 'Edit event' }));
    expect(updateEvent).not.toHaveBeenCalled();
  });

  it('shows an error when an edited event no longer exists', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
    });

    render(
      <CalendarEventEditorDialog
        calendars={[calendar]}
        event={event}
        onClose={vi.fn()}
        open
      />,
      { wrapper: createWrapper(repository) },
    );

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText('The event could not be saved.'),
    ).toBeInTheDocument();
  });

  it('creates, edits, reloads, and removes one CalDAV DISPLAY alarm', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'alarm-event',
    });
    const props = {
      calendars: [calendar],
      onClose: vi.fn(),
      open: true,
      uidFactory: () => 'alarm-event@example.test',
    };
    const view = render(<CalendarEventEditorDialog {...props} />, {
      wrapper: createWrapper(repository),
    });

    fireEvent.change(await screen.findByRole('textbox', { name: /Title/i }), {
      target: { value: 'Alarm event' },
    });
    await userEvent.click(screen.getByLabelText('Calendar app alert'));
    expect(screen.getByRole('button', { name: '15 min' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    for (const preset of ['1 hour', '1 day', '15 min']) {
      const button = screen.getByRole('button', { name: preset, exact: true });
      fireEvent.click(button);
      expect(button).toHaveAttribute('aria-pressed', 'true');
    }
    await userEvent.click(screen.getByRole('button', { name: 'Custom' }));
    const unit = screen.getByRole('combobox', { name: 'Unit' });
    const leadTime = screen.getByLabelText('Lead time');
    fireEvent.change(unit, { target: { value: 'alarmHours' } });
    fireEvent.change(leadTime, { target: { value: '' } });
    expect(unit).toHaveValue('alarmHours');
    fireEvent.change(unit, { target: { value: 'alarmMinutes' } });
    fireEvent.change(leadTime, {
      target: { value: '25' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    const created = await repository.getEvent('team', 'alarm-event');
    expect(created.alarm).toEqual({
      action: 'display',
      trigger: { weeks: 0, days: 0, hours: 0, minutes: 25, seconds: 0 },
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={created} />);
    expect(await screen.findByLabelText('Calendar app alert')).toBeChecked();
    expect(screen.getByLabelText('Lead time')).toHaveValue(25);
    fireEvent.change(screen.getByLabelText('Lead time'), {
      target: { value: '40' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const updated = await repository.getEvent('team', 'alarm-event');
    expect(updated.alarm?.trigger).toEqual({
      weeks: 0,
      days: 0,
      hours: 0,
      minutes: 40,
      seconds: 0,
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={updated} />);
    await userEvent.click(await screen.findByLabelText('Calendar app alert'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(
      repository.getEvent('team', 'alarm-event'),
    ).resolves.toMatchObject({ alarm: undefined });
  });

  it('preserves an untouched multi-unit alert and edits its original units exactly', async () => {
    const trigger = { weeks: 0, days: 1, hours: 2, minutes: 30, seconds: 0 };
    const savedEvent = {
      ...event,
      alarm: { action: 'display' as const, trigger },
    };
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      events: [savedEvent],
    });
    const updateEvent = vi.spyOn(repository, 'updateEvent');
    const props = { calendars: [calendar], onClose: vi.fn(), open: true };
    const view = render(
      <CalendarEventEditorDialog {...props} event={savedEvent} />,
      {
        wrapper: createWrapper(repository),
      },
    );
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByLabelText('Days before')).toHaveValue(1);
    expect(screen.getByLabelText('Hours before')).toHaveValue(2);
    expect(screen.getByLabelText('Minutes before')).toHaveValue(30);
    fireEvent.change(screen.getByRole('textbox', { name: /Title/i }), {
      target: { value: 'New title, same alert' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
    expect(updateEvent.mock.calls[0][2]).not.toHaveProperty('alarm');
    const renamed = await repository.getEvent('team', savedEvent.id);
    expect(renamed.alarm?.trigger).toEqual(trigger);

    view.rerender(<CalendarEventEditorDialog {...props} event={renamed} />);
    fireEvent.change(screen.getByLabelText('Days before'), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByLabelText('Hours before'), {
      target: { value: '0' },
    });
    expect(screen.getByLabelText('Minutes before')).toHaveValue(30);
    fireEvent.change(screen.getByLabelText('Seconds before'), {
      target: { value: '25' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(2));
    expect(
      (await repository.getEvent('team', savedEvent.id)).alarm?.trigger,
    ).toEqual({ weeks: 0, days: 0, hours: 0, minutes: 30, seconds: 25 });
  });

  it('creates, reloads, updates, and removes one absolute UTC alarm', async () => {
    const repository = new InMemoryCalendarRepository({
      calendars: [calendar],
      idFactory: () => 'absolute-alarm-event',
    });
    const props = {
      calendars: [calendar],
      onClose: vi.fn(),
      open: true,
      uidFactory: () => 'absolute-alarm-event@example.test',
    };
    const view = render(<CalendarEventEditorDialog {...props} />, {
      wrapper: createWrapper(repository),
    });

    fireEvent.change(await screen.findByRole('textbox', { name: /Title/i }), {
      target: { value: 'Absolute alarm event' },
    });
    await userEvent.click(screen.getByLabelText('Calendar app alert'));
    await userEvent.click(
      await screen.findByRole('radio', { name: 'At an exact UTC time' }),
    );
    fireEvent.change(screen.getByLabelText('Exact time (UTC)'), {
      target: { value: '' },
    });
    expect(
      screen.getByText(
        'Enter a valid UTC date and time in YYYY-MM-DDTHH:mm:ssZ format.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create event' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Exact time (UTC)'), {
      target: { value: '2026-10-01T08:45:30' },
    });
    expect(
      screen.getByText(
        'Calendar apps receive this alert at the exact time. A Matrix room notification cannot use it. To notify the room too, choose “Before the event”.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Before the event' }));
    fireEvent.click(screen.getByRole('button', { name: '1 hour' }));
    fireEvent.click(
      screen.getByRole('radio', { name: 'At an exact UTC time' }),
    );
    expect(screen.getByLabelText('Exact time (UTC)')).toHaveValue(
      '2026-10-01T08:45:30',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }));

    const created = await repository.getEvent('team', 'absolute-alarm-event');
    expect(created.alarm).toEqual({
      action: 'display',
      trigger: { type: 'absolute', value: '2026-10-01T08:45:30Z' },
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={created} />);
    expect(
      await screen.findByRole('radio', { name: 'At an exact UTC time' }),
    ).toBeChecked();
    expect(screen.getByLabelText('Exact time (UTC)')).toHaveValue(
      '2026-10-01T08:45:30',
    );
    fireEvent.change(screen.getByLabelText('Exact time (UTC)'), {
      target: { value: '2026-10-01T08:30:00' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const updated = await repository.getEvent('team', 'absolute-alarm-event');
    expect(updated.alarm?.trigger).toEqual({
      type: 'absolute',
      value: '2026-10-01T08:30:00Z',
    });

    view.rerender(<CalendarEventEditorDialog {...props} event={updated} />);
    await userEvent.click(await screen.findByLabelText('Calendar app alert'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(
      repository.getEvent('team', 'absolute-alarm-event'),
    ).resolves.toMatchObject({ alarm: undefined });
  });

  it('leaves opaque alarms disabled while ordinary event fields remain editable', async () => {
    const opaqueAlarmEvent: CalendarEvent = {
      ...event,
      id: 'opaque-alarm',
      unsupportedAlarm: true,
    };
    const { repository } = renderEditorScenario({
      repositoryOptions: { calendars: [calendar], events: [opaqueAlarmEvent] },
      editorProps: {
        calendars: [calendar],
        event: opaqueAlarmEvent,
        onClose: vi.fn(),
        open: true,
      },
    });

    expect(
      await screen.findByText(
        'This event has calendar app alert data this editor cannot safely change. Other event edits will preserve it.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Calendar app alert')).toBeDisabled();
    const title = screen.getByRole('textbox', { name: /Title/i });
    expect(title).toBeEnabled();
    await userEvent.clear(title);
    await userEvent.type(title, 'Renamed opaque alarm event');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await expect(
      repository.getEvent('team', 'opaque-alarm'),
    ).resolves.toMatchObject({
      title: 'Renamed opaque alarm event',
      unsupportedAlarm: true,
    });
  });
});

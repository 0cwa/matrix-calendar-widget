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
  CalendarRepository,
  CalendarRepositoryError,
  InMemoryCalendarRepository,
} from '@matrix-calendar-widget/calendar';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PropsWithChildren, useState } from 'react';
import { CalendarRepositoryProvider } from '../../calendar';
import type { CalendarListWithAvailability } from '../../calendar/CalendarTargetAvailabilityRepository';
import { CalendarPublicFeedDialog } from './CalendarPublicFeedDialog';
import { CalendarToolbar } from './CalendarToolbar';

vi.mock('./CalendarNavigation', () => ({
  CalendarNavigation: () => null,
}));
vi.mock('./CalendarToolbar/CalendarToolbarButtons', () => ({
  CalendarToolbarButtons: () => null,
}));
vi.mock('./CalendarToolbar/CalendarToolbarDatePicker', () => ({
  CalendarToolbarDatePicker: () => null,
}));
vi.mock('./CalendarToolbar/CalendarToolbarSearch', () => ({
  CalendarToolbarSearch: () => null,
}));
vi.mock('./CalendarCreateDialog', () => ({ CalendarCreateDialog: () => null }));
const editorDialog = vi.hoisted(() => vi.fn(() => null));
vi.mock('./CalendarEventEditorDialog', () => ({
  CalendarEventEditorDialog: editorDialog,
}));
vi.mock('./CalendarRenameDialog', () => ({ CalendarRenameDialog: () => null }));

const calendars: Calendar[] = [
  {
    id: 'writable',
    name: 'Writable calendar',
    readOnly: false,
    canManagePublicFeed: true,
    canManagePrivateClients: true,
  },
  { id: 'unknown', name: 'Unknown calendar' },
  { id: 'read-only', name: 'Read-only calendar', readOnly: true },
];

function createWrapper(repository: InMemoryCalendarRepository) {
  return function Wrapper({ children }: PropsWithChildren<{}>) {
    return (
      <CalendarRepositoryProvider repository={repository}>
        {children}
      </CalendarRepositoryProvider>
    );
  };
}

async function chooseCalendarOption(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}

function renderToolbar(repository: InMemoryCalendarRepository) {
  return render(
    <CalendarToolbar
      filters={{
        startDate: '2026-09-01T00:00:00Z',
        endDate: '2026-10-01T00:00:00Z',
      }}
      onRangeChange={vi.fn()}
      onSearchChange={vi.fn()}
      onViewChange={vi.fn()}
      view="month"
    />,
    { wrapper: createWrapper(repository) },
  );
}

function expectInOrder(...elements: HTMLElement[]) {
  elements.slice(1).forEach((element, index) => {
    expect(elements[index].compareDocumentPosition(element)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
}

function ContextSwitchingToolbar({
  initialRepository,
  nextRepository,
}: {
  initialRepository: CalendarRepository;
  nextRepository: CalendarRepository;
}) {
  const [repository, setRepository] = useState(initialRepository);
  return (
    <>
      <button onClick={() => setRepository(nextRepository)} type="button">
        Switch repository context
      </button>
      <CalendarRepositoryProvider repository={repository}>
        <CalendarToolbar
          filters={{
            startDate: '2026-09-01T00:00:00Z',
            endDate: '2026-10-01T00:00:00Z',
          }}
          onRangeChange={vi.fn()}
          onSearchChange={vi.fn()}
          onViewChange={vi.fn()}
          view="month"
        />
      </CalendarRepositoryProvider>
    </>
  );
}

describe('<CalendarToolbar />', () => {
  it.each(['load', 'copy', 'publish'] as const)(
    'filters a revoked target during pending public feed %s',
    async (operation) => {
      const targets: Calendar[] = [
        { id: 'revoked', name: 'Revoked', canManagePublicFeed: true },
        { id: 'remaining', name: 'Remaining', canManagePublicFeed: true },
      ];
      const availability = (
        items: Calendar[],
      ): CalendarListWithAvailability => ({
        calendars: items,
        partialAvailability: false,
        canManageCalendarCollections: true,
      });
      let update!: (result: CalendarListWithAvailability) => void;
      let finish!: () => void;
      let fail!: (error: Error) => void;
      const pending = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const getPublication = vi.fn((id: string) => {
        if (id === 'revoked' && operation === 'load') {
          return pending.then(() => ({
            enabled: true,
            published: true,
            url: 'https://example.test/stale',
          }));
        }
        return Promise.resolve(
          id === 'revoked' && operation === 'copy'
            ? {
                enabled: true,
                published: true,
                url: 'https://example.test/stale',
              }
            : { enabled: true, published: false },
        );
      });
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars: targets }),
        {
          listCalendarsWithAvailability: vi.fn(
            (callback?: (result: CalendarListWithAvailability) => void) => {
              update = callback!;
              return Promise.resolve(availability(targets));
            },
          ),
          listEventsWithAvailability: vi.fn(),
          getRoomCalendarCapabilities: vi.fn(),
          getPublicCalendarFeedPublication: getPublication,
          publishPublicCalendarFeed: vi.fn(() =>
            pending.then(() => ({
              enabled: true,
              published: true,
              url: 'https://example.test/stale',
            })),
          ),
          unpublishPublicCalendarFeed: vi.fn(),
        },
      );
      const writeText = vi
        .spyOn(navigator.clipboard, 'writeText')
        .mockImplementation(() => pending);
      renderToolbar(repository);
      await chooseCalendarOption('Public read-only subscription');
      await waitFor(() =>
        expect(getPublication).toHaveBeenCalledWith('revoked'),
      );
      if (operation === 'copy') {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Copy URL' }),
        );
      } else if (operation === 'publish') {
        fireEvent.click(
          await screen.findByRole('checkbox', {
            name: 'I understand that anyone with the link can read this calendar.',
          }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Publish feed' }));
      }
      act(() =>
        update(
          availability([
            { ...targets[0], canManagePublicFeed: false },
            targets[1],
          ]),
        ),
      );
      await waitFor(() =>
        expect(getPublication).toHaveBeenCalledWith('remaining'),
      );
      await act(async () => {
        if (operation !== 'publish') finish();
        else fail(new CalendarRepositoryError('permission-denied', '403'));
        await pending.catch(() => undefined);
      });
      expect(
        screen.queryByText(/You need calendar management permission/),
      ).toBeNull();
      expect(screen.queryByText('Copied')).toBeNull();
      expect(
        screen.queryByDisplayValue('https://example.test/stale'),
      ).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Publish feed' }),
      ).toBeDisabled();
      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Calendar' }));
      expect(
        within(await screen.findByRole('listbox')).queryByRole('option', {
          name: 'Revoked',
        }),
      ).toBeNull();
      writeText.mockRestore();
    },
  );
  it('loads private app access only after opening settings and explains when the server has it disabled', async () => {
    const listClients = vi
      .fn()
      .mockRejectedValue(
        new CalendarRepositoryError(
          'capability-unavailable',
          'private calendar clients disabled',
        ),
      );
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listClients,
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: vi.fn(),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    expect(listClients).not.toHaveBeenCalled();
    await chooseCalendarOption('Private calendar app access');
    expect(
      await screen.findByText(
        'Calendar app access is not available on this server.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: 'Private calendar app access' }),
    ).toHaveTextContent(/read and edit this calendar.*management permission/);
    expect(listClients).toHaveBeenCalledTimes(1);
    expect(listClients).toHaveBeenCalledWith('writable');
    expect(
      screen.queryByRole('button', { name: 'Create app access' }),
    ).toBeNull();
  });

  it('shows a nonsecret recovery warning when stale creation cleanup fails after a repository switch', async () => {
    const appId = `mcwpc~${'e'.repeat(48)}`;
    const secret = 'stale-secret-hidden-from-current-context';
    let resolveCreate!: (value: {
      client: {
        appId: string;
        target: { target: 'personal'; calendarId: string };
        state: 'active';
        mapState: 'present';
        createdAt: string;
        expiresAt: string;
      };
      secret: string;
      calendarUrl: string;
    }) => void;
    const createRequest = new Promise<{
      client: {
        appId: string;
        target: { target: 'personal'; calendarId: string };
        state: 'active';
        mapState: 'present';
        createdAt: string;
        expiresAt: string;
      };
      secret: string;
      calendarUrl: string;
    }>((resolve) => {
      resolveCreate = resolve;
    });
    const revokeOriginal = vi
      .fn()
      .mockRejectedValue(new Error('radicale.internal secret credential'));
    const listOriginal = vi.fn().mockResolvedValue([]);
    const originalRepository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listOriginal,
        createPrivateCalendarClient: vi.fn().mockReturnValue(createRequest),
        revokePrivateCalendarClient: revokeOriginal,
      },
    );
    const revokeCurrent = vi.fn();
    const listCurrent = vi.fn().mockResolvedValue([]);
    const currentRepository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listCurrent,
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: revokeCurrent,
      },
    );

    render(
      <ContextSwitchingToolbar
        initialRepository={originalRepository}
        nextRepository={currentRepository}
      />,
    );

    await chooseCalendarOption('Private calendar app access');
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create app access' }));
    expect(listOriginal).toHaveBeenCalledWith('writable');

    fireEvent.click(
      screen.getByRole('button', {
        hidden: true,
        name: 'Switch repository context',
      }),
    );
    await waitFor(() => expect(listCurrent).toHaveBeenCalledWith('writable'));

    await act(async () => {
      resolveCreate({
        client: {
          appId,
          target: { target: 'personal', calendarId: 'writable' },
          state: 'active',
          mapState: 'present',
          createdAt: '2026-10-21T10:00:00.000Z',
          expiresAt: '2027-01-19T10:00:00.000Z',
        },
        secret,
        calendarUrl: `https://widget-api.example.test/${appId}/calendar/`,
      });
      await createRequest;
    });

    expect(
      await screen.findByText(/App access created for “Writable calendar”/),
    ).toHaveTextContent(/may still be active/);
    expect(revokeOriginal).toHaveBeenCalledWith(appId);
    expect(revokeCurrent).not.toHaveBeenCalled();
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(screen.queryByText(appId)).not.toBeInTheDocument();
    expect(
      screen.queryByText('radicale.internal secret credential'),
    ).not.toBeInTheDocument();
  });

  it.each(['copy', 'unpublish'] as const)(
    'ignores pending %s feedback after target removal',
    async (operation) => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars }),
        {
          getPublicCalendarFeedPublication: vi.fn().mockResolvedValue({
            enabled: true,
            published: true,
            url: 'https://example.test/feed',
          }),
          publishPublicCalendarFeed: vi.fn(),
          unpublishPublicCalendarFeed: vi.fn(() =>
            pending.then(() => ({ enabled: true, published: false })),
          ),
        },
      );
      const writeText = vi
        .spyOn(navigator.clipboard, 'writeText')
        .mockImplementation(() => pending);
      const { rerender } = render(
        <CalendarPublicFeedDialog
          calendars={[calendars[0]]}
          open
          onClose={vi.fn()}
        />,
        { wrapper: createWrapper(repository) },
      );
      fireEvent.click(
        await screen.findByRole('button', {
          name: operation === 'copy' ? 'Copy URL' : 'Unpublish',
        }),
      );
      rerender(
        <CalendarPublicFeedDialog calendars={[]} open onClose={vi.fn()} />,
      );
      await act(async () => {
        finish();
      });
      expect(screen.queryByText('Copied')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Publish feed' })).toBeNull();
      writeText.mockRestore();
    },
  );

  it('ignores a pending load after the target disappears', async () => {
    let resolveLoad!: (value: { enabled: boolean; published: boolean }) => void;
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: vi.fn(
          () =>
            new Promise<{ enabled: boolean; published: boolean }>((resolve) => {
              resolveLoad = resolve;
            }),
        ),
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );
    const { rerender } = render(
      <CalendarPublicFeedDialog
        calendars={[calendars[0]]}
        open
        onClose={vi.fn()}
      />,
      { wrapper: createWrapper(repository) },
    );
    rerender(
      <CalendarPublicFeedDialog calendars={[]} open onClose={vi.fn()} />,
    );
    await act(async () => {
      resolveLoad({ enabled: true, published: false });
    });
    expect(screen.queryByRole('button', { name: 'Publish feed' })).toBeNull();
  });

  it('clears denied feedback when the target disappears and preserves a same-ID rename', async () => {
    const getPublication = vi
      .fn()
      .mockRejectedValue(
        new CalendarRepositoryError('permission-denied', '403'),
      );
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );
    const { rerender } = render(
      <CalendarPublicFeedDialog
        calendars={[calendars[0]]}
        open
        onClose={vi.fn()}
      />,
      { wrapper: createWrapper(repository) },
    );
    expect(
      await screen.findByText(/You need calendar management permission/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    rerender(
      <CalendarPublicFeedDialog
        calendars={[{ ...calendars[0], name: 'Renamed' }]}
        open
        onClose={vi.fn()}
      />,
    );
    expect(getPublication).toHaveBeenCalledTimes(1);
    rerender(
      <CalendarPublicFeedDialog calendars={[]} open onClose={vi.fn()} />,
    );
    expect(
      screen.queryByText(/You need calendar management permission/),
    ).toBeNull();
  });

  it('preserves checked publication consent when the selected calendar is renamed', async () => {
    const getPublication = vi
      .fn()
      .mockResolvedValue({ enabled: true, published: false });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );
    const { rerender } = render(
      <CalendarPublicFeedDialog
        calendars={[calendars[0]]}
        open
        onClose={vi.fn()}
      />,
      { wrapper: createWrapper(repository) },
    );
    const consent = await screen.findByRole('checkbox', {
      name: 'I understand that anyone with the link can read this calendar.',
    });
    fireEvent.click(consent);
    rerender(
      <CalendarPublicFeedDialog
        calendars={[{ ...calendars[0], name: 'Renamed' }]}
        open
        onClose={vi.fn()}
      />,
    );
    expect(consent).toBeChecked();
    expect(screen.getByRole('button', { name: 'Publish feed' })).toBeEnabled();
    expect(getPublication).toHaveBeenCalledTimes(1);
  });

  it('requires public link consent before publishing and offers a standard subscribe URL', async () => {
    const publicUrl =
      'https://feeds.example.test/v1/public-calendar-feeds/signed-capability';
    const getPublication = vi
      .fn()
      .mockResolvedValue({ enabled: true, published: false });
    const publishPublication = vi.fn().mockResolvedValue({
      enabled: true,
      published: true,
      url: publicUrl,
    });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: publishPublication,
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Public read-only subscription');
    expect(
      await screen.findByText(/Anyone with the link can read every event/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: 'Public read-only subscription' }),
    ).toHaveTextContent(/cannot change them.*management permission/);
    expect(getPublication).toHaveBeenCalledWith('writable');

    const publishButton = screen.getByRole('button', { name: 'Publish feed' });
    expect(publishButton).toBeDisabled();
    expect(publishPublication).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I understand that anyone with the link can read this calendar.',
      }),
    );
    expect(publishButton).toBeEnabled();
    fireEvent.click(publishButton);

    const subscribeLink = await screen.findByRole('link', {
      name: 'Subscribe in a calendar app',
    });
    expect(subscribeLink).toHaveAttribute(
      'href',
      publicUrl.replace('https:', 'webcal:'),
    );
    expect(screen.getByDisplayValue(publicUrl)).toBeInTheDocument();
    expect(publishPublication).toHaveBeenCalledWith('writable', true);
  });

  it('selects the room calendar by its widget label and requires fresh consent', async () => {
    const roomCalendarId = 'matrix-calendar-target://room/element-acceptance';
    const targetCalendars: Calendar[] = [
      {
        id: 'personal-calendar',
        name: 'Personal calendar',
        readOnly: false,
        canManagePublicFeed: true,
      },
      {
        id: roomCalendarId,
        name: 'Room calendar',
        readOnly: true,
        operatorManaged: true,
        canManagePublicFeed: true,
        supportedComponents: ['VEVENT'],
      },
    ];
    const getPublication = vi
      .fn()
      .mockResolvedValue({ enabled: true, published: false });
    const publishPublication = vi.fn();
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: targetCalendars }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: publishPublication,
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Public read-only subscription');
    const confirmation = await screen.findByRole('checkbox', {
      name: 'I understand that anyone with the link can read this calendar.',
    });
    fireEvent.click(confirmation);
    expect(confirmation).toBeChecked();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Calendar' }));
    const calendarListbox = await screen.findByRole('listbox');
    fireEvent.click(
      within(calendarListbox).getByRole('option', {
        name: 'Room calendar',
      }),
    );

    await waitFor(() => {
      expect(getPublication).toHaveBeenCalledWith(roomCalendarId);
    });
    expect(confirmation).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Publish feed' })).toBeDisabled();
    expect(publishPublication).not.toHaveBeenCalled();
  });

  it('filters public and private management targets independently', async () => {
    const targets: Calendar[] = [
      {
        id: 'personal',
        name: 'Personal',
        canManagePublicFeed: true,
        canManagePrivateClients: false,
      },
      {
        id: 'room',
        name: 'Room',
        operatorManaged: true,
        canManagePublicFeed: false,
        canManagePrivateClients: true,
      },
    ];
    const getPublication = vi
      .fn()
      .mockResolvedValue({ enabled: true, published: false });
    const listClients = vi.fn().mockResolvedValue([]);
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: targets }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
        listPrivateCalendarClients: listClients,
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    renderToolbar(repository);
    await chooseCalendarOption('Public read-only subscription');
    await waitFor(() =>
      expect(getPublication).toHaveBeenCalledWith('personal'),
    );
    expect(getPublication).not.toHaveBeenCalledWith('room');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    await chooseCalendarOption('Private calendar app access');
    await waitFor(() => expect(listClients).toHaveBeenCalledWith('room'));
    expect(listClients).not.toHaveBeenCalledWith('personal');
  });

  it('can unpublish without a public URL and hides native error details', async () => {
    const unpublishPublication = vi
      .fn()
      .mockRejectedValueOnce(new Error('private native token path'))
      .mockResolvedValue({ enabled: false, published: false });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: vi
          .fn()
          .mockResolvedValue({ enabled: false, published: true }),
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: unpublishPublication,
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Public read-only subscription');
    expect(
      await screen.findByText(/server cannot provide its public URL/i),
    ).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Unpublish' }));
    expect(
      await screen.findByText(
        'Could not unpublish this calendar. Check your permissions and try again.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('private native token path'),
    ).not.toBeInTheDocument();
    expect(unpublishPublication).toHaveBeenCalledWith('writable');

    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
    await waitFor(() => {
      expect(unpublishPublication).toHaveBeenCalledTimes(2);
    });
    expect(
      screen.queryByText(/server cannot provide its public URL/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unpublish' })).toBeNull();
  });

  it('allows retrying when publication settings fail to load', async () => {
    const getPublication = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ enabled: true, published: false });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: getPublication,
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Public read-only subscription');
    expect(
      await screen.findByText(
        'Could not load public feed settings. Check your connection and your permission to manage this calendar, then try again.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByRole('checkbox', {
        name: 'I understand that anyone with the link can read this calendar.',
      }),
    ).not.toBeChecked();
    expect(getPublication).toHaveBeenCalledTimes(2);
  });

  it('explains when a calendar has unsupported components and the server refuses publication', async () => {
    const mixedCalendar: Calendar = {
      id: 'mixed',
      name: 'Mixed calendar',
      readOnly: false,
      canManagePublicFeed: true,
      supportedComponents: ['VEVENT', 'VTODO', 'VJOURNAL'],
    };
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: [mixedCalendar] }),
      {
        getPublicCalendarFeedPublication: vi
          .fn()
          .mockResolvedValue({ enabled: true, published: false }),
        publishPublicCalendarFeed: vi
          .fn()
          .mockRejectedValue(
            new CalendarRepositoryError(
              'unsupported-calendar-components',
              'Public calendar feeds require a VEVENT-only calendar',
            ),
          ),
        unpublishPublicCalendarFeed: vi.fn(),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Public read-only subscription');
    expect(
      await screen.findByText(/reports component types beyond VEVENT/i),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I understand that anyone with the link can read this calendar.',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Publish feed' }));

    expect(
      await screen.findByText(/server refused to publish it/i),
    ).toBeInTheDocument();
  });

  it('opens the calendar description editor', async () => {
    const repository = new InMemoryCalendarRepository({ calendars });

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Edit calendar description');

    expect(
      await screen.findByRole('heading', { name: 'Edit calendar description' }),
    ).toBeInTheDocument();
  });

  it('opens the calendar color editor', async () => {
    const repository = new InMemoryCalendarRepository({ calendars });

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Edit calendar color');

    expect(
      await screen.findByRole('heading', { name: 'Edit calendar color' }),
    ).toBeInTheDocument();
  });

  it('keeps calendar management available without exposing collection URLs', async () => {
    const internalCollectionUrl =
      'http://caldav-internal.invalid:5232/room/calendar/';
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getCalendarDiagnostics: vi.fn().mockResolvedValue({
          calendars: [
            {
              name: 'Team calendar',
              url: internalCollectionUrl,
            },
          ],
        }),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Create calendar' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: 'CalDAV collection URLs' }),
    ).toBeNull();
    expect(screen.queryByText(internalCollectionUrl)).toBeNull();
    expect(repository.getCalendarDiagnostics).not.toHaveBeenCalled();
  });

  it('offers only explicitly writable calendars for deletion', async () => {
    const repository = new InMemoryCalendarRepository({ calendars });

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await chooseCalendarOption('Delete calendar');

    const calendarSelect = screen.getByRole('combobox', { name: 'Calendar' });
    const options = within(calendarSelect).getAllByRole('option');
    expect(
      options.map((option) => (option as HTMLOptionElement).value),
    ).toEqual(['writable']);
  });

  it('allows room event creation but hides collection lifecycle controls', async () => {
    const roomCalendar: Calendar = {
      id: 'room-target',
      name: 'Room calendar',
      readOnly: false,
      operatorManaged: true,
      supportedComponents: ['VEVENT'],
    };
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: [roomCalendar] }),
      {
        getRoomCalendarCapabilities: vi.fn().mockResolvedValue({
          calendarId: 'room-target',
          canReadEvents: true,
          canWriteEvents: true,
          canManageReminders: false,
        }),
        listCalendarsWithAvailability: vi.fn().mockResolvedValue({
          calendars: [roomCalendar],
          partialAvailability: false,
          canManageCalendarCollections: false,
          roomCapabilities: {
            calendarId: 'room-target',
            canReadEvents: true,
            canWriteEvents: true,
            canManageReminders: false,
          },
        }),
        listEventsWithAvailability: vi.fn().mockResolvedValue({
          events: [],
          diagnostics: [],
          partialAvailability: false,
        }),
      },
    );

    render(
      <CalendarToolbar
        filters={{
          startDate: '2026-09-01T00:00:00Z',
          endDate: '2026-10-01T00:00:00Z',
        }}
        onRangeChange={vi.fn()}
        onSearchChange={vi.fn()}
        onViewChange={vi.fn()}
        view="month"
      />,
      { wrapper: createWrapper(repository) },
    );

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Create event' }),
      ).toBeEnabled(),
    );
    expect(editorDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredCalendarId: 'room-target' }),
      expect.anything(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));

    expect(
      screen.getByRole('dialog', { name: 'Calendar options' }),
    ).toHaveTextContent('The room calendar can’t be renamed');
    expect(
      screen.getByRole('dialog', { name: 'Calendar options' }),
    ).not.toHaveTextContent(/administrator/i);
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('groups management and sharing actions and separates deletion last', async () => {
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        getPublicCalendarFeedPublication: vi.fn(),
        publishPublicCalendarFeed: vi.fn(),
        unpublishPublicCalendarFeed: vi.fn(),
        listPrivateCalendarClients: vi.fn(),
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    renderToolbar(repository);

    expect(
      screen.queryByRole('button', { name: 'Delete calendar' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));
    await screen.findByRole('menuitem', { name: 'Delete calendar' });

    const menu = screen.getByRole('menu', { name: 'Calendar options' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Create calendar',
      'Rename calendar',
      'Edit calendar description',
      'Edit calendar color',
      'Public read-only subscription',
      'Private calendar app access',
      'Delete calendar',
    ]);
    // One separator before sharing, and one before the destructive action.
    const separators = within(menu).getAllByRole('separator');
    expect(separators).toHaveLength(2);
    expectInOrder(items[3], separators[0], items[4]);
    expectInOrder(items[5], separators[1], items[6]);
  });

  it('opens the options from the keyboard and returns focus to the button', async () => {
    renderToolbar(new InMemoryCalendarRepository({ calendars }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Create event' }),
      ).toBeEnabled(),
    );
    const options = screen.getByRole('button', { name: 'Calendar options' });

    options.focus();
    await userEvent.keyboard('{Enter}');
    expect(
      screen.getByRole('menuitem', { name: 'Create calendar' }),
    ).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(options).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Tab}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(options).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    const dialog = await screen.findByRole('dialog', {
      name: 'Edit calendar description',
    });
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Cancel' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(options).toHaveFocus());
  });

  it('tells a reader why creating and changing calendars is unavailable', async () => {
    renderToolbar(
      new InMemoryCalendarRepository({
        calendars: [
          { id: 'read-only', name: 'Read-only calendar', readOnly: true },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));

    expect(
      await screen.findByText(/You can’t create events here/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only calendar managers can change or delete these calendars.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', {
        name: /^(Rename|Edit|Delete) calendar/,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { hidden: true, name: 'Create event' }),
    ).toBeNull();
  });

  it('describes a read-only room calendar without suggesting administrator troubleshooting', async () => {
    renderToolbar(
      new InMemoryCalendarRepository({
        calendars: [
          { id: 'room', name: 'Room', readOnly: true, operatorManaged: true },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Calendar options' }));
    const note = await screen.findByText(
      'The room calendar is read-only for you.',
    );
    expect(note).toBeInTheDocument();
  });
});

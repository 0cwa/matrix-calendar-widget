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
} from '@testing-library/react';
import { useState } from 'react';
import {
  CalendarRepositoryProvider,
  type PrivateCalendarClientMetadata,
} from '../../calendar';
import { CalendarPrivateClientDialog } from './CalendarPrivateClientDialog';

const calendars: Calendar[] = [
  { id: 'personal-one', name: 'Personal calendar', readOnly: false },
  { id: 'personal-two', name: 'Second calendar', readOnly: false },
];

function createWrapper(repository: CalendarRepository) {
  return function Wrapper({ children }: React.PropsWithChildren) {
    return (
      <CalendarRepositoryProvider repository={repository}>
        {children}
      </CalendarRepositoryProvider>
    );
  };
}

function ControlledDialog({
  calendars: dialogCalendars = calendars,
  onClose = vi.fn(),
  onStaleClientCleanupFailed = vi.fn(),
}: {
  calendars?: Calendar[];
  onClose?: () => void;
  onStaleClientCleanupFailed?: (details: {
    calendarName: string;
    createdAt: string;
  }) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      {!open && (
        <button onClick={() => setOpen(true)} type="button">
          Open app access
        </button>
      )}
      <CalendarPrivateClientDialog
        calendars={dialogCalendars}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        onStaleClientCleanupFailed={onStaleClientCleanupFailed}
        open={open}
      />
    </>
  );
}

function contextualDialog(
  repository: CalendarRepository,
  dialogCalendars: Calendar[],
  open: boolean,
  onStaleClientCleanupFailed?: (details: {
    calendarName: string;
    createdAt: string;
  }) => void,
) {
  return (
    <CalendarRepositoryProvider repository={repository}>
      <CalendarPrivateClientDialog
        calendars={dialogCalendars}
        onClose={vi.fn()}
        onStaleClientCleanupFailed={onStaleClientCleanupFailed ?? vi.fn()}
        open={open}
      />
    </CalendarRepositoryProvider>
  );
}

describe('<CalendarPrivateClientDialog />', () => {
  it('conceals a displayed secret and client list when revoke is denied', async () => {
    const client = activeClient(`mcwpc~${'a'.repeat(48)}`, 'personal-one');
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([client]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client,
          secret: 'one-time-secret',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: vi
          .fn()
          .mockRejectedValue(
            new CalendarRepositoryError('permission-denied', 'denied'),
          ),
      },
    );
    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    expect(
      await screen.findByDisplayValue('one-time-secret'),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Revoke', exact: true })[0],
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
    expect(
      await screen.findByText(
        'Calendar app access could not be verified for this calendar.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByDisplayValue('one-time-secret'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Revoke access' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Status: Active')).not.toBeInTheDocument();
  });
  it.each(['load', 'create', 'revoke'] as const)(
    'does not offer retry after permission is denied during %s',
    async (operation) => {
      const denied = new CalendarRepositoryError('permission-denied', 'denied');
      const client = activeClient(`mcwpc~${'a'.repeat(48)}`, 'personal-one');
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars }),
        {
          listPrivateCalendarClients:
            operation === 'load'
              ? vi.fn().mockRejectedValue(denied)
              : vi.fn().mockResolvedValue([client]),
          createPrivateCalendarClient: vi.fn().mockRejectedValue(denied),
          revokePrivateCalendarClient: vi.fn().mockRejectedValue(denied),
        },
      );
      render(<ControlledDialog />, { wrapper: createWrapper(repository) });
      if (operation === 'create') {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Create app access' }),
        );
      } else if (operation === 'revoke') {
        fireEvent.click(
          await screen.findByRole('button', { name: 'Revoke', exact: true }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
      }
      expect(
        await screen.findByText(
          'Calendar app access could not be verified for this calendar.',
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Try again' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Create app access' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Status: Active')).not.toBeInTheDocument();
      expect(
        screen
          .queryByRole('button', { name: 'Revoke access' })
          ?.hasAttribute('disabled') ?? true,
      ).toBe(true);
    },
  );
  it('summarizes the sole calendar instead of presenting a redundant selector', async () => {
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: [calendars[0]] }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    render(<ControlledDialog calendars={[calendars[0]]} />, {
      wrapper: createWrapper(repository),
    });
    expect(await screen.findByText('Personal calendar')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create app access' }),
    ).toBeEnabled();
  });

  it.each(['revealed', 'pending'])(
    'preserves %s credentials when the calendar is renamed',
    async (stage) => {
      const appId = `mcwpc~${'k'.repeat(48)}`;
      const request = deferred<{
        client: ReturnType<typeof activeClient>;
        secret: string;
        calendarUrl: string;
      }>();
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars }),
        {
          listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
          createPrivateCalendarClient: vi.fn().mockReturnValue(request.promise),
          revokePrivateCalendarClient: vi.fn(),
        },
      );
      const view = render(contextualDialog(repository, [calendars[0]], true));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Create app access' }),
      );
      const finish = async () => {
        await act(async () => {
          request.resolve({
            client: activeClient(appId, 'personal-one'),
            secret: 'rename-test-password',
            calendarUrl: 'https://example.test/calendar/',
          });
          await request.promise;
        });
      };
      if (stage === 'revealed') await finish();
      view.rerender(
        contextualDialog(
          repository,
          [{ ...calendars[0], name: 'Renamed calendar' }],
          true,
        ),
      );
      if (stage === 'pending') await finish();
      expect(
        await screen.findByDisplayValue('rename-test-password'),
      ).toBeInTheDocument();
      expect(screen.getByText('Renamed calendar')).toBeInTheDocument();
      expect(repository.revokePrivateCalendarClient).not.toHaveBeenCalled();
    },
  );

  it('clears revealed credentials when the calendar becomes read-only', async () => {
    const appId = `mcwpc~${'l'.repeat(48)}`;
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client: activeClient(appId, 'personal-one'),
          secret: 'eligibility-test-password',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    const view = render(contextualDialog(repository, [calendars[0]], true));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    await screen.findByDisplayValue('eligibility-test-password');
    view.rerender(
      contextualDialog(repository, [{ ...calendars[0], readOnly: true }], true),
    );
    expect(
      screen.queryByDisplayValue('eligibility-test-password'),
    ).not.toBeInTheDocument();
  });

  it('shows one-time credentials only after creation and clears them on calendar switch and close', async () => {
    const firstSecret = 'first-one-time-secret-value';
    const secondSecret = 'second-one-time-secret-value';
    const firstAppId = `mcwpc~${'a'.repeat(48)}`;
    const secondAppId = `mcwpc~${'b'.repeat(48)}`;
    const listClients = vi.fn().mockResolvedValue([]);
    const createClient = vi
      .fn()
      .mockResolvedValueOnce({
        client: activeClient(firstAppId, 'personal-one'),
        secret: firstSecret,
        calendarUrl: `https://widget-api.example.test/${firstAppId}/calendar/`,
      })
      .mockResolvedValueOnce({
        client: activeClient(secondAppId, 'personal-two'),
        secret: secondSecret,
        calendarUrl: `https://widget-api.example.test/${secondAppId}/calendar/`,
      });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listClients,
        createPrivateCalendarClient: createClient,
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    const clipboardWrite = vi.mocked(navigator.clipboard.writeText);
    clipboardWrite.mockClear();
    window.localStorage.clear();
    window.sessionStorage.clear();

    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
    expect(listClients).toHaveBeenCalledWith('personal-one');

    fireEvent.click(screen.getByRole('button', { name: 'Create app access' }));
    expect(await screen.findByDisplayValue(firstSecret)).toBeInTheDocument();
    expect(screen.getByText('Access created')).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Calendar' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Create app-specific access for a calendar app/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Copy URL' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Copy username' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Copy password' }),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue(
        `https://widget-api.example.test/${firstAppId}/calendar/`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue(firstAppId)).toBeInTheDocument();
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Copy password' }));
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith(firstSecret),
    );

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Calendar' }));
    fireEvent.click(
      await screen.findByRole('option', { name: 'Second calendar' }),
    );
    expect(screen.getByDisplayValue(firstSecret)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Hide setup details' }));
    await waitFor(() => {
      expect(listClients).toHaveBeenCalledWith('personal-two');
    });
    expect(screen.queryByDisplayValue(firstSecret)).not.toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    expect(await screen.findByDisplayValue(secondSecret)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
    expect(screen.getByDisplayValue(secondSecret)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide setup details' }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue(secondSecret)).not.toBeInTheDocument(),
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open app access' }),
    );
    await waitFor(() => expect(listClients).toHaveBeenCalledTimes(3));
    expect(screen.queryByDisplayValue(secondSecret)).not.toBeInTheDocument();
  });

  it.each(['close', 'hide'])(
    'selects calendar ID %s after confirming credential dismissal',
    async (id) => {
      const dialogCalendars: Calendar[] = [
        calendars[0],
        { id, name: 'Target calendar', readOnly: false },
      ];
      const listClients = vi.fn().mockResolvedValue([]);
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars: dialogCalendars }),
        {
          listPrivateCalendarClients: listClients,
          createPrivateCalendarClient: vi.fn().mockResolvedValue({
            client: activeClient('test-app', 'personal-one'),
            secret: 'one-time-password',
            calendarUrl: 'https://example.test/calendar/',
          }),
          revokePrivateCalendarClient: vi.fn(),
        },
      );
      render(<ControlledDialog calendars={dialogCalendars} />, {
        wrapper: createWrapper(repository),
      });
      fireEvent.click(
        await screen.findByRole('button', { name: 'Create app access' }),
      );
      await screen.findByDisplayValue('one-time-password');
      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Calendar' }));
      fireEvent.click(
        await screen.findByRole('option', { name: 'Target calendar' }),
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Hide setup details' }),
      );
      await waitFor(() => expect(listClients).toHaveBeenCalledWith(id));
      expect(
        screen.queryByDisplayValue('one-time-password'),
      ).not.toBeInTheDocument();
      expect(
        await screen.findByRole('combobox', { name: 'Calendar' }),
      ).toHaveTextContent('Target calendar');
    },
  );

  it('keeps credential values selectable and offers an actionable clipboard error', async () => {
    const appId = `mcwpc~${'g'.repeat(48)}`;
    const secret = 'synthetic-clipboard-error-secret';
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars: [calendars[0]] }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client: activeClient(appId, 'personal-one'),
          secret,
          calendarUrl: `https://widget-api.example.test/${appId}/calendar/`,
        }),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    const clipboardWrite = vi.mocked(navigator.clipboard.writeText);
    clipboardWrite.mockRejectedValueOnce(new Error('clipboard unavailable'));
    render(<ControlledDialog calendars={[calendars[0]]} />, {
      wrapper: createWrapper(repository),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    expect(await screen.findByDisplayValue(secret)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(
      await screen.findByText('Copy failed. Select and copy the value above.'),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue(secret)).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: 'Hide setup details' }));
    expect(
      screen.getByText(
        'The app password is shown once. Save it before leaving.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByDisplayValue(secret)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByText(
          'The app password is shown once. Save it before leaving.',
        ),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Hide setup details' }),
    );
    await screen.findByText(
      'The app password is shown once. Save it before leaving.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide setup details' }));
    expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
  });

  it('retains success for each copied field', async () => {
    const appId = `mcwpc~${'i'.repeat(48)}`;
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client: activeClient(appId, 'personal-one'),
          secret: 'copy-test-password',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    const write = vi.mocked(navigator.clipboard.writeText);
    write.mockReset().mockResolvedValue(undefined);
    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    await screen.findByDisplayValue('copy-test-password');
    for (const [index, [label, value]] of [
      ['Copy URL', 'https://example.test/calendar/'],
      ['Copy username', appId],
      ['Copy password', 'copy-test-password'],
    ].entries()) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      await waitFor(() => expect(write).toHaveBeenLastCalledWith(value));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: label }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(
        index + 1,
      );
      expect(
        screen
          .getAllByText('Copied')
          .some((element) => element.getAttribute('aria-live') === 'polite'),
      ).toBe(true);
    }
  });

  it('retains independent successes when copy requests complete out of order and recovers from failure', async () => {
    const appId = `mcwpc~${'k'.repeat(48)}`;
    const first = deferred<void>();
    const second = deferred<void>();
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client: activeClient(appId, 'personal-one'),
          secret: 'race-password',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    const write = vi.mocked(navigator.clipboard.writeText);
    write
      .mockReset()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    await screen.findByDisplayValue('race-password');
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy password' }));
    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(2);
    write
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Copy username' }));
    await screen.findByText('Copy failed. Select and copy the value above.');
    expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Copy username' }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(3),
    );
    expect(
      screen.queryByText('Copy failed. Select and copy the value above.'),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['dismissal', 'success'],
    ['dismissal', 'failure'],
    ['target switch', 'success'],
    ['target switch', 'failure'],
  ])(
    'ignores a late clipboard %s context change and %s',
    async (change, result) => {
      const appId = `mcwpc~${'j'.repeat(48)}`;
      const request = deferred<void>();
      const repository = Object.assign(
        new InMemoryCalendarRepository({ calendars }),
        {
          listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
          createPrivateCalendarClient: vi
            .fn()
            .mockImplementation(async (calendarId: string) => ({
              client: activeClient(appId, calendarId),
              secret: 'pending-copy-password',
              calendarUrl: 'https://example.test/calendar/',
            })),
          revokePrivateCalendarClient: vi.fn(),
        },
      );
      vi.mocked(navigator.clipboard.writeText)
        .mockReset()
        .mockReturnValue(request.promise);
      const view = render(contextualDialog(repository, calendars, true));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Create app access' }),
      );
      await screen.findByDisplayValue('pending-copy-password');
      fireEvent.click(screen.getByRole('button', { name: 'Copy password' }));
      if (change === 'dismissal') {
        view.rerender(contextualDialog(repository, calendars, false));
        view.rerender(contextualDialog(repository, calendars, true));
      } else {
        view.rerender(contextualDialog(repository, [calendars[1]], true));
      }
      fireEvent.click(
        await screen.findByRole('button', { name: 'Create app access' }),
      );
      await screen.findByDisplayValue('pending-copy-password');
      await act(async () => {
        if (result === 'failure')
          request.reject(new Error('clipboard unavailable'));
        else request.resolve();
        await request.promise.catch(() => undefined);
      });
      expect(
        screen.queryByText('Copy failed. Select and copy the value above.'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Copied' }),
      ).not.toBeInTheDocument();
    },
  );

  it('asks before Escape and backdrop dismissals and keeps the password on cancel', async () => {
    const appId = `mcwpc~${'h'.repeat(48)}`;
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn().mockResolvedValue({
          client: activeClient(appId, 'personal-one'),
          secret: 'escape-secret',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: vi.fn(),
      },
    );
    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create app access' }),
    );
    await screen.findByDisplayValue('escape-secret');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Private calendar app access',
    });
    // MUI's backdrop is the dialog container, which has no accessible role.
    // eslint-disable-next-line testing-library/no-node-access
    fireEvent.mouseDown(dialog.parentElement!);
    // eslint-disable-next-line testing-library/no-node-access
    fireEvent.click(dialog.parentElement!);
    expect(
      screen.getByRole('button', { name: 'Hide setup details' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByDisplayValue('escape-secret')).toBeInTheDocument();
  });

  it('lists own access by creation time and confirms revoke without exposing native errors', async () => {
    const appId = `mcwpc~${'c'.repeat(48)}`;
    const client: PrivateCalendarClientMetadata = activeClient(
      appId,
      'personal-one',
    );
    const revokeClient = vi
      .fn()
      .mockRejectedValueOnce(new Error('native private path and credential'))
      .mockResolvedValue({ ...client, state: 'revoked', mapState: 'removed' });
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([client]),
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: revokeClient,
      },
    );

    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    expect(await screen.findByText(/^Access created /)).toBeInTheDocument();
    expect(screen.getByText(/^Expires /)).toBeInTheDocument();
    expect(screen.getByText('Status: Active')).toBeInTheDocument();
    expect(screen.queryByText(appId)).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke', exact: true }),
    );
    expect(
      screen.getByRole('dialog', { name: 'Private calendar app access' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Calendar' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Close', exact: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Revoke access created .* for “Personal calendar”\?/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Revoke access' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
    expect(
      await screen.findByText(
        'Could not revoke app access. Check your permissions and try again.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('native private path and credential'),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
    await waitFor(() => {
      expect(screen.getByText('Status: Revoked')).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: 'Revoke', exact: true }),
    ).toBeNull();
    expect(revokeClient).toHaveBeenCalledTimes(2);
  });

  it('announces revocation progress as revocation, not creation', async () => {
    const appId = `mcwpc~${'r'.repeat(48)}`;
    const client: PrivateCalendarClientMetadata = activeClient(
      appId,
      'personal-one',
    );
    const request = deferred<typeof client>();
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([client]),
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: vi.fn().mockReturnValue(request.promise),
      },
    );
    render(<ControlledDialog />, { wrapper: createWrapper(repository) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Revoke', exact: true }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Revoking app access…',
    );
    expect(screen.queryByText('Creating app access…')).not.toBeInTheDocument();
    await act(async () => {
      request.resolve({ ...client, state: 'revoked', mapState: 'removed' });
      await request.promise;
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Status: Revoked')).toBeInTheDocument();
  });

  it('revokes a late create through its original repository and reports nonsecret recovery if cleanup fails', async () => {
    const appId = `mcwpc~${'e'.repeat(48)}`;
    const secret = 'late-secret-that-must-not-be-shown';
    const createRequest = deferred<{
      client: ReturnType<typeof activeClient>;
      secret: string;
      calendarUrl: string;
    }>();
    const onStaleClientCleanupFailed = vi.fn();
    const listClients = vi.fn().mockResolvedValue([]);
    const createClient = vi.fn().mockReturnValue(createRequest.promise);
    const revokeClient = vi
      .fn()
      .mockRejectedValue(new Error('private URL and credential details'));
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listClients,
        createPrivateCalendarClient: createClient,
        revokePrivateCalendarClient: revokeClient,
      },
    );

    const view = render(
      contextualDialog(
        repository,
        [calendars[0], calendars[1]],
        true,
        onStaleClientCleanupFailed,
      ),
    );
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create app access' }));
    expect(createClient).toHaveBeenCalledWith('personal-one');

    view.rerender(
      contextualDialog(
        repository,
        [calendars[1]],
        true,
        onStaleClientCleanupFailed,
      ),
    );
    await waitFor(() => {
      expect(listClients).toHaveBeenCalledWith('personal-two');
    });

    await act(async () => {
      createRequest.resolve({
        client: activeClient(appId, 'personal-one'),
        secret,
        calendarUrl: `https://widget-api.example.test/${appId}/calendar/`,
      });
      await createRequest.promise;
    });

    await waitFor(() => expect(revokeClient).toHaveBeenCalledWith(appId));
    expect(onStaleClientCleanupFailed).toHaveBeenCalledWith(
      expect.objectContaining({ calendarName: 'Personal calendar' }),
    );
    expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(screen.queryByText(appId)).not.toBeInTheDocument();
    expect(
      screen.queryByDisplayValue(
        `https://widget-api.example.test/${appId}/calendar/`,
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('private URL and credential details'),
    ).not.toBeInTheDocument();
  });

  it('cleans up a create from the original repository after repository change and close/reopen', async () => {
    const appId = `mcwpc~${'f'.repeat(48)}`;
    const secret = 'late-reopened-secret';
    const createRequest = deferred<{
      client: ReturnType<typeof activeClient>;
      secret: string;
      calendarUrl: string;
    }>();
    const revokeOriginal = vi.fn().mockResolvedValue({
      ...activeClient(appId, 'personal-one'),
      state: 'revoked',
      mapState: 'removed',
    });
    const originalRepository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi
          .fn()
          .mockReturnValue(createRequest.promise),
        revokePrivateCalendarClient: revokeOriginal,
      },
    );
    const revokeCurrent = vi.fn();
    const currentRepository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: vi.fn().mockResolvedValue([]),
        createPrivateCalendarClient: vi.fn(),
        revokePrivateCalendarClient: revokeCurrent,
      },
    );

    const view = render(
      contextualDialog(originalRepository, [calendars[0]], true),
    );
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create app access' }));

    view.rerender(contextualDialog(currentRepository, [calendars[0]], false));
    view.rerender(contextualDialog(currentRepository, [calendars[0]], true));
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();

    await act(async () => {
      createRequest.resolve({
        client: activeClient(appId, 'personal-one'),
        secret,
        calendarUrl: `https://widget-api.example.test/${appId}/calendar/`,
      });
      await createRequest.promise;
    });

    await waitFor(() => expect(revokeOriginal).toHaveBeenCalledWith(appId));
    expect(revokeCurrent).not.toHaveBeenCalled();
    expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(screen.queryByText(appId)).not.toBeInTheDocument();
  });

  it('ignores a create error returned after the dialog context changes', async () => {
    const createRequest = deferred<{
      client: ReturnType<typeof activeClient>;
      secret: string;
      calendarUrl: string;
    }>();
    const listClients = vi.fn().mockResolvedValue([]);
    const repository = Object.assign(
      new InMemoryCalendarRepository({ calendars }),
      {
        listPrivateCalendarClients: listClients,
        createPrivateCalendarClient: vi
          .fn()
          .mockReturnValue(createRequest.promise),
        revokePrivateCalendarClient: vi.fn(),
      },
    );

    const view = render(contextualDialog(repository, [calendars[0]], true));
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create app access' }));

    view.rerender(contextualDialog(repository, [calendars[0]], false));
    view.rerender(contextualDialog(repository, [calendars[0]], true));
    expect(
      await screen.findByText(/No calendar app access has been created/),
    ).toBeInTheDocument();

    await act(async () => {
      createRequest.reject(new Error('stale private path and credential'));
      await createRequest.promise.catch(() => undefined);
    });

    expect(
      screen.queryByText(
        'Could not create app access. Check your permissions and try again.',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('stale private path and credential'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/No calendar app access has been created/),
    ).toBeInTheDocument();
  });
});

function activeClient(appId: string, calendarId: string) {
  return {
    appId,
    target: { target: 'personal' as const, calendarId },
    state: 'active' as const,
    mapState: 'present' as const,
    createdAt: '2026-10-21T10:00:00.000Z',
    expiresAt: '2027-01-19T10:00:00.000Z',
  };
}

function deferred<T>() {
  let resolveDeferred!: (value: T) => void;
  let rejectDeferred!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  return { promise, resolve: resolveDeferred, reject: rejectDeferred };
}

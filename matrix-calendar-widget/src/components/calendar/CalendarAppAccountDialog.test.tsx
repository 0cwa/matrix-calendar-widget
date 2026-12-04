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
  CalendarRepositoryError,
  InMemoryCalendarRepository,
} from '@matrix-calendar-widget/calendar';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CalendarRepositoryProvider,
  type CalendarAppAccount,
  type CalendarAppAccountOverview,
  type CreatedCalendarAppAccount,
} from '../../calendar';
import { CalendarAppAccountDialog } from './CalendarAppAccountDialog';

const OLD = `mcwpc~${'a'.repeat(48)}`;
const NEW = `mcwpc~${'b'.repeat(48)}`;
const SECRET = 'S'.repeat(43);

function account(
  appId: string,
  state: CalendarAppAccount['state'] = 'active',
): CalendarAppAccount {
  return {
    appId,
    state,
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt: '2027-03-01T10:00:00.000Z',
  };
}

function setup({
  overview,
  created,
  createError,
}: {
  overview?: Partial<CalendarAppAccountOverview>;
  created?: CreatedCalendarAppAccount;
  createError?: Error;
} = {}) {
  let accounts: CalendarAppAccount[] = [...(overview?.accounts ?? [])];
  let roomEnabled = overview?.roomSubscriptions?.enabled ?? false;
  const methods = {
    getCalendarAppAccountOverview: vi.fn(async () => ({
      sources: overview?.sources ?? [
        { target: 'personal' as const, name: 'Personal' },
        {
          target: 'room' as const,
          name: 'All members',
          roomId: '!all-members:example.test',
        },
      ],
      accounts,
      ...(overview?.roomSubscriptions
        ? {
            roomSubscriptions: {
              ...overview.roomSubscriptions,
              enabled: roomEnabled,
            },
          }
        : {}),
    })),
    createCalendarAppAccount: vi.fn(async () => {
      if (createError) throw createError;
      const result = created ?? {
        account: account(NEW),
        secret: SECRET,
        username: NEW,
        setupUrl: `https://api.example.test/${NEW}/`,
        sources: [
          { target: 'personal' as const, name: 'Personal' },
          {
            target: 'room' as const,
            name: 'All members',
            roomId: '!all-members:example.test',
          },
        ],
      };
      accounts = [result.account, ...accounts];
      return result;
    }),
    refreshCalendarAppAccount: vi.fn(async (appId: string) => account(appId)),
    revokeCalendarAppAccount: vi.fn(async (appId: string) => {
      accounts = accounts.map((item) =>
        item.appId === appId ? { ...item, state: 'revoked' as const } : item,
      );
      return account(appId, 'revoked');
    }),
    setRoomCalendarAppSharing: vi.fn(async (enabled: boolean) => {
      roomEnabled = enabled;
      return enabled;
    }),
  };
  const repository = Object.assign(
    new InMemoryCalendarRepository({ calendars: [] }),
    methods,
  );
  const onClose = vi.fn();
  render(
    <CalendarRepositoryProvider repository={repository}>
      <CalendarAppAccountDialog onClose={onClose} open />
    </CalendarRepositoryProvider>,
  );
  return { methods, onClose };
}

describe('<CalendarAppAccountDialog />', () => {
  it('lists the calendars that sync before creating an account', async () => {
    setup();
    expect(await screen.findByText('All members')).toBeInTheDocument();
    expect(screen.getByText('These calendars sync')).toBeInTheDocument();
    expect(
      screen.getByText('Personal', { selector: 'span' }),
    ).toBeInTheDocument();
  });

  it('shows setup details once, with a DAVx⁵ link that carries no password', async () => {
    const { methods } = setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create account' }),
    );

    expect(await screen.findByText('Account created')).toBeInTheDocument();
    expect(methods.createCalendarAppAccount).toHaveBeenCalledTimes(1);
    const davx5 = screen.getByRole('link', { name: 'Open in DAVx⁵ (Android)' });
    expect(davx5).toHaveAttribute('href', `caldavs://api.example.test/${NEW}/`);
    expect(davx5.getAttribute('href')).not.toContain(SECRET);
    expect(screen.getByDisplayValue(SECRET)).toBeInTheDocument();
    expect(
      screen.getByDisplayValue(`https://api.example.test/${NEW}/`),
    ).toBeInTheDocument();
    expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(SECRET);
  });

  it('creates once and opens the same validated, address-only DAVx⁵ URI on Android', async () => {
    const userAgent = Object.getOwnPropertyDescriptor(
      window.navigator,
      'userAgent',
    );
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile',
    });
    const replace = vi.fn();
    const setupWindow = {
      close: vi.fn(),
      location: { replace },
      opener: window,
    } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(setupWindow);
    const { methods } = setup();

    try {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Create and open in DAVx⁵',
        }),
      );
      expect(open).toHaveBeenCalledWith('about:blank', '_blank');
      expect(await screen.findByText('Account created')).toBeInTheDocument();
      const expectedUri = `caldavs://api.example.test/${NEW}/`;
      expect(replace).toHaveBeenCalledWith(expectedUri);
      expect(methods.createCalendarAppAccount).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole('link', { name: 'Open in DAVx⁵ (Android)' }),
      ).toHaveAttribute('href', expectedUri);
      expect(expectedUri).not.toContain(SECRET);
      expect(screen.getByDisplayValue(SECRET)).toBeInTheDocument();
      expect(
        screen.getByDisplayValue(`https://api.example.test/${NEW}/`),
      ).toBeInTheDocument();
    } finally {
      open.mockRestore();
      if (userAgent) {
        Object.defineProperty(window.navigator, 'userAgent', userAgent);
      } else {
        Reflect.deleteProperty(window.navigator, 'userAgent');
      }
    }
  });

  it.each(['the popup is blocked', 'navigation is rejected'])(
    'keeps the retry link and manual details when %s',
    async (failure) => {
      const userAgent = Object.getOwnPropertyDescriptor(
        window.navigator,
        'userAgent',
      );
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile',
      });
      const setupWindow = {
        close: vi.fn(),
        location: {
          replace: vi.fn(() => {
            throw new DOMException('Navigation denied', 'SecurityError');
          }),
        },
      } as unknown as Window;
      const open = vi
        .spyOn(window, 'open')
        .mockReturnValue(
          failure === 'the popup is blocked' ? null : setupWindow,
        );
      const { methods } = setup();

      try {
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Create and open in DAVx⁵',
          }),
        );
        expect(await screen.findByText('Account created')).toBeInTheDocument();
        expect(methods.createCalendarAppAccount).toHaveBeenCalledTimes(1);
        await waitFor(() =>
          expect(methods.getCalendarAppAccountOverview).toHaveBeenCalledTimes(
            2,
          ),
        );
        expect(
          screen.getByRole('link', { name: 'Open in DAVx⁵ (Android)' }),
        ).toHaveAttribute('href', `caldavs://api.example.test/${NEW}/`);
        expect(screen.getByDisplayValue(SECRET)).toBeInTheDocument();
        expect(
          screen.getByDisplayValue(`https://api.example.test/${NEW}/`),
        ).toBeInTheDocument();
        expect(screen.getByDisplayValue(NEW)).toBeInTheDocument();
        if (failure === 'navigation is rejected') {
          expect(setupWindow.close).toHaveBeenCalledOnce();
        }
      } finally {
        open.mockRestore();
        if (userAgent) {
          Object.defineProperty(window.navigator, 'userAgent', userAgent);
        } else {
          Reflect.deleteProperty(window.navigator, 'userAgent');
        }
      }
    },
  );

  it('asks before closing while the password is visible', async () => {
    const { onClose } = setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create account' }),
    );
    await screen.findByText('Account created');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Leave without saving' }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('revokes one connected app after confirmation', async () => {
    const { methods } = setup({ overview: { accounts: [account(OLD)] } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Stop syncing' }),
    );
    expect(methods.revokeCalendarAppAccount).not.toHaveBeenCalled();
    const buttons = await screen.findAllByRole('button', {
      name: 'Stop syncing',
    });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() =>
      expect(methods.revokeCalendarAppAccount).toHaveBeenCalledWith(OLD),
    );
    await waitFor(() =>
      expect(screen.queryByText('Connected apps')).not.toBeInTheDocument(),
    );
  });

  it('replaces a password by creating new details before revoking the old ones', async () => {
    const { methods } = setup({ overview: { accounts: [account(OLD)] } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Replace password' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Replace' }));
    expect(await screen.findByText('Account created')).toBeInTheDocument();
    await waitFor(() =>
      expect(methods.revokeCalendarAppAccount).toHaveBeenCalledWith(OLD),
    );
    expect(
      methods.createCalendarAppAccount.mock.invocationCallOrder[0],
    ).toBeLessThan(
      methods.revokeCalendarAppAccount.mock.invocationCallOrder[0],
    );
  });

  it('checks for new calendars on an existing account', async () => {
    const { methods } = setup({ overview: { accounts: [account(OLD)] } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add new calendars' }),
    );
    await waitFor(() =>
      expect(methods.refreshCalendarAppAccount).toHaveBeenCalledWith(OLD),
    );
  });

  it('lets a calendar manager turn room syncing on', async () => {
    const { methods } = setup({
      overview: {
        roomSubscriptions: {
          roomId: '!all-members:example.test',
          enabled: false,
          canManage: true,
        },
      },
    });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Let members sync this room’s calendar to their calendar apps',
    });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(methods.setRoomCalendarAppSharing).toHaveBeenCalledWith(true),
    );
    await waitFor(() => expect(toggle).toBeChecked());
  });

  it('explains room syncing to members who cannot change it', async () => {
    setup({
      overview: {
        roomSubscriptions: {
          roomId: '!all-members:example.test',
          enabled: false,
          canManage: false,
        },
      },
    });
    expect(
      await screen.findByText(
        'This room’s calendar does not sync to calendar apps. A calendar manager can turn this on.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('reports the account limit', async () => {
    setup({
      createError: new CalendarRepositoryError(
        'private-client-capacity-reached',
        'limit',
      ),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create account' }),
    );
    expect(
      await screen.findByText(
        'You have reached the limit of calendar app accounts. Stop syncing an unused app and try again.',
      ),
    ).toBeInTheDocument();
  });
});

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

import type {
  CalendarEventListResult,
  CalendarId,
  CalendarTimeRange,
} from '@matrix-calendar-widget/calendar';
import {
  Calendar,
  CalendarEvent,
  InMemoryCalendarRepository,
} from '@matrix-calendar-widget/calendar';
import type { StateEvent, WidgetApi } from '@matrix-widget-toolkit/api';
import { WidgetApiMockProvider } from '@matrix-widget-toolkit/react';
import {
  Box,
  Button,
  CssBaseline,
  Stack,
  ThemeProvider,
  createTheme,
} from '@mui/material';
import i18next from 'i18next';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { Subject } from 'rxjs';
import de from '../public/locales/de/translation.json';
import en from '../public/locales/en/translation.json';
import type {
  CalendarListWithAvailability,
  CalendarRoomCapabilities,
  CalendarRoomReminderAlarmOption,
  CalendarRoomReminderAllDaySchedule,
  CalendarRoomReminderConfiguration,
  CalendarRoomReminderIdentity,
  CalendarRoomReminderRecipient,
  CalendarRoomReminderRepository,
  CalendarRoomReminderTarget,
  CalendarTargetAvailabilityRepository,
} from '../src/calendar';
import {
  CalendarRepositoryProvider,
  useInvalidateCalendarRepository,
} from '../src/calendar';
import { CalendarEventDetailsDialog } from '../src/components/calendar/CalendarEventDetailsDialog';
import { CalendarEventsCalendar } from '../src/components/calendar/CalendarEventsCalendar';
import { CalendarEventsList } from '../src/components/calendar/CalendarEventsList';
import { CalendarEventsSurface } from '../src/components/calendar/CalendarEventsSurface';
import { CalendarHome } from '../src/components/calendar/CalendarHome';
import type { CalendarSurfaceView } from '../src/components/calendar/CalendarNavigation';
import { CalendarPrivateClientDialog } from '../src/components/calendar/CalendarPrivateClientDialog';
import { CalendarToolbar } from '../src/components/calendar/CalendarToolbar';
import { CalendarMuiThemeProvider } from '../src/components/common/CalendarMuiThemeProvider';
import { LocalizationProvider } from '../src/components/common/LocalizationProvider';
import { registerDateRangeFormatter } from '../src/dateRangeFormatter';
import { setLocale } from '../src/lib/locale';

type LargeCalendarRenderMeasurement = {
  status: 'ready' | 'timeout';
  elapsedMs?: number;
  populatedElementCount: number;
};

declare global {
  interface Window {
    __largeCalendarRenderMeasurement?: LargeCalendarRenderMeasurement;
  }
}

// Synthetic data only: this fixture has no Matrix client or gateway connection.
const events: CalendarEvent[] = Array.from({ length: 8 }, (_, index) => ({
  id: 'synthetic-' + index,
  uid: 'synthetic-' + index + '@example.test',
  calendarId: 'synthetic',
  title:
    index === 0
      ? 'Synthetic planning'
      : 'Synthetic long title ' + 'calendar'.repeat(20) + ' ' + index,
  description: 'Synthetic description ' + 'description'.repeat(30),
  location: 'Synthetic location ' + 'location'.repeat(30),
  timing: {
    type: 'timed',
    start: {
      type: 'zoned',
      local: index === 0 ? '2026-10-05T08:00:00' : '2026-10-05T09:00:00',
      timezone: 'Europe/Stockholm',
    },
    end: {
      type: 'zoned',
      local: index === 0 ? '2026-10-05T09:00:00' : '2026-10-05T10:00:00',
      timezone: 'Europe/Stockholm',
    },
  },
}));
const repository = new InMemoryCalendarRepository({
  calendars: [{ id: 'synthetic', name: 'Synthetic calendar' }],
  events,
});
const roomCalendar: Calendar = {
  id: 'synthetic-room-calendar',
  name: 'Room calendar',
  timezone: 'Europe/Stockholm',
  operatorManaged: true,
  supportedComponents: ['VEVENT'],
};
const syntheticRoomId = '!synthetic-room:example.test';
const syntheticBotUserId = '@calendar-bot:example.test';
const syntheticJoinedRecipients = new Map<string, string | null>([
  ['@alice:example.test', 'Alice'],
  ['@bob:example.test', 'Bob'],
  [syntheticBotUserId, 'Calendar bot'],
]);
const syntheticRoomMemberUpdates = new Subject<StateEvent>();
declare global {
  interface Window {
    __updateSyntheticRoomMember: (event: StateEvent) => void;
    __syntheticRoomReminderTarget?: CalendarRoomReminderTarget;
    __syntheticRoomReminderSchedule?: CalendarRoomReminderAllDaySchedule;
    __syntheticEventCreateCount?: number;
    __syntheticReminderSaveAttempts?: number;
    __syntheticReminderSaveCount?: number;
    __syntheticCalendarRefreshPending?: boolean;
    __finishSyntheticCalendarRefresh?: () => void;
    __triggerSyntheticCalendarRefresh?: () => void;
  }
}
window.__updateSyntheticRoomMember = (event) => {
  if (event.room_id === syntheticRoomId && event.type === 'm.room.member') {
    const member = event as StateEvent<{
      membership?: string;
      displayname?: string;
    }>;
    if (member.content.membership === 'join') {
      syntheticJoinedRecipients.set(
        member.state_key,
        member.content.displayname ?? null,
      );
    } else {
      syntheticJoinedRecipients.delete(member.state_key);
    }
  }
  syntheticRoomMemberUpdates.next(event);
};
const syntheticRoomWidgetApi = {
  widgetParameters: {
    roomId: syntheticRoomId,
    userId: '@alice:example.test',
  },
  receiveStateEvents: async () => [],
  observeStateEvents: () => syntheticRoomMemberUpdates.asObservable(),
} as unknown as WidgetApi;
const roomEvent: CalendarEvent = {
  id: 'synthetic-room-event',
  uid: 'synthetic-room-event@example.test',
  calendarId: roomCalendar.id,
  title: 'Synthetic room planning',
  description: 'A deterministic room-owned event for browser validation.',
  location: 'Synthetic meeting room',
  timing: {
    type: 'timed',
    start: {
      type: 'zoned',
      local: '2026-10-05T08:00:00',
      timezone: 'Europe/Stockholm',
    },
    end: {
      type: 'zoned',
      local: '2026-10-05T09:00:00',
      timezone: 'Europe/Stockholm',
    },
  },
};
// Fixed, fictional events for documentation screenshots. This mode uses the
// production calendar components but never connects to a Matrix room or CalDAV.
const galleryCalendar: Calendar = {
  ...roomCalendar,
  name: 'Project team',
  color: '#4177d5',
};
const galleryEvents: CalendarEvent[] = [
  {
    id: 'sprint-planning',
    title: 'Sprint planning',
    day: 5,
    start: '09:00:00',
    end: '10:00:00',
    location: 'Team room',
    description: 'Agree on priorities, owners, and next steps for the sprint.',
  },
  {
    id: 'design-review',
    title: 'Design review',
    day: 7,
    start: '13:00:00',
    end: '14:00:00',
    location: 'Video call',
    description: 'Review the next round of product designs.',
  },
  {
    id: 'engineering-sync',
    title: 'Engineering sync',
    day: 9,
    start: '11:00:00',
    end: '11:30:00',
    location: 'Team room',
    description: 'Discuss technical progress and open questions.',
  },
  {
    id: 'roadmap-workshop',
    title: 'Roadmap workshop',
    day: 12,
    start: '14:00:00',
    end: '15:30:00',
    location: 'Workshop room',
    description: 'Plan upcoming work together.',
  },
  {
    id: 'release-readiness',
    title: 'Release readiness',
    day: 15,
    start: '10:00:00',
    end: '11:00:00',
    location: 'Team room',
    description: 'Check the release checklist.',
  },
  {
    id: 'team-standup',
    title: 'Team stand-up',
    day: 19,
    start: '09:30:00',
    end: '10:00:00',
    location: 'Video call',
    description: 'Share progress and blockers.',
  },
  {
    id: 'product-demo',
    title: 'Product demo',
    day: 21,
    start: '15:00:00',
    end: '16:00:00',
    location: 'Showcase room',
    description: 'See what the team has built.',
  },
  {
    id: 'docs-review',
    title: 'Documentation review',
    day: 23,
    start: '11:00:00',
    end: '12:00:00',
    location: 'Team room',
    description: 'Improve our onboarding documentation.',
  },
  {
    id: 'retrospective',
    title: 'Sprint retrospective',
    day: 27,
    start: '10:00:00',
    end: '11:00:00',
    location: 'Team room',
    description: 'Reflect and identify improvements.',
  },
  {
    id: 'community-catchup',
    title: 'Community catch-up',
    day: 29,
    start: '16:00:00',
    end: '17:00:00',
    location: 'Video call',
    description: 'Share project updates with contributors.',
  },
].map(
  ({ id, title, day, start, end, location, description }): CalendarEvent => ({
    id: 'gallery-' + id,
    uid: 'gallery-' + id + '@example.test',
    calendarId: galleryCalendar.id,
    title,
    description,
    location,
    timing: {
      type: 'timed',
      start: {
        type: 'zoned',
        local: '2026-10-' + String(day).padStart(2, '0') + 'T' + start,
        timezone: 'Europe/Stockholm',
      },
      end: {
        type: 'zoned',
        local: '2026-10-' + String(day).padStart(2, '0') + 'T' + end,
        timezone: 'Europe/Stockholm',
      },
    },
  }),
);

const monthLayoutEvents: CalendarEvent[] = [
  ...galleryEvents,
  {
    id: 'month-one-day',
    uid: 'month-one-day@example.test',
    calendarId: galleryCalendar.id,
    title: 'All-day planning',
    timing: {
      type: 'all-day',
      startDate: '2026-10-06',
      endDate: '2026-10-07',
    },
  },
  {
    id: 'month-two-days',
    uid: 'month-two-days@example.test',
    calendarId: galleryCalendar.id,
    title: 'Overnight maintenance with a long event title',
    timing: {
      type: 'timed',
      start: { type: 'floating', local: '2026-10-10T21:30:00' },
      end: { type: 'floating', local: '2026-10-11T03:00:00' },
    },
  },
];

const roomAlarmOption: CalendarRoomReminderAlarmOption = {
  eventUid: roomEvent.uid,
  recurrenceId: null,
  alarmUid: 'synthetic-room-alarm',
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
function createLargeCalendarRepository(): InMemoryCalendarRepository {
  const calendar: Calendar = {
    id: 'synthetic-large',
    name: 'Synthetic capacity calendar',
    timezone: 'Europe/Stockholm',
    supportedComponents: ['VEVENT'],
  };
  const events: CalendarEvent[] = Array.from({ length: 1000 }, (_, index) => {
    const eventNumber = String(index + 1).padStart(4, '0');
    const localStart = `2026-10-${String((index % 31) + 1).padStart(2, '0')}T09:00:00`;
    return {
      id: `synthetic-capacity-${eventNumber}`,
      uid: `synthetic-capacity-${eventNumber}@example.test`,
      calendarId: calendar.id,
      title: `Synthetic capacity event ${eventNumber}`,
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: localStart,
          timezone: 'Europe/Stockholm',
        },
        end: {
          type: 'zoned',
          local: localStart.replace('09:00:00', '10:00:00'),
          timezone: 'Europe/Stockholm',
        },
      },
    };
  });
  return new InMemoryCalendarRepository({ calendars: [calendar], events });
}

// In-memory synthetic values only; no gateway or real credentials.
function PrivateClientFixture() {
  const [open, setOpen] = useState(false);
  const repository = useMemo(() => {
    let failLoad = new URLSearchParams(window.location.search).has('fail-load');
    const client = {
      appId: 'synthetic-app',
      target: {
        target: 'room' as const,
        roomId: syntheticRoomId,
        calendarId: roomCalendar.id,
      },
      state: 'active' as const,
      mapState: 'present' as const,
      createdAt: '2026-10-01T00:00:00Z',
      expiresAt: '2027-01-01T00:00:00Z',
    };
    return Object.assign(
      new InMemoryCalendarRepository({ calendars: [roomCalendar] }),
      {
        listPrivateCalendarClients: async () => {
          if (failLoad) {
            failLoad = false;
            throw new Error('synthetic load failure');
          }
          return [];
        },
        createPrivateCalendarClient: async () => ({
          client,
          secret: 'synthetic-password',
          calendarUrl: 'https://example.test/calendar/',
        }),
        revokePrivateCalendarClient: async () => ({
          ...client,
          state: 'revoked' as const,
        }),
      },
    );
  }, []);
  return (
    <CalendarRepositoryProvider repository={repository}>
      <Button onClick={() => setOpen(true)}>Open app access</Button>
      <CalendarPrivateClientDialog
        calendars={[roomCalendar]}
        open={open}
        onClose={() => setOpen(false)}
        onStaleClientCleanupFailed={() => {}}
      />
    </CalendarRepositoryProvider>
  );
}

function CalendarFixture({
  largeCalendarRepository,
}: {
  largeCalendarRepository?: InMemoryCalendarRepository;
}) {
  const query = new URLSearchParams(window.location.search);
  const roomMode = query.get('mode');
  const readiness = query.get('readiness');
  const allDayReminder = query.get('all-day') === '1';
  const multiUnitAlert = query.get('multi-alert') === '1';
  const recurrenceAlarm = query.get('recurrence-alarm') === '1';
  const initialView: CalendarSurfaceView =
    query.get('view') === 'month' ? 'month' : 'list';
  const [view, setView] = useState<CalendarSurfaceView>(initialView);
  const [selected, setSelected] = useState<CalendarEvent>();
  const largeCalendarMode = roomMode === 'large-calendar';
  const monthLayoutMode = roomMode === 'month-layout';
  const galleryMode = roomMode === 'gallery' || monthLayoutMode;
  // The real home screen with a calendar the viewer may manage.
  const homeRepository = useMemo(
    () =>
      roomMode === 'home'
        ? new InMemoryCalendarRepository({
            calendars: [
              { ...galleryCalendar, operatorManaged: false, readOnly: false },
            ],
            events: galleryEvents,
          })
        : undefined,
    [roomMode],
  );
  const roomRepository = useMemo(() => {
    if (
      roomMode !== 'room-read-only' &&
      roomMode !== 'room-manager' &&
      roomMode !== 'room-create-handoff' &&
      !galleryMode
    ) {
      return undefined;
    }
    const manager = roomMode !== 'room-read-only';
    if (galleryMode) {
      return new SyntheticRoomCalendarRepository(manager, {
        calendars: [galleryCalendar],
        events: monthLayoutMode ? monthLayoutEvents : galleryEvents,
      });
    }

    let fixtureEvent = roomEvent;
    if (allDayReminder) {
      fixtureEvent = {
        ...roomEvent,
        timing: {
          type: 'all-day',
          startDate: '2026-10-05',
          endDate: '2026-10-06',
        },
      };
    } else if (multiUnitAlert) {
      fixtureEvent = {
        ...roomEvent,
        alarm: {
          action: 'display',
          trigger: { weeks: 0, days: 1, hours: 2, minutes: 30, seconds: 0 },
        },
      };
    }
    if (recurrenceAlarm) {
      fixtureEvent = {
        ...roomEvent,
        recurrence: { rrule: 'FREQ=WEEKLY;COUNT=4' },
        alarm: {
          action: 'display',
          trigger: { weeks: 0, days: 0, hours: 0, minutes: 15, seconds: 0 },
        },
      };
    }
    return new SyntheticRoomCalendarRepository(
      manager,
      {
        calendars: [roomCalendar],
        events: [fixtureEvent],
      },
      readiness,
    );
  }, [
    allDayReminder,
    galleryMode,
    monthLayoutMode,
    multiUnitAlert,
    readiness,
    recurrenceAlarm,
    roomMode,
  ]);
  useEffect(() => {
    if (!roomRepository) return;
    const recover = () => roomRepository.recoverService();
    window.addEventListener('synthetic-calendar-recover', recover);
    return () =>
      window.removeEventListener('synthetic-calendar-recover', recover);
  }, [roomRepository]);
  const activeRepository =
    roomRepository ?? (largeCalendarMode ? largeCalendarRepository : undefined);
  const [filters, setFilters] = useState({
    startDate: '2026-10-01T00:00:00+02:00',
    endDate: '2026-11-01T00:00:00+01:00',
    filterText: '',
  });

  if (roomMode === 'private-client-fixture') return <PrivateClientFixture />;

  if (homeRepository) {
    return (
      <CalendarRepositoryProvider repository={homeRepository}>
        <main data-testid="home-root" style={{ height: '100vh' }}>
          <CalendarHome />
        </main>
      </CalendarRepositoryProvider>
    );
  }

  if (activeRepository) {
    if (roomMode === 'room-create-handoff') {
      return (
        <CalendarRepositoryProvider repository={activeRepository}>
          <main data-testid="home-root" style={{ height: '100vh' }}>
            <CalendarHome />
            <SyntheticCalendarRefreshDriver />
          </main>
        </CalendarRepositoryProvider>
      );
    }
    return (
      <CalendarRepositoryProvider repository={activeRepository}>
        <main
          data-testid={galleryMode ? 'gallery-root' : undefined}
          style={
            galleryMode || largeCalendarMode ? { height: '100vh' } : undefined
          }
        >
          <Stack
            spacing={galleryMode ? 1 : 2}
            sx={{
              p: galleryMode ? 2 : 1,
              ...(galleryMode || largeCalendarMode ? { height: '100%' } : {}),
            }}
          >
            {!galleryMode && <h1>Calendar component validation</h1>}
            {!galleryMode && (
              <Stack direction="row" spacing={1}>
                <Button onClick={() => setView('list')}>List</Button>
                <Button onClick={() => setView('month')}>Month</Button>
              </Stack>
            )}
            <CalendarToolbar
              filters={filters}
              onRangeChange={(startDate, endDate) =>
                setFilters((current) => ({ ...current, startDate, endDate }))
              }
              onSearchChange={(filterText) =>
                setFilters((current) => ({ ...current, filterText }))
              }
              onViewChange={setView}
              view={view}
            />
            <Box
              data-testid="calendar-surface"
              sx={{
                minWidth: 0,
                ...(largeCalendarMode || galleryMode
                  ? { flexGrow: 1, minHeight: 0, overflow: 'hidden' }
                  : {}),
              }}
            >
              <CalendarEventsSurface
                filters={filters}
                onShowMore={() => setView('list')}
                view={view}
              />
            </Box>
          </Stack>
        </main>
      </CalendarRepositoryProvider>
    );
  }

  return (
    <main>
      <Stack spacing={2} sx={{ p: 2 }}>
        <h1>Calendar component validation</h1>
        <Stack direction="row" spacing={1}>
          <Button onClick={() => setView('list')}>List</Button>
          <Button onClick={() => setView('month')}>Month</Button>
        </Stack>
        <Box data-testid="calendar-surface">
          {view === 'list' ? (
            <CalendarEventsList events={events} onSelectEvent={setSelected} />
          ) : (
            <Box sx={{ height: 600 }}>
              <CalendarEventsCalendar
                events={events}
                filters={{
                  startDate: '2026-10-01T00:00:00+02:00',
                  endDate: '2026-11-01T00:00:00+01:00',
                }}
                onSelectEvent={setSelected}
                onShowMore={() => setView('list')}
                view="month"
              />
            </Box>
          )}
        </Box>
      </Stack>
      <CalendarEventDetailsDialog
        event={selected}
        onClose={() => setSelected(undefined)}
      />
    </main>
  );
}

/**
 * Synthetic implementation of the same optional room capabilities the
 * gateway repository exposes. It wraps the real in-memory calendar store and
 * never contacts Matrix, a gateway, CalDAV, or a reminder sender.
 */
class SyntheticRoomCalendarRepository
  extends InMemoryCalendarRepository
  implements
    CalendarTargetAvailabilityRepository,
    CalendarRoomReminderRepository
{
  private readonly capabilities: CalendarRoomCapabilities;
  private readonly reminderConfigurations = new Map<
    string,
    CalendarRoomReminderConfiguration
  >();
  private reminderSaveAttempts = 0;
  private pendingCalendarRefresh?: Promise<void>;
  private releaseCalendarRefresh?: () => void;

  constructor(
    private readonly manager: boolean,
    data?: { calendars: Calendar[]; events: CalendarEvent[] },
    private readonly readiness: string | null = null,
  ) {
    super(data ?? { calendars: [roomCalendar], events: [roomEvent] });
    this.capabilities = {
      calendarId: roomCalendar.id,
      roomId: syntheticRoomId,
      canReadEvents: true,
      canWriteEvents: manager,
      canManageReminders: manager,
    };
  }

  async getRoomCalendarCapabilities(): Promise<
    CalendarRoomCapabilities | undefined
  > {
    return this.capabilities;
  }

  private recovered = false;

  recoverService(): void {
    this.recovered = true;
  }

  async createEvent(
    calendarId: CalendarId,
    input: Parameters<InMemoryCalendarRepository['createEvent']>[1],
  ) {
    window.__syntheticEventCreateCount =
      (window.__syntheticEventCreateCount ?? 0) + 1;
    const created = await super.createEvent(calendarId, input);
    if (
      new URLSearchParams(window.location.search).get(
        'delay-calendar-refresh',
      ) === '1' &&
      !this.pendingCalendarRefresh
    ) {
      this.pendingCalendarRefresh = new Promise<void>((resolve) => {
        this.releaseCalendarRefresh = resolve;
      });
      window.__syntheticCalendarRefreshPending = true;
      window.__finishSyntheticCalendarRefresh = () => {
        window.__syntheticCalendarRefreshPending = false;
        window.__finishSyntheticCalendarRefresh = undefined;
        this.releaseCalendarRefresh?.();
        this.releaseCalendarRefresh = undefined;
      };
    }
    return created;
  }

  async listCalendarsWithAvailability(): Promise<CalendarListWithAvailability> {
    if (this.pendingCalendarRefresh) await this.pendingCalendarRefresh;
    const state = this.readiness;
    if (
      state &&
      state !== 'personal-unavailable' &&
      !(state === 'unavailable' && this.recovered)
    ) {
      const roomAvailability =
        state === 'unconfigured'
          ? 'unconfigured'
          : state === 'unavailable'
            ? 'unavailable'
            : 'unknown';
      return {
        calendars: [],
        partialAvailability: false,
        canManageCalendarCollections: false,
        roomAvailability,
      };
    }
    const calendars = await super.listCalendars();
    return {
      calendars: calendars.map((calendar) => ({
        ...calendar,
        readOnly: !this.capabilities.canWriteEvents,
        operatorManaged: true,
      })),
      partialAvailability: state === 'personal-unavailable',
      canManageCalendarCollections: false,
      roomAvailability: 'ready' as const,
      roomCapabilities: this.capabilities,
    };
  }

  async listEventsWithAvailability(
    calendarIds: CalendarId[],
    range: CalendarTimeRange,
  ): Promise<CalendarEventListResult & { partialAvailability: boolean }> {
    return {
      events: await super.listEvents(calendarIds, range),
      diagnostics: [],
      partialAvailability: false,
    };
  }

  async listRoomReminderAlarmOptions(
    calendarId: CalendarId,
    eventId: string,
  ): Promise<CalendarRoomReminderAlarmOption[]> {
    const event = await super.getEvent(calendarId, eventId);
    const alarmTrigger = event.alarm?.trigger;
    const relativeTrigger =
      alarmTrigger && !('type' in alarmTrigger)
        ? { ...alarmTrigger, isNegative: true }
        : undefined;
    const option = {
      ...roomAlarmOption,
      eventUid: event.uid,
      alarmUid:
        event.uid === roomEvent.uid
          ? roomAlarmOption.alarmUid
          : `synthetic-room-alarm-${event.id}`,
      ...(relativeTrigger ? { trigger: relativeTrigger } : {}),
      ...(alarmTrigger && 'type' in alarmTrigger
        ? {
            supported: false,
            unavailableReason: 'absolute-trigger' as const,
            trigger: undefined,
          }
        : {}),
    };
    if (event.timing.type === 'all-day') {
      return [
        {
          ...option,
          timingType: 'all-day',
          requiresAllDaySchedule: true,
        },
      ];
    }
    return [option];
  }

  async listRoomReminderRecipients(): Promise<CalendarRoomReminderRecipient[]> {
    return [...syntheticJoinedRecipients].map(([userId, displayName]) => ({
      userId,
      displayName,
    }));
  }

  async listRoomReminderConfigurations(): Promise<
    CalendarRoomReminderConfiguration[]
  > {
    return [...this.reminderConfigurations.values()];
  }

  async enableRoomReminder(
    calendarId: CalendarId,
    eventId: string,
    alarmUid: string,
    recurrenceId: string | null,
    target: CalendarRoomReminderTarget,
    allDaySchedule: CalendarRoomReminderAllDaySchedule | null,
  ): Promise<CalendarRoomReminderConfiguration> {
    const event = await super.getEvent(calendarId, eventId);
    this.reminderSaveAttempts += 1;
    window.__syntheticReminderSaveAttempts = this.reminderSaveAttempts;
    if (
      new URLSearchParams(window.location.search).get('fail-first-reminder') ===
        '1' &&
      this.reminderSaveAttempts === 1
    ) {
      throw new Error('Synthetic reminder save failure');
    }
    const expectedAlarmUid =
      event.uid === roomEvent.uid
        ? roomAlarmOption.alarmUid
        : `synthetic-room-alarm-${event.id}`;
    if (
      !this.manager ||
      alarmUid !== expectedAlarmUid ||
      recurrenceId !== roomAlarmOption.recurrenceId
    ) {
      throw new Error('Synthetic room reminder is unavailable');
    }
    if (
      target.kind === 'users' &&
      target.userIds.some((userId) => !syntheticJoinedRecipients.has(userId))
    ) {
      throw new Error('Synthetic recipient is no longer joined');
    }
    const configuration: CalendarRoomReminderConfiguration = {
      eventUid: event.uid,
      alarmUid,
      recurrenceId,
      target,
      allDaySchedule,
      revision: 1,
    };
    this.reminderConfigurations.set(alarmUid, configuration);
    window.__syntheticReminderSaveCount =
      (window.__syntheticReminderSaveCount ?? 0) + 1;
    window.__syntheticRoomReminderTarget = target;
    window.__syntheticRoomReminderSchedule = allDaySchedule ?? undefined;
    return configuration;
  }

  async disableRoomReminder(
    identity: CalendarRoomReminderIdentity,
  ): Promise<void> {
    if (!this.manager) {
      throw new Error('Synthetic room reminder is unavailable');
    }
    this.reminderConfigurations.delete(identity.alarmUid);
  }
}

function SyntheticCalendarRefreshDriver() {
  const invalidate = useInvalidateCalendarRepository();
  useEffect(() => {
    window.__triggerSyntheticCalendarRefresh = invalidate;
    return () => {
      window.__triggerSyntheticCalendarRefresh = undefined;
    };
  }, [invalidate]);
  return null;
}

function observeLargeCalendarRender(view: 'list' | 'month'): void {
  const selector =
    view === 'list'
      ? 'li[aria-label^="Synthetic capacity event "]'
      : '.fc-daygrid-more-link';
  const expectedMinimum = view === 'list' ? 1000 : 31;
  const getCount = () => document.querySelectorAll(selector).length;
  let completed = false;
  const observer = new MutationObserver(() => {
    if (getCount() >= expectedMinimum) finishAfterTwoFrames();
  });
  const timeout = window.setTimeout(() => {
    if (completed) return;
    completed = true;
    observer.disconnect();
    window.__largeCalendarRenderMeasurement = {
      status: 'timeout',
      populatedElementCount: getCount(),
    };
  }, 45_000);
  function finishAfterTwoFrames() {
    if (completed) return;
    completed = true;
    window.clearTimeout(timeout);
    observer.disconnect();
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const mountStart = performance
          .getEntriesByName('synthetic-large-calendar-mount-start', 'mark')
          .at(0);
        if (!mountStart) {
          window.__largeCalendarRenderMeasurement = {
            status: 'timeout',
            populatedElementCount: getCount(),
          };
          return;
        }
        const endTime = performance.now();
        performance.mark('synthetic-large-calendar-render-ready');
        window.__largeCalendarRenderMeasurement = {
          status: 'ready',
          elapsedMs: endTime - mountStart.startTime,
          populatedElementCount: getCount(),
        };
      }),
    );
  }
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  if (getCount() >= expectedMinimum) finishAfterTwoFrames();
}

async function start() {
  const query = new URLSearchParams(window.location.search);
  await i18next.use(initReactI18next).init({
    lng: query.get('lng') === 'de' ? 'de' : 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
    resources: { de: { translation: de }, en: { translation: en } },
  });
  registerDateRangeFormatter(i18next);
  setLocale(i18next.language);
  const largeCalendarMode = query.get('mode') === 'large-calendar';
  // The gallery can render both palettes without changing other browser tests.
  const theme = createTheme({
    palette: {
      mode:
        query.get('mode') === 'gallery' && query.get('theme') === 'dark'
          ? 'dark'
          : 'light',
    },
  });
  const largeCalendarRepository = largeCalendarMode
    ? createLargeCalendarRepository()
    : undefined;
  if (largeCalendarMode) {
    observeLargeCalendarRender(
      query.get('view') === 'month' ? 'month' : 'list',
    );
    performance.mark('synthetic-large-calendar-mount-start');
  }
  const fixture = (
    <I18nextProvider i18n={i18next}>
      <LocalizationProvider>
        <CalendarRepositoryProvider repository={repository}>
          <CalendarFixture largeCalendarRepository={largeCalendarRepository} />
        </CalendarRepositoryProvider>
      </LocalizationProvider>
    </I18nextProvider>
  );
  createRoot(document.getElementById('root')!).render(
    <WidgetApiMockProvider value={syntheticRoomWidgetApi}>
      {['room-manager', 'month-layout'].includes(query.get('mode') ?? '') ? (
        <CalendarMuiThemeProvider>{fixture}</CalendarMuiThemeProvider>
      ) : (
        <ThemeProvider theme={theme}>
          <CssBaseline />
          {fixture}
        </ThemeProvider>
      )}
    </WidgetApiMockProvider>,
  );
}

void start();

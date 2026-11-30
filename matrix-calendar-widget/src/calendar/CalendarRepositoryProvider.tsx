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

import { Calendar, CalendarRepository } from '@matrix-calendar-widget/calendar';
import type { WidgetApi } from '@matrix-widget-toolkit/api';
import {
  PropsWithChildren,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { STATE_EVENT_ROOM_NAME } from '../lib/matrix/model';
import { isRoomCalendarAccessChange } from './GatewayCalendarTransport';

type CalendarRepositoryContextValue = {
  repository: CalendarRepository;
  revision: number;
  invalidate: () => void;
  roomNameUpdate?: {
    repository: CalendarRepository;
    calendar: Calendar;
    widgetApiPromise: Promise<WidgetApi>;
  };
};

const CalendarRepositoryContext = createContext<
  CalendarRepositoryContextValue | undefined
>(undefined);

export function CalendarRepositoryProvider({
  children,
  repository,
  widgetApiPromise,
}: PropsWithChildren<{
  repository: CalendarRepository;
  widgetApiPromise?: Promise<WidgetApi>;
}>) {
  const [revision, setRevision] = useState(0);
  const [roomNameUpdate, setRoomNameUpdate] =
    useState<CalendarRepositoryContextValue['roomNameUpdate']>();
  useEffect(() => {
    const target = repository as CalendarRepository & {
      roomNameRefreshRoomId?: string;
      refreshRoomCalendarName?: () => Promise<Calendar>;
    };
    if (
      !widgetApiPromise ||
      !target.roomNameRefreshRoomId ||
      !target.refreshRoomCalendarName
    )
      return;
    let active = true;
    let pending = false;
    let dirty = false;
    let sequence = 0;
    let unsubscribe: () => void = () => undefined;
    const refresh = async () => {
      sequence += 1;
      if (pending) {
        dirty = true;
        return;
      }
      pending = true;
      do {
        dirty = false;
        const request = sequence;
        try {
          const calendar = await target.refreshRoomCalendarName!();
          if (active && request === sequence)
            setRoomNameUpdate({ repository, calendar, widgetApiPromise });
        } catch (error) {
          if (
            active &&
            request === sequence &&
            isRoomCalendarAccessChange(error)
          ) {
            setRevision((current) => current + 1);
          }
        }
      } while (active && dirty);
      pending = false;
    };
    void widgetApiPromise
      .then((api) => {
        if (!active) return undefined;
        const roomId = target.roomNameRefreshRoomId!;
        const subscription = api
          .observeStateEvents(STATE_EVENT_ROOM_NAME, { roomIds: [roomId] })
          .subscribe(
            (event) => {
              if (event.room_id === roomId && event.state_key === '')
                void refresh();
            },
            () => undefined,
          );
        unsubscribe = () => subscription.unsubscribe();
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [repository, widgetApiPromise]);
  const invalidate = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);
  const value = useMemo(
    () => ({
      repository,
      revision,
      invalidate,
      roomNameUpdate:
        roomNameUpdate?.widgetApiPromise === widgetApiPromise
          ? roomNameUpdate
          : undefined,
    }),
    [invalidate, repository, revision, roomNameUpdate, widgetApiPromise],
  );

  return (
    <CalendarRepositoryContext.Provider value={value}>
      {children}
    </CalendarRepositoryContext.Provider>
  );
}

function useCalendarRepositoryContext(): CalendarRepositoryContextValue {
  const value = useContext(CalendarRepositoryContext);

  if (!value) {
    throw new Error(
      'useCalendarRepository must be used inside CalendarRepositoryProvider',
    );
  }

  return value;
}

export function useCalendarRepository(): CalendarRepository {
  return useCalendarRepositoryContext().repository;
}

export function useCalendarRepositoryRevision(): number {
  return useCalendarRepositoryContext().revision;
}

export function useInvalidateCalendarRepository(): () => void {
  return useCalendarRepositoryContext().invalidate;
}

export function useRoomNameUpdate() {
  return useCalendarRepositoryContext().roomNameUpdate;
}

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

import { Calendar, CalendarId } from '@matrix-calendar-widget/calendar';
import { Box } from '@mui/material';
import i18next from 'i18next';

/** How an event surface identifies the calendar that an event belongs to. */
export type EventCalendarIdentity = {
  /** The calendar name, which is the cue that does not depend on color. */
  name: string;
  /** The configured calendar color, when it is a usable hex value. */
  color?: string;
};

/** Display a scope only when a room and personal calendar share a name. */
export function calendarDisplayName(
  calendar: Calendar,
  calendars: Calendar[],
): string {
  const ambiguous = calendars.some(
    (other) =>
      calendarNameComparisonKey(other.name) ===
        calendarNameComparisonKey(calendar.name) &&
      (other.operatorManaged === true) !== (calendar.operatorManaged === true),
  );
  if (!ambiguous) return calendar.name;
  const scope = calendar.operatorManaged
    ? i18next.t('calendarEvents.roomScope', 'Room')
    : i18next.t('calendarEvents.personalScope', 'Personal');
  return i18next.t(
    'calendarEvents.scopedCalendarName',
    '{{name}} ({{scope}})',
    {
      name: calendar.name,
      scope,
    },
  );
}

// Compare display-equivalent spellings without changing the displayed text.
// Keep ZWJ/ZWNJ: they can change emoji and script rendering.
function calendarNameComparisonKey(name: string): string {
  return name
    .replace(
      /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2063\u2066-\u2069\ufeff]/g,
      '',
    )
    .normalize('NFC');
}

/**
 * Events only need to name their calendar when there is a color to explain or
 * more than one calendar to tell apart.
 */
export function eventCalendarIdentities(
  calendars: Calendar[],
): Map<CalendarId, EventCalendarIdentity> {
  const identities = new Map<CalendarId, EventCalendarIdentity>();

  for (const calendar of calendars) {
    const color = opaqueHexColor(calendar.color);
    if (color || calendars.length > 1 || calendar.operatorManaged) {
      identities.set(calendar.id, {
        name: calendarDisplayName(calendar, calendars),
        color,
      });
    }
  }

  return identities;
}

// CalDAV servers can report #RRGGBBAA. Drop the alpha channel so that the small
// accent can't disappear.
function opaqueHexColor(color: string | undefined): string | undefined {
  return color && /^#[\da-f]{6}([\da-f]{2})?$/i.test(color)
    ? color.slice(0, 7)
    : undefined;
}

/**
 * Decorative color dot. The ring keeps any configured color, including one that
 * matches the surface, distinguishable from its background.
 */
export function CalendarColorDot({
  color,
  ringColor,
}: {
  color: string;
  ringColor: string;
}) {
  return (
    <Box
      aria-hidden
      component="span"
      data-testid="calendar-color-dot"
      sx={{
        backgroundColor: color,
        borderRadius: '50%',
        boxShadow: `0 0 0 1px ${ringColor}`,
        display: 'inline-block',
        flexShrink: 0,
        height: 8,
        width: 8,
      }}
    />
  );
}

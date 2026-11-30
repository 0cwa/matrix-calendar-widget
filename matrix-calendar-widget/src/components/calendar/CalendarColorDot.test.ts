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
  calendarDisplayName,
  eventCalendarIdentities,
} from './CalendarColorDot';

describe('calendar display identity', () => {
  const room = { id: 'room', name: 'Café 🌍', operatorManaged: true };
  const personal = { id: 'personal', name: 'Café 🌍' };
  it('labels room and personal calendars only when their names collide', () => {
    expect(calendarDisplayName(room, [room, personal])).toBe('Café 🌍 (Room)');
    expect(calendarDisplayName(personal, [room, personal])).toBe(
      'Café 🌍 (Personal)',
    );
    expect(calendarDisplayName(room, [room])).toBe('Café 🌍');
  });
  it('shows the room identity even when it has no color', () => {
    expect(eventCalendarIdentities([room]).get('room')).toEqual({
      name: 'Café 🌍',
      color: undefined,
    });
  });
});

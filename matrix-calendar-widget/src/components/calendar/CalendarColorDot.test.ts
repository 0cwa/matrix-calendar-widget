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
  it('disambiguates canonically equivalent names and invisible separators without altering text', () => {
    const decomposed = { id: 'personal', name: 'Cafe\u0301 🌍' };
    expect(calendarDisplayName(decomposed, [room, decomposed])).toBe(
      'Cafe\u0301 🌍 (Personal)',
    );
    const separated = { id: 'personal', name: 'Café\u200b 🌍' };
    expect(calendarDisplayName(separated, [room, separated])).toBe(
      'Café\u200b 🌍 (Personal)',
    );
    const invisibleSeparator = { id: 'personal', name: 'Café\u2063 🌍' };
    expect(
      calendarDisplayName(invisibleSeparator, [room, invisibleSeparator]),
    ).toBe('Café\u2063 🌍 (Personal)');
    const splitAccent = { id: 'personal', name: 'Cafe\u200b\u0301 🌍' };
    expect(calendarDisplayName(splitAccent, [room, splitAccent])).toBe(
      'Cafe\u200b\u0301 🌍 (Personal)',
    );
    const isolated = { id: 'personal', name: '\u2068Café 🌍\u2069' };
    expect(calendarDisplayName(isolated, [room, isolated])).toBe(
      '\u2068Café 🌍\u2069 (Personal)',
    );
  });
  it('preserves meaningful joiners in comparison and displayed names', () => {
    const emojiRoom = { id: 'r', name: '👩‍💻', operatorManaged: true };
    const distinct = { id: 'p', name: '👩💻' };
    expect(calendarDisplayName(emojiRoom, [emojiRoom, distinct])).toBe('👩‍💻');
    const matching = { ...distinct, name: '👩‍💻' };
    expect(calendarDisplayName(matching, [emojiRoom, matching])).toBe(
      '👩‍💻 (Personal)',
    );
    const joined = { id: 'r', name: 'می‌خواهم', operatorManaged: true };
    const unjoined = { id: 'p', name: 'میخواهم' };
    expect(calendarDisplayName(joined, [joined, unjoined])).toBe('می‌خواهم');
    const textHeart = { id: 'r', name: '❤', operatorManaged: true };
    const emojiHeart = { id: 'p', name: '❤️' };
    expect(calendarDisplayName(textHeart, [textHeart, emojiHeart])).toBe('❤');
  });
  it('shows the room identity even when it has no color', () => {
    expect(eventCalendarIdentities([room]).get('room')).toEqual({
      name: 'Café 🌍',
      color: undefined,
    });
  });
});

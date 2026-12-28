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

import { DateTime } from 'luxon';
import type {
  CalendarEvent,
  CalendarEventDateTime,
  CalendarTimeRange,
} from '../model';
import type { SupportedCalendarEventRecurrenceRule } from './calendarEventOccurrenceProjection';
import {
  calendarEventFollowingTimingOverrides,
  formatSupportedCalendarEventRecurrenceRule,
  isSupportedCalendarEventFollowingTimingEdit,
  isSupportedCalendarEventOccurrenceExclusion,
  parseSupportedCalendarEventRecurrenceRule,
  projectCalendarEventOccurrenceByRecurrenceId,
  projectCalendarEventOccurrences,
} from './calendarEventOccurrenceProjection';
import {
  calendarLocalDateTimeToUnixMillis,
  calendarUnixMillisToLocalDateTime,
} from './calendarEventTimezone';

const stockholmRange: CalendarTimeRange = {
  start: '2026-10-23T00:00:00Z',
  end: '2026-11-07T00:00:00Z',
};

describe('supported series recurrence rules', () => {
  const zonedAnchor: CalendarEventDateTime = {
    type: 'date-time',
    value: { local: '2026-10-26T09:00:00', timezone: 'Europe/Stockholm' },
  };

  it.each(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const)(
    'parses the %s frequency and serializes a bounded rule',
    (frequency) => {
      const rule = {
        frequency,
        interval: 2,
        end: { type: 'count' as const, count: 5 },
      };

      expect(
        formatSupportedCalendarEventRecurrenceRule(rule, zonedAnchor),
      ).toBe(`FREQ=${frequency};INTERVAL=2;COUNT=5`);
      expect(
        parseSupportedCalendarEventRecurrenceRule(
          `FREQ=${frequency};INTERVAL=2;COUNT=5`,
          zonedAnchor,
        ),
      ).toEqual(rule);
    },
  );

  it('validates date, floating, and zoned UNTIL value kinds', () => {
    expect(
      parseSupportedCalendarEventRecurrenceRule(
        'FREQ=DAILY;UNTIL=20261231T225959Z',
        zonedAnchor,
      ),
    ).toMatchObject({ end: { type: 'until', value: '20261231T225959Z' } });
    expect(
      parseSupportedCalendarEventRecurrenceRule('FREQ=DAILY;UNTIL=20261231', {
        type: 'date',
        value: '2026-10-26',
      }),
    ).toMatchObject({ end: { type: 'until', value: '20261231' } });
    expect(
      parseSupportedCalendarEventRecurrenceRule(
        'FREQ=DAILY;UNTIL=20261231T235959',
        { type: 'floating-date-time', value: '2026-10-26T09:00:00' },
      ),
    ).toMatchObject({ end: { type: 'until', value: '20261231T235959' } });
  });

  it('parses and serializes plain weekly weekdays with a matching DTSTART', () => {
    const rule: SupportedCalendarEventRecurrenceRule = {
      frequency: 'WEEKLY',
      interval: 1,
      end: { type: 'never' },
      weekdays: ['MO', 'WE'],
    };

    expect(formatSupportedCalendarEventRecurrenceRule(rule, zonedAnchor)).toBe(
      'FREQ=WEEKLY;BYDAY=MO,WE',
    );
    expect(
      parseSupportedCalendarEventRecurrenceRule(
        'FREQ=WEEKLY;WKST=MO;BYDAY=WE,MO',
        zonedAnchor,
      ),
    ).toEqual({
      frequency: 'WEEKLY',
      interval: 1,
      end: { type: 'never' },
      weekdays: ['MO', 'WE'],
    });
  });

  it('parses and serializes an open-ended every-other-week weekday rule', () => {
    const rule: SupportedCalendarEventRecurrenceRule = {
      frequency: 'WEEKLY',
      interval: 2,
      end: { type: 'never' },
      weekdays: ['MO', 'WE'],
    };

    expect(formatSupportedCalendarEventRecurrenceRule(rule, zonedAnchor)).toBe(
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
    );
    expect(
      parseSupportedCalendarEventRecurrenceRule(
        'FREQ=WEEKLY;BYDAY=WE,MO;INTERVAL=2',
        zonedAnchor,
      ),
    ).toEqual(rule);
  });

  it.each([
    [
      'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR;COUNT=5',
      { type: 'count' as const, count: 5 },
    ],
    [
      'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR;UNTIL=20261113T080000Z',
      { type: 'until' as const, value: '20261113T080000Z' },
    ],
  ])('parses and serializes bounded weekly BYDAY rule %s', (text, end) => {
    const rule: SupportedCalendarEventRecurrenceRule = {
      frequency: 'WEEKLY',
      interval: 3,
      end,
      weekdays: ['MO', 'FR'],
    };

    expect(formatSupportedCalendarEventRecurrenceRule(rule, zonedAnchor)).toBe(
      text,
    );
    expect(
      parseSupportedCalendarEventRecurrenceRule(text, zonedAnchor),
    ).toEqual(rule);
  });

  it.each([
    {
      text: 'FREQ=MONTHLY;BYDAY=1MO',
      weekdayOrdinal: { ordinal: 1, weekday: 'MO' },
      end: { type: 'never' },
      anchor: {
        type: 'date-time',
        value: { local: '2026-10-05T09:00:00', timezone: 'Europe/Stockholm' },
      },
    },
    {
      text: 'FREQ=MONTHLY;BYDAY=2MO',
      weekdayOrdinal: { ordinal: 2, weekday: 'MO' },
      end: { type: 'never' },
      anchor: {
        type: 'date-time',
        value: { local: '2026-10-12T09:00:00', timezone: 'Europe/Stockholm' },
      },
    },
    {
      text: 'FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;COUNT=5',
      weekdayOrdinal: { ordinal: -1, weekday: 'FR' },
      end: { type: 'count', count: 5 },
      anchor: {
        type: 'date-time',
        value: { local: '2026-10-30T09:00:00', timezone: 'Europe/Stockholm' },
      },
    },
    {
      text: 'FREQ=MONTHLY;BYDAY=5MO;UNTIL=20261130T225959Z',
      weekdayOrdinal: { ordinal: 5, weekday: 'MO' },
      end: { type: 'until', value: '20261130T225959Z' },
      anchor: {
        type: 'date-time',
        value: { local: '2026-03-30T09:00:00', timezone: 'Europe/Stockholm' },
      },
    },
  ] as const)(
    'parses and serializes the bounded monthly ordinal rule $text',
    ({ text, weekdayOrdinal, end, anchor }) => {
      const rule: SupportedCalendarEventRecurrenceRule = {
        frequency: 'MONTHLY',
        interval: text.includes('INTERVAL=2') ? 2 : 1,
        end,
        weekdayOrdinal,
      };

      expect(formatSupportedCalendarEventRecurrenceRule(rule, anchor)).toBe(
        text,
      );
      expect(parseSupportedCalendarEventRecurrenceRule(text, anchor)).toEqual(
        rule,
      );
    },
  );

  it('accepts positive safe-integer weekly intervals and rejects unsafe values', () => {
    const maxSafeInterval = Number.MAX_SAFE_INTEGER;
    expect(
      parseSupportedCalendarEventRecurrenceRule(
        `FREQ=WEEKLY;INTERVAL=${maxSafeInterval};BYDAY=MO`,
        zonedAnchor,
      ),
    ).toMatchObject({ interval: maxSafeInterval, weekdays: ['MO'] });
    expect(() =>
      parseSupportedCalendarEventRecurrenceRule(
        'FREQ=WEEKLY;INTERVAL=9007199254740992;BYDAY=MO',
        zonedAnchor,
      ),
    ).toThrow('Unsupported recurrence rule');
  });

  it.each([
    'FREQ=HOURLY',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;COUNT=2;UNTIL=20261231T225959Z',
    'FREQ=DAILY;UNTIL=20261231',
    'FREQ=DAILY;UNTIL=20261231T235959',
    'FREQ=WEEKLY;BYDAY=TU,WE',
    'FREQ=WEEKLY;BYDAY=MO;WKST=SU',
    'FREQ=WEEKLY;BYDAY=1MO',
    'FREQ=WEEKLY;BYDAY=MO,XX',
    'FREQ=WEEKLY;INTERVAL=1.0;BYDAY=FR',
    'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9',
    'FREQ=WEEKLY;BYDAY=MO,MO',
    'FREQ=DAILY;BYDAY=MO',
    'FREQ=MONTHLY;BYDAY=6MO',
    'FREQ=MONTHLY;BYDAY=2MO',
    'FREQ=MONTHLY;BYDAY=-2FR',
    'FREQ=MONTHLY;BYDAY=2MO,3WE',
    'FREQ=MONTHLY;BYDAY=2MO;BYMONTHDAY=1',
    'FREQ=MONTHLY;BYDAY=2MO;WKST=MO',
    'FREQ=YEARLY;BYDAY=2MO',
  ])('rejects unsupported or anchor-incompatible rule %s', (rule) => {
    expect(() =>
      parseSupportedCalendarEventRecurrenceRule(rule, zonedAnchor),
    ).toThrow('Unsupported recurrence rule');
  });

  it('rejects invalid weekly BYDAY writes instead of dropping constraints', () => {
    expect(() =>
      formatSupportedCalendarEventRecurrenceRule(
        {
          frequency: 'DAILY',
          interval: 1,
          end: { type: 'never' },
          weekdays: ['MO', 'WE'],
        },
        zonedAnchor,
      ),
    ).toThrow('Unsupported recurrence rule');

    expect(() =>
      formatSupportedCalendarEventRecurrenceRule(
        {
          frequency: 'WEEKLY',
          interval: 3,
          end: { type: 'count', count: 0 },
          weekdays: ['MO'],
        },
        zonedAnchor,
      ),
    ).toThrow('Unsupported recurrence rule');

    expect(() =>
      formatSupportedCalendarEventRecurrenceRule(
        {
          frequency: 'WEEKLY',
          interval: 1,
          end: { type: 'never' },
          weekdayOrdinal: { ordinal: 2, weekday: 'MO' },
        },
        zonedAnchor,
      ),
    ).toThrow('Unsupported recurrence rule');
  });
});

describe('projectCalendarEventOccurrences', () => {
  it('projects DATE recurrence across viewer-local DST windows with half-open overlap', () => {
    const event: CalendarEvent = {
      id: 'multi-day-date-series',
      calendarId: 'team',
      uid: 'multi-day-date-series@example.test',
      title: 'Multi-day series',
      timing: {
        type: 'all-day',
        startDate: '2026-10-23',
        endDate: '2026-10-26',
      },
      recurrence: { rrule: 'FREQ=DAILY;COUNT=5' },
    };
    const stockholmWindows: CalendarTimeRange[] = [
      {
        start: '2026-10-24T22:00:00Z',
        end: '2026-10-25T23:00:00Z',
      },
      {
        start: '2026-10-25T23:00:00Z',
        end: '2026-10-26T23:00:00Z',
      },
    ];

    const results = stockholmWindows.map((range) =>
      projectCalendarEventOccurrences([event], range, 'Europe/Stockholm'),
    );

    expect(results.map(({ diagnostics }) => diagnostics)).toEqual([[], []]);
    expect(
      results.map(({ occurrences }) =>
        occurrences.map(({ recurrenceId }) => recurrenceId),
      ),
    ).toEqual([
      [
        { type: 'date', value: '2026-10-23' },
        { type: 'date', value: '2026-10-24' },
        { type: 'date', value: '2026-10-25' },
      ],
      [
        { type: 'date', value: '2026-10-24' },
        { type: 'date', value: '2026-10-25' },
        { type: 'date', value: '2026-10-26' },
      ],
    ]);
    expect(
      results.map(({ occurrences }) =>
        occurrences.map(({ event: occurrence }) => {
          if (occurrence.timing.type !== 'all-day') {
            throw new Error('Expected a DATE occurrence');
          }
          return [occurrence.timing.startDate, occurrence.timing.endDate];
        }),
      ),
    ).toEqual([
      [
        ['2026-10-23', '2026-10-26'],
        ['2026-10-24', '2026-10-27'],
        ['2026-10-25', '2026-10-28'],
      ],
      [
        ['2026-10-24', '2026-10-27'],
        ['2026-10-25', '2026-10-28'],
        ['2026-10-26', '2026-10-29'],
      ],
    ]);
  });

  it('projects every-other-week BYDAY rules without duplicates at local wall time', () => {
    const event = timedEvent({
      start: '2026-10-20T09:00:00',
      end: '2026-10-20T10:00:00',
      recurrence: { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH' },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-20T00:00:00Z',
        end: '2026-11-09T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    const localStarts = result.occurrences.map(({ event: occurrence }) => {
      if (occurrence.timing.type !== 'timed') {
        throw new Error('Expected a timed occurrence');
      }
      return occurrence.timing.start.local;
    });
    expect(localStarts).toEqual([
      '2026-10-20T09:00:00',
      '2026-10-22T09:00:00',
      '2026-11-03T09:00:00',
      '2026-11-05T09:00:00',
    ]);
    expect(new Set(localStarts).size).toBe(localStarts.length);
  });

  it('projects selected weekly weekdays at local wall time across DST', () => {
    const event = timedEvent({
      recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=FR,MO' },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-23T00:00:00Z',
        end: '2026-10-27T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return occurrence.timing.start.local;
      }),
    ).toEqual(['2026-10-23T09:00:00', '2026-10-26T09:00:00']);
    const startInstants = result.occurrences.map(({ event: occurrence }) => {
      if (occurrence.timing.type !== 'timed') {
        throw new Error('Expected a timed occurrence');
      }
      return calendarLocalDateTimeToUnixMillis(
        occurrence.timing.start.local,
        'Europe/Stockholm',
      );
    });
    expect(startInstants[1] - startInstants[0]).toBe(73 * 60 * 60 * 1000);
  });

  it('counts weekly BYDAY occurrences across the series and clips half-open ranges', () => {
    const event = timedEvent({
      start: '2026-03-23T09:00:00',
      end: '2026-03-23T10:00:00',
      recurrence: {
        rrule: 'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,FR;COUNT=5',
      },
    });
    const firstRange = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-22T23:00:00Z',
        end: '2026-03-27T08:00:00Z',
      },
      'Europe/Stockholm',
    );
    const followingRange = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-27T08:00:00Z',
        end: '2026-05-05T22:00:00Z',
      },
      'Europe/Stockholm',
    );
    const wholeRange = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-22T23:00:00Z',
        end: '2026-05-05T22:00:00Z',
      },
      'Europe/Stockholm',
    );
    const localStarts = wholeRange.occurrences.map(({ event: occurrence }) => {
      if (occurrence.timing.type !== 'timed') {
        throw new Error('Expected a timed occurrence');
      }
      return occurrence.timing.start.local;
    });
    const toLocalStarts = (projection: typeof wholeRange) =>
      projection.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return occurrence.timing.start.local;
      });

    expect(firstRange.diagnostics).toEqual([]);
    expect(followingRange.diagnostics).toEqual([]);
    expect(wholeRange.diagnostics).toEqual([]);
    expect(toLocalStarts(firstRange)).toEqual(['2026-03-23T09:00:00']);
    expect(toLocalStarts(followingRange)).toEqual([
      '2026-03-27T09:00:00',
      '2026-04-13T09:00:00',
      '2026-04-17T09:00:00',
      '2026-05-04T09:00:00',
    ]);
    expect(localStarts).toEqual([
      '2026-03-23T09:00:00',
      '2026-03-27T09:00:00',
      '2026-04-13T09:00:00',
      '2026-04-17T09:00:00',
      '2026-05-04T09:00:00',
    ]);
    expect(
      localStarts.map((local) =>
        new Date(
          calendarLocalDateTimeToUnixMillis(local, 'Europe/Stockholm'),
        ).toISOString(),
      ),
    ).toEqual([
      '2026-03-23T08:00:00.000Z',
      '2026-03-27T08:00:00.000Z',
      '2026-04-13T07:00:00.000Z',
      '2026-04-17T07:00:00.000Z',
      '2026-05-04T07:00:00.000Z',
    ]);
  });

  it('counts only existing fifth-weekday months for a monthly ordinal rule', () => {
    const event = timedEvent({
      start: '2026-03-30T09:00:00',
      end: '2026-03-30T10:00:00',
      recurrence: { rrule: 'FREQ=MONTHLY;BYDAY=5MO;COUNT=3' },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-01T00:00:00Z',
        end: '2026-09-01T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return occurrence.timing.start.local;
      }),
    ).toEqual([
      '2026-03-30T09:00:00',
      '2026-06-29T09:00:00',
      '2026-08-31T09:00:00',
    ]);
  });

  it('projects the last Friday of each month', () => {
    const event = timedEvent({
      id: 'last-friday',
      start: '2026-01-30T09:00:00',
      end: '2026-01-30T10:00:00',
      recurrence: { rrule: 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=4' },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-01-01T00:00:00Z',
        end: '2026-05-01T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return occurrence.timing.start.local;
      }),
    ).toEqual([
      '2026-01-30T09:00:00',
      '2026-02-27T09:00:00',
      '2026-03-27T09:00:00',
      '2026-04-24T09:00:00',
    ]);
  });

  it('retains legacy projection for ordinal rules outside editor authoring', () => {
    const monthlyMultiple = timedEvent({
      id: 'monthly-multiple-ordinal',
      start: '2026-10-12T09:00:00',
      end: '2026-10-12T10:00:00',
      recurrence: {
        rrule: 'FREQ=MONTHLY;BYDAY=2MO,3WE;COUNT=4',
      },
    });
    const yearlyOrdinal = timedEvent({
      id: 'yearly-ordinal',
      start: '2026-10-12T09:00:00',
      end: '2026-10-12T10:00:00',
      recurrence: {
        rrule: 'FREQ=YEARLY;BYMONTH=10;BYDAY=2MO;COUNT=3',
      },
    });
    const result = projectCalendarEventOccurrences(
      [monthlyMultiple, yearlyOrdinal],
      {
        start: '2026-10-01T00:00:00Z',
        end: '2029-01-01T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences
        .filter(
          ({ sourceEvent }) => sourceEvent.id === 'monthly-multiple-ordinal',
        )
        .map(({ event: occurrence }) => {
          if (occurrence.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return occurrence.timing.start.local;
        }),
    ).toEqual([
      '2026-10-12T09:00:00',
      '2026-10-21T09:00:00',
      '2026-11-09T09:00:00',
      '2026-11-18T09:00:00',
    ]);
    expect(
      result.occurrences
        .filter(({ sourceEvent }) => sourceEvent.id === 'yearly-ordinal')
        .map(({ event: occurrence }) => {
          if (occurrence.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return occurrence.timing.start.local;
        }),
    ).toEqual([
      '2026-10-12T09:00:00',
      '2027-10-11T09:00:00',
      '2028-10-09T09:00:00',
    ]);

    expect(() =>
      parseSupportedCalendarEventRecurrenceRule(
        monthlyMultiple.recurrence?.rrule,
        zoned('2026-10-12T09:00:00'),
      ),
    ).toThrow('Unsupported recurrence rule');
    expect(() =>
      parseSupportedCalendarEventRecurrenceRule(
        yearlyOrdinal.recurrence?.rrule,
        zoned('2026-10-12T09:00:00'),
      ),
    ).toThrow('Unsupported recurrence rule');
  });

  it('projects a TZID monthly ordinal through DST and includes its UTC UNTIL boundary', () => {
    const event = timedEvent({
      start: '2026-02-08T09:00:00',
      end: '2026-02-08T10:00:00',
      timezone: 'Europe/Stockholm',
      recurrence: {
        rrule: 'FREQ=MONTHLY;BYDAY=2SU;UNTIL=20260412T070000Z',
      },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-02-01T00:00:00Z',
        end: '2026-05-15T00:00:00Z',
      },
      'America/Los_Angeles',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence, recurrenceId }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return {
          local: occurrence.timing.start.local,
          timezone:
            occurrence.timing.start.type === 'zoned'
              ? occurrence.timing.start.timezone
              : undefined,
          recurrenceId,
        };
      }),
    ).toEqual([
      {
        local: '2026-02-08T09:00:00',
        timezone: 'Europe/Stockholm',
        recurrenceId: zoned('2026-02-08T09:00:00'),
      },
      {
        local: '2026-03-08T09:00:00',
        timezone: 'Europe/Stockholm',
        recurrenceId: zoned('2026-03-08T09:00:00'),
      },
      {
        local: '2026-04-12T09:00:00',
        timezone: 'Europe/Stockholm',
        recurrenceId: zoned('2026-04-12T09:00:00'),
      },
    ]);
    const instants = result.occurrences.map(({ event: occurrence }) => {
      if (occurrence.timing.type !== 'timed') {
        throw new Error('Expected a timed occurrence');
      }
      return calendarLocalDateTimeToUnixMillis(
        occurrence.timing.start.local,
        'Europe/Stockholm',
      );
    });
    expect(instants.map((instant) => new Date(instant).toISOString())).toEqual([
      '2026-02-08T08:00:00.000Z',
      '2026-03-08T08:00:00.000Z',
      '2026-04-12T07:00:00.000Z',
    ]);
    expect(instants[2] - instants[1]).toBe(
      35 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000,
    );
  });

  it('includes the UNTIL occurrence for DATE, floating, TZID, and UTC starts', () => {
    const event = (
      id: string,
      timing: CalendarEvent['timing'],
      rrule: string,
    ): CalendarEvent => ({
      id,
      calendarId: 'team',
      uid: `${id}@example.test`,
      title: 'Weekly planning',
      timing,
      recurrence: { rrule },
    });
    const cases: Array<{ label: string; event: CalendarEvent }> = [
      {
        label: 'DATE',
        event: event(
          'date-weekly',
          {
            type: 'all-day',
            startDate: '2026-10-26',
            endDate: '2026-10-27',
          },
          'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20261113',
        ),
      },
      {
        label: 'floating',
        event: event(
          'floating-weekly',
          {
            type: 'timed',
            start: { type: 'floating', local: '2026-10-26T09:00:00' },
            end: { type: 'floating', local: '2026-10-26T10:00:00' },
          },
          'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20261113T090000',
        ),
      },
      {
        label: 'TZID',
        event: event(
          'tzid-weekly',
          {
            type: 'timed',
            start: {
              type: 'zoned',
              local: '2026-10-26T09:00:00',
              timezone: 'Europe/Stockholm',
            },
            end: {
              type: 'zoned',
              local: '2026-10-26T10:00:00',
              timezone: 'Europe/Stockholm',
            },
          },
          'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20261113T080000Z',
        ),
      },
      {
        label: 'UTC',
        event: event(
          'utc-weekly',
          {
            type: 'timed',
            start: {
              type: 'zoned',
              local: '2026-10-26T09:00:00',
              timezone: 'UTC',
            },
            end: {
              type: 'zoned',
              local: '2026-10-26T10:00:00',
              timezone: 'UTC',
            },
          },
          'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20261113T090000Z',
        ),
      },
    ];
    const range = {
      start: '2026-10-25T00:00:00Z',
      end: '2026-11-14T00:00:00Z',
    };

    for (const { label, event: sourceEvent } of cases) {
      const result = projectCalendarEventOccurrences(
        [sourceEvent],
        range,
        'Europe/Stockholm',
      );
      const starts = result.occurrences.map(({ event: occurrence }) =>
        occurrence.timing.type === 'all-day'
          ? occurrence.timing.startDate
          : occurrence.timing.start.type === 'floating'
            ? occurrence.timing.start.local
            : occurrence.timing.start.local,
      );

      expect(result.diagnostics).toEqual([]);
      expect(starts).toEqual(
        label === 'DATE'
          ? ['2026-10-26', '2026-10-30', '2026-11-09', '2026-11-13']
          : [
              '2026-10-26T09:00:00',
              '2026-10-30T09:00:00',
              '2026-11-09T09:00:00',
              '2026-11-13T09:00:00',
            ],
      );
    }
  });

  it.each(['MONTHLY', 'YEARLY'] as const)(
    'continues projecting plain %s BYDAY rules',
    (frequency) => {
      const event = timedEvent({
        recurrence: { rrule: `FREQ=${frequency};BYDAY=FR` },
      });

      const result = projectCalendarEventOccurrences(
        [event],
        stockholmRange,
        'Europe/Stockholm',
      );

      expect(result.diagnostics).toEqual([]);
      expect(
        result.occurrences.map(({ event: occurrence }) => {
          if (occurrence.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return occurrence.timing.start.local;
        }),
      ).toEqual([
        '2026-10-23T09:00:00',
        '2026-10-30T09:00:00',
        '2026-11-06T09:00:00',
      ]);
    },
  );

  it.each([
    'FREQ=WEEKLY;BYDAY=MO,FR;WKST=SU',
    'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9',
    'FREQ=WEEKLY;BYDAY=1FR',
    'FREQ=WEEKLY;BYDAY=MO,XX',
    'FREQ=WEEKLY;INTERVAL=1.0;BYDAY=FR',
    'FREQ=WEEKLY;BYDAY=MO,WE',
    'FREQ=WEEKLY;BYDAY=MO,FR;X-UNSUPPORTED=1',
  ])(
    'keeps unsupported weekly BYDAY data opaque and unchanged: %s',
    (rrule) => {
      const event = timedEvent({ recurrence: { rrule } });
      const original = structuredClone(event);

      const result = projectCalendarEventOccurrences(
        [event],
        stockholmRange,
        'Europe/Stockholm',
      );

      expect(result.occurrences).toEqual([]);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0].sourceEvent).toBe(event);
      expect(event).toEqual(original);
    },
  );

  it('keeps RRULE, RDATE, EXDATE, moved overrides, and cancellation identities distinct', () => {
    const event = timedEvent({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=4',
        rdates: [zoned('2026-11-02T09:00:00')],
        exdates: [zoned('2026-11-06T09:00:00')],
        overrides: [
          {
            recurrenceId: zoned('2026-10-30T09:00:00'),
            status: 'tentative',
            timing: {
              type: 'end',
              start: zoned('2026-10-31T11:00:00'),
              end: zoned('2026-10-31T12:00:00'),
            },
          },
          {
            recurrenceId: zoned('2026-11-13T09:00:00'),
            status: 'cancelled',
          },
        ],
      },
    });
    const original = structuredClone(event);

    const result = projectCalendarEventOccurrences(
      [event],
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) =>
        occurrence.timing.type === 'timed'
          ? occurrence.timing.start.local
          : occurrence.timing.startDate,
      ),
    ).toEqual(
      expect.arrayContaining([
        '2026-10-23T09:00:00',
        '2026-10-31T11:00:00',
        '2026-11-02T09:00:00',
      ]),
    );
    expect(result.occurrences).toHaveLength(3);
    expect(
      new Set(result.occurrences.map(({ event: item }) => item.id)).size,
    ).toBe(3);
    expect(
      result.occurrences.every(({ sourceEvent }) => sourceEvent === event),
    ).toBe(true);
    const movedOccurrence = result.occurrences.find(({ recurrenceIdentity }) =>
      recurrenceIdentity?.includes('2026-10-30T09:00:00'),
    );
    expect(movedOccurrence).toBeDefined();
    expect(movedOccurrence?.event.id).not.toBe(event.id);
    expect(movedOccurrence?.event.status).toBe('tentative');
    expect(movedOccurrence?.recurrenceId).toEqual(zoned('2026-10-30T09:00:00'));
    expect(
      isSupportedCalendarEventOccurrenceExclusion(
        event,
        zoned('2026-10-30T09:00:00'),
      ),
    ).toBe(true);

    const skippedMovedInstance = projectCalendarEventOccurrences(
      [
        {
          ...event,
          recurrence: {
            ...event.recurrence,
            exdates: [
              ...(event.recurrence?.exdates ?? []),
              zoned('2026-10-30T09:00:00'),
            ],
          },
        },
      ],
      stockholmRange,
      'Europe/Stockholm',
    );
    expect(
      skippedMovedInstance.occurrences.some(
        ({ recurrenceId }) =>
          recurrenceId?.type === 'date-time' &&
          recurrenceId.value.local === '2026-10-30T09:00:00',
      ),
    ).toBe(false);
    expect(event).toEqual(original);
  });

  it('projects a DATE-TIME RDATE with a TZID different from DTSTART', () => {
    const rdate: CalendarEventDateTime = {
      type: 'date-time',
      value: {
        local: '2026-10-30T09:00:00',
        timezone: 'America/New_York',
      },
    };
    const event = timedEvent({
      recurrence: {
        rrule: 'FREQ=WEEKLY;COUNT=2',
        rdates: [rdate],
      },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-30T12:00:00Z',
        end: '2026-10-30T15:00:00Z',
      },
      'UTC',
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0].recurrenceId).toEqual(rdate);
    expect(result.occurrences[0].event.timing).toMatchObject({
      start: {
        type: 'zoned',
        local: '2026-10-30T09:00:00',
        timezone: 'America/New_York',
      },
    });
  });

  it('keeps an override moved into the range when its original recurrence identity is outside it', () => {
    const event = timedEvent({
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=3',
        overrides: [
          {
            recurrenceId: zoned('2026-10-01T09:00:00'),
            timing: {
              type: 'end',
              start: zoned('2026-10-30T12:00:00'),
              end: zoned('2026-10-30T13:00:00'),
            },
          },
        ],
      },
    });

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-30T00:00:00Z',
        end: '2026-10-31T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0].event.timing).toMatchObject({
      start: { local: '2026-10-30T12:00:00' },
    });
    expect(result.occurrences[0].recurrenceIdentity).toContain(
      '2026-10-01T09:00:00',
    );
  });

  it('uses exact half-open overlap for timed and all-day events', () => {
    const result = projectCalendarEventOccurrences(
      [
        timedEvent({
          id: 'ending-at-start',
          start: '2026-10-01T09:00:00',
          end: '2026-10-01T10:00:00',
        }),
        timedEvent({
          id: 'starting-at-end',
          start: '2026-10-01T12:00:00',
          end: '2026-10-01T13:00:00',
        }),
        timedEvent({
          id: 'overlapping',
          start: '2026-10-01T09:59:00',
          end: '2026-10-01T10:01:00',
        }),
        {
          id: 'all-day-boundary',
          calendarId: 'team',
          uid: 'all-day-boundary@example.test',
          title: 'All day boundary',
          timing: {
            type: 'all-day',
            startDate: '2026-10-01',
            endDate: '2026-10-02',
          },
        },
      ],
      {
        start: '2026-10-01T08:00:00Z',
        end: '2026-10-01T10:00:00Z',
      },
      'UTC',
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.occurrences.map(({ sourceEvent }) => sourceEvent.id)).toEqual(
      ['overlapping', 'all-day-boundary'],
    );
  });

  it('interprets floating occurrences in the viewer zone and clips at its exact end', () => {
    const event: CalendarEvent = {
      id: 'floating',
      calendarId: 'team',
      uid: 'floating@example.test',
      title: 'Floating event',
      timing: {
        type: 'timed',
        start: { type: 'floating', local: '2026-10-01T09:00:00' },
        end: { type: 'floating', local: '2026-10-01T10:00:00' },
      },
    };

    expect(
      projectCalendarEventOccurrences(
        [event],
        {
          start: '2026-10-01T16:00:00Z',
          end: '2026-10-01T17:00:00Z',
        },
        'America/Los_Angeles',
      ).occurrences,
    ).toHaveLength(1);
    expect(
      projectCalendarEventOccurrences(
        [event],
        {
          start: '2026-10-01T17:00:00Z',
          end: '2026-10-01T18:00:00Z',
        },
        'America/Los_Angeles',
      ).occurrences,
    ).toHaveLength(0);
  });

  it('keeps floating RRULE wall time in the viewer zone across a DST change', () => {
    const event: CalendarEvent = {
      id: 'floating-daily',
      calendarId: 'team',
      uid: 'floating-daily@example.test',
      title: 'Floating daily event',
      timing: {
        type: 'timed',
        start: { type: 'floating', local: '2026-03-28T09:00:00' },
        end: { type: 'floating', local: '2026-03-28T10:00:00' },
      },
      recurrence: { rrule: 'FREQ=DAILY;COUNT=3' },
    };

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-28T00:00:00Z',
        end: '2026-03-31T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected a timed occurrence');
        }
        return [occurrence.timing.start.local, occurrence.timing.end.local];
      }),
    ).toEqual([
      ['2026-03-28T09:00:00', '2026-03-28T10:00:00'],
      ['2026-03-29T09:00:00', '2026-03-29T10:00:00'],
      ['2026-03-30T09:00:00', '2026-03-30T10:00:00'],
    ]);
  });

  it('accepts minute-precision local values and matches second-precision recurrence exceptions', () => {
    const event: CalendarEvent = {
      id: 'minute-precision',
      calendarId: 'team',
      uid: 'minute-precision@example.test',
      title: 'Minute precision',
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
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=2',
        exdates: [zoned('2026-10-24T09:00:00')],
      },
    };

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-23T00:00:00Z',
        end: '2026-10-26T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.occurrences).toHaveLength(1);
    expect(result.occurrences[0].event.timing).toMatchObject({
      start: { local: '2026-10-23T09:00:00' },
    });
  });

  it('keeps explicit DTEND exact while RFC day and hour duration units follow DST rules', () => {
    const event = timedEvent({
      id: 'dst-series',
      start: '2026-03-27T01:30:00',
      end: '2026-03-27T03:30:00',
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=3',
        rdates: [
          {
            type: 'period',
            timing: {
              type: 'duration',
              start: zoned('2026-03-28T12:00:00'),
              duration: duration({ days: 1 }),
            },
          },
          {
            type: 'period',
            timing: {
              type: 'duration',
              start: zoned('2026-03-28T13:00:00'),
              duration: duration({ hours: 24 }),
            },
          },
        ],
      },
    });
    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-28T00:00:00Z',
        end: '2026-03-30T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    const eventsByStart = new Map(
      result.occurrences.map(({ event: occurrence }) => {
        if (occurrence.timing.type !== 'timed') {
          throw new Error('Expected timed occurrence');
        }
        return [occurrence.timing.start.local, occurrence.timing];
      }),
    );

    expect(eventsByStart.get('2026-03-29T01:30:00')?.end.local).toBe(
      '2026-03-29T04:30:00',
    );
    expect(eventsByStart.get('2026-03-28T12:00:00')?.end.local).toBe(
      '2026-03-29T12:00:00',
    );
    expect(eventsByStart.get('2026-03-28T13:00:00')?.end.local).toBe(
      '2026-03-29T14:00:00',
    );

    const nominalStart = DateTime.fromISO('2026-03-28T12:00:00', {
      zone: 'Europe/Stockholm',
    });
    const nominalEnd = DateTime.fromISO('2026-03-29T12:00:00', {
      zone: 'Europe/Stockholm',
    });
    const exactStart = DateTime.fromISO('2026-03-28T13:00:00', {
      zone: 'Europe/Stockholm',
    });
    const exactEnd = DateTime.fromISO('2026-03-29T14:00:00', {
      zone: 'Europe/Stockholm',
    });
    expect(nominalEnd.diff(nominalStart, 'hours').hours).toBe(23);
    expect(exactEnd.diff(exactStart, 'hours').hours).toBe(24);
  });

  it('uses pinned IANA rules for named-zone recurrence across an Inuvik transition', () => {
    const event: CalendarEvent = {
      id: 'inuvik',
      calendarId: 'team',
      uid: 'inuvik@example.test',
      title: 'Inuvik planning',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-03-06T09:00:00',
          timezone: 'America/Inuvik',
        },
        end: {
          type: 'zoned',
          local: '2026-03-06T10:00:00',
          timezone: 'America/Inuvik',
        },
      },
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    };

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-06T00:00:00Z',
        end: '2026-03-10T00:00:00Z',
      },
      'America/Inuvik',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) =>
        occurrence.timing.type === 'timed'
          ? occurrence.timing.start.local
          : undefined,
      ),
    ).toEqual([
      '2026-03-06T09:00:00',
      '2026-03-07T09:00:00',
      '2026-03-08T09:00:00',
      '2026-03-09T09:00:00',
    ]);
    expect(
      new Date(
        calendarLocalDateTimeToUnixMillis(
          '2026-03-08T09:00:00',
          'America/Inuvik',
        ),
      ).toISOString(),
    ).toBe('2026-03-08T15:00:00.000Z');
  });

  it('keeps named-zone recurrence wall time across a 30-minute DST transition', () => {
    const event: CalendarEvent = {
      id: 'lord-howe',
      calendarId: 'team',
      uid: 'lord-howe@example.test',
      title: 'Lord Howe planning',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-02T09:00:00',
          timezone: 'Australia/Lord_Howe',
        },
        end: {
          type: 'zoned',
          local: '2026-10-02T10:00:00',
          timezone: 'Australia/Lord_Howe',
        },
      },
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    };

    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-10-01T00:00:00Z',
        end: '2026-10-06T00:00:00Z',
      },
      'Australia/Lord_Howe',
    );

    expect(result.diagnostics).toEqual([]);
    const starts = result.occurrences.map(({ event: occurrence }) => {
      if (occurrence.timing.type !== 'timed') {
        throw new Error('Expected a timed occurrence');
      }
      return occurrence.timing.start.local;
    });
    expect(starts).toEqual([
      '2026-10-02T09:00:00',
      '2026-10-03T09:00:00',
      '2026-10-04T09:00:00',
      '2026-10-05T09:00:00',
    ]);

    const instants = starts.map((local) =>
      calendarLocalDateTimeToUnixMillis(local, 'Australia/Lord_Howe'),
    );
    expect(instants[1] - instants[0]).toBe(24 * 60 * 60 * 1000);
    expect(instants[2] - instants[1]).toBe(23.5 * 60 * 60 * 1000);
    expect(instants[3] - instants[2]).toBe(24 * 60 * 60 * 1000);
  });

  it('splits named-zone recurrence across viewer-local days', () => {
    const event = timedEvent({
      id: 'cross-zone-dst',
      start: '2026-03-28T09:00:00',
      end: '2026-03-28T10:00:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=3' },
    });
    const viewerDayWindows: CalendarTimeRange[] = [
      {
        start: '2026-03-28T07:00:00Z',
        end: '2026-03-29T07:00:00Z',
      },
      {
        start: '2026-03-29T07:00:00Z',
        end: '2026-03-30T07:00:00Z',
      },
    ];

    const results = viewerDayWindows.map((range) =>
      projectCalendarEventOccurrences([event], range, 'America/Los_Angeles'),
    );

    expect(results.map(({ diagnostics }) => diagnostics)).toEqual([[], []]);
    expect(results[0].occurrences).toHaveLength(1);
    expect(results[1].occurrences).toHaveLength(1);

    const starts = results.flatMap(({ occurrences }) =>
      occurrences.map(({ event: occurrence }) => {
        if (
          occurrence.timing.type !== 'timed' ||
          occurrence.timing.start.type !== 'zoned'
        ) {
          throw new Error('Expected a named-zone timed occurrence');
        }
        return occurrence.timing.start;
      }),
    );

    expect(starts).toEqual([
      {
        type: 'zoned',
        local: '2026-03-28T09:00:00',
        timezone: 'Europe/Stockholm',
      },
      {
        type: 'zoned',
        local: '2026-03-29T09:00:00',
        timezone: 'Europe/Stockholm',
      },
    ]);
    expect(
      starts.map(({ local, timezone }) =>
        new Date(
          calendarLocalDateTimeToUnixMillis(local, timezone),
        ).toISOString(),
      ),
    ).toEqual(['2026-03-28T08:00:00.000Z', '2026-03-29T07:00:00.000Z']);
  });

  it.each([
    {
      timezone: 'America/Chicago',
      viewer: 'America/Phoenix',
      firstDate: '2026-10-25',
      secondDate: '2026-11-01',
      start: '01:30:00',
      end: '01:45:00',
      boundary: '2026-11-01T07:00:00Z',
    },
    {
      timezone: 'Australia/Lord_Howe',
      viewer: 'Asia/Tokyo',
      firstDate: '2026-03-29',
      secondDate: '2026-04-05',
      start: '01:40:00',
      end: '01:50:00',
      boundary: '2026-04-04T15:00:00Z',
    },
  ])(
    'keeps the first occurrence of a repeated $timezone time before midnight in $viewer',
    ({ timezone, viewer, firstDate, secondDate, start, end, boundary }) => {
      const event = timedEvent({
        start: `${firstDate}T${start}`,
        end: `${firstDate}T${end}`,
        timezone,
        recurrence: { rrule: 'FREQ=WEEKLY;COUNT=2' },
      });
      const midnight = DateTime.fromISO(boundary, { zone: 'UTC' });
      const previousDay = projectCalendarEventOccurrences(
        [event],
        { start: midnight.minus({ days: 1 }).toISO()!, end: boundary },
        viewer,
      );
      const nextDay = projectCalendarEventOccurrences(
        [event],
        { start: boundary, end: midnight.plus({ days: 1 }).toISO()! },
        viewer,
      );

      expect(previousDay.diagnostics).toEqual([]);
      expect(
        previousDay.occurrences.map(({ recurrenceId }) => recurrenceId),
      ).toEqual([
        {
          type: 'date-time',
          value: { local: `${secondDate}T${start}`, timezone },
        },
      ]);
      expect(nextDay).toEqual({ occurrences: [], diagnostics: [] });
    },
  );

  it('does not expand the rest of the first pass for a query wholly in the second pass', () => {
    const event = timedEvent({
      start: '2026-10-25T01:55:00',
      end: '2026-10-25T02:05:00',
      timezone: 'America/Chicago',
      recurrence: { rrule: 'FREQ=WEEKLY;COUNT=2' },
    });

    // The occurrence ends at 01:05 on the second pass. Its ambiguous end
    // must not cause a timing diagnostic for this later window.
    expect(
      projectCalendarEventOccurrences(
        [event],
        { start: '2026-11-01T07:20:00Z', end: '2026-11-01T07:30:00Z' },
        'America/Phoenix',
      ),
    ).toEqual({ occurrences: [], diagnostics: [] });
  });

  it('omits RRULE gap instances without consuming COUNT and resolves overlaps to the first instant', () => {
    const event = timedEvent({
      id: 'stockholm-gap',
      start: '2026-03-28T02:30:00',
      end: '2026-03-28T03:30:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    });
    const result = projectCalendarEventOccurrences(
      [event],
      {
        start: '2026-03-27T00:00:00Z',
        end: '2026-04-03T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(result.diagnostics).toEqual([]);
    expect(
      result.occurrences.map(({ event: occurrence }) =>
        occurrence.timing.type === 'timed'
          ? occurrence.timing.start.local
          : undefined,
      ),
    ).toEqual([
      '2026-03-28T02:30:00',
      '2026-03-30T02:30:00',
      '2026-03-31T02:30:00',
      '2026-04-01T02:30:00',
    ]);
    expect(
      new Date(
        calendarLocalDateTimeToUnixMillis(
          '2026-10-25T02:30:00',
          'Europe/Stockholm',
        ),
      ).toISOString(),
    ).toBe('2026-10-25T00:30:00.000Z');
    expect(
      calendarUnixMillisToLocalDateTime(
        Date.parse('2026-10-25T01:30:00Z'),
        'Europe/Stockholm',
      ),
    ).toBe('2026-10-25T02:30:00');
    expect(
      new Date(
        calendarLocalDateTimeToUnixMillis(
          '2026-03-29T02:30:00',
          'Europe/Stockholm',
        ),
      ).toISOString(),
    ).toBe('2026-03-29T01:30:00.000Z');
  });

  it('rejects malformed COUNT and calendar-invalid DATE UNTIL values', () => {
    const malformedCount = timedEvent({
      id: 'malformed-count',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=0x10' },
    });
    const malformedUntil: CalendarEvent = {
      id: 'malformed-until',
      calendarId: 'team',
      uid: 'malformed-until@example.test',
      title: 'Malformed until',
      timing: {
        type: 'all-day',
        startDate: '2026-09-01',
        endDate: '2026-09-02',
      },
      recurrence: { rrule: 'FREQ=DAILY;UNTIL=20260932' },
    };

    const result = projectCalendarEventOccurrences(
      [malformedCount, malformedUntil],
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.occurrences).toEqual([]);
    expect(result.diagnostics).toEqual([
      { sourceEvent: malformedCount, reason: 'invalid-recurrence' },
      { sourceEvent: malformedUntil, reason: 'invalid-recurrence' },
    ]);
  });

  it('rejects RRULE BY values outside the supported ranges with diagnostics', () => {
    const malformed = ['BYHOUR=99', 'BYMONTH=13', 'BYSECOND=61'].map((byPart) =>
      timedEvent({
        id: `malformed-${byPart.toLowerCase()}`,
        recurrence: { rrule: `FREQ=DAILY;${byPart}` },
      }),
    );

    const result = projectCalendarEventOccurrences(
      malformed,
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.occurrences).toEqual([]);
    expect(result.diagnostics).toEqual(
      malformed.map((sourceEvent) => ({
        sourceEvent,
        reason: 'invalid-recurrence',
      })),
    );
  });

  it('enforces BY-part lexical grammar while accepting valid hours and signed month days', () => {
    const malformed = ['BYHOUR=+9', 'BYHOUR=0009'].map((byPart) =>
      timedEvent({
        id: `malformed-${byPart.toLowerCase()}`,
        recurrence: { rrule: `FREQ=DAILY;COUNT=2;${byPart}` },
      }),
    );
    const invalidResult = projectCalendarEventOccurrences(
      malformed,
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(invalidResult.occurrences).toEqual([]);
    expect(invalidResult.diagnostics).toEqual(
      malformed.map((sourceEvent) => ({
        sourceEvent,
        reason: 'invalid-recurrence',
      })),
    );

    const valid = [
      timedEvent({
        id: 'hour-single-digit',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=2;BYHOUR=9' },
      }),
      timedEvent({
        id: 'hour-zero-padded',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=2;BYHOUR=09' },
      }),
      timedEvent({
        id: 'last-day-of-month',
        start: '2026-10-31T09:00:00',
        end: '2026-10-31T10:00:00',
        recurrence: { rrule: 'FREQ=MONTHLY;COUNT=2;BYMONTHDAY=-1' },
      }),
    ];
    const validResult = projectCalendarEventOccurrences(
      valid,
      {
        start: '2026-10-23T00:00:00Z',
        end: '2026-12-01T00:00:00Z',
      },
      'Europe/Stockholm',
    );

    expect(validResult.diagnostics).toEqual([]);
    expect(
      validResult.occurrences
        .filter(({ sourceEvent }) => sourceEvent.id === 'hour-single-digit')
        .map(({ event }) => {
          if (event.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return event.timing.start.local;
        }),
    ).toEqual(['2026-10-23T09:00:00', '2026-10-24T09:00:00']);
    expect(
      validResult.occurrences
        .filter(({ sourceEvent }) => sourceEvent.id === 'hour-zero-padded')
        .map(({ event }) => {
          if (event.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return event.timing.start.local;
        }),
    ).toEqual(['2026-10-23T09:00:00', '2026-10-24T09:00:00']);
    expect(
      validResult.occurrences
        .filter(({ sourceEvent }) => sourceEvent.id === 'last-day-of-month')
        .map(({ event }) => {
          if (event.timing.type !== 'timed') {
            throw new Error('Expected a timed occurrence');
          }
          return event.timing.start.local;
        }),
    ).toEqual(['2026-10-31T09:00:00', '2026-11-30T09:00:00']);
  });

  it('reports RFC-valid leap-second BYSECOND=60 as unsupported without changing the source', () => {
    const event = timedEvent({
      id: 'leap-second',
      recurrence: { rrule: 'FREQ=DAILY;BYSECOND=60' },
    });
    const original = structuredClone(event);

    const result = projectCalendarEventOccurrences(
      [event],
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.occurrences).toEqual([]);
    expect(result.diagnostics).toEqual([
      { sourceEvent: event, reason: 'unsupported-recurrence' },
    ]);
    expect(event).toEqual(original);
  });

  it('diagnoses oversized recurrence arrays before traversing their members', () => {
    const blocked = <T>(items: T[]) =>
      new Proxy(items, {
        get(target, property, receiver) {
          if (property === Symbol.iterator || property === 'map') {
            throw new Error('oversized recurrence array was traversed');
          }
          return Reflect.get(target, property, receiver);
        },
      });
    const recurrence = {
      rdates: blocked(
        Array.from({ length: 2_000 }, () => zoned('2026-11-01T09:00:00')),
      ),
      exdates: blocked(
        Array.from({ length: 2_000 }, () => zoned('2026-11-02T09:00:00')),
      ),
      overrides: blocked(
        Array.from({ length: 97 }, () => ({
          recurrenceId: zoned('2026-11-03T09:00:00'),
          status: 'cancelled' as const,
        })),
      ),
    };
    const event = timedEvent({
      id: 'oversized-rdates',
      recurrence,
    });

    const result = projectCalendarEventOccurrences(
      [event],
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.occurrences).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].sourceEvent).toBe(event);
    expect(result.diagnostics[0].reason).toBe('recurrence-input-limit');
  });

  it('keeps unsupported range overrides and malformed rules opaque with diagnostics', () => {
    const unsupported = timedEvent({
      id: 'this-and-future',
      recurrence: { rrule: 'FREQ=WEEKLY' },
      unsupportedRecurrence: 'range-this-and-future',
    });
    const malformed = timedEvent({
      id: 'malformed',
      recurrence: { rrule: 'FREQ=DAILY;RSCALE=GREGORIAN' },
    });
    const divergentTimezone = timedEvent({
      id: 'divergent-timezone',
      start: '2026-10-25T03:15:00',
      end: '2026-10-25T03:45:00',
      unsupportedTimezone: true,
    });
    const unsupportedTimezone: CalendarEvent = {
      id: 'unsupported-timezone',
      calendarId: 'team',
      uid: 'unsupported-timezone@example.test',
      title: 'Unsupported timezone',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-23T09:00:00',
          timezone: 'Custom/Unbundled',
        },
        end: {
          type: 'zoned',
          local: '2026-10-23T10:00:00',
          timezone: 'Custom/Unbundled',
        },
      },
    };

    const result = projectCalendarEventOccurrences(
      [unsupported, malformed, unsupportedTimezone, divergentTimezone],
      stockholmRange,
      'Europe/Stockholm',
    );

    expect(result.occurrences).toEqual([]);
    expect(result.diagnostics).toEqual([
      { sourceEvent: unsupported, reason: 'invalid-recurrence' },
      { sourceEvent: malformed, reason: 'invalid-recurrence' },
      { sourceEvent: unsupportedTimezone, reason: 'unsupported-timezone' },
      { sourceEvent: divergentTimezone, reason: 'unsupported-timezone' },
    ]);
    expect(
      isSupportedCalendarEventOccurrenceExclusion(
        unsupported,
        zoned('2026-10-30T09:00:00'),
      ),
    ).toBe(false);
    expect(
      isSupportedCalendarEventOccurrenceExclusion(
        malformed,
        zoned('2026-10-30T09:00:00'),
      ),
    ).toBe(false);
  });

  it('reprojects a selected recurrence identity from the latest source', () => {
    const recurrenceId = zoned('2026-10-02T09:00:00');
    const original = timedEvent({
      start: '2026-10-01T09:00:00',
      end: '2026-10-01T10:00:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    });
    const latest: CalendarEvent = {
      ...original,
      title: 'Latest series title',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-01T09:00:00',
          timezone: 'Europe/Stockholm',
        },
        end: {
          type: 'zoned',
          local: '2026-10-01T10:30:00',
          timezone: 'Europe/Stockholm',
        },
      },
    };

    const projected = projectCalendarEventOccurrenceByRecurrenceId(
      latest,
      recurrenceId,
      'Europe/Stockholm',
    );
    expect(projected?.event).toMatchObject({
      title: 'Latest series title',
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-02T09:00:00',
          timezone: 'Europe/Stockholm',
        },
        end: {
          type: 'zoned',
          local: '2026-10-02T10:30:00',
          timezone: 'Europe/Stockholm',
        },
      },
    });
    expect(projected?.recurrenceId).toEqual(recurrenceId);

    const moved = projectCalendarEventOccurrenceByRecurrenceId(
      {
        ...latest,
        recurrence: {
          ...latest.recurrence,
          overrides: [
            {
              recurrenceId,
              timing: {
                type: 'end',
                start: zoned('2026-10-02T11:00:00'),
                end: zoned('2026-10-02T12:00:00'),
              },
            },
          ],
        },
      },
      recurrenceId,
      'Europe/Stockholm',
    );
    expect(moved?.event.timing).toEqual({
      type: 'timed',
      start: {
        type: 'zoned',
        local: '2026-10-02T11:00:00',
        timezone: 'Europe/Stockholm',
      },
      end: {
        type: 'zoned',
        local: '2026-10-02T12:00:00',
        timezone: 'Europe/Stockholm',
      },
    });

    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        {
          ...latest,
          recurrence: { ...latest.recurrence, exdates: [recurrenceId] },
        },
        recurrenceId,
        'Europe/Stockholm',
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        {
          ...latest,
          recurrence: {
            ...latest.recurrence,
            overrides: [{ recurrenceId, status: 'cancelled' }],
          },
        },
        recurrenceId,
        'Europe/Stockholm',
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        {
          ...latest,
          recurrence: {
            ...latest.recurrence,
            overrides: [
              {
                recurrenceId: zoned('2026-10-20T09:00:00'),
                timing: {
                  type: 'end',
                  start: zoned('2026-10-20T11:00:00'),
                  end: zoned('2026-10-20T12:00:00'),
                },
              },
            ],
          },
        },
        zoned('2026-10-20T09:00:00'),
        'Europe/Stockholm',
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        { ...latest, unsupportedTimezone: true },
        recurrenceId,
        'Europe/Stockholm',
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        { ...latest, status: 'cancelled' },
        recurrenceId,
        'Europe/Stockholm',
      ),
    ).toBeUndefined();
  });
});

describe('bounded following timing edits', () => {
  const viewerTimezone = 'Europe/Stockholm';

  it('reprojects the latest selected identity and gates removed occurrences', () => {
    const recurrenceId = zoned('2026-10-02T09:00:00');
    const event = timedEvent({
      start: '2026-10-01T09:00:00',
      end: '2026-10-01T10:00:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    });
    const latest = {
      ...event,
      title: 'Latest title',
      timing: {
        ...event.timing,
        end: {
          type: 'zoned' as const,
          local: '2026-10-01T10:30:00',
          timezone: 'Europe/Stockholm',
        },
      },
    };

    const projected = projectCalendarEventOccurrenceByRecurrenceId(
      latest,
      recurrenceId,
      viewerTimezone,
    );
    expect(projected?.event).toMatchObject({
      title: 'Latest title',
      id: expect.stringContaining('::occurrence::'),
      timing: {
        type: 'timed',
        start: {
          type: 'zoned',
          local: '2026-10-02T09:00:00',
          timezone: 'Europe/Stockholm',
        },
        end: {
          type: 'zoned',
          local: '2026-10-02T10:30:00',
          timezone: 'Europe/Stockholm',
        },
      },
    });
    expect(projected?.recurrenceId).toEqual(recurrenceId);

    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        {
          ...latest,
          recurrence: {
            ...latest.recurrence,
            exdates: [recurrenceId],
          },
        },
        recurrenceId,
        viewerTimezone,
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        {
          ...latest,
          recurrence: {
            ...latest.recurrence,
            overrides: [{ recurrenceId, status: 'cancelled' }],
          },
        },
        recurrenceId,
        viewerTimezone,
      ),
    ).toBeUndefined();
    expect(
      projectCalendarEventOccurrenceByRecurrenceId(
        { ...latest, unsupportedTimezone: true },
        recurrenceId,
        viewerTimezone,
      ),
    ).toBeUndefined();
  });

  it('materializes a typed zoned suffix while preserving original identities', () => {
    const event = timedEvent({
      start: '2026-10-01T09:00:00',
      end: '2026-10-01T10:00:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    });
    const operation = {
      action: 'set-timing' as const,
      recurrenceId: zoned('2026-10-02T09:00:00'),
      timing: {
        type: 'end' as const,
        start: zoned('2026-10-02T10:30:00'),
        end: zoned('2026-10-02T11:45:00'),
      },
      viewerTimezone,
    };

    expect(
      isSupportedCalendarEventFollowingTimingEdit(
        event,
        operation.recurrenceId,
        viewerTimezone,
      ),
    ).toBe(true);
    const plan = calendarEventFollowingTimingOverrides(event, operation);
    expect(plan.noOp).toBe(false);
    expect(plan.suffix).toEqual([
      {
        recurrenceId: zoned('2026-10-02T09:00:00'),
        timing: {
          type: 'end',
          start: zoned('2026-10-02T10:30:00'),
          end: zoned('2026-10-02T11:45:00'),
        },
      },
      {
        recurrenceId: zoned('2026-10-03T09:00:00'),
        timing: {
          type: 'end',
          start: zoned('2026-10-03T10:30:00'),
          end: zoned('2026-10-03T11:45:00'),
        },
      },
      {
        recurrenceId: zoned('2026-10-04T09:00:00'),
        timing: {
          type: 'end',
          start: zoned('2026-10-04T10:30:00'),
          end: zoned('2026-10-04T11:45:00'),
        },
      },
    ]);

    const repeated = calendarEventFollowingTimingOverrides(
      {
        ...event,
        recurrence: { ...event.recurrence, overrides: plan.overrides },
      },
      operation,
    );
    expect(repeated.noOp).toBe(true);
    expect(repeated.overrides).toEqual(plan.overrides);
  });

  it('rejects timing edits on a cancelled master series', () => {
    const event = {
      ...timedEvent({
        start: '2026-10-01T09:00:00',
        end: '2026-10-01T10:00:00',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=3' },
      }),
      status: 'cancelled' as const,
    };
    const operation = {
      action: 'set-timing' as const,
      recurrenceId: zoned('2026-10-02T09:00:00'),
      timing: {
        type: 'end' as const,
        start: zoned('2026-10-02T10:00:00'),
        end: zoned('2026-10-02T11:00:00'),
      },
      viewerTimezone,
    };

    expect(
      isSupportedCalendarEventFollowingTimingEdit(
        event,
        operation.recurrenceId,
        viewerTimezone,
      ),
    ).toBe(false);
    expect(() =>
      calendarEventFollowingTimingOverrides(event, operation),
    ).toThrow();
  });

  it('uses DATE day durations and rejects unsupported recurrence shapes', () => {
    const event: CalendarEvent = {
      id: 'date-series',
      calendarId: 'team',
      uid: 'date-series@example.test',
      title: 'Date series',
      timing: {
        type: 'all-day',
        startDate: '2026-10-01',
        endDate: '2026-10-02',
      },
      recurrence: { rrule: 'FREQ=DAILY;COUNT=3' },
    };
    const operation = {
      action: 'set-timing' as const,
      recurrenceId: { type: 'date' as const, value: '2026-10-02' },
      timing: {
        type: 'end' as const,
        start: { type: 'date' as const, value: '2026-10-03' },
        end: { type: 'date' as const, value: '2026-10-05' },
      },
      viewerTimezone,
    };

    const plan = calendarEventFollowingTimingOverrides(event, operation);
    expect(plan.suffix).toEqual([
      {
        recurrenceId: { type: 'date', value: '2026-10-02' },
        timing: {
          type: 'end',
          start: { type: 'date', value: '2026-10-03' },
          end: { type: 'date', value: '2026-10-05' },
        },
      },
      {
        recurrenceId: { type: 'date', value: '2026-10-03' },
        timing: {
          type: 'end',
          start: { type: 'date', value: '2026-10-04' },
          end: { type: 'date', value: '2026-10-06' },
        },
      },
    ]);

    for (const unsupported of [
      { ...event, recurrence: { rrule: 'FREQ=DAILY;COUNT=129' } },
      { ...event, recurrence: { rrule: 'FREQ=DAILY;UNTIL=20261031' } },
      {
        ...event,
        recurrence: {
          rrule: 'FREQ=DAILY;COUNT=3',
          exdates: [operation.recurrenceId],
        },
      },
      {
        ...event,
        recurrence: {
          rrule: 'FREQ=DAILY;COUNT=3',
          rdates: [operation.recurrenceId],
        },
      },
    ]) {
      expect(() =>
        calendarEventFollowingTimingOverrides(unsupported, operation),
      ).toThrow();
    }
  });

  it('keeps monthly ordinal rules outside following timing edits', () => {
    const event = timedEvent({
      id: 'monthly-following-scope',
      start: '2026-10-12T09:00:00',
      end: '2026-10-12T10:00:00',
      recurrence: { rrule: 'FREQ=MONTHLY;BYDAY=2MO;COUNT=3' },
    });
    const recurrenceId = zoned('2026-10-12T09:00:00');

    expect(
      isSupportedCalendarEventFollowingTimingEdit(
        event,
        recurrenceId,
        'Europe/Stockholm',
      ),
    ).toBe(false);
    expect(() =>
      calendarEventFollowingTimingOverrides(event, {
        action: 'set-timing',
        recurrenceId,
        timing: {
          type: 'end',
          start: zoned('2026-10-12T11:00:00'),
          end: zoned('2026-10-12T12:00:00'),
        },
        viewerTimezone: 'Europe/Stockholm',
      }),
    ).toThrow();
  });

  it('rejects a suffix whose generated wall time is ambiguous', () => {
    const event = timedEvent({
      start: '2026-10-23T02:30:00',
      end: '2026-10-23T03:00:00',
      recurrence: { rrule: 'FREQ=DAILY;COUNT=4' },
    });
    const operation = {
      action: 'set-timing' as const,
      recurrenceId: zoned('2026-10-23T02:30:00'),
      timing: {
        type: 'end' as const,
        start: zoned('2026-10-23T02:30:00'),
        end: zoned('2026-10-23T03:00:00'),
      },
      viewerTimezone,
    };
    expect(() =>
      calendarEventFollowingTimingOverrides(event, operation),
    ).toThrow(/ambiguous or nonexistent/);
  });
});

describe('occurrence text projection', () => {
  it('projects explicit text overrides and inherits absent fields from the master', () => {
    const event = timedEvent({
      id: 'occurrence-text',
      start: '2026-10-05T09:00:00',
      end: '2026-10-05T10:00:00',
      recurrence: {
        rrule: 'FREQ=DAILY;COUNT=3',
        overrides: [
          {
            recurrenceId: zoned('2026-10-06T09:00:00'),
            title: 'One instance',
            description: '',
          },
        ],
      },
    });
    const explicit = projectCalendarEventOccurrenceByRecurrenceId(
      event,
      zoned('2026-10-06T09:00:00'),
      'Europe/Stockholm',
    );
    const inherited = projectCalendarEventOccurrenceByRecurrenceId(
      event,
      zoned('2026-10-07T09:00:00'),
      'Europe/Stockholm',
    );

    expect(explicit?.event).toMatchObject({
      title: 'One instance',
      description: '',
      location: undefined,
    });
    expect(inherited?.event).toMatchObject({
      title: 'Team planning',
      description: undefined,
      location: undefined,
    });
  });
});

function timedEvent({
  id = 'planning',
  start = '2026-10-23T09:00:00',
  end = '2026-10-23T10:00:00',
  timezone = 'Europe/Stockholm',
  recurrence,
  unsupportedRecurrence,
  unsupportedTimezone,
}: {
  id?: string;
  start?: string;
  end?: string;
  timezone?: string;
  recurrence?: CalendarEvent['recurrence'];
  unsupportedRecurrence?: CalendarEvent['unsupportedRecurrence'];
  unsupportedTimezone?: CalendarEvent['unsupportedTimezone'];
} = {}): CalendarEvent {
  return {
    id,
    calendarId: 'team',
    uid: `${id}@example.test`,
    title: 'Team planning',
    timing: {
      type: 'timed',
      start: { type: 'zoned', local: start, timezone },
      end: { type: 'zoned', local: end, timezone },
    },
    recurrence,
    unsupportedRecurrence,
    unsupportedTimezone,
  };
}

function zoned(local: string): CalendarEventDateTime {
  return {
    type: 'date-time',
    value: { local, timezone: 'Europe/Stockholm' },
  };
}

function duration(
  values: Partial<{
    weeks: number;
    days: number;
    hours: number;
    minutes: number;
    seconds: number;
  }>,
) {
  return {
    weeks: 0,
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 0,
    isNegative: false,
    ...values,
  };
}

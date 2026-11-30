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
  Alert,
  Button,
  Checkbox,
  DialogContent,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useId } from 'react';
import { calendarDisplayName } from './CalendarColorDot';
import { CalendarEventAlarmFields } from './CalendarEventAlarmFields';
import { CalendarEventLinkFields } from './CalendarEventLinkFields';
import { CalendarEventRecurrenceFields } from './CalendarEventRecurrenceFields';
import { CalendarEventTimingFields } from './CalendarEventTimingFields';
import type { CalendarEventEditorModel } from './useCalendarEventEditor';

export function CalendarEventEditorFields({
  model,
}: {
  model: CalendarEventEditorModel;
}) {
  const {
    t,
    showTitleRequiredError,
    validationError,
    setTitleTouched,
    writableCalendars,
    initialCalendar,
    values,
    saving,
    readOnly,
    chooseScope,
    editingOccurrence,
    editingFollowing,
    occurrenceHasAlarm,
    followingSupported,
    handleChange,
    handleCalendarChange,
    chooseOccurrenceScope,
    handleOccurrenceTextModeChange,
    chooseFollowingScope,
    chooseSeriesScope,
    calendars,
    event,
  } = model;
  const optionalHeadingId = useId();
  if (!values || !initialCalendar) {
    return null;
  }

  return (
    <DialogContent data-testid="calendar-event-editor-fields" dividers>
      {chooseScope ? (
        <Stack mt={1} spacing={2}>
          <Typography>
            {t('calendarEvents.editor.chooseEditScope', 'Choose what to edit')}
          </Typography>
          {occurrenceHasAlarm && (
            <Alert severity="info">
              {t(
                'calendarEvents.editor.instanceAlarmBlocked',
                'This series contains calendar app alert data, so edits to individual or following occurrences are unavailable. Edit the entire series instead. Matrix room notifications are managed separately.',
              )}
            </Alert>
          )}
          {!occurrenceHasAlarm && !followingSupported && (
            <Alert severity="info">
              {t(
                'calendarEvents.editor.unsupportedFollowingTiming',
                'This series cannot use a following timing edit because its recurrence data is outside the bounded rules this editor can safely write.',
              )}
            </Alert>
          )}
          <Stack direction={{ sm: 'row', xs: 'column' }} spacing={1}>
            <Button
              disabled={readOnly || occurrenceHasAlarm}
              onClick={chooseOccurrenceScope}
              variant="outlined"
            >
              {t('calendarEvents.editor.instanceScope', 'This occurrence only')}
            </Button>
            <Button
              disabled={readOnly || occurrenceHasAlarm || !followingSupported}
              onClick={chooseFollowingScope}
              variant="outlined"
            >
              {t('calendarEvents.editor.followingScope', 'This and following')}
            </Button>
            <Button onClick={chooseSeriesScope} variant="outlined">
              {t('calendarEvents.editor.seriesScope', 'Entire series')}
            </Button>
          </Stack>
        </Stack>
      ) : editingOccurrence || editingFollowing ? (
        <Stack mt={1} spacing={2}>
          <Alert severity="info">
            {editingFollowing
              ? t(
                  'calendarEvents.editor.followingTimingOnly',
                  'This occurrence and every later occurrence will use the start and end below. Original recurrence dates and time zone stay unchanged. Timed events keep the entered elapsed duration; all-day events keep the entered whole-day duration.',
                )
              : t(
                  'calendarEvents.editor.instanceEditHelp',
                  'Change only this occurrence’s title, description, location, or timing.',
                )}
          </Alert>
          {editingOccurrence &&
            (
              [
                {
                  field: 'title',
                  label: t('calendarEvents.editor.title', 'Title'),
                  useSeriesLabel: t(
                    'calendarEvents.editor.useSeriesTitle',
                    'Use series title',
                  ),
                },
                {
                  field: 'description',
                  label: t('calendarEvents.editor.description', 'Description'),
                  useSeriesLabel: t(
                    'calendarEvents.editor.useSeriesDescription',
                    'Use series description',
                  ),
                },
                {
                  field: 'location',
                  label: t('calendarEvents.editor.location', 'Location'),
                  useSeriesLabel: t(
                    'calendarEvents.editor.useSeriesLocation',
                    'Use series location',
                  ),
                },
              ] as const
            ).map(({ field, label, useSeriesLabel }) => {
              const unsupported =
                values.occurrenceTextUnsupported?.[field] === true;
              const mode = values.occurrenceTextModes?.[field] ?? 'series';
              return (
                <FormControl key={field}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        checked={mode === 'series'}
                        disabled={readOnly || saving || unsupported}
                        onChange={handleOccurrenceTextModeChange(field)}
                      />
                    }
                    label={useSeriesLabel}
                  />
                  <TextField
                    disabled={
                      readOnly || saving || unsupported || mode === 'series'
                    }
                    label={label}
                    error={field === 'title' && showTitleRequiredError}
                    helperText={
                      field === 'title' && showTitleRequiredError
                        ? validationError
                        : undefined
                    }
                    onBlur={
                      field === 'title'
                        ? () => setTitleTouched(true)
                        : undefined
                    }
                    onChange={handleChange(field)}
                    value={values[field]}
                  />
                  {unsupported && (
                    <FormHelperText>
                      {t(
                        'calendarEvents.editor.occurrenceTextUnavailable',
                        'This occurrence has text data this editor cannot safely change.',
                      )}
                    </FormHelperText>
                  )}
                </FormControl>
              );
            })}
          <CalendarEventTimingFields model={model} occurrence />
        </Stack>
      ) : (
        <Stack mt={1} spacing={2}>
          <TextField
            disabled={Boolean(event)}
            label={t('calendarEvents.editor.calendar', 'Calendar')}
            onChange={handleCalendarChange}
            select
            SelectProps={{ native: true }}
            value={values.calendarId}
          >
            {(event ? calendars : writableCalendars).map((calendar) => (
              <option key={calendar.id} value={calendar.id}>
                {calendarDisplayName(calendar, calendars)}
              </option>
            ))}
          </TextField>

          <TextField
            autoFocus
            error={showTitleRequiredError}
            helperText={showTitleRequiredError ? validationError : undefined}
            onBlur={() => setTitleTouched(true)}
            label={t('calendarEvents.editor.title', 'Title')}
            onChange={handleChange('title')}
            required
            value={values.title}
          />

          <CalendarEventTimingFields model={model} />

          <CalendarEventRecurrenceFields model={model} />

          <Divider />

          <Stack aria-labelledby={optionalHeadingId} role="group" spacing={2}>
            <Typography
              component="h3"
              id={optionalHeadingId}
              variant="subtitle1"
            >
              {t('calendarEvents.editor.optionalDetails', 'Optional details')}
            </Typography>

            <TextField
              label={t('calendarEvents.editor.location', 'Location')}
              onChange={handleChange('location')}
              value={values.location}
            />

            <TextField
              label={t('calendarEvents.editor.description', 'Description')}
              multiline
              minRows={3}
              onChange={handleChange('description')}
              value={values.description}
            />

            <CalendarEventLinkFields model={model} />

            <CalendarEventAlarmFields model={model} />
          </Stack>
        </Stack>
      )}
    </DialogContent>
  );
}

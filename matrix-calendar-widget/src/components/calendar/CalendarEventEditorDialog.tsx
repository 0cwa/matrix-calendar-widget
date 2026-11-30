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

import { LoadingButton } from '@mui/lab';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import { useId } from 'react';
import { CalendarEventEditorFields } from './CalendarEventEditorFields';
import { CalendarEventEditorStatus } from './CalendarEventEditorStatus';
import type { CalendarEventEditorProps } from './useCalendarEventEditor';
import { useCalendarEventEditor } from './useCalendarEventEditor';

export type { CalendarEventEditorProps } from './useCalendarEventEditor';

export function CalendarEventEditorDialog(props: CalendarEventEditorProps) {
  const model = useCalendarEventEditor(props);
  const blockingReasonId = useId();

  if (!model) {
    return null;
  }

  const {
    t,
    event,
    open,
    onClose,
    saving,
    savingRoomReminderSetup,
    handleSubmit,
    validationError,
    readOnly,
    chooseScope,
    missingOccurrence,
    followingTimingUnchanged,
    editingOccurrence,
    occurrenceHasChanges,
    canSaveAndConfigureRoomReminders,
    values,
    submit,
  } = model;

  const configureDisabled =
    saving ||
    Boolean(validationError) ||
    readOnly ||
    chooseScope ||
    missingOccurrence ||
    followingTimingUnchanged ||
    (editingOccurrence && !occurrenceHasChanges);

  return (
    <Dialog
      fullWidth
      maxWidth="sm"
      onClose={saving ? undefined : onClose}
      open={open}
    >
      {/* A shrinking column keeps the title and actions in place while only
          the fields between them scroll. */}
      <Box
        aria-label={
          event
            ? t('calendarEvents.editor.editTitle', 'Edit event')
            : t('calendarEvents.editor.createTitle', 'Create event')
        }
        component="form"
        display="flex"
        flexDirection="column"
        minHeight={0}
        onSubmit={handleSubmit}
      >
        <DialogTitle>
          {event
            ? t('calendarEvents.editor.editTitle', 'Edit event')
            : t('calendarEvents.editor.createTitle', 'Create event')}
        </DialogTitle>

        <CalendarEventEditorFields model={model} />

        <CalendarEventEditorStatus
          blockingReasonId={blockingReasonId}
          model={model}
        />

        <DialogActions sx={{ alignItems: 'stretch', flexDirection: 'column' }}>
          {canSaveAndConfigureRoomReminders && (
            <Stack spacing={0.75} sx={{ px: 1, width: '100%' }}>
              <Typography color="text.secondary" variant="body2">
                {values.alarmEnabled
                  ? t(
                      'calendarEvents.editor.roomReminderKeepAlert',
                      'The selected Calendar app alert and its timing will be kept.',
                    )
                  : event
                    ? t(
                        'calendarEvents.editor.roomReminderSavedAlertRequired',
                        'Save a Calendar app alert first. Room notifications use a saved alert as their timing source.',
                      )
                    : values.timingType === 'all-day'
                      ? t(
                          'calendarEvents.editor.roomReminderDefaultAllDayAlert',
                          'This will add a Calendar app alert one day before the all-day event.',
                        )
                      : t(
                          'calendarEvents.editor.roomReminderDefaultTimedAlert',
                          'This will add a Calendar app alert 15 minutes before the event.',
                        )}
              </Typography>
              <LoadingButton
                disabled={configureDisabled}
                loading={savingRoomReminderSetup}
                onClick={(clickEvent) => {
                  const form = clickEvent.currentTarget.form;
                  if (form?.reportValidity()) {
                    void submit({ kind: 'save-and-configure-room-reminders' });
                  }
                }}
                type="button"
                variant="outlined"
              >
                {t(
                  'calendarEvents.editor.saveAndConfigureMatrixReminders',
                  'Save and set up room notifications',
                )}
              </LoadingButton>
            </Stack>
          )}
          <Stack
            alignItems="center"
            direction="row"
            justifyContent="flex-end"
            spacing={1}
            sx={{ width: '100%' }}
          >
            <Button disabled={saving} onClick={onClose}>
              {t('cancel', 'Cancel')}
            </Button>
            <LoadingButton
              aria-describedby={
                !chooseScope && (validationError || readOnly)
                  ? blockingReasonId
                  : undefined
              }
              disabled={configureDisabled}
              loading={saving && !savingRoomReminderSetup}
              type="submit"
              variant="contained"
            >
              {event
                ? t('calendarEvents.editor.save', 'Save')
                : t('calendarEvents.editor.create', 'Create event')}
            </LoadingButton>
          </Stack>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

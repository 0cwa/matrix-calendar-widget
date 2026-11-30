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

import type { CalendarRepository } from '@matrix-calendar-widget/calendar';
import {
  boundCalendarEventExternalLinkLabel,
  CalendarEvent,
  CalendarEventDateTime,
  CalendarEventExternalLink,
  calendarEventRecurrenceIdentity,
  calendarEventTimedDateTimeToDateTime,
  CalendarRepositoryError,
  canonicalizeCalendarExternalUrl,
  isAllDayCalendarEvent,
  isSupportedCalendarEventOccurrenceExclusion,
  isTimedCalendarEvent,
  MAX_CALENDAR_EVENT_EXTERNAL_LINKS,
  projectCalendarEventOccurrenceByRecurrenceId,
} from '@matrix-calendar-widget/calendar';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  Typography,
} from '@mui/material';
import { DateTime } from 'luxon';
import {
  PropsWithChildren,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarListQueryState } from '../../calendar';
import {
  isCalendarRoomReminderRepository,
  useCalendarRepository,
  useCalendars,
  useDeleteCalendarEvent,
  useUpdateCalendarEvent,
} from '../../calendar';
import { ConfirmDeleteDialog } from '../common/ConfirmDeleteDialog';
import {
  CalendarColorDot,
  calendarDisplayName,
  eventCalendarIdentities,
} from './CalendarColorDot';
import { CalendarEventDetailsSchedule } from './CalendarEventDetailsSchedule';
import { CalendarEventEditorDialog } from './CalendarEventEditorDialog';
import { CalendarRoomReminderControl } from './CalendarRoomReminderControl';
import { calendarEventRecurrenceSummary } from './calendarEventRecurrenceSummary';
import { calendarEventSchedule } from './calendarEventSchedule';
import { calendarEventScopeAvailability } from './calendarEventScopes';

export function CalendarEventDetailsDialog({
  event,
  sourceEvent = event,
  recurrenceId,
  onSourceEventChange,
  openRoomReminderSettings = false,
  expectedRoomId,
  calendarSnapshot,
  onClose,
  viewerTimezone = DateTime.local().zoneName ?? 'UTC',
}: {
  event?: CalendarEvent;
  /** The CalDAV resource used for series-level reads and mutations. */
  sourceEvent?: CalendarEvent;
  /** Original recurrence identity for the selected projected occurrence. */
  recurrenceId?: CalendarEventDateTime;
  onSourceEventChange?: (sourceEvent: CalendarEvent) => void;
  /** Opens reminder settings after an explicit create-to-reminder handoff. */
  openRoomReminderSettings?: boolean;
  /** Room identity captured when the user requested the handoff. */
  expectedRoomId?: string;
  /** Current authorized Surface result, reused while this dialog's read starts. */
  calendarSnapshot?: {
    repository: CalendarRepository;
    state: CalendarListQueryState & { hasCurrentData: boolean };
  };
  onClose: () => void;
  viewerTimezone?: string;
}) {
  const { i18n, t } = useTranslation();
  const repository = useCalendarRepository();
  const queriedCalendars = useCalendars();
  const deleteEvent = useDeleteCalendarEvent();
  const updateEvent = useUpdateCalendarEvent();
  const [currentEvent, setCurrentEvent] = useState(event);
  const [currentSourceEvent, setCurrentSourceEvent] = useState(sourceEvent);
  const [currentRecurrenceId, setCurrentRecurrenceId] = useState(recurrenceId);
  const snapshotState = calendarSnapshot?.state;
  const snapshotCapabilities = snapshotState?.roomCapabilities;
  const canUseCalendarSnapshot = Boolean(
    openRoomReminderSettings &&
    expectedRoomId &&
    currentSourceEvent &&
    calendarSnapshot?.repository === repository &&
    snapshotState?.hasCurrentData &&
    snapshotCapabilities?.roomId === expectedRoomId &&
    snapshotCapabilities.calendarId === currentSourceEvent.calendarId &&
    snapshotCapabilities.canReadEvents &&
    snapshotCapabilities.canManageReminders &&
    snapshotState.data.some(
      (calendar) =>
        calendar.id === currentSourceEvent.calendarId &&
        calendar.operatorManaged === true,
    ),
  );
  const calendars =
    queriedCalendars.loading &&
    !queriedCalendars.hasCurrentData &&
    canUseCalendarSnapshot &&
    snapshotState
      ? snapshotState
      : queriedCalendars;
  const [editing, setEditing] = useState(false);
  const [reminderDraftState, setReminderDraftState] = useState({
    dirty: false,
    saving: false,
  });
  const discardReminderDrafts = useRef<() => void>(() => undefined);
  const [pendingAction, setPendingAction] = useState<
    (() => void) | undefined
  >();
  const handleReminderDraftState = useCallback(
    (dirty: boolean, saving: boolean, discard: () => void) => {
      discardReminderDrafts.current = discard;
      setReminderDraftState({ dirty, saving });
    },
    [],
  );
  const requestAction = (action: () => void) => {
    if (reminderDraftState.saving) return;
    if (reminderDraftState.dirty) setPendingAction(() => action);
    else action();
  };
  const [reminderOptionsRevision, setReminderOptionsRevision] = useState(0);
  const [requestedReminderSettings, setRequestedReminderSettings] = useState<{
    calendarId: string;
    eventId: string;
    eventUid: string;
    repository: typeof repository;
    roomId?: string;
    revision: number;
  }>();
  const reminderSettingsRequestRevision = useRef(0);
  const openedHandoffKey = useRef<string>();
  const handoffContext = useRef<
    | {
        key: string;
        roomId: string;
        calendarId: string;
        roomName?: string;
      }
    | undefined
  >();
  const eventDetailsDialogRef = useRef<HTMLDivElement>(null);
  const eventDetailsDialogContentRef = useRef<HTMLDivElement>(null);
  const getEventDetailsDialogElement = useCallback(
    () => eventDetailsDialogRef.current,
    [],
  );
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<
    'conflict' | 'generic' | undefined
  >();
  const [occurrenceLoading, setOccurrenceLoading] = useState(false);
  const [occurrenceError, setOccurrenceError] = useState<
    'conflict' | 'generic' | undefined
  >();
  const [missingOccurrenceSelectionKey, setMissingOccurrenceSelectionKey] =
    useState<string>();
  const selectedIdentityRef = useRef<string>();
  const sourceEventPropRef = useRef(sourceEvent);
  const missingOccurrenceSourceRef = useRef<CalendarEvent>();
  const localOccurrenceExclusionRef = useRef<
    { selectionKey: string; recurrenceIdentity: string } | undefined
  >();

  useEffect(() => {
    const sourceEventPropChanged = sourceEventPropRef.current !== sourceEvent;
    sourceEventPropRef.current = sourceEvent;
    const selectionKey = calendarEventSelectionKey(event, recurrenceId);
    const selectionChanged = selectedIdentityRef.current !== selectionKey;
    selectedIdentityRef.current = selectionKey;

    if (localOccurrenceExclusionRef.current?.selectionKey !== selectionKey) {
      localOccurrenceExclusionRef.current = undefined;
    }

    if (
      missingOccurrenceSelectionKey &&
      selectionKey === missingOccurrenceSelectionKey
    ) {
      if (sourceEventPropChanged) {
        missingOccurrenceSourceRef.current = sourceEvent;
      }
      const latestSourceEvent =
        missingOccurrenceSourceRef.current ?? sourceEvent;
      setCurrentSourceEvent(latestSourceEvent);
      setCurrentEvent((current) =>
        current && latestSourceEvent
          ? {
              ...latestSourceEvent,
              id: current.id,
              timing: current.timing,
            }
          : current,
      );
      return;
    }

    missingOccurrenceSourceRef.current = undefined;
    setMissingOccurrenceSelectionKey(undefined);
    const projectedOccurrence =
      sourceEvent && recurrenceId
        ? projectCalendarEventOccurrenceByRecurrenceId(
            sourceEvent,
            recurrenceId,
            viewerTimezone,
          )?.event
        : undefined;
    const localExclusion = localOccurrenceExclusionRef.current;
    const locallyExcludedOccurrence = Boolean(
      sourceEvent &&
      recurrenceId &&
      sourceEvent.status !== 'cancelled' &&
      localExclusion &&
      localExclusion.selectionKey === selectionKey &&
      sourceEvent.recurrence?.exdates?.some(
        (exdate) =>
          calendarEventRecurrenceIdentity(exdate) ===
          localExclusion.recurrenceIdentity,
      ),
    );
    if (locallyExcludedOccurrence) {
      setCurrentEvent(event);
      setCurrentSourceEvent(sourceEvent);
      setCurrentRecurrenceId(recurrenceId);
      return;
    }
    if (localExclusion?.selectionKey === selectionKey) {
      localOccurrenceExclusionRef.current = undefined;
    }
    setCurrentEvent(projectedOccurrence ?? event);
    setCurrentSourceEvent(sourceEvent);
    setCurrentRecurrenceId(recurrenceId);
    if (sourceEvent && recurrenceId && !projectedOccurrence && event) {
      setMissingOccurrenceSelectionKey(selectionKey);
    }

    if (selectionChanged) {
      setEditing(false);
      setReminderDraftState({ dirty: false, saving: false });
      setPendingAction(undefined);
      setRequestedReminderSettings(undefined);
      setDeleteOpen(false);
      setDeleteLoading(false);
      setDeleteError(undefined);
      setOccurrenceLoading(false);
      setOccurrenceError(undefined);
    }
  }, [
    event,
    missingOccurrenceSelectionKey,
    recurrenceId,
    sourceEvent,
    viewerTimezone,
  ]);

  const eventCalendar = currentSourceEvent
    ? calendars.data.find(
        (calendar) => calendar.id === currentSourceEvent.calendarId,
      )
    : undefined;
  const calendarColor = eventCalendar
    ? eventCalendarIdentities(calendars.data).get(eventCalendar.id)?.color
    : undefined;
  const canManageRoomReminders = Boolean(
    currentSourceEvent &&
    eventCalendar?.operatorManaged === true &&
    calendars.roomCapabilities?.canManageReminders === true &&
    calendars.roomCapabilities?.calendarId === currentSourceEvent.calendarId &&
    calendars.roomCapabilities?.roomId &&
    isCalendarRoomReminderRepository(repository),
  );
  const canSaveAndConfigureRoomReminders = Boolean(
    canManageRoomReminders &&
    calendars.roomCapabilities?.canWriteEvents === true &&
    eventCalendar?.readOnly !== true,
  );
  const currentHandoffKey = currentSourceEvent
    ? `${currentSourceEvent.calendarId}\u0000${currentSourceEvent.id}\u0000${currentSourceEvent.uid}`
    : undefined;
  const reminderSettingsOpenRequest =
    currentSourceEvent &&
    requestedReminderSettings?.calendarId === currentSourceEvent.calendarId &&
    requestedReminderSettings.eventId === currentSourceEvent.id &&
    requestedReminderSettings.eventUid === currentSourceEvent.uid &&
    requestedReminderSettings.roomId === calendars.roomCapabilities?.roomId &&
    requestedReminderSettings.repository === repository
      ? requestedReminderSettings.revision
      : 0;
  useEffect(() => {
    if (
      !openRoomReminderSettings ||
      !expectedRoomId ||
      !currentSourceEvent ||
      !currentHandoffKey ||
      handoffContext.current?.key === currentHandoffKey
    ) {
      return;
    }
    handoffContext.current = {
      key: currentHandoffKey,
      roomId: expectedRoomId,
      calendarId: currentSourceEvent.calendarId,
      roomName: eventCalendar?.name,
    };
  }, [
    currentHandoffKey,
    currentSourceEvent,
    eventCalendar?.name,
    expectedRoomId,
    openRoomReminderSettings,
  ]);
  useEffect(() => {
    const roomId = calendars.roomCapabilities?.roomId;
    if (
      !openRoomReminderSettings ||
      !canManageRoomReminders ||
      !currentSourceEvent ||
      !roomId
    ) {
      return;
    }
    const handoffKey = `${currentSourceEvent.calendarId}\u0000${currentSourceEvent.id}\u0000${currentSourceEvent.uid}`;
    handoffContext.current = {
      key: handoffKey,
      roomId,
      calendarId: currentSourceEvent.calendarId,
      roomName: eventCalendar?.name,
    };
    if (openedHandoffKey.current === handoffKey) return;
    openedHandoffKey.current = handoffKey;
    const revision = ++reminderSettingsRequestRevision.current;
    setRequestedReminderSettings({
      calendarId: currentSourceEvent.calendarId,
      eventId: currentSourceEvent.id,
      eventUid: currentSourceEvent.uid,
      repository,
      roomId,
      revision,
    });
  }, [
    canManageRoomReminders,
    calendars.roomCapabilities?.roomId,
    currentSourceEvent,
    eventCalendar?.name,
    openRoomReminderSettings,
    repository,
  ]);
  useEffect(() => {
    const context = handoffContext.current;
    if (!openRoomReminderSettings || !context || calendars.loading) return;
    if (
      currentHandoffKey !== context.key ||
      calendars.roomCapabilities?.roomId !== context.roomId ||
      calendars.roomCapabilities?.calendarId !== context.calendarId ||
      calendars.roomCapabilities?.canReadEvents !== true ||
      calendars.roomCapabilities?.canManageReminders !== true
    ) {
      discardReminderDrafts.current();
      onClose();
    }
  }, [
    calendars.loading,
    calendars.roomCapabilities,
    currentHandoffKey,
    onClose,
    openRoomReminderSettings,
  ]);
  const preserveReminderControlDuringRefresh = Boolean(
    openRoomReminderSettings &&
    calendars.loading &&
    handoffContext.current?.key === currentHandoffKey,
  );
  const roomReminderControlVisible =
    canManageRoomReminders || preserveReminderControlDuringRefresh;
  const roomReminderControlRoomId =
    calendars.roomCapabilities?.roomId ??
    (preserveReminderControlDuringRefresh
      ? handoffContext.current?.roomId
      : undefined);
  const activeHandoffContext = handoffContext.current;
  const handoffRoomName =
    activeHandoffContext && activeHandoffContext.key === currentHandoffKey
      ? (eventCalendar?.name ?? activeHandoffContext.roomName)
      : eventCalendar?.name;
  const canMutate = Boolean(eventCalendar && !eventCalendar.readOnly);
  const deletesRecurringSeries = Boolean(
    currentSourceEvent?.recurrence?.rrule ||
    currentSourceEvent?.recurrence?.rdates?.length ||
    currentSourceEvent?.recurrence?.exdates?.length ||
    currentSourceEvent?.recurrence?.overrides?.length,
  );
  const canChangeCurrentOccurrence = Boolean(
    canMutate &&
    !missingOccurrenceSelectionKey &&
    currentRecurrenceId &&
    currentSourceEvent &&
    isSupportedCalendarEventOccurrenceExclusion(
      currentSourceEvent,
      currentRecurrenceId,
    ),
  );
  const currentOccurrenceExcluded = Boolean(
    canChangeCurrentOccurrence &&
    currentRecurrenceId &&
    currentSourceEvent?.recurrence?.exdates?.some(
      (exdate) =>
        calendarEventRecurrenceIdentity(exdate) ===
        calendarEventRecurrenceIdentity(currentRecurrenceId),
    ),
  );
  const otherSkippedOccurrences =
    canChangeCurrentOccurrence && currentRecurrenceId
      ? uniqueRecurrenceIds(
          currentSourceEvent?.recurrence?.exdates ?? [],
        ).filter(
          (exdate) =>
            calendarEventRecurrenceIdentity(exdate) !==
            calendarEventRecurrenceIdentity(currentRecurrenceId),
        )
      : [];
  const canEdit =
    canMutate && !currentOccurrenceExcluded && !missingOccurrenceSelectionKey;
  const isSeriesOccurrence = Boolean(
    deletesRecurringSeries &&
    (currentRecurrenceId || currentEvent?.id !== currentSourceEvent?.id),
  );
  const showsRecurrence = Boolean(
    deletesRecurringSeries || currentSourceEvent?.unsupportedRecurrence,
  );
  const deleteLabel = deletesRecurringSeries
    ? t('calendarEvents.details.deleteSeries', 'Delete series')
    : t('calendarEvents.details.delete', 'Delete');
  const actionNotes = (): string[] => {
    if (
      !deletesRecurringSeries ||
      !canMutate ||
      missingOccurrenceSelectionKey
    ) {
      return [];
    }
    const deleteNote = t(
      'calendarEvents.details.deleteSeriesScope',
      'Delete series removes every occurrence.',
    );
    if (currentOccurrenceExcluded) {
      return [
        t(
          'calendarEvents.details.occurrenceSkipped',
          'This date is skipped. Restore it before editing.',
        ),
        deleteNote,
      ];
    }
    // The editor asks for a scope only when an occurrence was selected.
    let editNote = t(
      'calendarEvents.details.editSeriesScope',
      'Edit changes the entire series.',
    );
    if (currentRecurrenceId) {
      const scopes = calendarEventScopeAvailability(
        currentSourceEvent,
        currentRecurrenceId,
        viewerTimezone,
      );
      editNote = scopes.occurrenceHasAlarm
        ? t(
            'calendarEvents.details.editSeriesReminderScope',
            'Edit changes the entire series because it contains calendar app alert data. Matrix room notifications are managed separately.',
          )
        : scopes.followingSupported
          ? t(
              'calendarEvents.details.editAllScopes',
              'Edit can change this occurrence, this and following, or the entire series.',
            )
          : t(
              'calendarEvents.details.editOccurrenceScopes',
              'Edit can change this occurrence or the entire series.',
            );
    }
    return [
      editNote,
      ...(canChangeCurrentOccurrence
        ? [
            t(
              'calendarEvents.details.skipScope',
              'Skip removes only this date.',
            ),
          ]
        : []),
      deleteNote,
    ];
  };

  const recurrenceNotes = [
    ...(isSeriesOccurrence
      ? [
          t(
            'calendarEvents.details.seriesOccurrence',
            'This is one occurrence of a recurring series.',
          ),
        ]
      : []),
    ...actionNotes(),
  ].join(' ');

  const visibleExternalLinks = currentEvent
    ? getVisibleCalendarExternalLinks(currentEvent, t)
    : [];
  const matrixRoomHref =
    currentSourceEvent &&
    eventCalendar?.operatorManaged === true &&
    calendars.roomCapabilities?.canReadEvents
      ? getMatrixRoomHref(calendars.roomCapabilities.roomId)
      : undefined;

  const changeOccurrenceException = async (
    action: 'add' | 'remove',
    targetRecurrenceId: CalendarEventDateTime,
  ) => {
    if (!currentSourceEvent || !canMutate) {
      return;
    }

    setOccurrenceLoading(true);
    setOccurrenceError(undefined);
    try {
      const updated = await updateEvent(
        currentSourceEvent.calendarId,
        currentSourceEvent.id,
        {
          recurrence: {
            exdate: { action, recurrenceId: targetRecurrenceId },
          },
        },
      );
      if (
        currentRecurrenceId &&
        calendarEventRecurrenceIdentity(currentRecurrenceId) ===
          calendarEventRecurrenceIdentity(targetRecurrenceId)
      ) {
        const selectionKey = calendarEventSelectionKey(
          event,
          currentRecurrenceId,
        );
        localOccurrenceExclusionRef.current =
          action === 'add' && selectionKey
            ? {
                selectionKey,
                recurrenceIdentity:
                  calendarEventRecurrenceIdentity(targetRecurrenceId),
              }
            : undefined;
      }
      setCurrentSourceEvent(updated);
      onSourceEventChange?.(updated);
    } catch (error) {
      setOccurrenceError(
        error instanceof CalendarRepositoryError &&
          error.code === 'event-conflict'
          ? 'conflict'
          : 'generic',
      );
    } finally {
      setOccurrenceLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!currentEvent || !currentSourceEvent || !canMutate) {
      return;
    }

    setDeleteLoading(true);
    setDeleteError(undefined);

    try {
      await deleteEvent(currentSourceEvent.calendarId, currentSourceEvent.id);
      setDeleteOpen(false);
      onClose();
    } catch (error) {
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'event-conflict'
      ) {
        try {
          const latest = await repository.getEvent(
            currentSourceEvent.calendarId,
            currentSourceEvent.id,
          );
          setCurrentEvent(latest);
          setCurrentSourceEvent(latest);
          setDeleteError('conflict');
        } catch {
          setDeleteError('generic');
        }
      } else {
        setDeleteError('generic');
      }
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <>
      <Dialog
        fullWidth
        maxWidth="sm"
        onClose={() => requestAction(onClose)}
        open={Boolean(currentEvent) && !editing}
        ref={eventDetailsDialogRef}
        TransitionProps={{
          onEntered: () => eventDetailsDialogContentRef.current?.focus(),
        }}
      >
        {currentEvent && (
          <>
            <DialogTitle sx={{ overflowWrap: 'anywhere' }}>
              {currentEvent.title}
            </DialogTitle>
            <DialogContent
              data-testid="event-details-content"
              ref={eventDetailsDialogContentRef}
              tabIndex={0}
            >
              <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
                {eventCalendar?.readOnly && (
                  <Alert severity="info">
                    {t(
                      'calendarEvents.editor.readOnly',
                      'This calendar is read-only.',
                    )}
                  </Alert>
                )}

                {openRoomReminderSettings && handoffRoomName && (
                  <Alert severity="success">
                    {t(
                      'calendarEvents.details.eventSavedInRoom',
                      'Event saved in {{roomName}}.',
                      { roomName: handoffRoomName },
                    )}
                  </Alert>
                )}

                {missingOccurrenceSelectionKey && (
                  <Alert severity="warning">
                    {t(
                      'calendarEvents.details.occurrenceReloadRequired',
                      'This occurrence no longer matches the latest series. Close and select a current occurrence before editing.',
                    )}
                  </Alert>
                )}

                <Stack component="dl" spacing={2} sx={{ m: 0 }}>
                  {eventCalendar && (
                    <DetailField
                      label={t('calendarEvents.details.calendar', 'Calendar')}
                    >
                      <Stack alignItems="center" direction="row" spacing={1}>
                        {calendarColor && (
                          <CalendarColorDot
                            color={calendarColor}
                            ringColor="currentColor"
                          />
                        )}
                        <Typography>
                          {calendarDisplayName(eventCalendar, calendars.data)}
                        </Typography>
                      </Stack>
                    </DetailField>
                  )}

                  <DetailField label={t('calendarEvents.details.when', 'When')}>
                    <CalendarEventDetailsSchedule
                      formatRange={(timezone) =>
                        formatCalendarEventTime(
                          currentEvent,
                          i18n.language,
                          t('calendarEvents.details.allDay', 'All day'),
                          timezone,
                        )
                      }
                      schedule={calendarEventSchedule(
                        currentEvent,
                        viewerTimezone,
                      )}
                      viewerTimezone={viewerTimezone}
                    />
                  </DetailField>

                  {showsRecurrence && currentSourceEvent && (
                    <DetailField
                      label={t('calendarEvents.details.repeats', 'Repeats')}
                    >
                      <Typography>
                        {calendarEventRecurrenceSummary(
                          currentSourceEvent,
                          i18n.language,
                          viewerTimezone,
                          t,
                        ).join(' ')}
                      </Typography>

                      {recurrenceNotes && (
                        <Typography color="text.secondary" variant="body2">
                          {recurrenceNotes}
                        </Typography>
                      )}

                      {canChangeCurrentOccurrence && currentRecurrenceId && (
                        <Stack alignItems="flex-start" spacing={1} pt={1}>
                          <Button
                            disabled={
                              occurrenceLoading || reminderDraftState.saving
                            }
                            onClick={() =>
                              requestAction(
                                () =>
                                  void changeOccurrenceException(
                                    currentOccurrenceExcluded
                                      ? 'remove'
                                      : 'add',
                                    currentRecurrenceId,
                                  ),
                              )
                            }
                            variant="outlined"
                          >
                            {currentOccurrenceExcluded
                              ? t(
                                  'calendarEvents.details.restoreOccurrence',
                                  'Restore this occurrence',
                                )
                              : t(
                                  'calendarEvents.details.skipOccurrence',
                                  'Skip this occurrence',
                                )}
                          </Button>

                          {otherSkippedOccurrences.length > 0 && (
                            <Stack alignSelf="stretch" spacing={0.5}>
                              <Typography>
                                {t(
                                  'calendarEvents.details.skippedOccurrences',
                                  'Skipped occurrences',
                                )}
                              </Typography>
                              {otherSkippedOccurrences.map((exdate) => (
                                <Stack
                                  alignItems="center"
                                  direction="row"
                                  key={calendarEventRecurrenceIdentity(exdate)}
                                  justifyContent="space-between"
                                >
                                  <Typography>
                                    {formatRecurrenceIdentity(
                                      exdate,
                                      i18n.language,
                                      viewerTimezone,
                                    )}
                                  </Typography>
                                  <Button
                                    disabled={
                                      occurrenceLoading ||
                                      reminderDraftState.saving
                                    }
                                    onClick={() =>
                                      requestAction(
                                        () =>
                                          void changeOccurrenceException(
                                            'remove',
                                            exdate,
                                          ),
                                      )
                                    }
                                  >
                                    {t(
                                      'calendarEvents.details.restoreSkippedOccurrence',
                                      'Restore',
                                    )}
                                  </Button>
                                </Stack>
                              ))}
                            </Stack>
                          )}

                          {occurrenceError && (
                            <Alert
                              severity={
                                occurrenceError === 'conflict'
                                  ? 'warning'
                                  : 'error'
                              }
                              sx={{ alignSelf: 'stretch' }}
                            >
                              {occurrenceError === 'conflict'
                                ? t(
                                    'calendarEvents.details.occurrenceConflict',
                                    'This event changed elsewhere. Reload the calendar and retry.',
                                  )
                                : t(
                                    'calendarEvents.details.occurrenceError',
                                    'The occurrence could not be updated.',
                                  )}
                            </Alert>
                          )}
                        </Stack>
                      )}
                    </DetailField>
                  )}

                  {currentEvent.location && (
                    <DetailField
                      label={t('calendarEvents.details.location', 'Location')}
                    >
                      <Typography>{currentEvent.location}</Typography>
                    </DetailField>
                  )}

                  {currentEvent.description && (
                    <DetailField
                      label={t(
                        'calendarEvents.details.description',
                        'Description',
                      )}
                    >
                      <Typography sx={{ whiteSpace: 'pre-wrap' }}>
                        {currentEvent.description}
                      </Typography>
                    </DetailField>
                  )}
                </Stack>

                {matrixRoomHref && (
                  <Link
                    href={matrixRoomHref}
                    rel="noopener noreferrer"
                    target="_blank"
                    underline="hover"
                  >
                    {t(
                      'calendarEvents.details.openMatrixRoom',
                      'Open Matrix room',
                    )}
                  </Link>
                )}

                {visibleExternalLinks.length > 0 && (
                  <Stack spacing={0.5}>
                    <Typography>
                      {t('calendarEvents.details.links', 'Links')}
                    </Typography>
                    {visibleExternalLinks.map((link, index) => (
                      <Link
                        href={link.href}
                        key={`${link.kind}:${link.href}:${index}`}
                        rel="noopener noreferrer"
                        target="_blank"
                        underline="hover"
                      >
                        {link.label}
                      </Link>
                    ))}
                  </Stack>
                )}

                {currentSourceEvent && roomReminderControlVisible && (
                  <CalendarRoomReminderControl
                    calendarId={currentSourceEvent.calendarId}
                    canManageReminders
                    eventId={currentSourceEvent.id}
                    eventUid={currentEvent.uid}
                    eventTiming={currentEvent.timing}
                    roomId={roomReminderControlRoomId}
                    isRecurringSeries={Boolean(
                      currentSourceEvent.recurrence?.rrule ||
                      currentSourceEvent.recurrence?.rdates?.length,
                    )}
                    calendarTimezone={eventCalendar?.timezone}
                    openRequest={reminderSettingsOpenRequest}
                    popperContainer={getEventDetailsDialogElement}
                    refreshToken={reminderOptionsRevision}
                    onEditCalendarReminder={() =>
                      requestAction(() => setEditing(true))
                    }
                    onDraftStateChange={handleReminderDraftState}
                  />
                )}
              </Stack>
            </DialogContent>
            {/* Deleting sits apart from the safe actions. The most useful
                safe action is the filled one. */}
            <DialogActions
              disableSpacing
              sx={{ flexWrap: 'wrap', gap: 1, px: 3, py: 2 }}
            >
              <Button
                color="error"
                disabled={
                  !canMutate ||
                  Boolean(missingOccurrenceSelectionKey) ||
                  reminderDraftState.saving
                }
                onClick={() => requestAction(() => setDeleteOpen(true))}
                sx={{ mr: 'auto' }}
              >
                {deleteLabel}
              </Button>
              {/* The safe actions wrap together on narrow panels. */}
              <Stack direction="row" ml="auto" spacing={1}>
                <Button
                  disabled={reminderDraftState.saving}
                  onClick={() => requestAction(onClose)}
                  variant={canEdit ? 'text' : 'contained'}
                >
                  {t('calendarEvents.details.close', 'Close')}
                </Button>
                <Button
                  disabled={!canEdit || reminderDraftState.saving}
                  onClick={() => requestAction(() => setEditing(true))}
                  variant={canEdit ? 'contained' : 'text'}
                >
                  {t('calendarEvents.details.edit', 'Edit')}
                </Button>
              </Stack>
            </DialogActions>
          </>
        )}
      </Dialog>

      <Dialog
        open={Boolean(pendingAction)}
        onClose={() => setPendingAction(undefined)}
        aria-labelledby="discard-reminder-title"
      >
        <DialogTitle id="discard-reminder-title">
          {t(
            'calendarEvents.roomReminder.discardTitle',
            'Discard notification changes?',
          )}
        </DialogTitle>
        <DialogContent>
          {t(
            'calendarEvents.roomReminder.discardDescription',
            'Your room notification changes have not been saved.',
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingAction(undefined)}>
            {t('calendarEvents.roomReminder.keepEditing', 'Keep editing')}
          </Button>
          <Button
            color="error"
            onClick={() => {
              discardReminderDrafts.current();
              setReminderDraftState({ dirty: false, saving: false });
              const action = pendingAction;
              setPendingAction(undefined);
              action?.();
            }}
          >
            {t('calendarEvents.roomReminder.discard', 'Discard changes')}
          </Button>
        </DialogActions>
      </Dialog>

      {currentEvent && (
        <CalendarEventEditorDialog
          calendars={calendars.data}
          roomCalendarId={
            canSaveAndConfigureRoomReminders
              ? calendars.roomCapabilities?.calendarId
              : undefined
          }
          event={currentSourceEvent}
          onSaveAndConfigureRoomReminders={
            canSaveAndConfigureRoomReminders
              ? (savedEvent) => {
                  const revision = ++reminderSettingsRequestRevision.current;
                  setRequestedReminderSettings({
                    calendarId: savedEvent.calendarId,
                    eventId: savedEvent.id,
                    eventUid: savedEvent.uid,
                    repository,
                    roomId: calendars.roomCapabilities?.roomId,
                    revision,
                  });
                }
              : undefined
          }
          occurrence={
            currentRecurrenceId && currentEvent
              ? { recurrenceId: currentRecurrenceId, event: currentEvent }
              : undefined
          }
          onClose={() => setEditing(false)}
          onSaved={(savedEvent, occurrenceEvent) => {
            setCurrentSourceEvent(savedEvent);
            setCurrentEvent(occurrenceEvent ?? savedEvent);
            setReminderOptionsRevision((current) => current + 1);
            onSourceEventChange?.(savedEvent);
          }}
          onOccurrenceReloadRequired={(latestSourceEvent) => {
            setCurrentSourceEvent(latestSourceEvent);
            missingOccurrenceSourceRef.current = latestSourceEvent;
            setMissingOccurrenceSelectionKey(
              calendarEventSelectionKey(event, currentRecurrenceId),
            );
            onSourceEventChange?.(latestSourceEvent);
          }}
          open={editing}
          viewerTimezone={viewerTimezone}
        />
      )}

      {currentEvent && (
        <ConfirmDeleteDialog
          confirmTitle={
            deletesRecurringSeries
              ? deleteLabel
              : t('calendarEvents.delete.confirm', 'Delete')
          }
          description={
            deletesRecurringSeries
              ? t(
                  'calendarEvents.delete.recurringDescription',
                  'Delete “{{title}}”? This removes the entire recurring series, including every occurrence. This cannot be undone.',
                  { title: currentEvent.title },
                )
              : t(
                  'calendarEvents.delete.description',
                  'Delete “{{title}}”? This cannot be undone.',
                  { title: currentEvent.title },
                )
          }
          loading={deleteLoading}
          onCancel={() => {
            setDeleteOpen(false);
            setDeleteError(undefined);
          }}
          onConfirm={handleDelete}
          open={deleteOpen}
          title={
            deletesRecurringSeries
              ? t('calendarEvents.delete.seriesTitle', 'Delete series')
              : t('calendarEvents.delete.title', 'Delete event')
          }
        >
          {deleteError && (
            <Alert severity={deleteError === 'conflict' ? 'warning' : 'error'}>
              {deleteError === 'conflict'
                ? t(
                    'calendarEvents.delete.conflict',
                    'This event changed elsewhere. The latest version was reloaded; review it and retry if you still want to delete it.',
                  )
                : t(
                    'calendarEvents.delete.error',
                    'The event could not be deleted.',
                  )}
            </Alert>
          )}
        </ConfirmDeleteDialog>
      )}
    </>
  );
}

function DetailField({
  label,
  children,
}: PropsWithChildren<{ label: string }>) {
  return (
    <Box>
      <Typography color="text.secondary" component="dt" variant="body2">
        {label}
      </Typography>
      <Box component="dd" sx={{ m: 0 }}>
        {children}
      </Box>
    </Box>
  );
}

function calendarEventSelectionKey(
  event: CalendarEvent | undefined,
  recurrenceId: CalendarEventDateTime | undefined,
): string | undefined {
  if (!event) {
    return undefined;
  }

  const recurrenceIdentity = recurrenceId
    ? calendarEventRecurrenceIdentity(recurrenceId)
    : '';
  return JSON.stringify([event.calendarId, event.id, recurrenceIdentity]);
}

type VisibleCalendarEventExternalLink = {
  kind: CalendarEventExternalLink['kind'];
  href: string;
  label: string;
};

function getVisibleCalendarExternalLinks(
  event: CalendarEvent,
  t: (key: string, defaultValue: string) => string,
): VisibleCalendarEventExternalLink[] {
  if (!Array.isArray(event.externalLinks)) {
    return [];
  }

  return event.externalLinks
    .slice(0, MAX_CALENDAR_EVENT_EXTERNAL_LINKS)
    .flatMap((candidate) => {
      try {
        if (!candidate || typeof candidate !== 'object') {
          return [];
        }

        const href = canonicalizeCalendarExternalUrl(candidate.href);
        if (!href) {
          return [];
        }

        let label: string;
        switch (candidate.kind) {
          case 'event':
            label = t('calendarEvents.details.eventWebsite', 'Event website');
            break;
          case 'attachment':
            label = t('calendarEvents.details.attachment', 'Attachment');
            break;
          case 'conference':
            label =
              boundCalendarEventExternalLinkLabel(candidate.label) ??
              t('calendarEvents.details.conference', 'Conference');
            break;
          default:
            return [];
        }

        return [{ kind: candidate.kind, href, label }];
      } catch {
        // An in-memory producer may supply malformed link objects.
        return [];
      }
    });
}

function getMatrixRoomHref(roomId: unknown): string | undefined {
  if (!isSafeMatrixRoomId(roomId)) {
    return undefined;
  }
  const encodedRoomId = encodeURIComponent(roomId).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return canonicalizeCalendarExternalUrl(
    `https://matrix.to/#/${encodedRoomId}`,
  );
}

function isSafeMatrixRoomId(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length < 4 ||
    value.length > 255 ||
    value.trim() !== value ||
    !value.startsWith('!') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('?') ||
    value.includes('#')
  ) {
    return false;
  }
  const separatorIndex = value.indexOf(':');
  if (separatorIndex === -1) {
    return /^![A-Za-z0-9_-]{43}$/u.test(value);
  }
  if (separatorIndex < 2 || separatorIndex === value.length - 1) {
    return false;
  }
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint === undefined ||
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x061c ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      return false;
    }
  }
  return true;
}

function uniqueRecurrenceIds(
  recurrenceIds: CalendarEventDateTime[],
): CalendarEventDateTime[] {
  const seen = new Set<string>();
  return recurrenceIds.filter((recurrenceId) => {
    const identity = calendarEventRecurrenceIdentity(recurrenceId);
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
}

function formatRecurrenceIdentity(
  recurrenceId: CalendarEventDateTime,
  locale: string,
  viewerTimezone = DateTime.local().zoneName ?? 'UTC',
): string {
  if (recurrenceId.type === 'date') {
    return DateTime.fromISO(recurrenceId.value, { zone: 'UTC' })
      .setLocale(locale)
      .toLocaleString(DateTime.DATE_MED);
  }

  const sourceTimezone =
    recurrenceId.type === 'floating-date-time'
      ? viewerTimezone
      : recurrenceId.value.timezone;
  const local =
    recurrenceId.type === 'floating-date-time'
      ? recurrenceId.value
      : recurrenceId.value.local;
  return DateTime.fromISO(local, { zone: sourceTimezone })
    .setZone(viewerTimezone)
    .setLocale(locale)
    .toLocaleString(DateTime.DATETIME_MED);
}

export function formatCalendarEventTime(
  event: CalendarEvent,
  locale: string,
  allDayLabel: string,
  viewerTimezone = DateTime.local().zoneName ?? 'UTC',
): string {
  if (isAllDayCalendarEvent(event)) {
    const start = DateTime.fromISO(event.timing.startDate).setLocale(locale);
    const endExclusive = DateTime.fromISO(event.timing.endDate).setLocale(
      locale,
    );
    const endInclusive = endExclusive.minus({ days: 1 });

    if (start.hasSame(endInclusive, 'day')) {
      return `${start.toLocaleString(DateTime.DATE_FULL)} · ${allDayLabel}`;
    }

    return `${start.toLocaleString(DateTime.DATE_FULL)} – ${endInclusive.toLocaleString(
      DateTime.DATE_FULL,
    )} · ${allDayLabel}`;
  }

  if (!isTimedCalendarEvent(event)) {
    return '';
  }

  const start = calendarEventTimedDateTimeToDateTime(
    event.timing.start,
    viewerTimezone,
  ).setLocale(locale);
  const end = calendarEventTimedDateTimeToDateTime(
    event.timing.end,
    viewerTimezone,
  ).setLocale(locale);

  if (start.hasSame(end, 'day')) {
    return `${start.toLocaleString(DateTime.DATE_FULL)} · ${start.toLocaleString(
      DateTime.TIME_SIMPLE,
    )}–${end.toLocaleString(DateTime.TIME_SIMPLE)}`;
  }

  return `${start.toLocaleString(DateTime.DATETIME_MED)} – ${end.toLocaleString(
    DateTime.DATETIME_MED,
  )}`;
}

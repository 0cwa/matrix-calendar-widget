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
  type Calendar,
  type CalendarId,
} from '@matrix-calendar-widget/calendar';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CalendarPublicFeedPublication,
  isCalendarPublicFeedRepository,
  useCalendarRepository,
} from '../../calendar';
import { calendarDisplayName } from './CalendarColorDot';

type CalendarPublicFeedDialogProps = {
  calendars: Calendar[];
  onClose: () => void;
  open: boolean;
};

export function CalendarPublicFeedDialog({
  calendars,
  onClose,
  open,
}: CalendarPublicFeedDialogProps) {
  const { t } = useTranslation();
  const repository = useCalendarRepository();
  const feedRepository = isCalendarPublicFeedRepository(repository)
    ? repository
    : undefined;
  const [calendarId, setCalendarId] = useState<CalendarId | ''>(
    calendars[0]?.id ?? '',
  );
  const [publication, setPublication] =
    useState<CalendarPublicFeedPublication>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const [denied, setDenied] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const generation = useRef(0);
  const selectedCalendar = calendars.find(
    (calendar) => calendar.id === calendarId,
  );
  const hasSelectedCalendar = Boolean(selectedCalendar);
  useLayoutEffect(() => {
    generation.current += 1;
    setPublication(undefined);
    setBusy(false);
    setLoading(false);
    setCopied(false);
    setConfirmed(false);
    setError(undefined);
    setDenied(false);
    return () => {
      generation.current += 1;
    };
  }, [calendarId, hasSelectedCalendar, open, feedRepository]);
  const supportedComponents = selectedCalendar?.supportedComponents;
  const advertisesAdditionalComponents =
    supportedComponents !== undefined &&
    (!supportedComponents.includes('VEVENT') ||
      supportedComponents.some((component) => component !== 'VEVENT'));

  useEffect(() => {
    if (!calendars.some((calendar) => calendar.id === calendarId)) {
      setCalendarId(calendars[0]?.id ?? '');
    }
  }, [calendarId, calendars]);

  useEffect(() => {
    if (!open || !feedRepository || !calendarId || !hasSelectedCalendar) return;

    let current = true;
    const requestGeneration = generation.current;
    const isCurrent = () => current && generation.current === requestGeneration;
    setLoading(true);
    setPublication(undefined);
    setError(undefined);
    setCopied(false);
    setConfirmed(false);
    void feedRepository
      .getPublicCalendarFeedPublication(calendarId)
      .then((result) => {
        if (isCurrent()) setPublication(result);
        return result;
      })
      .catch((caught: unknown) => {
        if (isCurrent()) {
          const isDenied =
            caught instanceof CalendarRepositoryError &&
            caught.code === 'permission-denied';
          setDenied(isDenied);
          setPublication(undefined);
          setError(
            isDenied
              ? t(
                  'calendarPublicFeed.managementDenied',
                  'You need calendar management permission to manage this public feed. Ask a room moderator or server administrator.',
                )
              : t(
                  'calendarPublicFeed.loadFailed',
                  'Could not load public feed settings. Check your connection and your permission to manage this calendar, then try again.',
                ),
          );
        }
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });

    return () => {
      current = false;
    };
  }, [calendarId, feedRepository, loadAttempt, open, t, hasSelectedCalendar]);

  const publish = async () => {
    if (!feedRepository || !calendarId || !confirmed) return;
    const requestGeneration = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await feedRepository.publishPublicCalendarFeed(
        calendarId,
        true,
      );
      if (generation.current !== requestGeneration) return;
      setPublication(result);
      setConfirmed(false);
    } catch (error) {
      if (generation.current !== requestGeneration) return;
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'permission-denied'
      ) {
        setDenied(true);
        setError(
          t(
            'calendarPublicFeed.managementDenied',
            'You need calendar management permission to manage this public feed. Ask a room moderator or server administrator.',
          ),
        );
        return;
      }
      setError(
        error instanceof CalendarRepositoryError &&
          error.code === 'unsupported-calendar-components'
          ? t(
              'calendarPublicFeed.unsupportedComponents',
              'This calendar contains components other than events. Public feeds require a VEVENT-only calendar, so the server refused to publish it.',
            )
          : t(
              'calendarPublicFeed.publishFailed',
              'Could not publish this calendar. Check your permissions and try again.',
            ),
      );
    } finally {
      if (generation.current === requestGeneration) setBusy(false);
    }
  };

  const unpublish = async () => {
    if (!feedRepository || !calendarId) return;
    const requestGeneration = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result =
        await feedRepository.unpublishPublicCalendarFeed(calendarId);
      if (generation.current !== requestGeneration) return;
      setPublication(result);
      setConfirmed(false);
      setCopied(false);
    } catch (error) {
      if (generation.current !== requestGeneration) return;
      if (
        error instanceof CalendarRepositoryError &&
        error.code === 'permission-denied'
      ) {
        setDenied(true);
        setError(
          t(
            'calendarPublicFeed.managementDenied',
            'You need calendar management permission to manage this public feed. Ask a room moderator or server administrator.',
          ),
        );
        return;
      }
      setError(
        t(
          'calendarPublicFeed.unpublishFailed',
          'Could not unpublish this calendar. Check your permissions and try again.',
        ),
      );
    } finally {
      if (generation.current === requestGeneration) setBusy(false);
    }
  };

  const copyUrl = async () => {
    if (!publication?.url) return;
    const requestGeneration = generation.current;
    try {
      await navigator.clipboard.writeText(publication.url);
      if (generation.current === requestGeneration) setCopied(true);
    } catch {
      if (generation.current !== requestGeneration) return;
      setError(
        t(
          'calendarPublicFeed.copyFailed',
          'Copy failed. Select and copy the feed URL above.',
        ),
      );
    }
  };

  const subscribeUrl = publication?.url?.replace(/^https?:/u, 'webcal:');

  return (
    <Dialog
      fullWidth
      maxWidth="sm"
      onClose={busy ? undefined : onClose}
      open={open}
    >
      <DialogTitle>
        {t('calendarPublicFeed.title', 'Public read-only subscription')}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography color="text.secondary" variant="body2">
            {t(
              'calendarPublicFeed.intro',
              'Publish a link that calendar apps can subscribe to. Subscribers can read events but cannot change them. For a room calendar, publishing needs calendar management permission; ask a room moderator or your server administrator about it.',
            )}
          </Typography>

          <FormControl fullWidth>
            <InputLabel id="public-feed-calendar-label">
              {t('calendarPublicFeed.calendar', 'Calendar')}
            </InputLabel>
            <Select
              disabled={loading || busy}
              label={t('calendarPublicFeed.calendar', 'Calendar')}
              labelId="public-feed-calendar-label"
              onChange={(event) => {
                setConfirmed(false);
                setError(undefined);
                setCopied(false);
                setCalendarId(event.target.value as CalendarId);
              }}
              value={hasSelectedCalendar ? calendarId : ''}
            >
              {calendars.map((calendar) => (
                <MenuItem key={calendar.id} value={calendar.id}>
                  {calendarDisplayName(calendar, calendars)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Alert severity="warning">
            {t(
              'calendarPublicFeed.publicWarning',
              'Anyone with the link can read every event in this calendar. The feed is not limited to Matrix room members. Unpublishing blocks future requests but cannot retract copies already downloaded.',
            )}
          </Alert>

          {advertisesAdditionalComponents && (
            <Alert severity="info">
              {t(
                'calendarPublicFeed.additionalComponents',
                'This calendar reports component types beyond VEVENT, such as tasks or journal entries, or does not advertise VEVENT support. Public feeds require VEVENT-only content; the server checks the feed before publishing and on every read.',
              )}
            </Alert>
          )}

          {error && <Alert severity="error">{error}</Alert>}
          {error &&
            !denied &&
            !publication &&
            !loading &&
            selectedCalendar &&
            open && (
              <Button
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                variant="outlined"
              >
                {t('calendarPublicFeed.retry', 'Try again')}
              </Button>
            )}
          {loading && (
            <Typography aria-live="polite" role="status">
              {t('calendarPublicFeed.loading', 'Loading feed settings…')}
            </Typography>
          )}

          {!loading && publication && !publication.enabled && (
            <Alert severity="info">
              {t(
                'calendarPublicFeed.disabled',
                'Public feeds are not enabled by this server.',
              )}
            </Alert>
          )}

          {!loading && publication?.published && publication.url && (
            <Stack spacing={1}>
              <TextField
                fullWidth
                inputProps={{
                  readOnly: true,
                  'aria-label': t('calendarPublicFeed.url', 'Public feed URL'),
                }}
                label={t('calendarPublicFeed.url', 'Public feed URL')}
                value={publication.url}
              />
              <Stack direction="row" flexWrap="wrap" gap={1}>
                <Button disabled={busy} onClick={copyUrl} variant="outlined">
                  {copied
                    ? t('calendarPublicFeed.copied', 'Copied')
                    : t('calendarPublicFeed.copy', 'Copy URL')}
                </Button>
                <Button
                  component="a"
                  href={subscribeUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                  variant="outlined"
                >
                  {t(
                    'calendarPublicFeed.subscribe',
                    'Subscribe in a calendar app',
                  )}
                </Button>
                <Button
                  color="error"
                  disabled={busy}
                  onClick={() => void unpublish()}
                  variant="outlined"
                >
                  {t('calendarPublicFeed.unpublish', 'Unpublish')}
                </Button>
              </Stack>
            </Stack>
          )}

          {!loading && publication?.published && !publication.url && (
            <Stack spacing={1}>
              <Alert severity="warning">
                {t(
                  'calendarPublicFeed.urlUnavailable',
                  'This calendar is published, but the server cannot provide its public URL. Unpublish it here or ask the server administrator to restore feed configuration.',
                )}
              </Alert>
              <Button
                color="error"
                disabled={busy}
                onClick={() => void unpublish()}
                variant="outlined"
              >
                {t('calendarPublicFeed.unpublish', 'Unpublish')}
              </Button>
            </Stack>
          )}

          {!loading &&
            publication &&
            !publication.published &&
            publication.enabled && (
              <FormControlLabel
                control={
                  <Checkbox
                    disabled={busy}
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                }
                label={t(
                  'calendarPublicFeed.confirm',
                  'I understand that anyone with the link can read this calendar.',
                )}
              />
            )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          {t('common.close', 'Close')}
        </Button>
        {!loading &&
          publication &&
          !publication.published &&
          publication.enabled && (
            <Button
              disabled={!confirmed || busy || loading || !calendarId}
              onClick={() => void publish()}
              variant="contained"
            >
              {t('calendarPublicFeed.publish', 'Publish feed')}
            </Button>
          )}
      </DialogActions>
    </Dialog>
  );
}

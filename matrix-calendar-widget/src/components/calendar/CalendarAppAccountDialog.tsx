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

import { CalendarRepositoryError } from '@matrix-calendar-widget/calendar';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  davx5SetupUri,
  isCalendarAppAccountRepository,
  useCalendarRepository,
  type CalendarAppAccount,
  type CalendarAppAccountOverview,
  type CalendarAppAccountSource,
  type CreatedCalendarAppAccount,
} from '../../calendar';
import { CredentialField } from './CalendarPrivateClientDialog';

type CalendarAppAccountDialogProps = {
  open: boolean;
  onClose: () => void;
  /** Opens the existing one-calendar flow, when the user can use it. */
  onChooseSingleCalendar?: () => void;
};

type AccountError =
  | 'unavailable'
  | 'capacity'
  | 'load'
  | 'create'
  | 'revoke'
  | 'refresh'
  | 'sharing'
  | 'copy';

type CopiedField = 'url' | 'username' | 'password';

/**
 * One read-only CalDAV account that syncs the user's personal calendars and
 * every eligible room calendar (ADR049). Secrets stay in component memory.
 */
export function CalendarAppAccountDialog({
  open,
  onClose,
  onChooseSingleCalendar,
}: CalendarAppAccountDialogProps) {
  const { t } = useTranslation();
  const repository = useCalendarRepository();
  const accounts = isCalendarAppAccountRepository(repository)
    ? repository
    : undefined;
  const [overview, setOverview] = useState<CalendarAppAccountOverview>();
  const [created, setCreated] = useState<CreatedCalendarAppAccount>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<AccountError>();
  const [confirm, setConfirm] = useState<{
    appId: string;
    action: 'revoke' | 'replace';
  }>();
  const [copied, setCopied] = useState<Partial<Record<CopiedField, boolean>>>(
    {},
  );
  const [pendingClose, setPendingClose] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (!accounts) return;
    const requestGeneration = generation.current;
    setLoading(true);
    try {
      const next = await accounts.getCalendarAppAccountOverview();
      if (generation.current === requestGeneration) {
        setOverview(next);
        setError(undefined);
      }
    } catch (cause) {
      if (generation.current === requestGeneration) {
        setError(accountError(cause, 'load'));
      }
    } finally {
      if (generation.current === requestGeneration) setLoading(false);
    }
  }, [accounts]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, loadAttempt]);

  const reset = () => {
    generation.current += 1;
    setCreated(undefined);
    setCopied({});
    setOverview(undefined);
    setError(undefined);
    setConfirm(undefined);
    setBusy(undefined);
    setLoading(false);
  };

  const close = () => {
    reset();
    setPendingClose(false);
    onClose();
  };

  const requestClose = () => {
    if (created) setPendingClose(true);
    else close();
  };

  const run = async (
    key: string,
    fallback: AccountError,
    operation: () => Promise<void>,
  ) => {
    if (busy) return;
    const requestGeneration = generation.current;
    setBusy(key);
    setError(undefined);
    try {
      await operation();
      if (generation.current === requestGeneration) await load();
    } catch (cause) {
      if (generation.current === requestGeneration) {
        setError(accountError(cause, fallback));
      }
    } finally {
      if (generation.current === requestGeneration) setBusy(undefined);
    }
  };

  const create = (replacing?: string) =>
    run(replacing ? `replace:${replacing}` : 'create', 'create', async () => {
      if (!accounts) return;
      setCreated(undefined);
      setCopied({});
      const result = await accounts.createCalendarAppAccount();
      setCreated(result);
      setConfirm(undefined);
      if (replacing) {
        // Revoke the old device only after the new details exist.
        try {
          await accounts.revokeCalendarAppAccount(replacing);
        } catch {
          setError('revoke');
        }
      }
    });

  const createAndOpenDavx5 = () => {
    if (busy || !accounts) return;
    // Keep the browser's user activation while the account request is in flight.
    // If the browser blocks this tab, account creation still succeeds and the
    // validated retry link and manual details remain available below.
    const setupWindow = window.open('about:blank', '_blank');
    run('create-open', 'create', async () => {
      setCreated(undefined);
      setCopied({});
      const result = await accounts
        .createCalendarAppAccount()
        .catch((cause) => {
          setupWindow?.close();
          throw cause;
        });
      setCreated(result);
      setConfirm(undefined);

      const setupUri = davx5SetupUri(result.setupUrl);
      if (setupWindow && setupUri) {
        try {
          setupWindow.opener = null;
          setupWindow.location.replace(setupUri);
          return;
        } catch {
          // Keep the credentials visible when the browser refuses navigation.
        }
      }
      setupWindow?.close();
    });
  };

  const revoke = (appId: string) =>
    run(`revoke:${appId}`, 'revoke', async () => {
      await accounts?.revokeCalendarAppAccount(appId);
      setConfirm(undefined);
    });

  const refresh = (appId: string) =>
    run(`refresh:${appId}`, 'refresh', async () => {
      await accounts?.refreshCalendarAppAccount(appId);
    });

  const setSharing = (enabled: boolean) =>
    run('sharing', 'sharing', async () => {
      await accounts?.setRoomCalendarAppSharing(enabled);
    });

  const copy = async (field: CopiedField, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied((current) => ({ ...current, [field]: true }));
    } catch {
      setError('copy');
    }
  };

  const activeAccounts =
    overview?.accounts.filter((account) => account.state !== 'revoked') ?? [];
  const davx5 = created ? davx5SetupUri(created.setupUrl) : undefined;
  const supportsDavx5Setup =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  const room = overview?.roomSubscriptions;

  return (
    <Dialog
      aria-labelledby="calendar-app-account-title"
      fullWidth
      maxWidth="sm"
      onClose={requestClose}
      open={open}
    >
      <DialogTitle id="calendar-app-account-title">
        {t('calendarAppAccount.title', 'Add to my calendar app')}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography color="text.secondary" variant="body2">
            {t(
              'calendarAppAccount.description',
              'Create one read-only account for a calendar app such as Apple Calendar, DAVx⁵ or Thunderbird. It shows your personal calendars and the room calendars you can see, each as its own calendar. Make changes in Matrix.',
            )}
          </Typography>

          {loading && (
            <Typography aria-live="polite" role="status">
              {t('calendarAppAccount.loading', 'Loading calendars…')}
            </Typography>
          )}

          {error && (
            <Alert severity={error === 'unavailable' ? 'info' : 'error'}>
              {accountErrorMessage(t, error)}
            </Alert>
          )}
          {error === 'load' && !loading && (
            <Button
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              sx={{ alignSelf: 'flex-start' }}
              variant="outlined"
            >
              {t('calendarAppAccount.retry', 'Try again')}
            </Button>
          )}

          {overview && !created && (
            <SourceList
              sources={overview.sources}
              title={t('calendarAppAccount.syncTitle', 'These calendars sync')}
            />
          )}

          {room && (
            <Paper variant="outlined" sx={{ p: 1.5 }}>
              {room.canManage ? (
                <FormControlLabel
                  control={
                    <Switch
                      checked={room.enabled}
                      disabled={busy !== undefined}
                      onChange={(event) =>
                        void setSharing(event.target.checked)
                      }
                    />
                  }
                  label={t(
                    'calendarAppAccount.roomSharing',
                    'Let members sync this room’s calendar to their calendar apps',
                  )}
                />
              ) : (
                <Typography color="text.secondary" variant="body2">
                  {room.enabled
                    ? t(
                        'calendarAppAccount.roomShared',
                        'This room’s calendar can sync to members’ calendar apps.',
                      )
                    : t(
                        'calendarAppAccount.roomNotShared',
                        'This room’s calendar does not sync to calendar apps. A calendar manager can turn this on.',
                      )}
                </Typography>
              )}
            </Paper>
          )}

          {created && (
            <Stack spacing={1.5}>
              <Typography component="h2" variant="subtitle1">
                {t('calendarAppAccount.createdTitle', 'Account created')}
              </Typography>
              <Alert role="note" severity="warning">
                {t(
                  'calendarAppAccount.oneTimeWarning',
                  'The app password is shown only once. Save it in your calendar app now; never use your Matrix password there.',
                )}
              </Alert>
              <SourceList
                sources={created.sources}
                title={t(
                  'calendarAppAccount.syncTitle',
                  'These calendars sync',
                )}
              />
              {davx5 && (
                <Stack spacing={0.5}>
                  <Button
                    href={davx5}
                    rel="noopener noreferrer"
                    sx={{ alignSelf: 'flex-start' }}
                    variant="contained"
                  >
                    {t(
                      'calendarAppAccount.openDavx5',
                      'Open in DAVx⁵ (Android)',
                    )}
                  </Button>
                  <Typography color="text.secondary" variant="caption">
                    {t(
                      'calendarAppAccount.davx5Help',
                      'DAVx⁵ opens with the server address. Enter the username and app password below.',
                    )}
                  </Typography>
                </Stack>
              )}
              <Typography color="text.secondary" variant="body2">
                {t(
                  'calendarAppAccount.manualHelp',
                  'Apple Calendar: Settings › Calendar › Accounts › Add Account › Other › Add CalDAV Account. Thunderbird and other apps: add a CalDAV calendar account. Enter these details:',
                )}
              </Typography>
              <CredentialField
                copied={!!copied.url}
                copyLabel={t('calendarAppAccount.copyUrl', 'Copy address')}
                label={t('calendarAppAccount.url', 'Server address')}
                onCopy={() => void copy('url', created.setupUrl)}
                value={created.setupUrl}
              />
              <CredentialField
                copied={!!copied.username}
                copyLabel={t(
                  'calendarAppAccount.copyUsername',
                  'Copy username',
                )}
                label={t('calendarAppAccount.username', 'Username')}
                onCopy={() => void copy('username', created.username)}
                value={created.username}
              />
              <CredentialField
                copied={!!copied.password}
                copyLabel={t(
                  'calendarAppAccount.copyPassword',
                  'Copy password',
                )}
                label={t('calendarAppAccount.password', 'App password')}
                onCopy={() => void copy('password', created.secret)}
                value={created.secret}
              />
              <Typography color="text.secondary" variant="body2">
                {t(
                  'calendarAppAccount.afterSetup',
                  'Your app finds the calendars by itself and can hide any of them. When you join or leave a room, the next sync adds or removes its calendar. Calendars you add elsewhere appear after you open this widget again. The account expires after 90 days.',
                )}
              </Typography>
            </Stack>
          )}

          {activeAccounts.length > 0 && (
            <Stack spacing={1}>
              <Typography component="h2" variant="subtitle1">
                {t('calendarAppAccount.devicesTitle', 'Connected apps')}
              </Typography>
              {activeAccounts.map((account) => (
                <AccountRow
                  account={account}
                  busy={busy}
                  confirm={confirm}
                  key={account.appId}
                  onCancel={() => setConfirm(undefined)}
                  onConfirm={(action) =>
                    action === 'revoke'
                      ? void revoke(account.appId)
                      : void create(account.appId)
                  }
                  onRefresh={() => void refresh(account.appId)}
                  onRequest={(action) =>
                    setConfirm({ appId: account.appId, action })
                  }
                />
              ))}
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        {onChooseSingleCalendar && !created && (
          <Button
            disabled={busy !== undefined}
            onClick={() => {
              close();
              onChooseSingleCalendar();
            }}
          >
            {t('calendarAppAccount.singleCalendar', 'One calendar only')}
          </Button>
        )}
        <Button disabled={busy !== undefined} onClick={requestClose}>
          {t('common.close', 'Close')}
        </Button>
        {overview && !created && error !== 'unavailable' && (
          <Stack direction="row" flexWrap="wrap" gap={1}>
            {supportsDavx5Setup && (
              <Button
                disabled={busy !== undefined}
                onClick={createAndOpenDavx5}
                variant="contained"
              >
                {busy === 'create-open'
                  ? t('calendarAppAccount.creating', 'Creating account…')
                  : t(
                      'calendarAppAccount.createAndOpenDavx5',
                      'Create and open in DAVx⁵',
                    )}
              </Button>
            )}
            <Button
              disabled={busy !== undefined}
              onClick={() => void create()}
              variant={supportsDavx5Setup ? 'outlined' : 'contained'}
            >
              {busy === 'create'
                ? t('calendarAppAccount.creating', 'Creating account…')
                : t('calendarAppAccount.create', 'Create account')}
            </Button>
          </Stack>
        )}
      </DialogActions>
      <Dialog
        aria-labelledby="calendar-app-account-discard-title"
        onClose={() => setPendingClose(false)}
        open={pendingClose}
      >
        <DialogTitle id="calendar-app-account-discard-title">
          {t(
            'calendarAppAccount.discardConfirm',
            'The app password is shown once. Save it before leaving.',
          )}
        </DialogTitle>
        <DialogActions>
          <Button autoFocus onClick={() => setPendingClose(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button color="error" onClick={close}>
            {t('calendarAppAccount.confirmDiscard', 'Leave without saving')}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}

function SourceList({
  sources,
  title,
}: {
  sources: readonly CalendarAppAccountSource[];
  title: string;
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={0.5}>
      <Typography component="h2" variant="subtitle2">
        {title}
      </Typography>
      {sources.length === 0 ? (
        <Typography color="text.secondary" variant="body2">
          {t(
            'calendarAppAccount.noSources',
            'No calendars are available yet. Room calendars appear once a calendar manager lets them sync.',
          )}
        </Typography>
      ) : (
        <List dense disablePadding>
          {sources.map((source, index) => (
            <ListItem
              disableGutters
              key={`${source.target}:${source.roomId ?? ''}:${index}`}
            >
              <ListItemText
                primary={source.name}
                secondary={
                  source.target === 'personal'
                    ? t('calendarAppAccount.personal', 'Personal')
                    : t('calendarAppAccount.room', 'Room calendar')
                }
              />
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}

function AccountRow({
  account,
  busy,
  confirm,
  onCancel,
  onConfirm,
  onRefresh,
  onRequest,
}: {
  account: CalendarAppAccount;
  busy: string | undefined;
  confirm: { appId: string; action: 'revoke' | 'replace' } | undefined;
  onCancel: () => void;
  onConfirm: (action: 'revoke' | 'replace') => void;
  onRefresh: () => void;
  onRequest: (action: 'revoke' | 'replace') => void;
}) {
  const { t } = useTranslation();
  const confirming = confirm?.appId === account.appId ? confirm : undefined;
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Stack spacing={1}>
        <Typography color="text.secondary" variant="body2">
          {t('calendarAppAccount.createdLabel', {
            date: formatDate(account.createdAt),
            defaultValue: 'Created {{date}}',
          })}
          {' · '}
          {t('calendarAppAccount.expiresLabel', {
            date: formatDate(account.expiresAt),
            defaultValue: 'Expires {{date}}',
          })}
        </Typography>
        {confirming ? (
          <Alert severity="warning">
            <Stack spacing={1}>
              <Typography variant="body2">
                {confirming.action === 'revoke'
                  ? t(
                      'calendarAppAccount.revokeConfirm',
                      'Stop syncing to this app? Events it already downloaded stay on the device.',
                    )
                  : t(
                      'calendarAppAccount.replaceConfirm',
                      'Create new details and stop the old ones? Enter the new password in your app right away.',
                    )}
              </Typography>
              <Stack direction="row" flexWrap="wrap" gap={1}>
                <Button
                  disabled={busy !== undefined}
                  onClick={onCancel}
                  size="small"
                >
                  {t('common.cancel', 'Cancel')}
                </Button>
                <Button
                  color={confirming.action === 'revoke' ? 'error' : 'primary'}
                  disabled={busy !== undefined}
                  onClick={() => onConfirm(confirming.action)}
                  size="small"
                  variant="contained"
                >
                  {confirming.action === 'revoke'
                    ? t('calendarAppAccount.confirmRevoke', 'Stop syncing')
                    : t('calendarAppAccount.confirmReplace', 'Replace')}
                </Button>
              </Stack>
            </Stack>
          </Alert>
        ) : (
          <Stack direction="row" flexWrap="wrap" gap={1}>
            <Button
              disabled={busy !== undefined}
              onClick={onRefresh}
              size="small"
              variant="outlined"
            >
              {busy === `refresh:${account.appId}`
                ? t('calendarAppAccount.refreshing', 'Checking…')
                : t('calendarAppAccount.refresh', 'Add new calendars')}
            </Button>
            <Button
              disabled={busy !== undefined}
              onClick={() => onRequest('replace')}
              size="small"
              variant="outlined"
            >
              {t('calendarAppAccount.replace', 'Replace password')}
            </Button>
            <Button
              color="error"
              disabled={busy !== undefined}
              onClick={() => onRequest('revoke')}
              size="small"
              variant="outlined"
            >
              {t('calendarAppAccount.revoke', 'Stop syncing')}
            </Button>
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}

function accountError(cause: unknown, fallback: AccountError): AccountError {
  if (!(cause instanceof CalendarRepositoryError)) return fallback;
  if (cause.code === 'capability-unavailable') return 'unavailable';
  if (cause.code === 'private-client-capacity-reached') return 'capacity';
  return fallback;
}

function accountErrorMessage(t: TFunction, error: AccountError): string {
  switch (error) {
    case 'unavailable':
      return t(
        'calendarAppAccount.unavailable',
        'Calendar app accounts are not available on this server.',
      );
    case 'capacity':
      return t(
        'calendarAppAccount.capacity',
        'You have reached the limit of calendar app accounts. Stop syncing an unused app and try again.',
      );
    case 'load':
      return t(
        'calendarAppAccount.loadFailed',
        'Could not load your calendars. Check your connection and try again.',
      );
    case 'create':
      return t(
        'calendarAppAccount.createFailed',
        'Could not create the account. Try again.',
      );
    case 'revoke':
      return t(
        'calendarAppAccount.revokeFailed',
        'Could not stop syncing. Try again.',
      );
    case 'refresh':
      return t(
        'calendarAppAccount.refreshFailed',
        'Could not add new calendars. Try again.',
      );
    case 'sharing':
      return t(
        'calendarAppAccount.sharingFailed',
        'Could not change calendar app sharing for this room.',
      );
    case 'copy':
      return t(
        'calendarAppAccount.copyFailed',
        'Copy failed. Select and copy the value above.',
      );
  }
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
    new Date(value),
  );
}

/* Modified for Matrix Calendar Widget fork, 2026. */
/*
 * Copyright 2022 Nordeck IT + Consulting GmbH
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

import Joi from 'joi';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import {
  DEFAULT_CALDAV_EVENT_RESPONSE_MAX_BYTES,
  MAX_CALDAV_EVENT_RESPONSE_MAX_BYTES,
} from './caldav/CalDavTransportLimits';
import { IAppConfiguration } from './IAppConfiguration';
import { isMatrixServerName } from './service/MatrixIdentifiers';
import { parseRoomCalendarBindings } from './service/RoomCalendarBindingResolver';
import type { RoomCalendarPrincipalMode } from './service/RoomCalendarPrincipalIdentity';
import { parseSableCalendarMirrorPairs } from './service/SableCalendarMirror';

const optionalEnvironmentValue = (
  value: string | undefined,
): string | undefined => (value === '' ? undefined : value);

const isLoopbackAddress = (hostname: string): boolean => {
  const normalizedHostname = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (normalizedHostname === 'localhost') {
    return true;
  }
  if (isIP(normalizedHostname) === 4) {
    return normalizedHostname.startsWith('127.');
  }
  return normalizedHostname === '::1';
};

const validateOpenIdUserInfoOrigin: Joi.CustomValidator<string> = (
  value,
  helpers,
) => {
  const match = value.match(/^https?:\/\/([^/?#]+)\/?$/i);
  if (value !== value.trim() || !match || match[1].includes('@')) {
    return helpers.error('any.invalid');
  }

  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    return helpers.error('any.invalid');
  }

  if (
    origin.origin === 'null' ||
    origin.pathname !== '/' ||
    origin.search !== '' ||
    origin.hash !== '' ||
    origin.username !== '' ||
    origin.password !== '' ||
    (origin.protocol === 'http:' && !isLoopbackAddress(origin.hostname))
  ) {
    return helpers.error('any.invalid');
  }

  return value;
};

const openIdUserInfoOriginSchema = Joi.string()
  .empty('')
  .custom(validateOpenIdUserInfoOrigin);

const validatePublicCalendarFeedOrigin: Joi.CustomValidator<string> = (
  value,
  helpers,
) => {
  const match = value.match(/^https?:\/\/([^/?#]+)\/?$/iu);
  if (value !== value.trim() || !match || match[1].includes('@')) {
    return helpers.error('any.invalid');
  }

  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    return helpers.error('any.invalid');
  }

  if (
    origin.origin === 'null' ||
    origin.pathname !== '/' ||
    origin.search !== '' ||
    origin.hash !== '' ||
    origin.username !== '' ||
    origin.password !== '' ||
    (origin.protocol === 'http:' && !isLoopbackAddress(origin.hostname))
  ) {
    return helpers.error('any.invalid');
  }

  return origin.origin;
};

const publicCalendarFeedOriginSchema = Joi.string()
  .empty('')
  .custom(validatePublicCalendarFeedOrigin);

function decodePublicCalendarFeedSigningKey(
  directValue: string | undefined,
  filePath: string | undefined,
): Buffer | undefined {
  if (directValue && filePath) {
    throw new Error(
      'Configure only one public calendar feed signing key source',
    );
  }
  if (!directValue && !filePath) return undefined;

  let encodedKey = directValue;
  if (filePath) {
    try {
      encodedKey = readFileSync(filePath, 'utf8').replace(/\r?\n$/u, '');
    } catch {
      throw new Error('Public calendar feed signing key file is unavailable');
    }
  }
  if (!encodedKey || !/^[A-Za-z0-9_-]{43}$/u.test(encodedKey)) {
    throw new Error('Public calendar feed signing key is invalid');
  }

  const key = Buffer.from(encodedKey, 'base64url');
  if (key.byteLength !== 32 || key.toString('base64url') !== encodedKey) {
    throw new Error('Public calendar feed signing key is invalid');
  }
  return key;
}

function decodePrivateCalendarClientKey(
  value: string | undefined,
  label: 'epoch' | 'callback',
): Buffer | undefined {
  if (!value) return undefined;
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) {
    throw new Error(`Private calendar client ${label} key is invalid`);
  }
  const key = Buffer.from(value, 'base64url');
  if (key.byteLength !== 32 || key.toString('base64url') !== value) {
    throw new Error(`Private calendar client ${label} key is invalid`);
  }
  return key;
}

function validatePublicCalendarFeedConfiguration(
  value: Record<string, unknown>,
): boolean {
  const hasOrigin =
    typeof value.MATRIX_CALENDAR_PUBLIC_FEED_ORIGIN === 'string';
  const hasDirectKey =
    typeof value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY === 'string';
  const hasFileKey =
    typeof value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY_FILE === 'string';
  if (hasDirectKey && hasFileKey) return false;
  return hasOrigin === (hasDirectKey || hasFileKey);
}

function validatePrivateCalendarClientConfiguration(
  value: Record<string, unknown>,
): boolean {
  if (value.MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED !== true) return true;
  if (
    typeof value.MATRIX_CALENDAR_PRIVATE_CLIENT_ORIGIN === 'string' &&
    typeof value.MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_URL === 'string' &&
    typeof value.MATRIX_CALENDAR_PRIVATE_CLIENT_EPOCH_KEY === 'string' &&
    typeof value.MATRIX_CALENDAR_PRIVATE_CLIENT_CALLBACK_KEY === 'string' &&
    typeof value.RADICALE_URL === 'string'
  ) {
    try {
      const epochKey = decodePrivateCalendarClientKey(
        value.MATRIX_CALENDAR_PRIVATE_CLIENT_EPOCH_KEY,
        'epoch',
      );
      const callbackKey = decodePrivateCalendarClientKey(
        value.MATRIX_CALENDAR_PRIVATE_CLIENT_CALLBACK_KEY,
        'callback',
      );
      const publicFeedKey = decodePublicCalendarFeedSigningKey(
        typeof value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY === 'string'
          ? value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY
          : undefined,
        typeof value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY_FILE === 'string'
          ? value.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY_FILE
          : undefined,
      );

      return (
        epochKey !== undefined &&
        callbackKey !== undefined &&
        !sameSecretKeyBytes(epochKey, callbackKey) &&
        (publicFeedKey === undefined ||
          (!sameSecretKeyBytes(epochKey, publicFeedKey) &&
            !sameSecretKeyBytes(callbackKey, publicFeedKey)))
      );
    } catch {
      return false;
    }
  }
  return false;
}

function sameSecretKeyBytes(left: Buffer, right: Buffer): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

function isValidRoomCalendarSetupServerName(value: string): boolean {
  if (value === '*' || !isMatrixServerName(value)) {
    return false;
  }

  // Matrix server names use bracketed IPv6 literals. Parse their optional
  // port separately from hostnames so embedded IPv6 colons are never split.
  const bracketedIpv6 = /^\[[^\]]+\](?::([0-9]+))?$/u.exec(value);
  const hostname = /^[^:]+(?::([0-9]+))?$/u.exec(value);
  const port = bracketedIpv6?.[1] ?? hostname?.[1];
  return (
    port === undefined ||
    (/^[0-9]{1,5}$/u.test(port) && Number(port) >= 1 && Number(port) <= 65535)
  );
}

export function parseRoomCalendarSetupAllowedActorServerNames(
  value: string | undefined,
): readonly string[] {
  if (value === undefined || value.trim() === '') {
    return Object.freeze([]);
  }

  const serverNames = value.split(',').map((serverName) => serverName.trim());
  if (
    serverNames.some(
      (serverName) => !isValidRoomCalendarSetupServerName(serverName),
    ) ||
    new Set(serverNames).size !== serverNames.length
  ) {
    throw new Error(
      'ROOM_CALENDAR_SETUP_ALLOWED_ACTOR_SERVER_NAMES must be a comma-separated list of valid Matrix server names',
    );
  }

  return Object.freeze(serverNames);
}

const roomCalendarSetupAllowedActorServerNamesSchema = Joi.string()
  .empty('')
  .custom((value: string, helpers) => {
    try {
      parseRoomCalendarSetupAllowedActorServerNames(value);
      return value;
    } catch {
      return helpers.error('any.invalid');
    }
  });

const toBoolean = (
  value: string | undefined,
  defaultValue: boolean,
): boolean => {
  switch (value && value.toLowerCase()) {
    case 'true':
      return true;
    case 'false':
      return false;
    default:
      return defaultValue;
  }
};

// overload the function to clarify the return values
function toNumber(value: string | undefined): number | undefined;
function toNumber(value: string | undefined, defaultValue: number): number;
function toNumber(
  value: string | undefined,
  defaultValue?: number,
): number | undefined {
  return Number.isNaN(Number(value)) ? defaultValue : Number(value);
}

function createConfiguration() {
  const publicCalendarFeedOrigin = optionalEnvironmentValue(
    process.env.MATRIX_CALENDAR_PUBLIC_FEED_ORIGIN,
  );
  const publicCalendarFeedSigningKey = decodePublicCalendarFeedSigningKey(
    optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY,
    ),
    optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY_FILE,
    ),
  );
  const privateCalendarClientEpochKey = decodePrivateCalendarClientKey(
    optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_EPOCH_KEY,
    ),
    'epoch',
  );
  const privateCalendarClientCallbackKey = decodePrivateCalendarClientKey(
    optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_CALLBACK_KEY,
    ),
    'callback',
  );
  const config: IAppConfiguration = {
    port: toNumber(process.env.PORT),

    access_token: process.env.ACCESS_TOKEN as string,
    homeserver_url: process.env.HOMESERVER_URL as string,
    matrix_openid_userinfo_origin: optionalEnvironmentValue(
      process.env.MATRIX_OPENID_USERINFO_URL,
    ),
    radicale_url: process.env.RADICALE_URL,
    public_calendar_feed_origin: publicCalendarFeedOrigin,
    public_calendar_feed_signing_key: publicCalendarFeedSigningKey,
    public_calendar_feed_enabled: Boolean(
      publicCalendarFeedOrigin && publicCalendarFeedSigningKey,
    ),
    private_calendar_clients_enabled: toBoolean(
      process.env.MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED,
      false,
    ),
    private_calendar_client_origin: optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_ORIGIN,
    ),
    private_calendar_client_database_url: optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_URL,
    ),
    private_calendar_client_database_tls_mode: (process.env
      .MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_TLS_MODE ?? 'verify-full') as
      'verify-full' | 'trusted-private-network',
    private_calendar_client_epoch_key: privateCalendarClientEpochKey,
    private_calendar_client_callback_key: privateCalendarClientCallbackKey,
    caldav_max_event_response_bytes: toNumber(
      process.env.MATRIX_CALENDAR_CALDAV_MAX_EVENT_RESPONSE_BYTES,
      DEFAULT_CALDAV_EVENT_RESPONSE_MAX_BYTES,
    ),
    room_calendar_bindings: parseRoomCalendarBindings(
      process.env.ROOM_CALENDAR_BINDINGS,
    ),
    room_calendar_principal_mode: (process.env.ROOM_CALENDAR_PRINCIPAL_MODE ??
      'appservice') as RoomCalendarPrincipalMode,
    room_calendar_binding_database_url: optionalEnvironmentValue(
      process.env.MATRIX_CALENDAR_BINDING_DATABASE_URL,
    ),
    room_calendar_binding_database_tls_mode: (process.env
      .MATRIX_CALENDAR_BINDING_DATABASE_TLS_MODE ?? 'verify-full') as
      'verify-full' | 'trusted-private-network',
    room_calendar_setup_enabled: toBoolean(
      process.env.ROOM_CALENDAR_SETUP_ENABLED,
      false,
    ),
    room_calendar_setup_allowed_actor_server_names:
      parseRoomCalendarSetupAllowedActorServerNames(
        process.env.ROOM_CALENDAR_SETUP_ALLOWED_ACTOR_SERVER_NAMES,
      ),
    room_calendar_access_enabled: toBoolean(
      process.env.ROOM_CALENDAR_ACCESS_ENABLED,
      false,
    ),
    room_calendar_event_writes_enabled: toBoolean(
      process.env.ROOM_CALENDAR_EVENT_WRITES_ENABLED,
      false,
    ),
    room_reminder_delivery_enabled: toBoolean(
      process.env.ROOM_CALENDAR_REMINDER_DELIVERY_ENABLED,
      false,
    ),
    application_service_token: optionalEnvironmentValue(
      process.env.MATRIX_APPLICATION_SERVICE_TOKEN,
    ),
    application_service_user_id: optionalEnvironmentValue(
      process.env.MATRIX_APPLICATION_SERVICE_USER_ID,
    ),
    application_service_crypto_hs_token: optionalEnvironmentValue(
      process.env.MATRIX_APPLICATION_SERVICE_CRYPTO_HS_TOKEN,
    ),
    application_service_crypto_release_token: optionalEnvironmentValue(
      process.env.MATRIX_APPLICATION_SERVICE_CRYPTO_RELEASE_TOKEN,
    ),
    calendar_gateway_rate_limit_requests: toNumber(
      process.env.MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_REQUESTS,
      120,
    ),
    calendar_gateway_rate_limit_window_ms: toNumber(
      process.env.MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_WINDOW_MS,
      60_000,
    ),
    calendar_gateway_rate_limit_max_keys: toNumber(
      process.env.MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_MAX_KEYS,
      10_000,
    ),
    reminder_database_url: process.env.MATRIX_CALENDAR_REMINDER_DATABASE_URL,
    reminder_database_tls_mode: process.env
      .MATRIX_CALENDAR_REMINDER_DATABASE_TLS_MODE as
      'verify-full' | 'trusted-private-network' | undefined,
    room_reminder_configuration_enabled: toBoolean(
      process.env.MATRIX_CALENDAR_REMINDER_CONFIGURATION_ENABLED,
      false,
    ),
    room_calendar_action_messages_enabled: toBoolean(
      process.env.ROOM_CALENDAR_ACTION_MESSAGES_ENABLED,
      false,
    ),
    sable_calendar_mirror_pairs: parseSableCalendarMirrorPairs(
      process.env.SABLE_CALENDAR_MIRRORS,
    ),
    sable_calendar_mirror_poll_interval_ms: toNumber(
      process.env.SABLE_CALENDAR_MIRROR_POLL_INTERVAL_MS,
      60_000,
    ),

    meetingwidget_url: process.env.MEETINGWIDGET_URL as string,
    meetingwidget_name: process.env.MEETINGWIDGET_NAME ?? 'Matrix Calendar',

    breakout_session_widget_url: process.env
      .BREAKOUT_SESSION_WIDGET_URL as string,
    breakout_session_widget_name:
      process.env.BREAKOUT_SESSION_WIDGET_NAME ?? 'Breakout Sessions',

    meetingwidget_cockpit_url: process.env.MEETINGWIDGET_COCKPIT_URL as string,
    meetingwidget_cockpit_name:
      process.env.MEETINGWIDGET_COCKPIT_NAME ?? 'Calendar Details',

    auto_deletion_offset: toNumber(process.env.AUTO_DELETION_OFFSET),

    jitsi_pin_url: process.env.JITSI_PIN_URL,
    jitsi_dial_in_json_url: process.env.JITSI_DIAL_IN_JSON_URL,

    matrix_link_share: process.env.MATRIX_LINK_SHARE ?? 'https://matrix.to/#/',

    // storage
    data_path: process.env.STORAGE_FILE_DATA_PATH ?? 'storage',
    data_filename: process.env.STORAGE_FILE_FILENAME ?? 'bot.json',

    // encryption
    enable_crypto: toBoolean(process.env.ENABLE_CRYPTO, false) ?? 'false',
    crypto_data_path: process.env.CRYPTO_DATA_PATH ?? 'crypto',

    enable_welcome_workflow: toBoolean(
      process.env.ENABLE_WELCOME_WORKFLOW,
      false,
    ),
    enable_control_room_migration: toBoolean(
      process.env.ENABLE_CONTROL_ROOM_MIGRATION,
      false,
    ),
    enable_private_room_error_sending: toBoolean(
      process.env.ENABLE_PRIVATE_ROOM_ERROR_SENDING,
      false,
    ),
    default_events_config:
      process.env.DEFAULT_EVENTS_CONFIG ?? 'conf/default_events.json',
    default_widget_layouts_config:
      process.env.DEFAULT_WIDGET_LAYOUTS_CONFIG ??
      'conf/default_widget_layouts.json',
    welcome_workflow_default_locale:
      process.env.WELCOME_WORKFLOW_DEFAULT_LOCALE ?? 'en',

    matrix_server_event_max_age_minutes:
      Number(process.env.MATRIX_SERVER_EVENT_MAX_AGE_MINUTES) || 5,
    open_xchange_meeting_url_template:
      process.env.OPEN_XCHANGE_MEETING_URL_TEMPLATE,
    calendar_room_name: process.env.CALENDAR_ROOM_NAME ?? 'Matrix Calendar',
    bot_displayname: process.env.BOT_DISPLAYNAME,

    matrix_filter_apply: toBoolean(process.env.MATRIX_FILTER_APPLY, true),
    matrix_filter_timeline_limit: toNumber(
      process.env.MATRIX_FILTER_TIMELINE_LIMIT,
      50,
    ),

    enable_guest_user_power_level_change: toBoolean(
      process.env.ENABLE_GUEST_USER_POWER_LEVEL_CHANGE,
      false,
    ),
    guest_user_prefix: process.env.GUEST_USER_PREFIX || '@guest-',
    guest_user_default_power_level:
      Number(process.env.GUEST_USER_DEFAULT_POWER_LEVEL) || 0,
    guest_user_delete_power_level_on_leave: toBoolean(
      process.env.GUEST_USER_DELETE_POWER_LEVEL_ON_LEAVE,
      true,
    ),
  };

  return {
    config,
  };
}

export const ValidationSchema = Joi.object({
  PORT: Joi.number(),

  ACCESS_TOKEN: Joi.string().required(),
  HOMESERVER_URL: Joi.string().required().uri(),
  MATRIX_OPENID_USERINFO_URL: openIdUserInfoOriginSchema,
  RADICALE_URL: Joi.string().uri(),
  MATRIX_CALENDAR_PUBLIC_FEED_ORIGIN: publicCalendarFeedOriginSchema,
  MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY: Joi.string()
    .empty('')
    .pattern(/^[A-Za-z0-9_-]{43}$/u),
  MATRIX_CALENDAR_PUBLIC_FEED_SIGNING_KEY_FILE: Joi.string().empty(''),
  MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED: Joi.boolean().default(false),
  MATRIX_CALENDAR_PRIVATE_CLIENT_ORIGIN: publicCalendarFeedOriginSchema,
  MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_URL: Joi.string()
    .empty('')
    .uri({ scheme: ['postgres', 'postgresql'] }),
  MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_TLS_MODE: Joi.string()
    .valid('verify-full', 'trusted-private-network')
    .default('verify-full'),
  MATRIX_CALENDAR_PRIVATE_CLIENT_EPOCH_KEY: Joi.string()
    .empty('')
    .pattern(/^[A-Za-z0-9_-]{43}$/u),
  MATRIX_CALENDAR_PRIVATE_CLIENT_CALLBACK_KEY: Joi.string()
    .empty('')
    .pattern(/^[A-Za-z0-9_-]{43}$/u),
  MATRIX_CALENDAR_CALDAV_MAX_EVENT_RESPONSE_BYTES: Joi.number()
    .integer()
    .min(1)
    .max(MAX_CALDAV_EVENT_RESPONSE_MAX_BYTES),
  ROOM_CALENDAR_BINDINGS: Joi.string(),
  ROOM_CALENDAR_PRINCIPAL_MODE: Joi.string().valid('appservice', 'bot-account'),
  MATRIX_CALENDAR_BINDING_DATABASE_URL: Joi.string()
    .empty('')
    .uri({ scheme: ['postgres', 'postgresql'] }),
  MATRIX_CALENDAR_BINDING_DATABASE_TLS_MODE: Joi.string()
    .valid('verify-full', 'trusted-private-network')
    .default('verify-full'),
  ROOM_CALENDAR_SETUP_ENABLED: Joi.boolean(),
  ROOM_CALENDAR_SETUP_ALLOWED_ACTOR_SERVER_NAMES:
    roomCalendarSetupAllowedActorServerNamesSchema,
  ROOM_CALENDAR_ACCESS_ENABLED: Joi.boolean(),
  ROOM_CALENDAR_EVENT_WRITES_ENABLED: Joi.boolean(),
  ROOM_CALENDAR_REMINDER_DELIVERY_ENABLED: Joi.boolean(),
  MATRIX_APPLICATION_SERVICE_TOKEN: Joi.string().empty(''),
  MATRIX_APPLICATION_SERVICE_USER_ID: Joi.string().empty(''),
  MATRIX_APPLICATION_SERVICE_CRYPTO_HS_TOKEN: Joi.string().empty('').min(16),
  MATRIX_APPLICATION_SERVICE_CRYPTO_RELEASE_TOKEN: Joi.string()
    .empty('')
    .min(16),
  MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_REQUESTS: Joi.number()
    .integer()
    .min(1)
    .max(100_000),
  MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_WINDOW_MS: Joi.number()
    .integer()
    .min(1)
    .max(86_400_000),
  MATRIX_CALENDAR_GATEWAY_RATE_LIMIT_MAX_KEYS: Joi.number()
    .integer()
    .min(1)
    .max(10_000),
  MATRIX_CALENDAR_REMINDER_DATABASE_URL: Joi.string().uri({
    scheme: ['postgres', 'postgresql'],
  }),
  MATRIX_CALENDAR_REMINDER_DATABASE_TLS_MODE: Joi.string().valid(
    'verify-full',
    'trusted-private-network',
  ),
  MATRIX_CALENDAR_REMINDER_CONFIGURATION_ENABLED: Joi.boolean(),
  ROOM_CALENDAR_ACTION_MESSAGES_ENABLED: Joi.boolean(),
  SABLE_CALENDAR_MIRRORS: Joi.string().empty(''),
  SABLE_CALENDAR_MIRROR_POLL_INTERVAL_MS: Joi.number()
    .integer()
    .min(30_000)
    .max(300_000),

  MEETINGWIDGET_URL: Joi.string().required().uri(),
  MEETINGWIDGET_NAME: Joi.string(),

  BREAKOUT_SESSION_WIDGET_URL: Joi.string().required().uri(),
  BREAKOUT_SESSION_WIDGET_NAME: Joi.string(),

  MEETINGWIDGET_COCKPIT_URL: Joi.string().required().uri(),
  MEETINGWIDGET_COCKPIT_NAME: Joi.string(),

  AUTO_DELETION_OFFSET: Joi.number(),

  JITSI_PIN_URL: Joi.string()
    ? Joi.string().replace('{', '_').replace('}', '_').uri()
    : undefined,
  JITSI_DIAL_IN_JSON_URL: Joi.string().uri(),

  MATRIX_LINK_SHARE: Joi.string().uri(),

  MATRIX_FILTER_APPLY: Joi.boolean(),
  MATRIX_FILTER_TIMELINE_LIMIT: Joi.number(),

  // storage
  STORAGE_FILE_DATA_PATH: Joi.string(),
  STORAGE_FILE_FILENAME: Joi.string(),

  // encryption
  enable_crypto: Joi.boolean(),
  CRYPTO_DATA_PATH: Joi.string(),

  ENABLE_WELCOME_WORKFLOW: Joi.boolean(),
  ENABLE_CONTROL_ROOM_MIGRATION: Joi.boolean(),
  ENABLE_PRIVATE_ROOM_ERROR_SENDING: Joi.boolean(),

  DEFAULT_EVENTS_CONFIG: Joi.string(),
  WELCOME_WORKFLOW_DEFAULT_LOCALE: Joi.string(),

  MATRIX_SERVER_EVENT_MAX_AGE_MINUTES: Joi.number(),
  OPEN_XCHANGE_MEETING_URL_TEMPLATE: Joi.string(),
  CALENDAR_ROOM_NAME: Joi.string(),
  BOT_DISPLAYNAME: Joi.string(),

  LOG_LEVEL: Joi.string().valid(
    'fatal',
    'error',
    'warn',
    'info',
    'debug',
    'trace',
    'silent',
  ),

  ENABLE_GUEST_USER_POWER_LEVEL_CHANGE: Joi.boolean(),
  GUEST_USER_PREFIX: Joi.string(),
  GUEST_USER_DEFAULT_POWER_LEVEL: Joi.number(),
  GUEST_USER_DELETE_POWER_LEVEL_ON_LEAVE: Joi.boolean(),
}).custom((value, helpers) =>
  validatePublicCalendarFeedConfiguration(value) &&
  validatePrivateCalendarClientConfiguration(value)
    ? value
    : helpers.error('any.invalid'),
);

export default createConfiguration;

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

import { RoomCalendarBinding } from './model/IRoomCalendarBinding';
import type { RoomCalendarPrincipalMode } from './service/RoomCalendarPrincipalIdentity';

export interface IAppConfiguration {
  port?: string | number;

  access_token: string;
  homeserver_url: string;
  matrix_openid_userinfo_origin?: string;
  radicale_url?: string;
  public_calendar_feed_origin?: string;
  public_calendar_feed_signing_key?: Buffer;
  public_calendar_feed_enabled: boolean;
  private_calendar_clients_enabled?: boolean;
  private_calendar_client_origin?: string;
  private_calendar_client_database_url?: string;
  private_calendar_client_database_tls_mode?:
    'verify-full' | 'trusted-private-network';
  private_calendar_client_epoch_key?: Buffer;
  private_calendar_client_callback_key?: Buffer;
  caldav_max_event_response_bytes?: number;
  room_calendar_bindings: readonly RoomCalendarBinding[];
  room_calendar_principal_mode: RoomCalendarPrincipalMode;
  room_calendar_binding_database_url?: string;
  room_calendar_binding_database_tls_mode:
    'verify-full' | 'trusted-private-network';
  room_calendar_setup_enabled: boolean;
  room_calendar_setup_allowed_actor_server_names: readonly string[];
  room_calendar_access_enabled: boolean;
  room_calendar_event_writes_enabled: boolean;
  room_reminder_delivery_enabled: boolean;
  application_service_token?: string;
  application_service_user_id?: string;
  application_service_crypto_hs_token?: string;
  application_service_crypto_release_token?: string;
  calendar_gateway_rate_limit_requests: number;
  calendar_gateway_rate_limit_window_ms: number;
  calendar_gateway_rate_limit_max_keys: number;
  reminder_database_url?: string;
  reminder_database_tls_mode?: 'verify-full' | 'trusted-private-network';
  room_reminder_configuration_enabled: boolean;
  room_calendar_action_messages_enabled: boolean;
  sable_calendar_mirror_pairs?: readonly import('./service/SableCalendarMirror').SableCalendarMirrorPair[];
  sable_calendar_mirror_poll_interval_ms?: number;

  meetingwidget_url: string;
  meetingwidget_name: string;

  breakout_session_widget_url: string;
  breakout_session_widget_name: string;

  meetingwidget_cockpit_url: string;
  meetingwidget_cockpit_name: string;

  auto_deletion_offset: number | undefined;

  jitsi_pin_url?: string;
  jitsi_dial_in_json_url?: string;

  matrix_link_share: string;

  // storage
  data_path: string;
  data_filename: string;

  // encryption
  enable_crypto: boolean;
  crypto_data_path: string;

  enable_welcome_workflow: boolean;
  enable_control_room_migration: boolean;
  enable_private_room_error_sending: boolean;
  default_events_config: string;
  default_widget_layouts_config: string;
  welcome_workflow_default_locale: string;

  matrix_server_event_max_age_minutes: number;
  open_xchange_meeting_url_template?: string;
  calendar_room_name: string;
  bot_displayname?: string;

  matrix_filter_apply: boolean;
  matrix_filter_timeline_limit: number;

  enable_guest_user_power_level_change: boolean;
  guest_user_prefix: string;
  guest_user_default_power_level: number;
  guest_user_delete_power_level_on_leave: boolean;
}

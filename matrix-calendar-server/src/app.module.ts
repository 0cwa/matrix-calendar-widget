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

import { FactoryProvider, Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  ICryptoStorageProvider,
  IStorageProvider,
  MatrixClient,
  RustSdkCryptoStorageProvider,
  SimpleFsStorageProvider,
  UserID,
} from 'matrix-bot-sdk';
import { LoggerModule } from 'nestjs-pino';
import path from 'path';
import postgres from 'postgres';
import { v4 as uuiv4 } from 'uuid';
import { AppRuntimeContext } from './AppRuntimeContext';
import { MatrixOpenIdCalDavCredentialProviderFactory } from './caldav/MatrixOpenIdCalDavCredentialProviderFactory';
import { JitsiClient } from './client/JitsiClient';
import { MatrixClientAdapter } from './client/MatrixClientAdapter';
import { MeetingClient } from './client/MeetingClient';
import { ReactionClient } from './client/ReactionClient';
import { WidgetClient } from './client/WidgetClient';
import configuration, { ValidationSchema } from './configuration';
import { CalendarGatewayController } from './controller/CalendarGatewayController';
import { CommandController } from './controller/CommandController';
import { ConfigurationController } from './controller/ConfigurationController';
import { GuestMemberController } from './controller/GuestMemberController';
import { HealthCheckController } from './controller/HealthCheckController';
import { MeetingController } from './controller/MeetingController';
import { PrivateCalendarClientController } from './controller/PrivateCalendarClientController';
import { PublicCalendarFeedController } from './controller/PublicCalendarFeedController';
import { PublicCalendarFeedPublicationController } from './controller/PublicCalendarFeedPublicationController';
import { RoomReminderAlarmOptionsController } from './controller/RoomReminderAlarmOptionsController';
import { RoomReminderConfigurationController } from './controller/RoomReminderConfigurationController';
import { WelcomeWorkflowController } from './controller/WelcomeWorkflowController';
import { WidgetController } from './controller/WidgetController';
import { EventContentRenderer } from './EventContentRenderer';
import { LegacyMeetingDisabledGuard } from './guard/LegacyMeetingDisabledGuard';
import { initializeI18next } from './i18n';
import { IAppConfiguration } from './IAppConfiguration';
import { RoomMatrixEventsReader } from './io/RoomMatrixEventsReader';
import { WidgetLayoutConfigReader } from './io/WidgetLayoutConfigReader';
import { AppserviceCryptoRuntime } from './matrix/AppserviceCryptoRuntime';
import { CryptoCompatibleMatrixClient } from './matrix/CryptoCompatibleMatrixClient';
import { MatrixClientProxyHandler } from './matrix/MatrixClientProxyHandler';
import {
  AutojoinRoomsMixin,
  AutojoinUpgradedRoomsMixin,
} from './matrix/mixins';
import { MatrixAuthMiddleware } from './middleware/MatrixAuthMiddleware';
import type { PrivateCalendarClientStore } from './model/IPrivateCalendarClientStore';
import type { RoomCalendarBindingStore } from './model/IRoomCalendarBindingStore';
import { IRoomMatrixEvents } from './model/IRoomMatrixEvents';
import { ModuleProviderToken } from './ModuleProviderToken';
import {
  DisabledRoomReminderStore,
  PostgresRoomReminderStore,
  RoomReminderStore,
} from './reminder';
import {
  getPostgresDatabaseTlsOptions,
  getReminderDatabaseTlsOptions,
} from './reminder/ReminderDatabaseConnection';
import { createRoomReminderModuleProviders } from './reminder/RoomReminderModuleProviders';
import { MatrixServer } from './rpc/MatrixServer';
import { CalendarCommandService } from './service/CalendarCommandService';
import { CommandService } from './service/CommandService';
import { ConfiguredRoomCalendarPrincipalIdentityProvider } from './service/ConfiguredRoomCalendarPrincipalIdentityProvider';
import { ControlRoomMigrationService } from './service/ControlRoomMigrationService';
import { DisabledRoomCalendarBindingStore } from './service/DisabledRoomCalendarBindingStore';
import { GatewayAccessService } from './service/GatewayAccessService';
import { GatewayCalendarService } from './service/GatewayCalendarService';
import { GatewayContextService } from './service/GatewayContextService';
import { GatewayEventService } from './service/GatewayEventService';
import { GuestMemberService } from './service/GuestMemberService';
import type { RoomCalendarBindingRegistry } from './service/IRoomCalendarBindingRegistry';
import { MatrixCalendarAuthorizationFactory } from './service/MatrixCalendarAuthorization';
import { MatrixSableCalendarMirrorPort } from './service/MatrixSableCalendarMirrorPort';
import { MeetingService } from './service/MeetingService';
import {
  DisabledPrivateCalendarClientStore,
  PostgresPrivateCalendarClientStore,
} from './service/PostgresPrivateCalendarClientStore';
import { PostgresRoomCalendarBindingStore } from './service/PostgresRoomCalendarBindingStore';
import { PostgresSableCalendarMirrorStore } from './service/PostgresSableCalendarMirrorStore';
import { PrivateCalendarClientCallbackGateway } from './service/private-client/PrivateCalendarClientCallbackGateway';
import { PrivateCalendarClientDavGateway } from './service/private-client/PrivateCalendarClientDavGateway';
import { isPrivateCalendarClientDavPath } from './service/private-client/PrivateCalendarClientPath';
import { PrivateCalendarClientPolicy } from './service/private-client/PrivateCalendarClientPolicy';
import { PrivateCalendarClientService } from './service/private-client/PrivateCalendarClientService';
import { PublicCalendarFeedService } from './service/public-feed/PublicCalendarFeedService';
import { RoomCalendarBindingRegistryAdapter } from './service/RoomCalendarBindingRegistryAdapter';
import { RoomCalendarCalDavAccess } from './service/RoomCalendarCalDavAccess';
import { RoomCalendarEventAuditService } from './service/RoomCalendarEventAuditService';
import { RoomCalendarEventOperations } from './service/RoomCalendarEventOperations';
import type { RoomCalendarPrincipalIdentityProvider } from './service/RoomCalendarPrincipalIdentity';
import type { RoomCalendarPrincipalOpenIdProofPort } from './service/RoomCalendarPrincipalOpenIdProofProvider';
import { MatrixRoomCalendarPrincipalOpenIdProofProvider } from './service/RoomCalendarPrincipalOpenIdProofProvider';
import { RoomCalendarSetupCalDavProvisioner } from './service/RoomCalendarSetupCalDavProvisioner';
import { MatrixRoomCalendarSetupService } from './service/RoomCalendarSetupService';
import { RoomCalendarSetupWidgetInstaller } from './service/RoomCalendarSetupWidgetInstaller';
import { RoomMessageService } from './service/RoomMessageService';
import { SableCalendarMirrorPoller } from './service/SableCalendarMirrorPoller';
import { WelcomeWorkflowService } from './service/WelcomeWorkflowService';
import { WidgetLayoutService } from './service/WidgetLayoutService';
import { DoesWidgetWithIdExistConstraint } from './validator/DoesWidgetWithIdExist';

const logger = new Logger('app.module');
const appControllers = [
  CalendarGatewayController,
  PublicCalendarFeedController,
  PublicCalendarFeedPublicationController,
  PrivateCalendarClientController,
  CommandController,
  ConfigurationController,
  HealthCheckController,
  MeetingController,
  RoomReminderConfigurationController,
  RoomReminderAlarmOptionsController,
  WelcomeWorkflowController,
  WidgetController,
  GuestMemberController,
];

const appConfigurationFactory: FactoryProvider<IAppConfiguration> = {
  provide: ModuleProviderToken.APP_CONFIGURATION,
  useFactory: (configService: ConfigService) => {
    const appConfiguration = configService.get<IAppConfiguration>('config');
    if (appConfiguration) {
      return appConfiguration;
    } else {
      throw new Error('Cannot load configuration');
    }
  },
  inject: [ConfigService],
};

const roomMatrixEventsFactory: FactoryProvider<IRoomMatrixEvents> = {
  provide: ModuleProviderToken.ROOM_MATRIX_EVENTS,
  useFactory: (appConfiguration: IAppConfiguration) => {
    return new RoomMatrixEventsReader(
      appConfiguration.default_events_config,
    ).read();
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const widgetLayoutConfigFactory: FactoryProvider = {
  provide: ModuleProviderToken.WIDGET_LAYOUTS,
  useFactory: (appConfiguration: IAppConfiguration) => {
    return new WidgetLayoutConfigReader(
      appConfiguration.default_widget_layouts_config,
    ).read();
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const roomReminderStoreFactory: FactoryProvider<Promise<RoomReminderStore>> = {
  provide: ModuleProviderToken.ROOM_REMINDER_STORE,
  useFactory: async (appConfig: IAppConfiguration) => {
    if (!appConfig.reminder_database_url) {
      return new DisabledRoomReminderStore();
    }

    // Postgres.js 3.4.5 supports host/port arrays at runtime for single IP
    // endpoints, although its public Options type omits those arrays.
    const postgresOptions = {
      ...getReminderDatabaseTlsOptions(
        appConfig.reminder_database_tls_mode ?? 'verify-full',
        appConfig.reminder_database_url,
      ),
      max: 5,
      connect_timeout: 5,
      idle_timeout: 20,
      connection: { application_name: 'matrix-calendar-reminders' },
    } as unknown as Parameters<typeof postgres>[1];
    const sql = postgres(appConfig.reminder_database_url, postgresOptions);
    const store = new PostgresRoomReminderStore(sql);
    try {
      await store.migrate();
      return store;
    } catch (error) {
      await store.onApplicationShutdown();
      throw error;
    }
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const roomCalendarBindingStoreFactory: FactoryProvider<
  Promise<RoomCalendarBindingStore>
> = {
  provide: ModuleProviderToken.ROOM_CALENDAR_BINDING_STORE,
  useFactory: async (appConfig: IAppConfiguration) => {
    if (!appConfig.room_calendar_binding_database_url) {
      return new DisabledRoomCalendarBindingStore();
    }

    const postgresOptions = {
      ...getPostgresDatabaseTlsOptions(
        appConfig.room_calendar_binding_database_tls_mode,
        appConfig.room_calendar_binding_database_url,
      ),
      max: 3,
      connect_timeout: 5,
      idle_timeout: 20,
      connection: {
        application_name: 'matrix-calendar-bindings',
        // Postgres.js passes startup runtime settings in milliseconds.
        statement_timeout: 5_000,
      },
    } as unknown as Parameters<typeof postgres>[1];
    const sql = postgres(
      appConfig.room_calendar_binding_database_url,
      postgresOptions,
    );
    const store = new PostgresRoomCalendarBindingStore(sql);
    try {
      await store.migrate();
      return store;
    } catch (error) {
      await store.onApplicationShutdown();
      throw error;
    }
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const privateCalendarClientStoreFactory: FactoryProvider<
  Promise<PrivateCalendarClientStore>
> = {
  provide: ModuleProviderToken.PRIVATE_CALENDAR_CLIENT_STORE,
  useFactory: async (appConfig: IAppConfiguration) => {
    if (
      appConfig.private_calendar_clients_enabled !== true ||
      !appConfig.private_calendar_client_database_url
    ) {
      return new DisabledPrivateCalendarClientStore();
    }
    const tlsMode =
      appConfig.private_calendar_client_database_tls_mode ?? 'verify-full';
    const databaseUrl = appConfig.private_calendar_client_database_url;
    const postgresOptions = {
      ...getPostgresDatabaseTlsOptions(tlsMode, databaseUrl),
      max: 3,
      connect_timeout: 5,
      idle_timeout: 20,
      connection: {
        application_name: 'matrix-calendar-private-clients',
        statement_timeout: 5_000,
      },
    } as unknown as Parameters<typeof postgres>[1];
    const sql = postgres(databaseUrl, postgresOptions);
    const store = new PostgresPrivateCalendarClientStore(sql);
    try {
      await store.migrate();
      return store;
    } catch (error) {
      await store.onApplicationShutdown();
      throw error;
    }
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const sableCalendarMirrorStoreFactory: FactoryProvider<
  Promise<PostgresSableCalendarMirrorStore | undefined>
> = {
  provide: ModuleProviderToken.SABLE_CALENDAR_MIRROR_STORE,
  useFactory: async (appConfig: IAppConfiguration) => {
    if (!appConfig.sable_calendar_mirror_pairs?.length) return undefined;
    if (
      !appConfig.reminder_database_url ||
      !appConfig.room_calendar_access_enabled
    ) {
      throw new Error(
        'Sable calendar mirrors require room calendar access and MATRIX_CALENDAR_REMINDER_DATABASE_URL',
      );
    }
    const url = appConfig.reminder_database_url;
    const options = {
      ...getReminderDatabaseTlsOptions(
        appConfig.reminder_database_tls_mode ?? 'verify-full',
        url,
      ),
      max: 2,
      connect_timeout: 5,
      idle_timeout: 20,
      connection: {
        application_name: 'matrix-calendar-sable-mirror',
        statement_timeout: 5_000,
      },
    } as unknown as Parameters<typeof postgres>[1];
    const store = new PostgresSableCalendarMirrorStore(postgres(url, options));
    try {
      await store.migrate();
      return store;
    } catch (error) {
      await store.onApplicationShutdown();
      throw error;
    }
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const sableCalendarMirrorPortFactory: FactoryProvider<
  MatrixSableCalendarMirrorPort | undefined
> = {
  provide: ModuleProviderToken.SABLE_CALENDAR_MIRROR_PORT,
  useFactory: (
    appConfig: IAppConfiguration,
    matrixClient: MatrixClient,
    access: RoomCalendarCalDavAccess,
    bindings: RoomCalendarBindingRegistry,
    store: PostgresSableCalendarMirrorStore | undefined,
  ) =>
    appConfig.sable_calendar_mirror_pairs?.length && store
      ? new MatrixSableCalendarMirrorPort(
          matrixClient,
          access,
          bindings,
          store,
          fetch,
          appConfig.caldav_max_event_response_bytes,
        )
      : undefined,
  inject: [
    ModuleProviderToken.APP_CONFIGURATION,
    MatrixClient,
    ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
    ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
    ModuleProviderToken.SABLE_CALENDAR_MIRROR_STORE,
  ],
};

const sableCalendarMirrorPollerFactory: FactoryProvider<SableCalendarMirrorPoller> =
  {
    provide: SableCalendarMirrorPoller,
    useFactory: (
      appConfig: IAppConfiguration,
      port: MatrixSableCalendarMirrorPort | undefined,
    ) =>
      new SableCalendarMirrorPoller(
        appConfig.sable_calendar_mirror_pairs ?? [],
        port ?? ({} as MatrixSableCalendarMirrorPort),
        appConfig.sable_calendar_mirror_poll_interval_ms ?? 60_000,
      ),
    inject: [
      ModuleProviderToken.APP_CONFIGURATION,
      ModuleProviderToken.SABLE_CALENDAR_MIRROR_PORT,
    ],
  };

const roomCalendarBindingRegistryFactory: FactoryProvider<RoomCalendarBindingRegistry> =
  {
    provide: ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
    useFactory: (
      appConfig: IAppConfiguration,
      store: RoomCalendarBindingStore,
    ) =>
      new RoomCalendarBindingRegistryAdapter(
        appConfig.room_calendar_bindings,
        store,
      ),
    inject: [
      ModuleProviderToken.APP_CONFIGURATION,
      ModuleProviderToken.ROOM_CALENDAR_BINDING_STORE,
    ],
  };

const matrixClientFactoryHelper = {
  createStorageProvider: async (
    appConfig: IAppConfiguration,
  ): Promise<IStorageProvider> => {
    const storage = new SimpleFsStorageProvider(
      path.join(appConfig.data_path, appConfig.data_filename),
    );

    logger.log(
      `createStorageProvider.filepath: ${appConfig.data_path}/${appConfig.data_filename}`,
    );

    return storage;
  },

  createCryptoStorageProvider: async (
    appConfig: IAppConfiguration,
  ): Promise<ICryptoStorageProvider> => {
    const cryptoStorage = new RustSdkCryptoStorageProvider(
      path.join(appConfig.data_path, appConfig.crypto_data_path),
    );

    logger.log(
      `createCryptoStorageProvider.filepath: ${appConfig.data_path}/${appConfig.crypto_data_path}`,
    );

    return cryptoStorage;
  },

  getServer: (appConfig: IAppConfiguration) => ({
    accessToken: appConfig.access_token,
    url: appConfig.homeserver_url,
  }),
};

const appserviceCryptoRuntimeFactory: FactoryProvider<
  Promise<AppserviceCryptoRuntime | null>
> = {
  provide: ModuleProviderToken.APPSERVICE_CRYPTO_RUNTIME,
  useFactory: async (config: IAppConfiguration, store: RoomReminderStore) => {
    if (
      !config.application_service_crypto_hs_token &&
      !config.application_service_crypto_release_token
    )
      return null;
    if (
      !config.application_service_crypto_hs_token ||
      !config.application_service_crypto_release_token ||
      !config.enable_crypto ||
      config.room_calendar_principal_mode !== 'appservice' ||
      !config.application_service_token ||
      !config.application_service_user_id ||
      config.application_service_crypto_hs_token ===
        config.application_service_token ||
      config.application_service_crypto_release_token ===
        config.application_service_token ||
      config.application_service_crypto_release_token ===
        config.application_service_crypto_hs_token ||
      !(store instanceof PostgresRoomReminderStore)
    ) {
      throw new Error('Appservice crypto configuration is invalid');
    }
    const runtime = new AppserviceCryptoRuntime(
      config.homeserver_url,
      config.application_service_user_id,
      config.application_service_token,
      path.join(config.data_path, config.crypto_data_path),
      store,
    );
    await runtime.initializeIngressFence();
    store.registerBeforeClose(() => runtime.onApplicationShutdown());
    return runtime;
  },
  inject: [
    ModuleProviderToken.APP_CONFIGURATION,
    ModuleProviderToken.ROOM_REMINDER_STORE,
  ],
};

const matrixClientFactory: FactoryProvider<Promise<MatrixClient>> = {
  provide: MatrixClient,
  useFactory: async (appConfig: IAppConfiguration): Promise<MatrixClient> => {
    const storage: IStorageProvider =
      await matrixClientFactoryHelper.createStorageProvider(appConfig);

    let cryptoStorage: ICryptoStorageProvider | undefined = undefined;

    if (appConfig.enable_crypto) {
      cryptoStorage =
        await matrixClientFactoryHelper.createCryptoStorageProvider(appConfig);
    }

    // create server object
    const server = matrixClientFactoryHelper.getServer(appConfig);
    // create matrix client
    const client = new CryptoCompatibleMatrixClient(
      server.url,
      server.accessToken,
      storage,
      cryptoStorage,
    );

    // the 'room.archived' event listeners
    AutojoinUpgradedRoomsMixin.setupOnClient(client);

    // if we don't use the welcome service, then setup the autojoin mixin from the bot SDK
    if (!appConfig.enable_welcome_workflow) {
      AutojoinRoomsMixin.setupOnClient(client);
      logger.log('Welcome Workflow is disabled ');
    }

    return new Proxy<MatrixClient>(client, new MatrixClientProxyHandler());
  },
  inject: [ModuleProviderToken.APP_CONFIGURATION],
};

const appRuntimeContextFactory: FactoryProvider<Promise<AppRuntimeContext>> = {
  provide: AppRuntimeContext,
  useFactory: async (client: MatrixClient): Promise<AppRuntimeContext> => {
    const userId = await client.getUserId();
    const localpart = new UserID(userId).localpart;

    let displayName;
    try {
      const profile = await client.getUserProfile(userId);
      if (profile?.membershipEventContent.displayname) {
        displayName = profile.membershipEventContent.displayname;
      } else {
        displayName = localpart; // for sanity
      }
    } catch (_err) {
      displayName = localpart;
    }
    return new AppRuntimeContext(userId, displayName, localpart, ['en', 'de']);
  },
  inject: [MatrixClient],
};

const i18nFactory: FactoryProvider<void> = {
  provide: ModuleProviderToken.I18N,
  useFactory: (appRuntimeContext: AppRuntimeContext): Promise<void> =>
    initializeI18next(appRuntimeContext.supportedLngs),
  inject: [AppRuntimeContext],
};

@Module({
  imports: [
    ConfigModule.forRoot({
      validationSchema: ValidationSchema,
      envFilePath: ['.env.local', '.env.dev', '.env'],
      load: [configuration],
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ? process.env.LOG_LEVEL : 'error',
        genReqId(_req) {
          return uuiv4();
        },
        redact: ['req.headers.authorization', 'matrix_event.content'],
        autoLogging: {
          // Publication queries contain canonical CalDAV hrefs; public URLs
          // contain bearer capabilities. Neither path belongs in access logs.
          ignore: (request) => {
            const path = request.url ?? '';
            return (
              path.startsWith('/v1/calendar-feeds/') ||
              path.startsWith('/v1/public-calendar-feeds/') ||
              path.startsWith('/v1/calendar/private-clients') ||
              path.startsWith('/v1/private-calendar-client-callback/') ||
              isPrivateCalendarClientDavPath(path)
            );
          },
        },
      },
    }),
  ],
  controllers: appControllers,

  providers: [
    appConfigurationFactory,
    roomReminderStoreFactory,
    roomCalendarBindingStoreFactory,
    privateCalendarClientStoreFactory,
    sableCalendarMirrorStoreFactory,
    sableCalendarMirrorPortFactory,
    sableCalendarMirrorPollerFactory,
    roomCalendarBindingRegistryFactory,
    appserviceCryptoRuntimeFactory,
    ...createRoomReminderModuleProviders(),
    roomMatrixEventsFactory,
    widgetLayoutConfigFactory,
    matrixClientFactory,
    appRuntimeContextFactory,
    {
      provide: ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_IDENTITY,
      useFactory: (
        appConfig: IAppConfiguration,
        matrixClient: MatrixClient,
        appRuntimeContext: AppRuntimeContext,
      ) =>
        new ConfiguredRoomCalendarPrincipalIdentityProvider(
          appConfig,
          matrixClient,
          appRuntimeContext,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        MatrixClient,
        AppRuntimeContext,
      ],
    },
    {
      provide:
        ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_OPENID_PROOF_PROVIDER,
      useFactory: (
        appConfig: IAppConfiguration,
        principalIdentityProvider: RoomCalendarPrincipalIdentityProvider,
        nativeFetch: typeof fetch,
      ) =>
        new MatrixRoomCalendarPrincipalOpenIdProofProvider(
          appConfig,
          principalIdentityProvider,
          nativeFetch,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_IDENTITY,
        ModuleProviderToken.NATIVE_FETCH,
      ],
    },
    {
      provide: ModuleProviderToken.ROOM_CALENDAR_SETUP_CALDAV_PROVISIONER,
      useFactory: (
        appConfig: IAppConfiguration,
        proofProvider: RoomCalendarPrincipalOpenIdProofPort,
        nativeFetch: typeof fetch,
      ) =>
        new RoomCalendarSetupCalDavProvisioner(
          appConfig.radicale_url,
          proofProvider,
          nativeFetch,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_OPENID_PROOF_PROVIDER,
        ModuleProviderToken.NATIVE_FETCH,
      ],
    },
    {
      provide: ModuleProviderToken.ROOM_CALENDAR_SETUP_WIDGET_INSTALLER,
      useFactory: (
        matrixClient: MatrixClient,
        widgetClient: WidgetClient,
        appConfig: IAppConfiguration,
      ) =>
        new RoomCalendarSetupWidgetInstaller(
          matrixClient,
          widgetClient,
          appConfig.meetingwidget_url,
        ),
      inject: [
        MatrixClient,
        WidgetClient,
        ModuleProviderToken.APP_CONFIGURATION,
      ],
    },
    {
      provide: ModuleProviderToken.ROOM_CALENDAR_SETUP_SERVICE,
      useFactory: (
        appConfig: IAppConfiguration,
        authorizationFactory: MatrixCalendarAuthorizationFactory,
        matrixClient: MatrixClient,
        appRuntimeContext: AppRuntimeContext,
        registry: RoomCalendarBindingRegistry,
        bindingStore: RoomCalendarBindingStore,
        caldavProvisioner: RoomCalendarSetupCalDavProvisioner,
        widgetInstaller: RoomCalendarSetupWidgetInstaller,
      ) =>
        new MatrixRoomCalendarSetupService(
          {
            enabled: appConfig.room_calendar_setup_enabled,
            encryptedRoomsEnabled: appConfig.enable_crypto,
            staticBindings: appConfig.room_calendar_bindings,
            allowedActorServerNames:
              appConfig.room_calendar_setup_allowed_actor_server_names,
          },
          authorizationFactory,
          matrixClient,
          appRuntimeContext.botUserId,
          registry,
          bindingStore,
          caldavProvisioner,
          widgetInstaller,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        MatrixCalendarAuthorizationFactory,
        MatrixClient,
        AppRuntimeContext,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_STORE,
        ModuleProviderToken.ROOM_CALENDAR_SETUP_CALDAV_PROVISIONER,
        ModuleProviderToken.ROOM_CALENDAR_SETUP_WIDGET_INSTALLER,
      ],
    },
    i18nFactory,
    EventContentRenderer,
    JitsiClient,
    MeetingClient,
    MatrixCalendarAuthorizationFactory,
    GatewayAccessService,
    GatewayContextService,
    GatewayEventService,
    GatewayCalendarService,
    MatrixAuthMiddleware,
    LegacyMeetingDisabledGuard,
    {
      provide: ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
      useFactory: (
        appConfig: IAppConfiguration,
        bindingRegistry: RoomCalendarBindingRegistry,
        proofProvider: RoomCalendarPrincipalOpenIdProofPort,
      ) =>
        new RoomCalendarCalDavAccess(appConfig, bindingRegistry, proofProvider),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
        ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_OPENID_PROOF_PROVIDER,
      ],
    },
    {
      provide: ModuleProviderToken.NATIVE_FETCH,
      useValue: fetch,
    },
    {
      provide: RoomCalendarEventOperations,
      useFactory: (
        appConfig: IAppConfiguration,
        principalIdentityProvider: RoomCalendarPrincipalIdentityProvider,
        bindingRegistry: RoomCalendarBindingRegistry,
      ) =>
        new RoomCalendarEventOperations(fetch, {
          eventWritesEnabled: appConfig.room_calendar_event_writes_enabled,
          maxResponseBytes: appConfig.caldav_max_event_response_bytes,
          radicaleBaseUrl: appConfig.radicale_url,
          bindingRegistry,
          principalIdentityProvider,
        }),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.ROOM_CALENDAR_PRINCIPAL_IDENTITY,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
      ],
    },
    {
      provide: RoomCalendarEventAuditService,
      useFactory: (
        matrixClient: MatrixClient,
        appConfig: IAppConfiguration,
        bindingRegistry: RoomCalendarBindingRegistry,
      ) =>
        new RoomCalendarEventAuditService(matrixClient, {
          enabled: appConfig.room_calendar_action_messages_enabled,
          bindingRegistry,
          encryptionEnabled: appConfig.enable_crypto,
        }),
      inject: [
        MatrixClient,
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
      ],
    },
    {
      provide: CalendarCommandService,
      useFactory: (
        appConfig: IAppConfiguration,
        authorizationFactory: MatrixCalendarAuthorizationFactory,
        roomCalendarAccess: RoomCalendarCalDavAccess,
        eventOperations: RoomCalendarEventOperations,
        bindingRegistry: RoomCalendarBindingRegistry,
      ) =>
        new CalendarCommandService(
          appConfig,
          authorizationFactory,
          roomCalendarAccess,
          eventOperations,
          bindingRegistry,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        MatrixCalendarAuthorizationFactory,
        ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
        RoomCalendarEventOperations,
        ModuleProviderToken.ROOM_CALENDAR_BINDING_REGISTRY,
      ],
    },
    MatrixOpenIdCalDavCredentialProviderFactory,
    {
      provide: PublicCalendarFeedService,
      useFactory: (
        appConfig: IAppConfiguration,
        authorizationFactory: MatrixCalendarAuthorizationFactory,
        credentialProviderFactory: MatrixOpenIdCalDavCredentialProviderFactory,
        roomCalendarCalDavAccess: RoomCalendarCalDavAccess,
        nativeFetch: typeof fetch,
      ) =>
        new PublicCalendarFeedService(
          appConfig,
          authorizationFactory,
          credentialProviderFactory,
          roomCalendarCalDavAccess,
          nativeFetch,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        MatrixCalendarAuthorizationFactory,
        MatrixOpenIdCalDavCredentialProviderFactory,
        ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
        ModuleProviderToken.NATIVE_FETCH,
      ],
    },
    {
      provide: PrivateCalendarClientService,
      useFactory: (
        appConfig: IAppConfiguration,
        authorizationFactory: MatrixCalendarAuthorizationFactory,
        credentialProviderFactory: MatrixOpenIdCalDavCredentialProviderFactory,
        roomCalendarCalDavAccess: RoomCalendarCalDavAccess,
        store: PrivateCalendarClientStore,
        nativeFetch: typeof fetch,
      ) =>
        new PrivateCalendarClientService(
          appConfig,
          authorizationFactory,
          credentialProviderFactory,
          roomCalendarCalDavAccess,
          store,
          nativeFetch,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        MatrixCalendarAuthorizationFactory,
        MatrixOpenIdCalDavCredentialProviderFactory,
        ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
        ModuleProviderToken.PRIVATE_CALENDAR_CLIENT_STORE,
        ModuleProviderToken.NATIVE_FETCH,
      ],
    },
    {
      provide: PrivateCalendarClientPolicy,
      useFactory: (
        appConfig: IAppConfiguration,
        store: PrivateCalendarClientStore,
        authorizationFactory: MatrixCalendarAuthorizationFactory,
        matrixClient: MatrixClient,
        roomCalendarCalDavAccess: RoomCalendarCalDavAccess,
      ) =>
        new PrivateCalendarClientPolicy(
          appConfig,
          store,
          authorizationFactory,
          matrixClient,
          roomCalendarCalDavAccess,
        ),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        ModuleProviderToken.PRIVATE_CALENDAR_CLIENT_STORE,
        MatrixCalendarAuthorizationFactory,
        MatrixClient,
        ModuleProviderToken.ROOM_CALENDAR_CALDAV_ACCESS,
      ],
    },
    {
      provide: PrivateCalendarClientCallbackGateway,
      useFactory: (
        appConfig: IAppConfiguration,
        policy: PrivateCalendarClientPolicy,
      ) => new PrivateCalendarClientCallbackGateway(appConfig, policy),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        PrivateCalendarClientPolicy,
      ],
    },
    {
      provide: PrivateCalendarClientDavGateway,
      useFactory: (
        appConfig: IAppConfiguration,
        policy: PrivateCalendarClientPolicy,
        nativeFetch: typeof fetch,
      ) => new PrivateCalendarClientDavGateway(appConfig, policy, nativeFetch),
      inject: [
        ModuleProviderToken.APP_CONFIGURATION,
        PrivateCalendarClientPolicy,
        ModuleProviderToken.NATIVE_FETCH,
      ],
    },
    MatrixClientAdapter,
    ReactionClient,
    WidgetClient,
    CommandService,
    MeetingService,
    RoomMessageService,
    WelcomeWorkflowService,
    ControlRoomMigrationService,
    WidgetLayoutService,
    MatrixServer,
    DoesWidgetWithIdExistConstraint,
    GuestMemberService,
  ],
})
export class AppModule {}

# Upgrade and migration runbook

[Documentation](./README.md) · [Backup and recovery](./backup-recovery.md) · [Release policy](./release-versioning.md)

This document defines a release and recovery procedure for a future, reviewed
Matrix Calendar deployment. It does not establish that the application is
production-ready, validate an etke-managed host, or authorize a deployment or
artifact publication. The repository remains pre-alpha; the current
[release policy](./release-versioning.md) permits breaking changes. Use the
[release ledger](./RELEASE.md) for candidate evidence and the deployment
owner's separate, target-specific authorization for operational work.

The only described deployment example is an operator-run Compose sidecar with
its own Radicale store. That sidecar is not an etke-managed Radicale upgrade,
does not use etke's existing `/data`, and does not migrate existing etke
calendar data. An etke image override, runtime configuration, persistent-data
continuity, PostgreSQL wiring, and rollback path still require operator
validation on the actual host.

**On this page**

- [Data stores and migration behavior](#data-stores-and-migration-behavior)
- [Before an upgrade](#before-an-upgrade)
- [Apply and validate an upgrade](#apply-and-validate-an-upgrade)
- [Failure and rollback](#failure-and-rollback)
- [Deployment-specific stop conditions](#deployment-specific-stop-conditions)

## Data stores and migration behavior

Treat each store as a separate recovery boundary. Radicale/CalDAV remains the
canonical source for collections and calendar objects; an application or
widget rollback must not restore it implicitly.

**Radicale `/data`.** Radicale/CalDAV is canonical for collections and
iCalendar objects. The project-owned Compose example uses its own
`radicale-data` named volume. This repository defines no application-controlled
migration for Radicale's on-disk store and does not guarantee that an older
Radicale image can read a store touched by a newer image. Qualify each image
change against the exact data volume in an isolated rehearsal. etke's `/data`
is outside the project-owned backup procedure.

**Server `/app/storage`.** The Compose example persists the configured Matrix
SDK file store here; crypto state may also be present when enabled. Preserve
and cold back up the full volume. The repository defines no general downgrade
path for this state, so validate a candidate against an isolated restore.

**Optional application PostgreSQL.** If
`MATRIX_CALENDAR_REMINDER_DATABASE_URL` is absent, the reminder store is
disabled and no reminder-store schema migration runs. If configured, the
server applies numbered migrations at startup to the separate
`matrix_calendar` schema ([store implementation](../matrix-calendar-server/src/reminder/PostgresRoomReminderStore.ts),
[startup wiring](../matrix-calendar-server/src/app.module.ts)). The current
source supports reminder migration version 4. Its schema includes
`schema_migrations`, `room_reminder_configurations`, `reminder_deliveries`,
and their indexes. It stores identifiers and delivery state, not event titles
or bodies. Record the exact before/after schema versions for every release
that changes them.

**Optional binding PostgreSQL.** Moderator-driven room setup uses the independent
`MATRIX_CALENDAR_BINDING_DATABASE_URL` setting and
`matrix_calendar_bindings` schema. Its current migration version 1 creates
`room_calendar_bindings` and indexes alongside its own migration ledger
([binding store](../matrix-calendar-server/src/service/PostgresRoomCalendarBindingStore.ts)).
Binding and reminder stores may share an application-owned database, but
neither substitutes for the other. Record both schema versions and include
both in recovery. If they use different databases, the single-database backup
coordinator requires a separate operator procedure for the second database.

**Optional private-client PostgreSQL.** The independently gated private
CalDAV-client store uses `MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_URL` and the
`matrix_calendar_private_clients` schema. Its current source supports migration
version 5. The server uses this store only when
`MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED=true` and the database URL is
configured. Back up and record this schema separately when it uses a different
database.

Each account expires after 90 days. Keep the private-client epoch key outside
database backups. After restoring this schema, rotate that key before opening
private-client ingress; restored credentials must be reissued, and the isolated
restore check in [ADR046](./adrs/adr046-private-caldav-clients.md) must pass
first. Roll back the account feature by setting
`MATRIX_CALENDAR_PRIVATE_ACCOUNTS_ENABLED=false` and restarting the
gateway. This disables account operations while leaving canonical calendars
and events unchanged. Re-enable only after the account store and Radicale map
state have been checked together.

**Public share tokens and signing key.** Public calendar feeds store native
share metadata inside Radicale `/data`; the gateway's dedicated signing key
is external configuration. Preserve both in the same protected recovery point.
Losing or rotating the key invalidates existing signed URLs without deleting
the native shares. Reconcile or revoke those shares before issuing new links.
An older Radicale backup can contain shares revoked since that recovery point;
verify and reapply intended revocations in isolation before exposing restored
public ingress. See [ADR045](./adrs/adr045-public-calendar-feeds.md) and
[backup and recovery](./backup-recovery.md).

**Legacy Matrix control-room migration.**
`ENABLE_CONTROL_ROOM_MIGRATION` defaults to `false`
([configuration](../matrix-calendar-server/src/configuration.ts)). When
enabled, startup can update qualifying bot direct rooms: avatar, room name,
widget state, widget layout, and a room migration marker
([migration service](../matrix-calendar-server/src/service/ControlRoomMigrationService.ts)).
This writes Matrix room state and is independent of the PostgreSQL migration.
Keep it disabled during an ordinary upgrade. Enable it only for a separately
intended and rehearsed change; its sequential room-state writes can be partial
when an individual update fails, and the startup migration does not restore
prior state.

Each PostgreSQL migration runner serializes its migrations with a transaction-level
advisory lock and executes pending migration SQL and its version records
transactionally. Startup fails when the database or migration cannot be used. It
also rejects a database whose recorded migration version is newer than the
server supports. Do not hand-edit `schema_migrations`, run copied DDL, or treat
startup migration failure as permission to downgrade the database.

### Run PostgreSQL migrations without starting the Matrix application

The server image contains the compiled PostgreSQL stores and their shared TLS
helper under `/app/lib/src`, with Postgres.js under `/app/node_modules`. A
standalone tool can load those existing modules while bypassing Nest and Matrix
startup. Use the tool from the same reviewed source as the server image, mount
the tool file read-only, and invoke Node as the container entrypoint so the
server command does not run:

```bash
docker run --rm \
  --network '<database-network>' \
  --entrypoint node \
  --mount type=bind,src='/absolute/path/matrix-calendar-migrate-postgres.mjs',dst=/tool/matrix-calendar-migrate-postgres.mjs,readonly \
  --env MATRIX_CALENDAR_REMINDER_DATABASE_URL \
  --env MATRIX_CALENDAR_REMINDER_DATABASE_TLS_MODE \
  '<exact-server-image>' \
  /tool/matrix-calendar-migrate-postgres.mjs \
  --runtime-root /app --store reminders
```

Supply the selected store's URL and TLS mode through the operator's secret
mechanism. Do not put database URLs in command arguments or logs. Select one or
more stores explicitly with repeated `--store` options: `reminders`,
`bindings`, or `private-clients`. `--store all` deliberately selects all three
and requires a configured URL for each. Private clients also require
`MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED=true`. The command validates all
selected URLs, TLS modes, selectors, and the private-client gate before opening
any PostgreSQL pool; it does not inspect unrelated store configuration. Each
selected store is migrated sequentially and its pool is closed on success or
failure. The command reports only the selected store and failed stage, never
the URL or driver exception.

Run it only after confirming the target database and role, quiescing writers,
and taking the separately coordinated PostgreSQL backup described above. The
tool uses the same canonical store adapters as server startup, including their
transaction locks and future-schema rejection. A successful result applies
database schema migrations only; it does not start Matrix, migrate Matrix room
state, migrate Radicale data, enable a feature gate, or provide a downgrade.
The regular server startup continues to run its configured migrations.

ADR044 adds reminder-store migrations 2, 3, and 4. Version 2 adds a Matrix target
with a whole-room default, a nullable all-day schedule, and a configuration
revision initialized to 1. Existing reminder settings and delivery identities
remain in place. Version 3 adds a constrained terminal skip reason for
deliveries whose selected recipients have all left; existing delivery rows
keep their prior state. Version 4 adds `schedule_effective_at`; existing
all-day schedules become active at migration time, while timed rows retain a
null value. A schedule change resets this timestamp, but a recipient-only edit
preserves it. The scheduler skips DATE firings that precede activation and
keeps its normal catch-up window for schedules enabled before the due instant.
The reminder restore acceptance helper snapshots and compares recipient
targets, all-day schedules, activation timestamps, revisions, and delivery
skip metadata after restore.

Do not run a pre-ADR044 server with reminder delivery enabled while selected-
user targets exist: older code cannot interpret those destinations and could
send a whole-room mention. A server predating migration 4 also cannot honor
all-day schedule activation times and could send a past DATE reminder after an
edit or restart. For rollback, disable and quiesce delivery before starting
older code, keep the forward-migrated database and all reminder rows, and leave
delivery disabled until compatible code is restored. Prefer a compatible
forward fix when selected-user reminders must stay active. There is no
downgrade migration.

Provision a dedicated application-owned database and role before enabling the
store. The startup role needs permission to create and update this application's
schema and tables, but must not be a PostgreSQL superuser or have permission to
create databases or roles. The hosted restricted-role contract does not prove
production credentials, TLS settings, or database ownership on an operator
host; see [ADR019](./adrs/adr019-postgresql-reminder-sidecar-store.md) and
[ADR021](./adrs/adr021-postgresql-verified-tls.md).

The source has no automatic CalDAV data migration. Room access, setup, writes,
and reminders remain separate capability gates; passing a database migration
does not enable them or establish compatibility with an existing managed store.

## Before an upgrade

1. **Select one complete, reviewed release set.** Follow
   [release and versioning policy](./release-versioning.md). Record the source
   commit and immutable tag, exact server, widget, and project-owned Radicale
   image digests, chart package versions and exact child-chart dependencies if
   used, deployment-manifest/configuration revision, and SBOMs. Record the
   tested Matrix client, Radicale, PostgreSQL, and runtime compatibility set.
   Mutable tags such as `local`, `ci`, or `latest` are not deployment pins.
   For every application migration, record its starting and target schema
   version and the release's compatibility or recovery path.
2. **Confirm the deployment owner and storage boundary.** Identify every
   process that can write the selected CalDAV and server volumes, the
   application-owned database, and any Matrix room state. Confirm that the
   exact deployment file and project name address the intended resources. The
   project-owned `radicale-data` volume is not etke's `/data`; do not point the
   sidecar backup procedure at the etke store.
3. **Rehearse first in isolation.** Follow
   [backup and recovery](./backup-recovery.md) to create a cold backup and
   restore into a new isolated Compose project. Back up external PostgreSQL
   separately using its supported operator procedure, including the schema,
   data, and required roles/grants. Capture both recovery points in the same
   maintenance window while the application writer is stopped. CalDAV files
   and PostgreSQL do not have a cross-store atomic snapshot. Keep the restored
   environment on a staging homeserver, isolated database, and non-production
   network with test credentials.
4. **Check release-specific changes.** Review configuration changes,
   Radicale and PostgreSQL compatibility, required permissions, image digests,
   chart values, and any migration behavior. If the release record does not
   explicitly prove mixed-version operation, plan to replace the single
   application server with the tested compatible set while writes are
   stopped; do not run old and new server replicas against a migrating schema.
5. **Prepare a maintenance and recovery record.** Name the operator, exact
   starting artifact set, backup identifiers and checksums, PostgreSQL
   recovery point, target artifact set, and a tested recovery choice. Keep
   secret-bearing environment files out of transcripts and version control.

The backup runbook covers only the project-owned `radicale-data` and
`server-data` volumes and recommends Restic for encrypted, deduplicated,
off-host snapshots, retaining up to 30 populated-calendar-day recovery
points; missed backup days leave gaps. The operator must provision the
S3-compatible repository and install the host-local coordinator and daily
systemd examples;
the repository ships the coordinator and unit templates but does not install
or enable them. Automatic retention is off by default. The dry run previews
which host/tag-matched snapshots are eligible for forgetting; prune scans and
may rewrite or remove unreferenced data across the whole repository. Before
setting `resticRetentionEnabled` to `true`, select a dedicated pilot repository
or S3 prefix and approve repository-wide prune authority and I/O budget. The
operator must separately dump the external reminder database in custom format
while the calendar server is stopped and include that dump in the same Restic
snapshot. These captures are coordinated, not one atomic transaction; isolated
restore must verify paired-data coherence. The target S3 service, scheduled
execution, target-host recovery, and production RPO/RTO remain unvalidated or
unset.

## Apply and validate an upgrade

1. **Stop writes and capture the cold backup.** Use the exact Compose file,
   project name, and environment for the deployment. Follow the stop and
   capture sequence in [backup and recovery](./backup-recovery.md), including
   stopping the widget, server, and Radicale writers and confirming no other
   process writes to the volumes. If PostgreSQL is configured, create its
   custom-format dump while the application server is stopped. Do not archive
   live volumes or copy PostgreSQL's live data directory and call them
   consistent.
2. **Apply only the pinned compatible set.** Use the release's reviewed
   deployment values and documented rollout order. The Compose `:local`
   example is not a release pin. Keep the deployment at one server replica.
   With the reminder database configured, the new server applies its supported
   schema migrations during startup; no separate manual schema command is
   required. With the database setting absent, the reminder-store migration
   path remains disabled. Do not assume that image tags alone prove server,
   widget, and Radicale compatibility.
3. **Observe migration startup.** Require the server to start with the target
   schema version. A connection, configured TLS verification, DDL, or
   future-schema rejection is a
   stop condition. Retain the database and logs for diagnosis, with credentials
   and tokens redacted. Do not clear migration records or retry using an older
   image against an unknown schema.
4. **Run synthetic checks before reopening access.** Use a dedicated staging
   Matrix account and a non-sensitive canary calendar. Confirm widget loading,
   OpenID authentication, personal-calendar read, and canary create/read/update/
   delete behavior. Check the migration record and that expected reminder
   identifiers remain available if the optional store is enabled. Do not use
   real user event contents in the report, and do not send real Matrix
   notifications. For any enabled room capability, also check current membership/power, exact
   binding, cross-room denial, and the selected principal mode. Include dynamic
   setup or public-feed lifecycle checks only when those features are in the
   reviewed release scope.
5. **Record the result.** Record pass/fail, elapsed maintenance and restore
   times, release commit and image digests, chart/configuration revisions,
   database migration version, and any data or permission discrepancy. Do not
   record secrets, event titles, attendee details, access tokens, or complete
   iCalendar resources.

## Failure and rollback

Prefer a forward fix when the server rejects a migration or a synthetic check
fails. Preserve the database and canonical CalDAV store while diagnosing the
failure. A previous server image may run against a migrated database only when
the exact release record provides evidence that it supports that schema. The
pre-alpha policy has no general backward-compatibility promise and no automatic
PostgreSQL downgrade.

If a prior server is not documented as compatible with the new schema, do not
start it against that database. First restore the database backup into an
isolated database and validate it with the paired application release and the
isolated CalDAV copy. Decide separately whether a forward fix or a coordinated
recovery is appropriate. Do not silently restore or replace the canonical
Radicale data as part of rolling back the server, widget, or chart. Any
production data restore requires an operator-approved recovery action and a
verified procedure for each store; it is outside an application-image rollback.

A PostgreSQL migration error or future-schema refusal must fail closed: keep
traffic stopped, retain the original database, redact sensitive logs, and
resolve the failure with the release owner. Do not delete tables, lower the
recorded schema version, or use an image that merely appears to start. If a
recovery copy is needed, restore to a new isolated database and test there.

## Deployment-specific stop conditions

Do not treat this runbook as authorization or evidence for an etke-managed
rollout. Before considering a host rehearsal, its operator must confirm a
supported custom-image extension path and rehearse the exact image, Radicale
configuration, network, service lifecycle, and preservation of the existing
`/data` store. The current etke deployment behavior and its PostgreSQL wiring
remain unverified. If the host cannot preserve the existing canonical store,
stop and plan a separate CalDAV migration with the operator; the Compose
sidecar example creates an independent Radicale service and does not perform
that migration.

This runbook is a procedure, not an execution record. Consult the
[release ledger](./RELEASE.md) and private operator record for completed
rehearsals and target-specific decisions.

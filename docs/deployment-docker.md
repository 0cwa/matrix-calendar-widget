# Docker build and deployment notes

[Documentation](./README.md) · [Configuration](./configuration.md) · [Release ledger](./RELEASE.md)

This page records the container behavior currently present in the repository at the time of writing. It is not a production deployment recipe. The project is pre-alpha; operators must supply and verify their own configuration, networking, persistence, and upgrade procedures.

**On this page**

- [Build contracts](#build-contracts)
- [Source-bound image archive](#source-bound-image-archive)
- [Runtime behavior in the current Dockerfiles](#runtime-behavior-in-the-current-dockerfiles)
- [etke and Matrix Docker Ansible deployment](#etke-and-matrix-docker-ansible-deployment)
- [Operator-run Compose sidecar example](#operator-run-compose-sidecar-example)
- [Public calendar feed ingress and recovery](#public-calendar-feed-ingress-and-recovery)
- [Optional application PostgreSQL stores](#optional-application-postgresql-stores)

## Build contracts

Build the server from the repository root after installing the locked Yarn dependencies and building the workspaces:

```bash
yarn install --frozen-lockfile
yarn workspace @matrix-calendar-widget/ical-timezones build
yarn workspace @matrix-calendar-widget/calendar build
yarn workspace @matrix-calendar-widget/server build
docker build -t matrix-calendar-widget/server:local -f matrix-calendar-server/Dockerfile .
```

The root context is required because the server Dockerfile reads the root `package.json` and `yarn.lock`, and copies the built calendar package. The build also creates a license SBOM with Trivy.

Build the widget after building both shared packages:

```bash
yarn workspace @matrix-calendar-widget/ical-timezones build
yarn workspace @matrix-calendar-widget/calendar build
yarn workspace @matrix-calendar-widget/widget build
docker build --build-context root=. -t matrix-calendar-widget/widget:local -f matrix-calendar-widget/Dockerfile matrix-calendar-widget
```

The widget context is `matrix-calendar-widget` so its Dockerfile can copy `dist`; the named `root` context supplies the root lockfile for the SBOM scan. Both CI image tags are local to the runner. CI does not log in to a registry, push images, or publish releases.

## Source-bound image archive

The manual [source-bound image archive workflow](../.github/workflows/release-image-archive.yml)
builds the server, widget, and project-owned Radicale images for `linux/amd64`
from an exact source commit already merged to `main`. The workflow itself and
its verifier come from the trusted `main` workflow commit; it checks that the
requested source is an ancestor of that commit. The checkout uses
`persist-credentials: false`, and no GitHub token, deployment secret, private
environment value, or host configuration is passed to the image build. The
server and widget Docker contexts are allowlisted by `.dockerignore`; the
Radicale Dockerfile copies only declared paths. Each run records the source and
trusted workflow SHAs, resolved base-image digests, build recipe hashes, local
image IDs, platform, and SHA-256 and byte size for each saved image. It also
copies a fixed license and notice bundle from the accepted source Git tree,
records each original source path, artifact path, size, and SHA-256, and checks
that bundle with the images. The `notices/` directory contains the repository
license and notices, server and widget notices, and the timezone package notice
with its two referenced license files. The workflow verifies all three saved
archives and the notice bundle before either upload. It uploads a full image
archive and a second artifact containing the same manifest alone, so an
operator can inspect the provenance without first downloading the images. Both
artifacts are unique to the run and attempt and expire after seven days. The
manifest is capped at 64 KiB, each image archive at 2 GiB, and all three
archives together at 4 GiB. Notice files are capped at 1 MiB each and 8 MiB
combined. This produces inspectable, temporary build artifacts; it does not
authorize publication or a live deployment, and its generic platform must
match the operator's separately verified target.

To create an archive, start **Source-bound image archive** from the protected
`main` branch in GitHub Actions and enter the full lowercase 40-character SHA
of the reviewed source commit. Use the run whose input matches that SHA. Before
downloading, confirm the run succeeded and record its run ID, attempt, trusted
workflow SHA, artifact IDs and SHA-256 digests, and manifest SHA-256 from the
run summary. Each artifact name includes both the run ID and attempt; do not
select an artifact from a different or newer run.

The same dispatch can be started from GitHub CLI:

```bash
gh workflow run release-image-archive.yml --ref main -f source_sha="$SOURCE_SHA"
```

First download only the small provenance artifact with GitHub CLI, setting
`RUN_ID`, `RUN_ATTEMPT`, `SOURCE_SHA`, and `PROVENANCE_DIR` to the recorded
values. Choose a new empty absolute path for `PROVENANCE_DIR`:

```bash
set -euo pipefail
EXPECTED_MANIFEST_SHA256='<copy the Manifest SHA-256 from this run summary>'
mkdir -p "$PROVENANCE_DIR"
gh run download "$RUN_ID" \
  --name "matrix-calendar-widget-provenance-${RUN_ID}-${RUN_ATTEMPT}" \
  --dir "$PROVENANCE_DIR"
node - "$PROVENANCE_DIR/manifest.json" <<'NODE'
const fs = require('node:fs');
const info = fs.lstatSync(process.argv[2]);
if (!info.isFile() || info.size < 1 || info.size > 65536) {
  process.stderr.write('The provenance manifest must be a regular file within the 64 KiB limit.\n');
  process.exit(1);
}
NODE
PROVENANCE_SHA256="$(sha256sum "$PROVENANCE_DIR/manifest.json" | awk '{print $1}')"
if [[ ! "$EXPECTED_MANIFEST_SHA256" =~ ^[0-9a-f]{64}$ || "$PROVENANCE_SHA256" != "$EXPECTED_MANIFEST_SHA256" ]]; then
  echo 'The provenance manifest does not match the selected run summary.' >&2
  exit 1
fi
WORKFLOW_SHA="$(node -e 'const fs = require("node:fs"); process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).workflow.sha)' "$PROVENANCE_DIR/manifest.json")"
if [[ ! "$WORKFLOW_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'The trusted manifest has an invalid workflow SHA.' >&2
  exit 1
fi
```

The hash check binds this copy to the manifest digest in the selected run's
summary. Inspect the JSON's `source.sha`, `workflow.sha`, `workflow.run_id`,
`workflow.run_attempt`, `platform`, and each image's `image_id`,
`buildx_manifest_digest`, and `archive` size and SHA-256 against the expected
source and platform. Inspect each `notices` record's source path, artifact
path, byte size, and SHA-256 as well. The manifest-only artifact supports this
review without downloading image bytes; it does not verify the image archives
on the receiving machine. Keep the same Bash session open through full archive
verification so the checked manifest hash and trusted workflow SHA remain
available.

When ready for full archive verification and image loading, choose a new empty
absolute path for `ARCHIVE_DIR` and download the exact image artifact:

```bash
set -euo pipefail
mkdir -p "$ARCHIVE_DIR"
gh run download "$RUN_ID" \
  --name "matrix-calendar-widget-images-${RUN_ID}-${RUN_ATTEMPT}" \
  --dir "$ARCHIVE_DIR"
node - "$ARCHIVE_DIR/manifest.json" <<'NODE'
const fs = require('node:fs');
const info = fs.lstatSync(process.argv[2]);
if (!info.isFile() || info.size < 1 || info.size > 65536) {
  process.stderr.write('The full archive manifest must be a regular file within the 64 KiB limit.\n');
  process.exit(1);
}
NODE
FULL_MANIFEST_SHA256="$(sha256sum "$ARCHIVE_DIR/manifest.json" | awk '{print $1}')"
if [[ "$FULL_MANIFEST_SHA256" != "$PROVENANCE_SHA256" ]] || ! cmp -s "$PROVENANCE_DIR/manifest.json" "$ARCHIVE_DIR/manifest.json"; then
  echo 'The full archive manifest differs from the authenticated provenance manifest; stop.' >&2
  exit 1
fi
git worktree add --detach "../matrix-calendar-widget-archive-verifier-$RUN_ID" "$WORKFLOW_SHA"
node "../matrix-calendar-widget-archive-verifier-$RUN_ID/scripts/release-image-archive.mjs" verify \
  --archive-root "$ARCHIVE_DIR" \
  --expected-source-sha "$SOURCE_SHA" \
  --platform linux/amd64
```

`WORKFLOW_SHA` comes only from the authenticated provenance copy. The following
guard requires the full archive's manifest to be byte-for-byte identical before
the trusted workflow checkout or validator command runs; stop if it fails.
The verifier checks the trusted workflow file and verifier hashes, expected
source and platform, the manifest, exact notice bundle and three-archive
inventory, size bounds, and each notice and saved-image SHA-256. Compare the
manifest's workflow SHA and run identity with the Actions run you selected.
The manifest's `buildx_manifest_digest` is the Buildx build manifest digest;
`image_id` is the ID of the image loaded by the runner. They identify different
objects and must not be treated as interchangeable. The image artifact SHA-256
in the run summary identifies the uploaded GitHub artifact; the verifier
checks the hashes of the extracted image archives.

After verification, load the three archives and inspect the loaded IDs against
the corresponding `image_id` entries in `manifest.json`:

```bash
docker image load --input "$ARCHIVE_DIR/images/server-linux-amd64.tar"
docker image load --input "$ARCHIVE_DIR/images/widget-linux-amd64.tar"
docker image load --input "$ARCHIVE_DIR/images/radicale-linux-amd64.tar"
docker image inspect --format '{{.Id}}' "matrix-calendar-widget/server:archive-${RUN_ID}-${RUN_ATTEMPT}"
docker image inspect --format '{{.Id}}' "matrix-calendar-widget/widget:archive-${RUN_ID}-${RUN_ATTEMPT}"
docker image inspect --format '{{.Id}}' "matrix-calendar-widget/radicale-openid:archive-${RUN_ID}-${RUN_ATTEMPT}"
```

Use only the run-scoped tags after the IDs match; update an operator-managed
Compose override to those exact tags rather than `:local` or a floating tag.
Keep `notices/` with the saved images whenever copying or distributing the
archive. Keep the manifest and run identity with the deployment record.
Complete the operator-specific configuration, network, persistence, backup,
recovery, and rollback preflight below before any deployment. The archive
workflow does not perform that preflight or verify a live target.

## Runtime behavior in the current Dockerfiles

The server image uses Node 22 on Debian Bookworm slim, sets `NODE_ENV=production`, and runs `node ./lib/src/index.js` as UID 101. It copies the compiled server and calendar package, configuration files, and a Trivy-generated SBOM. It creates `/app/storage` and grants group write access to that directory. The Dockerfile does not declare a port, health check, or volume; deployments must determine the needed network access and persist any configured storage path themselves. The server reads its runtime configuration from environment variables in `matrix-calendar-server/src/configuration.ts`.

The widget image extends the pinned `ghcr.io/nordeck/matrix-widget-toolkit/widget-server:1.2.3` image by digest, adds the built `dist` files to `/usr/share/nginx/html/`, and includes the SBOM in that directory. It sets CSP image and connect source environment values from `REACT_APP_HOME_SERVER_URL` and `REACT_APP_API_BASE_URL`. The base image supplies the web server runtime behavior; this repository's Dockerfile does not define a separate port, health check, or entrypoint.

The inherited toolkit base image name is an implementation dependency, not a publishing target. Project-built images and CI tags use the `matrix-calendar-widget` name. The existing workspace Docker scripts retain their own defaults; this guide's `:local` tags are explicit examples for local builds.

## etke and Matrix Docker Ansible deployment

The Docker images in this repository can be run as separate operator-managed
containers alongside Matrix. This documents a possible deployment boundary; it
does not verify a live etke host, its networks, proxy, or authentication setup.

There are two different operating models:

- **Hosted etke.cc:** etke's [FAQ](https://etke.cc/help/faq/) permits customer-run
  services alongside its stack, but says those services are unsupported, may
  break the stack, and may be broken by upgrades without warning. Do not hand-edit
  etke-managed Matrix configuration: etke says maintenance can replace it.
  Treat the calendar containers, their configuration, updates, and recovery as
  the operator's responsibility.
- **Self-managed `etkecc/ansible`:** this public Ansible repository is an etke
  wrapper around
  [`spantaleev/matrix-docker-ansible-deploy`](https://github.com/spantaleev/matrix-docker-ansible-deploy),
  with additional service roles and playbooks. The stable `main` snapshot reviewed
  here is commit
  [`72039fc`](https://github.com/etkecc/ansible/tree/72039fcea112f7a001dfcf005550c4f77c536cae)
  (2026-10-01); its [README](https://github.com/etkecc/ansible/blob/72039fcea112f7a001dfcf005550c4f77c536cae/README.md)
  describes `fresh` as its testing branch. Its
  [`play/all.yml` custom section](https://github.com/etkecc/ansible/blob/72039fcea112f7a001dfcf005550c4f77c536cae/play/all.yml)
  lists the roles selected for that play. **Inference from this wiring:**
  first-class Ansible lifecycle management for this app would require a role and
  playbook integration maintained by the operator. This does not prevent an
  operator from running a separate Docker Compose project alongside the playbook.

At the reviewed etke commit, `requirements.yml` pins the MASH Radicale role as
[`v3.8.1.1-0`](https://github.com/etkecc/ansible/blob/72039fcea112f7a001dfcf005550c4f77c536cae/requirements.yml).
That role defaults to the `tomsquest/docker-radicale:3.8.1.1` image. The public
role exposes variables for the host data/config paths, image name, Radicale auth
type, base Docker network, additional pre-existing networks, and its Traefik
labels; it also permits extra environment variables ([role defaults](https://github.com/mother-of-all-self-hosting/ansible-role-radicale/blob/f1a0253eb61c9fe8409cb12f9e4c526532c7e60e/defaults/main.yml),
[configuration template](https://github.com/mother-of-all-self-hosting/ansible-role-radicale/blob/f1a0253eb61c9fe8409cb12f9e4c526532c7e60e/templates/config/config.j2),
[environment template](https://github.com/mother-of-all-self-hosting/ansible-role-radicale/blob/f1a0253eb61c9fe8409cb12f9e4c526532c7e60e/templates/env.j2); the role tag resolves to commit [`f1a0253`](https://github.com/mother-of-all-self-hosting/ansible-role-radicale/commit/f1a0253eb61c9fe8409cb12f9e4c526532c7e60e)).
The service template runs Radicale under systemd with `docker create`, mounts
the generated config read-only at `/config`, and bind-mounts persistent data at
`/data` ([service template](https://github.com/mother-of-all-self-hosting/ansible-role-radicale/blob/f1a0253eb61c9fe8409cb12f9e4c526532c7e60e/templates/systemd/radicale.service.j2)).
The defaults place the host data under `/radicale/data` and the calendar
collections at `/data/collections`; the role can connect Radicale to additional
Docker networks that already exist. Those Radicale role settings do not set up
the calendar gateway or widget.

These are capabilities in the **public self-managed role**. They do not show
that an etke-managed host lets a customer override the image, configuration,
network, service lifecycle, or data mount. For a hosted etke server, use only an
operator-approved extension path and do not hand-edit managed configuration.

Before deploying, agree with the operator on the calendar hostname and who owns
DNS, TLS, and reverse-proxy routing; the private Docker network that will allow
the gateway to reach Radicale; how server-only secrets will be supplied; which
paths or databases need persistence and backup; and who owns image updates and
recovery. Keep CalDAV access on a private network where possible and expose only
the required application endpoint through an operator-approved ingress. Do not
assume the managed Traefik instance discovers or routes an arbitrary sidecar.
The current Dockerfiles do not supply production volumes, credentials, or a
deployment lifecycle. Persist and back up configured app storage and databases;
inject server-only secrets through an operator-approved secret mechanism.

### Radicale authentication

The [etke Radicale service documentation](https://etke.cc/help/extras/radicale/)
describes Matrix credentials for its managed service. That mode conflicts with
this repository's rule never to ask for, store, proxy, log, or derive a user's
Matrix password. [ADR024](./adrs/adr024-in-repo-radicale-openid-auth.md) selects
a clean-room in-repository Radicale 3.8 Auth module in a pinned, project-owned
image. The image will not include or invoke an external auth package; the owned
backend accepts only explicitly tagged short-lived OpenID credentials and
rejects untagged credentials. Conventional Matrix-password CalDAV login is
intentionally unsupported and deferred in this pre-alpha. A separate
Radicale-native credential mode would require a future ADR. The module and
image build are implemented in this repository and exercised by its container
contract, but no deployment on an etke-managed host has been verified. The
public role exposes an image override and an auth-type setting; its generated
config template has special cases for `htpasswd` and `radicale_auth_matrix`,
and its environment template supports additional variables. Those public
self-managed role features do not establish that etke enables the same
overrides on this managed host. The project's image currently targets Radicale
3.8.0, while the reviewed etke role defaults to 3.8.1.1; compatibility between
those versions and the existing store has not been verified. Any managed-image
replacement requires operator approval and a rehearsal of the image, config,
network, service lifecycle, data preservation, and rollback. Do not install a
floating auth module or attach the managed `/data` volume to the separate
sidecar example below.

The source snapshot above was checked on **2026-10-03**; the etke Ansible links
pin commit `72039fcea112f7a001dfcf005550c4f77c536cae` (committed 2026-10-01).
The [etke FAQ](https://etke.cc/help/faq/) and
[Radicale v3 documentation](https://radicale.org/v3.html) are live documents
that were checked on 2026-10-03. Host-specific support, configuration, routing,
and data preservation remain unverified.

The local `dev/compose.yaml` stack is for development and integration services;
it does not define a production deployment or an etke/MDAD deployment contract.
Helm and Kubernetes packaging are outside this slice.

## Operator-run Compose sidecar example

[`deploy/etke-sidecar.compose.yaml`](../deploy/etke-sidecar.compose.yaml) is a
reference for an operator who already manages a Matrix homeserver with etke's
Ansible playbook or `matrix-docker-ansible-deploy` and wants to run Matrix
Calendar as a separate Compose project. It does not install an Ansible role,
change the managed Matrix stack, or connect to an existing etke Radicale store.
The example starts the calendar gateway, widget, and this project's
OpenID-authenticated Radicale image with its own named data volumes. Do not
point it at a Matrix-password-authenticated Radicale service: the gateway
delegates a short-lived Matrix OpenID proof, and the project-owned image
accepts only that tagged credential.

The existing etke Radicale deployment and `/data` store are not a drop-in
backend for this sidecar: the authentication configuration and data reuse path
have not been validated together. The example creates an independent Radicale
service and empty store; it does not mount, read, convert, or migrate the etke
`/data` volume. Keep the existing service and its data untouched. Reusing or
moving existing calendars requires a separately planned, verified CalDAV
migration with a recoverable backup; this example does not provide that
migration.

The server service reads optional server-only settings from
[`deploy/.env.server`](../deploy/.env.server.example). The file is optional;
when it is absent, room access, room writes, reminder configuration, reminder
delivery, and action notices remain disabled by the server's existing
default-false gates. Do not add empty assignments for optional credentials,
database URLs, or bindings. The sample file contains only commented examples.
This uses Docker Compose's optional `env_file` support and requires Docker
Compose 2.24.0 or newer. See the Compose
[`env_file` reference](https://docs.docker.com/reference/compose-file/services/#env_file)
and [variable precedence guide](https://docs.docker.com/compose/how-tos/environment-variables/envvars-precedence/).

Keep `deploy/.env.local` for the Compose interpolation values used by the
widget, homeserver, bot, proxy, and `ROOM_CALENDAR_PRINCIPAL_MODE`. That mode
selector defaults to `appservice` and is set in `.env.local` because Compose
passes it as an explicit server environment value. Put room gates, bindings,
application-service credentials, and reminder settings in `deploy/.env.server`;
that file supplies the server container environment and does not override the
interpolation file. Exported shell values can override interpolated Compose
values, so run preflight and deployment with the same shell, project name, and
`--env-file` options. Quote values containing `$` with single quotes in
`.env.server` so Compose treats them literally.

### Room principal and collection provisioning

Room CalDAV and reminder providers use one process-wide selector,
`ROOM_CALENDAR_PRINCIPAL_MODE`. Omitting it keeps the existing `appservice`
mode. `bot-account` uses the normal Matrix account authenticated by the same
server-held `ACCESS_TOKEN`; the user ID is read from that authenticated SDK
client, not from a separate setting. The mode does not enable room access,
writes, reminders, or notices. It changes only the room CalDAV/reminder
principal, so keep any application-service credentials required by unrelated
features enabled in the same deployment. See [ADR041](./adrs/adr041-optional-normal-bot-account-for-room-operations.md).

#### Application-service mode

In the default `appservice` mode, room calendars use one dedicated homeserver
application-service identity. On Synapse, install a registration through its
supported `app_service_config_files` setting. This example has a deliberately
narrow exclusive namespace and no event-delivery URL: the Matrix
application-service spec allows `url: null` when no traffic needs to be sent
to the service. Encrypted appservice reminders require the transaction ingress
described below. See the [Matrix registration specification](https://spec.matrix.org/latest/application-service-api/#registration)
and [Synapse registration instructions](https://element-hq.github.io/synapse/latest/application_services.html).

```yaml
id: matrix-calendar-room
url: null
as_token: REPLACE_WITH_A_DISTINCT_RANDOM_AS_TOKEN
hs_token: REPLACE_WITH_A_DIFFERENT_RANDOM_HS_TOKEN
sender_localpart: _matrix_calendar_service
namespaces:
  users:
    - exclusive: true
      regex: '^@_matrix_calendar_service:example\.org$'
  aliases: []
  rooms: []
```

Replace both token placeholders with separately generated high-entropy values;
never use tokens from a test fixture. Set
`MATRIX_APPLICATION_SERVICE_TOKEN` to this registration's `as_token` and
`MATRIX_APPLICATION_SERVICE_USER_ID` to the sender ID formed with the actual
Matrix server name. The server's required `ACCESS_TOKEN` remains a separate normal bot-user
access token; do not substitute either application-service token for it.
Apply the registration through the homeserver operator's supported process
and restart or reload the isolated acceptance homeserver before testing it.
Do not hand-edit managed homeserver configuration.

For encrypted reminders in appservice mode, the homeserver must deliver crypto
transactions to the gateway. Use a private, authenticated route from Synapse to
the gateway and set the registration `url` to that gateway origin. Enable
`org.matrix.msc3202: true` and `de.sorunome.msc2409.push_ephemeral: true` in
the registration, and set Synapse's `experimental_features` options
`msc3202_transaction_extensions` and `msc2409_to_device_messages_enabled` to
`true`. Configure Synapse to send the `hs_token` in the Authorization header,
not a URL query. Set `MATRIX_APPLICATION_SERVICE_CRYPTO_HS_TOKEN` to the same
distinct `hs_token`. Set `MATRIX_APPLICATION_SERVICE_CRYPTO_RELEASE_TOKEN` to
a separate high-entropy operator secret, enable `ENABLE_CRYPTO`, and keep the
normal reminder gates independent. The release token must differ from both
application-service tokens. The registered service user must already exist; the
gateway checks that its device token resolves to the exact user and device
before using it.
Every server start places encrypted appservice delivery on hold, even if the
reminder delivery gate remains enabled. After the gateway processes a new
homeserver transaction, coordinate with the homeserver operator to confirm
pending appservice transactions have drained. An already completed retry does
not count, and a new transaction alone does not prove the backlog is drained.
Then use a secret-safe client over the private gateway route to send an empty
`POST /_matrix/app/v1/crypto/release` with the release token in the
`Authorization: Bearer` header. Never put this token in the URL, shell history,
or logs. The endpoint returns 204 when the hold is released and 409 if ingress
is not ready. A failed or rejected transaction restores the hold; after its
ordered retry and confirmation that the backlog has drained, release again. If
more than 128 distinct rejected transactions cannot
be tracked, delivery remains blocked until restart and the recovery procedure below. The sender refreshes the current
device list and uses a new outbound room key for each message. Membership or
device changes between the last refresh and key sharing can still race a send;
key rotation does not eliminate that interval. Requests are limited to 2 MiB; configure the homeserver and proxy accordingly.

An unclean shutdown or a shutdown with rejected transactions leaves a durable
recovery hold. Stop all other service replicas and reconcile the homeserver's
pending appservice queue before using the operator token on
`POST /_matrix/app/v1/crypto/recover`. Send JSON containing exactly
`{"expected_transaction_id":"<oldest-pending-id>"}` when transactions remain,
or `{"no_pending":true}` only when the queue is known to be empty. The gateway accepts only that transaction, then holds ingress again. Repeat
with each remaining transaction in homeserver queue order, and finally send
`{"no_pending":true}` after verifying the queue is empty. The gateway does not
discard the homeserver queue. Follow the ordinary drain and release procedure
above. The operator must establish the correct ordering externally from the
homeserver's own queue and operational records: this gateway does not expose a
homeserver catch-up barrier or reconstruct an overloaded request that was never
committed. If that ordering or an empty queue cannot be established, keep ingress
held. If a crypto
update was interrupted, recovery returns 409 and the gateway keeps ingress held;
restore a known-consistent, stopped-server backup of both the crypto directory
and reminder database and reconcile the homeserver queue and any messages sent
since that backup, including acknowledged inbound transactions, device-key
uploads and accepted reminders. Stop the former process and ensure its in-flight
work has settled before reconciling. A restored backup cannot itself recreate an
update that the homeserver already acknowledged; if the missing updates cannot
be recovered or otherwise reconciled, keep delivery disabled. An SDK
initialization interrupted by loss of ownership or an
encrypted send interrupted before completion also leaves this hold, including a
failed HTTP send whose outcome is uncertain. Settled failures before the send
request clear the marker while the same owner remains active. Never clear
database fences manually. A clean shutdown with no pending or rejected transactions
allows the next process to start normally, subject to the delivery hold.

Persist the entire appservice crypto directory beneath `STORAGE_FILE_DATA_PATH`
and `CRYPTO_DATA_PATH`. It includes a device access token and private keys;
transaction state is in the reminder database. Restrict access and include both
in encrypted backups. Stop the server before taking or restoring a consistent
copy of the directory and database. Missing or mismatched device state fails
closed; do not recreate the store under an existing device. Enrollment
reserves database state before login. If login may have succeeded but its
credential was not saved, enrollment remains pending and requires operator
reconciliation with the homeserver; the server will not repeat the ambiguous
login. A device reset changes the token used for Matrix transaction IDs, so
reconcile pending reminders before a reset to avoid duplicate delivery. The backup coordinator's
small file allowlist is not a complete backup of this directory. Reminder
schema migration 6 adds the appservice crypto tables; stop older server
instances before upgrading. Rollback to a server that only supports schema 5
requires a planned, consistent database and crypto-directory restore.

For room collections in this mode, use the service user's Radicale home. The
authorized operator obtains a short-lived OpenID proof for that exact user by
calling `POST /_matrix/client/v3/user/{serviceUserId}/openid/request_token`,
with the full `serviceUserId` URL-encoded as one path segment, then sends
`Authorization: Bearer <as_token>` and JSON body
`{"user_id":"<same serviceUserId>"}`. Keep the `as_token` out of the URL.
Then use Radicale's tagged credential form from
[ADR024](./adrs/adr024-in-repo-radicale-openid-auth.md) to issue one `MKCALENDAR`
request to `{RADICALE_URL}/{serviceLocalpart}/{calendarId}/`. The tagged
credential uses the service localpart as the username and a
`matrix-openid:` password containing the short-lived proof and Matrix server
name. Keep the proof in memory, suppress request/response logging that could
expose it, and discard it immediately; never place it in command arguments,
shell history, files, or artifacts. The repository does not yet provide a
standalone command-line provisioner for this static-binding path, so perform
this step only with an operator-approved secret-safe tool during isolated
acceptance. For an explicitly enabled dynamic setup deployment,
[`!calendar setup`](./bot-calendar.md) provides the separately authorized
moderator workflow under ADR043; it does not change the frozen pilot baseline.

#### Normal bot-account mode

Set `ROOM_CALENDAR_PRINCIPAL_MODE=bot-account` in `deploy/.env.local` only
when the server's existing `ACCESS_TOKEN` belongs to the intended normal bot
account. This room path does not require an application-service registration,
`MATRIX_APPLICATION_SERVICE_TOKEN`, or
`MATRIX_APPLICATION_SERVICE_USER_ID`. Do not add a separately configured bot
user ID: the server verifies the account through the same authenticated SDK
client used for `ACCESS_TOKEN`. For Radicale provisioning, resolve that exact
account from the token, request its short-lived OpenID proof with the same
normal access token, and omit `user_id` from the request body and query. Use
the same tagged credential and collection path form as above, under that
account's localpart.

Changing from `appservice` to `bot-account` (or back) selects a different
Radicale home. The server does not copy, discover, or migrate existing
calendars between homes. Leave the old home intact and provision and verify
the selected home before configuring bindings. No other feature gate is
opened by the mode change.

Invite the selected principal to the single pilot room and give it only the
room membership/state and message permissions required by the enabled
features. Then set exactly one matching room/calendar pair in `.env.server`,
run the preflight below, and keep each feature gate separate. Room writes
require the room access gate. Either reminder gate also requires room access,
a valid selected principal, the binding, and the external reminder database;
PostgreSQL and paired Radicale-plus-PostgreSQL restore requirements remain
unchanged. `ROOM_CALENDAR_ACTION_MESSAGES_ENABLED` remains independent. These
settings are opt-in configuration, not evidence of a tested team-host
deployment.

This is an operator-configured sidecar pattern, not a verified etke deployment.
Before using it, the operator must provide:

- an existing Docker network that the chosen reverse proxy can reach; its
  actual name is supplied as `MATRIX_PROXY_NETWORK` and is deliberately not
  guessed here;
- an HTTPS URL routed to `widget:8080` and a separate HTTPS API URL routed to
  `server:3000`, with both services attached to that operator-selected network;
- a homeserver URL reachable from the server and Radicale containers, plus
  the exact Matrix server name used by Matrix user IDs;
- a dedicated Matrix bot access token supplied through the operator's secret
  store, or a local ignored mode-600 env file; never commit or print the
  resolved Compose configuration containing that token;
- stable storage and a backup/restore procedure for the `radicale-data` and
  `server-data` volumes.

The proxy should expose only the widget and gateway hostnames. Radicale has no
published host port and is reachable only from the Compose backend network.
The homeserver and any reverse proxy that handles Matrix OpenID userinfo
requests must follow the token-log redaction requirements in
[ADR024](./adrs/adr024-in-repo-radicale-openid-auth.md). This example does not
configure proxy labels, DNS, TLS, firewall rules, rate limits, Matrix widget
registration, or log redaction; those remain operator tasks.

Build the local images from a checkout of the pinned source, from the
repository root:

```bash
yarn workspace @matrix-calendar-widget/ical-timezones build
yarn workspace @matrix-calendar-widget/calendar build
yarn workspace @matrix-calendar-widget/server build
yarn workspace @matrix-calendar-widget/widget build
docker build -t matrix-calendar-widget/server:local -f matrix-calendar-server/Dockerfile .
docker build --target runtime -t matrix-calendar-widget/radicale-openid:local -f radicale-auth/Dockerfile radicale-auth
docker build --build-context root=. -t matrix-calendar-widget/widget:local -f matrix-calendar-widget/Dockerfile matrix-calendar-widget
```

Copy [`deploy/etke-sidecar.env.example`](../deploy/etke-sidecar.env.example)
to the ignored `deploy/.env.local` and replace the example URLs and
network name. The Matrix widget URL templates use single-quoted env values so
Compose passes Matrix's `$matrix_*` placeholders through literally. Set the
bot token in the secret-injection environment when available; Compose uses a
shell-provided value ahead of the example env file. Only when a room or
reminder feature is deliberately being configured, copy
[`deploy/.env.server.example`](../deploy/.env.server.example) to the ignored
`deploy/.env.server` and uncomment only the required settings. Leave optional
values absent when the corresponding gate is off.

After building the server workspace, validate the resolved Compose environment
without starting services. The preflight runs `docker compose config --quiet`,
captures the resolved model only in memory, and validates server settings with
the server's Joi, binding, and TLS helpers. It prints fixed success or failure
text; it does not print or save resolved configuration or secrets. Pass the
same options and shell environment that will be used for deployment:

```bash
node scripts/validate-sidecar-compose.mjs --project-name matrix-calendar-sidecar --env-file deploy/.env.local
```

Then start the stack with the same project name and interpolation file so
Compose reuses its named volumes:

```bash
docker compose --project-name matrix-calendar-sidecar --env-file deploy/.env.local -f deploy/etke-sidecar.compose.yaml up -d
```

Route the public API URL without stripping the `/v1` path used by the gateway.
The browser must be able to reach both HTTPS hostnames. Confirm widget loading,
Matrix OpenID authentication, and personal-calendar access with a test account
before inviting users. This example does not enable room-calendar access, move
existing calendars, or validate a live etke-managed host. Rehearse image
updates and volume recovery with disposable data before relying on it.

### Selected #251 pilot: opt-in, source-bound startup contract

The generic Compose file and `.env` example intentionally retain the
`appservice` and `:local` defaults for other deployments. They are **not** the
accepted pilot's startup configuration. For the bounded pilot in
[beta-scope.md](./beta-scope.md), select `bot-account` in the operator's
private `deploy/.env.local`, configure exactly one approved room/calendar pair
and the room-access gate in the ignored `deploy/.env.server`, and use the
separate [pilot image overlay](../deploy/etke-sidecar.pilot-images.compose.yaml).
Do not change the generic defaults or silently fall back to them.

The overlay selects all three `archive-38913010664-1` image tags from the
source-bound Linux/amd64 archive of accepted application source
`99d4c9f9f36aa0b0861a13499a7f7cd512c56920`. The additional preflight
requires the exact authenticated `manifest.json` from workflow run
[38913010664](https://github.com/0cwa/matrix-calendar-widget/actions/runs/38913010664),
attempt 1, with SHA-256
`d0315e465e33e38f093fe4de2faf0e5eb0f57afc6fec7e0c2aa325a727d9ae49`.
First verify that manifest and the image archives using the release procedure
above; the preflight does **not** substitute for archive verification. The
manifest must remain in an operator-private file, not in the repository.

Separately, the authorized operator supplies a private, locally protected JSON
file with exactly the approved `roomId` and `calendarId` from the operator
record. On POSIX systems, the binding file must be owned by the invoking
operator and have no group or world permission bits; mode `0600` is suitable.
For example (these are synthetic identifiers):

`{"roomId":"!pilot-room:example.org","calendarId":"team-calendar"}`

No credentials belong in that file. Do not use its example values for a real
pilot; do not commit the actual file, the rendered configuration, or any target
identifiers. The selected room binding must independently match the private
approval. Until those private inputs exist, the pilot preflight must fail.

Run from the repository root with the same shell, project name, optional
private Compose override, and interpolation file planned for activation:

```bash
node scripts/validate-sidecar-compose.mjs \
  --project-name matrix-calendar-sidecar \
  --env-file deploy/.env.local \
  --pilot \
  --pilot-binding-file /private/approved-pilot-binding.json \
  --pilot-manifest /private/verified-archive-manifest.json
```

The private file paths above are placeholders. If the operator needs a
separate private Compose override, add `--compose-override /private/override.yaml`
to preflight **and** its final `-f` file to the activation command after
the pilot overlay. The pilot preflight renders the complete Compose model,
requires `bot-account`, enabled room access, exactly the independently
approved room/calendar pair, and all three exact archive tags. It then
inspects only the local images' configuration IDs and OS/architecture,
matching each image against the pinned authenticated manifest, and fails
closed on missing files, missing images, wrong mode/binding, changed tags,
IDs, or platform. It does not print resolved configuration, credentials,
private binding identifiers, or image metadata. No container is started by
this validation.

If and only if the separately reviewed target-specific operator authority
and all private runtime gates permit activation, the corresponding Compose
command must use the **same** interpolation, project name, overlay, and any
private override:

```bash
docker compose --project-name matrix-calendar-sidecar \
  --env-file deploy/.env.local \
  -f deploy/etke-sidecar.compose.yaml \
  -f deploy/etke-sidecar.pilot-images.compose.yaml \
  up -d
```

A successful source/Compose preflight is **not** live Matrix identity
validation, owner authority verification, on-host UI acceptance, backup,
restore, rollback, or wider-rollout approval. Perform it immediately before
an authorized startup and re-run it if any manifest, binding, image or
configuration input changes; avoid any unreviewed mutation in between.
Preserve the existing managed services and stores. Issue
[#251](https://github.com/0cwa/matrix-calendar-widget/issues/251) governs
deployment, with the source/evidence ledger in
[#255](https://github.com/0cwa/matrix-calendar-widget/issues/255).

For a later, separately accepted candidate, first complete the archive
verification steps above and copy the manifest SHA-256 from that exact Actions
run summary. Then use the read-only proposal helper:

```bash
node scripts/propose-pilot-image-pins.mjs \
  --manifest /private/verified-archive-manifest.json \
  --manifest-sha256 '<manifest SHA-256 from the selected run summary>'
```

The helper checks that the supplied digest matches the manifest, that the
manifest names the trusted `main` workflow and all three supported images on
`linux/amd64`, and that the current validator, overlay, and documentation pins
agree. It prints a unified patch for review; it does not change files, verify
archive contents, read operator environment or binding files, or start
services. Use it only after the existing archive verifier succeeds, and review
the proposed source, workflow, run, and image pins before applying any change.

### Server-only releases

For a release that changes only the server image, the archive workflow also
accepts `image_set=server-only`. Select this only after reviewing whether the
release changes database migrations, shared storage, or compatibility with
the running widget and Radicale. A server-only archive does not contain the
other images, and the all-image pin proposal above must not be used for it.

Follow the source-bound archive procedure above for the selected run. When
running its verifier, set `RELEASE_IMAGE_SET=server-only` and use the verifier
from the manifest's trusted workflow commit. Verify the downloaded manifest
against authenticated provenance, then verify the archive and load the server
image; compare its loaded image ID with the manifest. Retain the previous server
image and confirm the release can be rolled back without reversing migrations.
Skip the widget and Radicale load and inspect commands above: their archives
are absent from a server-only artifact.

After verification, generate a server-only Compose overlay for review:

```bash
node scripts/propose-pilot-image-pins.mjs \
  --manifest /private/verified-archive-manifest.json \
  --manifest-sha256 '<authenticated manifest SHA-256>' \
  --server-only-overlay
```

The output contains only the server image reference. Redirect it to a new,
operator-private file without overwriting an existing file. This helper does
not verify the archive, inspect the live host, update an existing Compose file,
or start services. Before applying an overlay, verify a current recoverable
backup, the existing server image and rollback path, and that the rendered
Compose change affects only the intended server image. Apply only the server
with `docker compose ... up -d --no-deps server`, run the operator's health
checks, and verify the other services remain unchanged. Synchronize the
operator's canonical Compose configuration only after the checks succeed;
otherwise a later normal reapply could revert the release. Recheck the rendered
configuration after synchronization. Do not publish private Compose files or
resolved environment values.

#### Operator release command

The local `scripts/server-release.mjs` command verifies the source-bound archive
and streams its server image over strict SSH to a fixed Python runner on the
host. The host needs Python 3, Docker Compose and the operator checks described
below; it does not need Node.js. Run the command from a checkout of the trusted
workflow commit named in the authenticated manifest. Supply a private, mode
`0600` JSON file with absolute host paths and a new staging and operation
directory for each attempt:

```json
{
  "host": "calendar-host",
  "archiveRoot": "/local/verified-archive",
  "manifestSha256": "<authenticated manifest SHA-256>",
  "sourceSha": "<reviewed source SHA>",
  "canonical": "/private/compose.yaml",
  "project": "calendar-sidecar",
  "projectDirectory": "/private/calendar",
  "stageDirectory": "/private/new-release-stage",
  "operationDirectory": "/private/new-release-operation",
  "backupCheck": "/private/check-backup",
  "healthCheck": "/private/check-health",
  "dependenciesCheck": "/private/check-dependencies",
  "rollbackCompatible": true
}
```

The three host checks are operator-owned, read-only executables run without
arguments. They must be noninteractive, return nonzero on failure, and avoid printing
credentials. The backup check must verify a recent paired backup and a safe
window before the next scheduled backup; the command runs it twice, including
immediately before activation. The health check must wait for the server to
become ready, and the dependencies check must verify the services and storage
that must remain unchanged. These checks are operator assertions; the command
does not independently establish backup or dependency health. Set
`rollbackCompatible` only after reviewing migration and persistent-state
compatibility with the prior image.

```bash
node scripts/server-release.mjs deploy /local/private-release-config.json
node scripts/server-release.mjs status /local/private-release-config.json
```

The runner locks the canonical file, checks that the running server matches its
saved Compose configuration, verifies the image and rendered change, switches
only the server, checks health and dependencies, and then
atomically synchronizes the canonical file. It attempts to restore the previous
server and configuration if activation or a later check fails. A
`recovery-incomplete` result requires operator intervention. Concurrent
operators must respect the same lock; an unrelated editor can still modify the
file between the last hash check and the atomic rename.

An interrupted SSH connection has an **unknown outcome**; never blindly rerun a
deployment. The status action reports the recorded phase, whether the lock is
active or stale, the running and saved image identities, and the health check
result. A status failure before the operation record exists does not prove that
the remote runner has stopped. Reconcile the host before removing a stale lock
or retrying. A killed runner can leave its private staging directory behind;
remove that exact task-owned directory only after confirming its runner has
stopped. The command does not create or restore backups, review database
migrations, or repair an interrupted transaction automatically.

## Public calendar feed ingress and recovery

Public subscriptions are available in current source under
[ADR045](./adrs/adr045-public-calendar-feeds.md), outside the older frozen pilot
candidate. A publication-specific rollout must verify its own exact source,
public ingress, logging, and recovery. See the [release ledger](./RELEASE.md)
for what is actually qualified.

Before setting the [origin and signing key](./configuration.md#public-calendar-subscriptions):

1. Route only the gateway's `GET`/`HEAD /v1/public-calendar-feeds/<envelope>`
   reads through the chosen public HTTPS origin. Keep Radicale's root origin,
   `/.token/`, and `/.sharing/` private to trusted services/operators. The signed
   URL is not encrypted; its native token can be decoded, so direct public
   access to Radicale would bypass gateway signature/content validation and request limits.
2. Redact or omit the public bearer path and publication-management query at
   every proxy/access-log boundary. Keep ordinary diagnostics. Verify this
   with synthetic tokens before publishing a real calendar.
3. Supply one dedicated persistent signing key, inline through secret
   management or as a mounted one-line file. Never set both key forms. The
   gateway keeps publication disabled when origin/key configuration is absent.
4. Include the complete Radicale `/data` store and the matching key in the
   protected recovery point described in [backup and recovery](./backup-recovery.md).
   If file-backed, add the exact key file to the encrypted restore-input
   allowlist. A new key invalidates existing signed URLs; native shares must
   then be explicitly reconciled or revoked.
5. Exercise publish, anonymous read, unpublish/revocation, and isolated restore
   with a synthetic VEVENT calendar and an actual subscription client. A mixed
   calendar must fail without returning data. Existing downloaded copies
   cannot be recalled. Public reads intentionally continue after Matrix
   membership or manager-power changes, so unpublish before removing or
   changing a static binding.

The gateway validates the complete canonical calendar on every GET/HEAD. It
uses fixed transport size/time limits, denies redirects and writes, and sends
no-store responses. These source controls do not establish a target's proxy,
client-cache behavior, or recovery readiness. One publication-management
writer is required; locks are process-local.

## Optional application PostgreSQL stores

The binding store from moderator setup is independently configured through
`MATRIX_CALENDAR_BINDING_DATABASE_URL` and
`MATRIX_CALENDAR_BINDING_DATABASE_TLS_MODE`. It may share the same
application-owned database while using its own `matrix_calendar_bindings`
schema. If the URLs select different databases, back up and restore both;
the existing single-database backup coordinator does not discover a second
binding database automatically. See [configuration](./configuration.md#application-postgresql-stores).

The server can persist Matrix reminder sidecar state in a separate
application-owned PostgreSQL database through the optional
`MATRIX_CALENDAR_REMINDER_DATABASE_URL` setting. Omit the setting to keep the
store disabled. When configured, the server applies its versioned migrations
at startup and will not start if the database or migrations are unavailable.
Provide the URL through the operator's secret mechanism; do not reuse Synapse's
database, schema, role, or credentials. The application does not create the
database or role.

Private CalDAV clients use the separately gated store in
`matrix_calendar_private_clients`; it is active only when
`MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED=true` and its database URL is
configured. Each store has its own URL and TLS-mode settings, and may share an
application-owned PostgreSQL database. When they use different databases,
back up and restore each one separately.

Connections require verified TLS by default. Use a certificate whose DNS name
or IP subject alternative name matches the configured endpoint; the driver uses
Node.js's system trust store. This Compose example exposes no custom CA setting.
A TLS or certificate error prevents startup and
does not fall back to plaintext. The only opt-out is
`MATRIX_CALENDAR_REMINDER_DATABASE_TLS_MODE=trusted-private-network`, for an
operator-controlled isolated database network. It disables TLS explicitly and
must not be used across an untrusted network. The CI localhost PostgreSQL
contract sets this exception only for its disposable test database. No
production database TLS connection or etke host deployment has been validated.
Binding and private-client stores use the corresponding
`MATRIX_CALENDAR_BINDING_DATABASE_TLS_MODE` and
`MATRIX_CALENDAR_PRIVATE_CLIENT_DATABASE_TLS_MODE` settings, with the same
verified-TLS default and explicit `trusted-private-network` exception.

For a one-shot migration without launching Nest or Matrix, the server image's
compiled store adapters are available under `/app/lib/src`. The tool is a
read-only mounted script that runs with Node from the exact reviewed server
image; its selector, environment requirements, and operating steps are in the
[upgrade and migration runbook](./upgrade-migration.md#run-postgresql-migrations-without-starting-the-matrix-application).

### First initialization with file-backed secrets

[`deploy/postgres/10-create-app-role.sh`](../deploy/postgres/10-create-app-role.sh)
is a first-initialization hook for a **fresh, project-owned PostgreSQL data
volume**. Mount it read-only under
`/docker-entrypoint-initdb.d/10-create-app-role.sh`. It creates the dedicated
`matrix_calendar_app` LOGIN role and its sole `matrix_calendar` database; the
role cannot create databases or roles and has no superuser, replication, or
`BYPASSRLS` privilege. The database owner can create the application's schema
and run its versioned migrations.

Keep the two password files separate. PostgreSQL's
`POSTGRES_PASSWORD_FILE` is the cluster-bootstrap credential read by the
official image entrypoint. The hook reads the app-role credential from
`/run/secrets/matrix_calendar_pg_app_password` (or the non-secret path setting
`MATRIX_CALENDAR_PG_APP_PASSWORD_FILE`). Do not put either password value in
Docker's configured environment or command arguments, write it to an SQL file,
or log it. The official entrypoint reads the bootstrap password from its file;
the hook passes the app password to `psql` through a temporary process
environment while sending SQL through standard input. It suppresses
credential-bearing diagnostics, clears its temporary environment values, and
fails initialization when the app file is missing or malformed.

For file-backed bind mounts with the tested
`postgres:16.15-alpine3.23` image, set the bootstrap file to owner `0:0` and
mode `0400`; set the app file to owner `70:70` and mode `0400`, because the
entrypoint reads `POSTGRES_PASSWORD_FILE` during its root setup phase and runs
the init hook as that PostgreSQL account afterward. Keep the temporary host
parent directory at mode `0700` and mount both files read-only. Docker Compose's
local file-secret mode/uid/gid settings do not change ownership on bind-mounted
files, so set host ownership before starting the container. Verify these
details again if selecting a different PostgreSQL image or runtime.

The hook runs only while PostgreSQL initializes an empty data directory. It
does not rotate credentials or reconcile an existing database. If the first
initialization fails after PostgreSQL has created its data directory, an
ordinary restart will not rerun the hook; plan explicit recovery for that
incomplete volume. Inject the same app-role credential separately into the
server's `MATRIX_CALENDAR_REMINDER_DATABASE_URL` through the operator's secret
mechanism; that URL remains server-only. The path-scoped
[Operator PostgreSQL contract workflow](../.github/workflows/operator-postgres-contract.yml)
uses synthetic secrets and real Docker to exercise positive initialization,
TCP readiness, restricted-role database writes, file ownership/readability,
and missing-secret failure. Hosted execution of that workflow and the
operator's target-specific deployment, TLS, backup, and recovery rehearsal
remain separate acceptance gates.

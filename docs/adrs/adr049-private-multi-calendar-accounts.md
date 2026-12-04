# ADR049: Read-only multi-calendar CalDAV accounts

[Decision index](./README.md) · [ADR046](./adr046-private-caldav-clients.md)

- Status: Accepted (default off)
- Date: 2026-12-04

## Context

[ADR046](./adr046-private-caldav-clients.md) gives one app credential access to one calendar. A person who follows a personal calendar, an organization-wide room calendar, and several team rooms needs one credential per calendar. Users want one setup that a calendar app keeps in sync as their rooms change.

A probe of the pinned Radicale 3.8 runtime confirmed how native maps behave:

- One app principal can hold several map aliases. Their canonical collections can belong to different owners. Depth-1 discovery of the principal home lists every accepted alias under a distinct URL.
- Radicale lists accepted maps and resolves direct alias requests as the canonical owner. It checks only the map's own permission mask. It never asks the app principal's Rights whether that alias is still allowed. Native enumeration therefore includes aliases that current Matrix policy no longer allows.
- `calendar-multiget` hrefs outside the resolved collection are left out of the `207` response. Radicale 3.8.0 returns no per-href `404` for them.
- Creating a map requires the app principal to have `r` on the alias path. The app user must then enable and unhide the map before discovery shows it.

## Decision

Add a separate, read-only account credential kind behind its own gate, `MATRIX_CALENDAR_PRIVATE_ACCOUNTS_ENABLED`. The gate requires ADR046's `MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED` and its keys, callback, database, and ingress. Unchanged from ADR046:

- the reserved `mcwpc~` namespace
- the one-way verifier
- the out-of-backup epoch
- the 90-day expiry
- pending and bootstrap provisioning
- permanent tombstones
- the HMAC Auth and Rights callbacks
- the strict root DAV route

The single-calendar flow and its read-write credentials remain unchanged. Invitation importers keep their one-calendar credentials.

### Ownership and sources

The Matrix user who creates an account owns it. Only that user can list, refresh, or revoke it. An account can expose two kinds of source:

- **Personal calendars**: direct children of the owner's own Radicale home that advertise VEVENT. The owner's validated, request-scoped OpenID proof enrolls them at creation. A later widget refresh enrolls calendars created after that. The account stores no Matrix proof or token. A calendar created by another route appears after the owner next opens the widget and refreshes the account.
- **Room calendars**: the exact ready binding of a room in which the owner is currently joined, and only when a calendar manager of that room has enabled external subscriptions for the room's current binding generation (see below). The default is off. That per-room policy is app-owned metadata, changed only after a fresh manage-power check. A matching name or roster row never grants access.

### Binding generations

A manager's opt-in covers one continuous binding of a room to a calendar, not the room ID and calendar ID as such. Static bindings come from operator configuration and can change while the gateway is stopped, including a move away and back to the same calendar. A policy keyed only by room and calendar ID would then switch an earlier opt-in, and with it the earlier aliases, back on.

The store therefore keeps one row per bound room with a generation number drawn from a database sequence, so a number is never reused. Each policy row records the generation under which it was written. A policy counts as enabled only when its generation equals the room's current generation for the same calendar. Rows without a generation (written before schema version 4) count as off.

- **Static bindings.** Before the store is handed to any service, gateway startup reconciles the configured static bindings in one transaction. Every static room gets a new generation, even when its binding is unchanged. Rooms that are no longer configured, and dynamic rows that a static binding now claims, lose their row. If reconciliation fails, startup fails like a failed migration, so no process with private clients enabled runs with a static binding the store has not recorded.
- Static generations do not survive a restart because a gateway that runs with private clients disabled cannot record anything: it has no private-client database. The configuration could have moved a room away and back during such a run. The store therefore cannot tell an unchanged binding from a restored one, and treats every start as a new binding. A manager of a static room has to enable syncing again after each gateway restart.
- **Dynamic bindings** are append-only and cannot be rebound. A dynamic room gets its generation when a manager first sets its policy, and keeps it across restarts. Startup reconciliation drops a dynamic row only if a static binding claims its room or calendar.
- Starting a new generation can only switch earlier opt-ins off. After a move away and back, a manager has to enable syncing again before any alias for that room works.

### Aliases

Each source gets one alias, `/<appId>/cal-<96 random bits>/`. It is a Radicale map created by the canonical owner with permission `r`, so Radicale itself refuses writes. The store keeps one alias per canonical collection for each account. A calendar that continues under the same binding keeps its alias. An alias is never pointed at a different source.

A room calendar's canonical path depends only on its calendar ID. A room rebound to another calendar therefore gets a new canonical path and a new alias, and its old alias is denied while the binding differs. If the room is later bound back to the earlier calendar, the old alias names the current binding again. The alias does not stop it from working again; the room's opt-in does. That opt-in belongs to an earlier binding generation, so the alias stays denied until a manager enables syncing for the new generation.

Alias states are `pending`, `created`, `present`, and `removed`:

- `pending`: reserved before the map exists.
- `created`: the owner's map is verified and awaits acceptance by the account.
- `present`: accepted and verified.
- `removed`: cleaned up.

Provisioning is idempotent: a retry reuses the reserved alias, adopts an existing exact map, and continues from the stored state. A failure for one source leaves that source for a later attempt. The other sources stay active.

Acceptance needs the account credential, which the server never stores. Creation accepts each alias with the in-memory secret. Aliases added later are accepted during the account's next authenticated principal discovery (`PROPFIND` Depth 1). The gateway does this with the request's own verified Basic credential. It also enrolls newly eligible room calendars at most once a minute per account, using the room principal after the current access and exact binding checks.

### Per-request policy

The gateway is the authorization boundary for account data because Radicale resolves mapped reads as the owner. For every request it does the following:

- Authenticates the credential with its verifier and epoch. Unknown, revoked, expired, or wrong-epoch credentials fail closed.
- Allows only `OPTIONS` and Depth 0 or 1 `PROPFIND` on the principal. On an alias collection or resource it allows only `OPTIONS`, `PROPFIND`, `REPORT`, `GET`, and `HEAD`. Every `PUT`, `DELETE`, collection write, and sharing path is refused.
- Rechecks the target alias before forwarding any request below it, including direct saved URLs, conditional GETs, `REPORT`, and multiget. For room sources it checks current joined membership, the exact binding path, and the room's subscription policy. A personal source must still be a direct child of the owner's home. Unknown Matrix state, store errors, and binding failures deny.
- Requires every href in a `REPORT` body to name a resource directly inside the requested alias.
- Filters the principal's Depth-1 discovery response after the upstream call. It keeps only the principal and aliases that are `present` and currently eligible. A response it cannot parse safely returns `502`.

Radicale Rights grants the account `R` on its principal home, plus `RWdD` during bootstrap as in ADR046. It grants `r` only on its own eligible alias collection path, which map creation needs. It grants nothing on canonical paths.

Leaving one room denies that alias only. Unlike an ADR046 room credential, the account is not revoked, so the user's other calendars keep working. Revoking the account blocks every alias at once. Cleanup then removes each map as its owner: rooms use the room principal, and personal calendars use the revoking user's proof. Maps that cannot be removed stay inert, because no valid credential can reach them.

## Consequences

- One setup replaces many credentials, and room membership changes apply on the next request without user action. Clients may keep events they downloaded before a change or revocation.
- Discovery and every resource read cost current Matrix membership lookups for each room source involved. The pilot scale of at most 32 bindings keeps this bounded.
- The room-scan throttle, locks, and the ADR046 callback nonce cache are process-local. The single-replica requirement of ADR046 continues to apply.
- A personal calendar created outside the widget is delayed until the next widget refresh.
- Store schema version 3 adds the `account` target kind, the alias table, and the room subscription policy table. Version 4 adds the room binding generation table and the policy's generation column. Version 5 identifies aliases by source, allowing a moved source to get a new alias even when its canonical path is unchanged. Older gateways refuse a newer schema. Roll back by turning the gate off. Account rows can stay; they authenticate nothing while the gate is off.
- Every gateway restart switches external syncing off for every static room until a manager enables it again. This includes restarts without a configuration change. Operators should tell static room managers before a planned restart. Dynamic rooms keep their opt-in.
- This closes the gap left by runs with private clients disabled (`MATRIX_CALENDAR_PRIVATE_CLIENTS_ENABLED` off or without its database). Such a run leaves no record anywhere the gateway can read, so the gateway cannot detect a static move away and back made during it. Because no static opt-in survives a start, no such move can revive one. Dynamic bindings cannot be rebound, so they have no such gap.
- Before release, the following still need to be checked: the composite Rights and discovery filtering against the pinned Radicale image, the [acceptance checks](../private-calendar-app-access.md#one-account-for-all-calendars), and the final access policy agreed with the maintainers.

# ADR049: Mirror room calendars to Sable calendar rooms in one direction

- Status: Proposed
- Date: 2026-12-04

## Context

CalDAV remains the canonical store for Matrix room calendars. Some teams want
to display those events in Sable's Matrix-native calendar room format. Sable's
calendar events are timeline events keyed by JSCalendar UID, and edits are
represented by sending a replacement event and redacting an earlier event.
Matrix and CalDAV do not share a transaction, and a timeline-only projection
must not widen the source room's audience or mutate events created by Sable
participants.

This is a Commet/Sable client contract, not MSC4496. ADR008 remains in effect:
experimental interoperability is isolated behind a server feature gate.

## Decision

1. Keep the CalDAV collection authoritative. A server-side opt-in identifies
   explicit source-room and destination-room pairs. Resolve each source room
   through the existing authoritative room-calendar binding registry; personal
   calendar collections are never eligible.
2. The first release supports only one private, invite-only Sable calendar room
   that is also the existing source room with its authoritative calendar
   binding. Require joined-only history visibility and steward-level power for
   the Sable event types, calendar index state, redaction, and room policy
   state (join rules, history visibility, encryption, and power levels). Missing
   or unavailable Matrix state denies dispatch. Cross-room copies are deferred:
   they need a separately designed membership lifecycle. A normal existing
   calendar room needs a newly typed room for a pilot; live bindings are not
   migrated and room creation is not automated.
3. Use Sable's `chat.commet.calendar_create` timeline event as the calendar
   anchor, `chat.commet.calendars` state at the empty state key to bind the
   anchor, and `chat.commet.calendar_events` events with `m.relates_to` set to
   `m.reference`, the Sable RFC 8984 format, and an event entry containing the
   stable CalDAV UID. The mirror confirms the existing anchor and index; it
   does not provision or rewrite room state. The adapter validates the anchor's
   type and room but does not check its sender, so it is not established as
   bot-owned by this implementation.
4. Persist the canonical revision, published event ID, pending publication
   identity, and pending redactions. Each publication uses a fresh Matrix
   transaction ID and an opaque bot-owned marker. Persist the intent before
   sending, then recover accepted-but-unacknowledged sends with a pre-send
   timeline boundary and a durable cursor, scanning at most 32 pages per poll
   and one page per selected intent. Least recently scanned records go first.
   Incomplete or unavailable lookups hold the intent. Retry the same
   intent only while the original authenticated user and device still match.
   Never replay a superseded payload; keep unresolved
   intents discoverable until safe. Retire old revisions only after the
   replacement is safely checkpointed.
   Cancellation may redact only checkpoint-owned event IDs, and only after a
   complete authoritative CalDAV observation. Never redact events that were
   not created by this mirror.
5. Hold unsupported recurrence and floating or unsupported time-zone forms.
   Do not silently convert them to a guessed time. Do not copy RSVP state,
   participant responses, or any native Sable-created event into CalDAV.
6. Poll a bounded canonical CalDAV collection snapshot so changes from the
   widget and external CalDAV writers are observed. If a scan is incomplete,
   skip cancellation decisions. The poller is default-off and never performs
   reverse synchronization.

## Consequences

- Matrix is read-only as a source: Sable-native edits are never imported.
  The mirror can redact only event IDs in its durable checkpoint after a
  canonical change or cancellation. Sable-native edits can temporarily appear
  as the newest UID version until the next CalDAV poll publishes the canonical
  version.
- PostgreSQL checkpoint state is required for safe retries and cancellation.
  Without it, the feature remains disabled.
- PostgreSQL advisory locks serialize room reconciliation across replicas.
- An existing normal calendar room is not converted in place. A pilot requires
  a separately created Sable calendar room with a room-calendar binding.
- A first release supports only the explicitly implemented JSCalendar subset.
  Sable client validation is required before enabling production pairs.
- Authentication, room authorization, persistence, and serialization changes
  require maintainer review before merge or deployment.

## Validation notes

Sable source `e3fcf160b5eb6102931b2abebc01710108badab3` and Commet source
`9a7b1cfc98a4389b384e7895f7fbc77ba6561e84` were checked for the wire contract.
The Sable implementation chooses the latest entry per UID by Matrix timestamp,
and the Commet client sends replacements and redacts prior versions. Source
inspection does not establish behavior in a built Sable client; an actual
client smoke validation remains required.

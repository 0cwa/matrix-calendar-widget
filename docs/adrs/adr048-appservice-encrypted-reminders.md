# ADR048: Encrypt appservice reminders with a persistent device

[Decision index](./README.md) · [Documentation](../README.md)

- Status: Accepted
- Date: 2026-12-01
- Extends: ADR028, ADR041 and ADR043 for encrypted rooms

## Context

Room reminders use a selected room principal. Synapse does not support the
client `/sync` endpoint for application-service users, so the normal bot's
crypto client cannot safely stand in for the appservice principal. An
appservice device instead needs homeserver transaction and crypto updates.

## Decision

For an explicitly configured appservice crypto ingress, reserve a pending
database enrollment before login as the existing appservice user and verify the
returned user and device. A pending enrollment with no saved credential is
ambiguous and is not retried automatically. Persist the device access token and
Rust crypto store in a private server directory, and transaction identities and
key counts in the existing reminder PostgreSQL database. Back them up and restore
them consistently. Do not recreate missing or mismatched state for an existing
device. Encrypted sends use that device token and the existing stable reminder
transaction ID. Plaintext appservice sends keep their existing transport.

Accept only authenticated, bounded appservice transactions at the gateway.
Serialize transaction processing with encryption, retain completed transaction
identities and key counts durably, refresh joined members' device lists, and
rotate the outbound room key after each message. After every startup, hold
encrypted delivery until an operator confirms the
homeserver backlog is drained and releases the hold using a separate secret.
Require a newly processed transaction and no pending or rejected ingress before
release; an already completed replay does not count. A new transaction is a
reachability signal, not a general catch-up barrier. Failed or rejected ingress
restores the hold and its ordered retry must complete before another release.
A durable ingress fence holds processing after an unclean shutdown until an
operator reconciles the oldest pending homeserver transaction. A durable
in-flight marker prevents replay after an ambiguous crypto update; recovery
then requires a consistent crypto-directory and database restore. A held
PostgreSQL advisory lock and durable owner generation fence concurrent service
instances; an in-flight marker spans SDK initialization and encrypted sends.
Current membership, power, binding, reminder claim and room encryption checks
remain independent. The service assumes one replica.

## Consequences

The homeserver must support and enable the appservice transaction extensions,
and reach the gateway with the separately configured homeserver token. The
operator must back up and restore all device and transaction files consistently
and protect the device token and private keys. Losing or replacing a device
changes the Matrix transaction namespace; pending reminders need reconciliation
before a reset. The transaction history grows with homeserver transactions and
is indexed in PostgreSQL; it is retained to recognize arbitrarily old retries.
Membership or device changes between the last refresh and key sharing can race
a send; rotating each message cannot eliminate that interval. Matrix sends also
remain subject to the encryption cutover race and are not exactly once. Synthetic homeserver tests do not certify a deployment.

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
ambiguous and is not retried automatically. Persist the device access token and Rust crypto store in a private server
directory, and transaction identities and key counts in the existing reminder
PostgreSQL database. Back them up and restore them consistently. Do not recreate missing or mismatched state for an existing
device. Encrypted sends use that device token and the existing stable reminder
transaction ID. Plaintext appservice sends keep their existing transport.

Accept only authenticated, bounded appservice transactions at the gateway.
Serialize transaction processing with encryption, retain completed transaction
identities and key counts durably, refresh joined members' device lists, and
rotate the outbound room key after each message. After startup, require a newly
processed transaction before encrypted delivery; an already completed replay
does not count. This is a reachability signal, not a general catch-up barrier.
Operators must confirm homeserver backlog drainage before enabling delivery.
Pending, failed, or rejected ingress blocks delivery until its retry succeeds. Current membership, power, binding, reminder claim and room
encryption checks remain independent. The service assumes one replica.

## Consequences

The homeserver must support and enable the appservice transaction extensions,
and reach the gateway with the separately configured homeserver token. The
operator must back up and restore all device and transaction files consistently
and protect the device token and private keys. Losing or replacing a device
changes the Matrix transaction namespace; pending reminders need reconciliation
before a reset. The transaction history grows with homeserver transactions and is indexed in
PostgreSQL; it is retained to recognize arbitrarily old retries. Matrix sends remain subject to the encryption cutover race and
are not exactly once. Synthetic homeserver tests do not certify a deployment.

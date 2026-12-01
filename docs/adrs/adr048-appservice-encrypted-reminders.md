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

For an explicitly configured appservice crypto ingress, log in as the existing
appservice user and verify the returned user and device. Persist the device access token and Rust crypto store in a private server
directory, and transaction identities and key counts in the existing reminder
PostgreSQL database. Back them up and restore them consistently. Do not recreate missing or mismatched state for an existing
device. Encrypted sends use that device token and the existing stable reminder
transaction ID. Plaintext appservice sends keep their existing transport.

Accept only authenticated, bounded appservice transactions at the gateway.
Serialize transaction processing with encryption, retain completed transaction
identities and key counts durably, and refresh joined members' device lists
before encryption. After startup, require a successfully processed transaction
before encrypted delivery; a failed transaction blocks delivery until its
retry succeeds. Current membership, power, binding, reminder claim and room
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

# Connect a private calendar app

Private external CalDAV access is optional and disabled by default. Ask the
operator whether it has been enabled and qualified for this installation.
The feature is merged and source-qualified, including Element Web/Desktop, a
native public ICS import profile, and a native private protocol/server-side
revocation check (post-revocation DAV 401 with canonical data unchanged).
Client-visible post-revocation behavior remains unverified. This evidence does
not establish the configuration or acceptance of any installation. Operators
must complete their own installation acceptance before enabling it. See the
[validation record](./private-calendar-app-access-validation.md).

The widget lets a user create a separate CalDAV credential for one personal or
room calendar. It does not reveal or store the user's Matrix password. When
the feature is available in your installation:

1. Open **Calendar options** in the calendar toolbar and choose **Private
   calendar app access**.
2. Select a calendar and choose **Create app access**.
3. In the calendar app, choose CalDAV and enter the displayed URL, username,
   and app password. Save the app password in the operating system's
   credential manager.
4. Save the setup details in the calendar app's credential manager. The
   password is shown once and cannot be recovered from the widget.

Each credential expires after 90 days. The widget lists its
creation time, expiry, and state. To replace a credential, create a new one,
update the calendar app, then revoke the old one. Revocation blocks future
access; it cannot remove calendar data the app has already downloaded. A lost
one-time password must be replaced, not recovered.

For room calendars, access will continue to follow current room calendar
policy. Use the app-specific password only in the calendar app; never enter a
Matrix password in a CalDAV client.

## One account for all calendars

When the operator has also enabled read-only calendar app accounts, open
**Calendar options** and choose **Add to my calendar app**. The dialog lists
the calendars that will sync: your personal calendars and the room calendars
you can see whose calendar manager has allowed syncing to calendar apps.
On Android, choose **Create and open in DAVx⁵** to create the account once and
open DAVx⁵ with its address. If the browser blocks the handoff or DAVx⁵ is not
available, use the **Open in DAVx⁵** retry link after creation or enter the
manual details shown below. **Create account** remains available for manual
setup on any client.

- In DAVx⁵, enter the username and app password shown below the link.
- In Apple Calendar, add an account under **Other** › **Add CalDAV Account**.
  In Thunderbird and other apps, add a CalDAV account. Enter the server
  address, username, and app password.

The app finds each calendar separately and can hide any of them. The account
is read-only; make changes in Matrix. When you join a room whose calendar is
shared, or leave one, the app's next sync adds or removes that calendar. A
personal calendar you create in another app is enrolled when you next open or
refresh the widget; the app can then discover it on its next sync. Calendar
managers turn syncing on or off for their room in the same dialog; it is off by
default. If the operator changes
which calendar a room uses, syncing for that room turns off, even if the room
later returns to its earlier calendar, until a calendar manager turns it on
again. For a room whose calendar the operator set in configuration, syncing
also turns off whenever the server restarts.

Each connected app has its own account, which expires after 90 days.
**Replace password** issues new details and stops the old ones. **Stop
syncing** revokes the account; the app keeps events it already downloaded.
The **One calendar only** option opens the per-calendar access described
above, for an app that should edit one calendar or see only that calendar.

Before enabling this in an installation, an operator must check at least the
following, using test accounts:

- discovery and reads by two members of one room, plus isolation from a third
  user who is not in it
- separate calendars for personal calendars that contain identical event UIDs
- refused writes
- removal after leaving a room, disabling sharing, rebinding a room, or
  revoking the account
- sharing that stays off after a room is rebound and then bound back to its
  earlier calendar across gateway restarts, until a manager enables it again
- sharing for a statically configured room that is off after every gateway
  restart, including one with private clients disabled in between, while a
  dynamically bound room keeps its setting
- refused malformed and cross-account paths, and denial during a transient
  Matrix or database failure
- one setup through a link and one manual setup in real calendar apps

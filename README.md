# Matrix Calendar Widget

A shared calendar for Matrix rooms. In Element, room members can see what's coming up, and members with permission can schedule events and configure reminders. The `!calendar` bot provides a fallback for clients without widgets.

**Live pilot.** One organization uses the calendar in Element Web and Desktop. See [project status](./docs/STATUS.md) for the pilot scope and [release documentation](./docs/RELEASE.md) for validation and release details.

## Start here

| I want to…                                 | Read                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Open a calendar and schedule events        | [User guide](./docs/user-guide.md)                                                                      |
| Set up a room calendar or use bot commands | [Room setup and bot commands](./docs/bot-calendar.md)                                                   |
| Connect a private calendar app             | [Private calendar app access](./docs/private-calendar-app-access.md) (optional and disabled by default) |
| Deploy and configure an installation       | [Deployment guide](./docs/deployment-docker.md) and [configuration reference](./docs/configuration.md)  |
| Run the project or contribute              | [Development guide](./docs/DEVELOPMENT.md) and [contribution guide](./CONTRIBUTING.md)                  |
| Find more documentation                    | [Documentation index](./docs/README.md) and [roadmap](./docs/ROADMAP.md)                                |

## Screenshots

The widget is shown with fictional events. Each image shows the same view in both themes, with light mode in the upper-left and dark mode in the lower-right.

<table>
  <tr>
    <td width="50%" align="center"><a href="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/month-desktop.png"><img src="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/month-desktop.png" alt="Month view of a project team calendar with example events" width="520" /></a><br /><strong>Month view</strong></td>
    <td width="50%" align="center"><a href="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/event-details.png"><img src="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/event-details.png" alt="Calendar event details with time, description and location" width="520" /></a><br /><strong>Event details</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><a href="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/mobile-list.png"><img src="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/mobile-list.png" alt="List of calendar events in a narrow widget" width="520" /></a><br /><strong>Narrow list view</strong></td>
    <td width="50%" align="center"><a href="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/mobile-create.png"><img src="https://raw.githubusercontent.com/0cwa/matrix-calendar-widget/readme-gallery/images/mobile-create.png" alt="Create event dialog on a narrow screen" width="520" /></a><br /><strong>Create event</strong></td>
  </tr>
</table>

## What it does

- **Browse and schedule events.** Switch between list, day, work-week, week, and month views. Create timed, all-day, and supported recurring events.
- **Manage calendars.** Set names, descriptions, and colors, choose which calendars to display, and create or delete supported event calendars.
- **Set up a room calendar.** The server checks room membership and permissions. Operators can enable moderator-led setup with `!calendar setup` in unencrypted rooms or encrypted rooms with a crypto-enabled bot account.
- **Set calendar app alerts and Matrix room notifications.** Calendar apps use the saved event alarm. Scheduled Matrix notifications are configured separately and require operator enablement and, in encrypted rooms, a crypto-enabled bot account.
- **Connect other calendar apps.** Eligible users can create separate, app-specific CalDAV credentials when private app access is enabled. An optional public read-only feed for an event-only calendar lets anyone with the link subscribe.
- **Use the bot when widgets are unavailable.** List, inspect, create, and delete events with `!calendar` commands, subject to room permissions.

Supported edits preserve unrecognized iCalendar data and detect conflicting changes. Some events with unsupported recurrence or time zone forms may be absent from the widget. See the [user guide](./docs/user-guide.md) and [project status](./docs/STATUS.md) for supported workflows and limits.

## Run locally

Use **Node.js 22.22.2 or a newer 22.x release** and the pinned **Yarn Classic 1.22.22**. You can activate Yarn with Corepack if it's installed, or use your usual toolchain manager.

```bash
git clone https://github.com/0cwa/matrix-calendar-widget.git
cd matrix-calendar-widget
yarn install --frozen-lockfile
yarn dev
```

`yarn dev` starts the Vite widget server. To work with real calendars, connect it to a Matrix widget host and a configured calendar gateway. For development without Matrix, use the [synthetic browser fixture](./docs/DEVELOPMENT.md#choose-the-right-test-layer). For an integrated setup, see the [local Synapse and Radicale stack](./dev/README.md).

## Repository map

| Directory                                                    | Responsibility                                                          |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [Widget](./matrix-calendar-widget/README.md)                 | React/TypeScript widget and calendar UI                                 |
| [Server](./matrix-calendar-server/README.md)                 | NestJS gateway, Matrix authorization, CalDAV access, bot, and reminders |
| [Calendar package](./packages/calendar/README.md)            | Calendar domain, repository interfaces, iCalendar and recurrence logic  |
| [Timezone package](./packages/ical-timezones/README.md)      | Bundled timezone data and provenance                                    |
| [Radicale auth](./radicale-auth/README.md)                   | Project-owned Radicale OpenID authentication module                     |
| [Local services](./dev/README.md) and [E2E](./e2e/README.md) | Local services, integration contracts, and browser acceptance           |
| [Documentation](./docs/README.md)                            | User, developer, operator, and design documentation                     |

Radicale is the source of truth for calendar objects. PostgreSQL holds separate application state such as reminder delivery and optional room bindings. Matrix provides identity and room policy. The [architecture guide](./docs/ARCHITECTURE.md) explains those boundaries and the remaining inherited server code.

## Contributing

Follow the [contribution guide](./CONTRIBUTING.md) and run the checks relevant to your change. For bugs, include reproduction steps and synthetic calendar examples with private data removed. Report security issues through the [security policy](./SECURITY.md).

To refresh the screenshots after UI changes, run the [README gallery workflow](https://github.com/0cwa/matrix-calendar-widget/actions/workflows/readme-gallery.yml) on `main`. It renders the fixture at a fixed date and publishes images to the [gallery branch](https://github.com/0cwa/matrix-calendar-widget/tree/readme-gallery).

## Origin and license

This project is a hard fork of Nordeck's NeoDateFix / `matrix-meetings`. We retain its attribution and reuse its Matrix integration, calendar UI, and testing foundations while making CalDAV canonical. See [upstream provenance and sync policy](./docs/UPSTREAM.md).

Licensed under [Apache-2.0](./LICENSE). Retain the applicable [NOTICE](./NOTICE), copyright, and attribution when reusing inherited code.

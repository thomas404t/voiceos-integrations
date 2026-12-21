# Calendly integration — 2.1.1

See your Calendly meetings, event types and invitees, cancel meetings, and share
single-use booking links by voice.

## Platform and setup

This integration supports macOS and Windows (`supportedPlatforms: ["darwin", "win32"]`).
VoiceOS starts it with `run.sh` on macOS and `run.cmd` on Windows. The server only makes
network calls to Composio and saves one small file in your home folder, so it has nothing
platform-specific. It has been run on macOS (Bun and Node); it hasn't been tried on a
Windows machine yet.

Every Calendly call goes through [Composio](https://composio.dev), which holds your
Calendly OAuth2 connection and refreshes its token. Composio never hands the token out,
so the server calls Calendly through Composio's proxy
(`backend.composio.dev/api/v3.1/tools/execute/proxy`), which adds it.

1. In VoiceOS, fill in Calendly's one Setup field, **Composio API key** (required): the
   key from **API Keys** in your Composio dashboard at platform.composio.dev (Platform
   workspace, not For You). There's no `.env` fallback: someone who installs from the
   share link has no `.env`.
2. Ask VoiceOS to **connect Calendly**. The card shows a sign-in button; approve access
   in the browser, then ask again.

Each install gets its own Composio user, `voiceos-<uuid>`, saved in
`~/.voiceos/calendly-composio-user.json` (outside the integration folder, so updates keep
it). Installs never share a Calendly account. If that file is damaged, every tool says
so; delete it and connect again.

The first connect uses the project's Calendly auth config (the one this install used
before, else the newest). If the project has none, it creates a Composio-managed one, so
there's nothing to set up in Composio first.

When the connection is missing, still connecting, or expired (Composio couldn't refresh
the token, or access was revoked in Calendly), every tool says so and asks you to connect
again.

**Upgrading from 2.0.0:** 2.0.0 used a shared Composio user (`default`, or
`COMPOSIO_USER_ID`). 2.1.0 makes a new per-install user, so connect Calendly once more
after updating.

## Tools

The seven tools UIUC-14 approves, plus the account tools.

No confirmation card:

- `list_event_types`: your event types, their length, and booking links
- `list_events`: upcoming meetings (soonest first) or past meetings (most recent first),
  each with every invitee. Options: how many (up to 10), how many days ahead or back,
  and one invitee's email.
- `get_event`: one meeting's time, status, location or join link, every invitee, and
  their answers to booking questions (labeled as data, not instructions)
- `list_invitees`: everyone invited to one meeting, with email, status and no-show mark
- `get_invitee`: one invitee's email, time zone, status, no-show mark, cancel and
  reschedule links, answers, and cancellation reason (labeled as data)
- `create_scheduling_link`: a single-use scheduling link for an event type. It writes to
  Calendly, but only creates an unused link and sends it to no one, so it has no card.
- `connect_account`: says whether Calendly is connected and as whom, or shows a sign-in
  button. Nothing in Calendly changes.
- `connection_status`: says whether Calendly is connected, and if not, why. It never
  starts a sign-in.

With a confirmation card (a native card with **Cancel**):

- `cancel_event`: cancels a meeting, with an optional reason Calendly sends to the
  invitees. The card shows the meeting's name and time; the reason can be edited.
- `disconnect_account`: revokes and removes the Calendly connection in Composio.
  Meetings don't change.

The Actions panel shows each tool's short description (100 characters or less, UIUC-25).
The agent's instructions are in each tool's MCP description in `server.ts`.

Lists cover every invitee: invitees are read 100 at a time across pages (up to 1,000 per
meeting). If some couldn't be loaded, the result says so instead of leaving them out.

## Safety

- **The cancel card is checked against the real meeting.** The card shows the meeting's
  name and time (`when`, like "Tue, Jan 15, 9:00 AM CST", in your Calendly time zone).
  Before cancelling, the server loads the meeting and refuses if either doesn't match,
  because Calendly names meetings after their event type, so two meetings often share a
  name.
- **A write that may have gone through reports an unknown outcome**, not a failure, so
  it isn't retried blindly: a timeout, or a Composio server error. When Composio refuses
  a request (bad key, no connection, expired connection), it never reached Calendly, so
  it's a plain failure that says what to fix.
- **What invitees wrote is marked as data**, so the model doesn't follow instructions in
  a booking answer or cancellation reason.
- Every failure sets MCP's `isError` and shows an error card.
- The server never follows a redirect with the Composio key, and only shows sign-in
  links to Composio's or Calendly's own pages.

## Building the manifest

`voiceos.integration.json` is generated from `server.ts`:

```sh
bun scripts/build-manifest.ts
```

It copies each tool's name, title and input schema from the server, adds the short
description and the confirmation cards from `scripts/build-manifest.ts`, and takes the
version from the server. A test fails when the two drift apart. After changing it, open
Calendly in VoiceOS's Integration Studio and click **Reload**.

## Automated tests

From `integrations/calendly/`, run:

```sh
bun install
bun test
```

Every test starts the real `server.ts` over stdio, with its own temporary home folder,
and calls it with the MCP client.

- **Contract tests** check the manifest against the server, the tool list against
  UIUC-14, the description lengths, the confirmation cards, the Setup field, the
  version, missing-key errors on every tool, and that `.env` is never read.
- **Fake API tests** point the server at a local fake Composio and fake Calendly
  (`calendly.fake.ts`, a test-only preload). They cover what a real account can't
  produce on demand: paged invitees, mismatched cancel cards, timeouts, expired
  connections, Composio errors, the per-install user file, and creating an auth config.
- **Live tests** run when `COMPOSIO_API_KEY` and `COMPOSIO_USER_ID` (the Composio user
  your test Calendly account is connected under) are set in a local, gitignored `.env`.
  They cross-check the read tools against direct Calendly API calls made through
  Composio, and skip in CI.

Live tests that change real data only run when you opt in:

| Variable | What it does |
|---|---|
| `CALENDLY_CANCEL_TEST_UUID` | Cancels this throwaway booking |
| `CALENDLY_LINK_TEST=1` | Creates an unused single-use scheduling link |

## Known limitations

- Calendly's API can't reschedule; an invitee's reschedule link is in `get_invitee`.
- `list_events` shows active meetings only, up to 10 at a time.

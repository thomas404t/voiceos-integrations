# Trello: handoff

A VoiceOS integration for Trello that goes through Composio (Composio-managed sign-in). All runtime code is in
`server.ts`; `AGENTS.md` has the file layout and the dev loop.

## Terms

- **Composio**: a third-party service that stores each user's Trello token and runs Trello API calls for us. We never
  see the token.
- **user_id / connected account**: Composio files each linked Trello account under a user_id. Each install gets its
  own (`voiceos-<uuid>`, saved in `~/.voiceos/trello-composio-user.json` so an update can't lose it).
- **Typed action**: one of Composio's prebuilt Trello actions, such as `TRELLO_ADD_CARDS`. Every Trello call uses one,
  and only the 11 in `TRELLO_ACTIONS`; `tests/manifest.test.ts` fails if the code calls any other.
- **Confirmation card**: the editable card VoiceOS shows before a tool that changes something runs. They're declarative
  `card`s (not HTML widgets), so the footer has a real Cancel button. Every input has a label, and destructive cards
  say so in red text (VoiceOS ignores the confirm button's color).
- **Time budget**: VoiceOS gives a tool call about 20 s. Each call runs inside one 17 s budget shared by all its
  Composio requests (6 s each at most), so a slow Composio can't make a call run past VoiceOS's limit.

## Setup

1. Paste a Composio API key into the integration's Setup page: platform.composio.dev, **Platform** workspace (not For
   You), **API Keys**. Local dev can use `.env` instead (see `.env.example`).
2. Say "connect Trello". The card shows a **Connect Trello** button; approve access in the browser. The first connect
   creates the Composio-managed Trello auth config if the project has none.
3. `bun install && bun test`.

## Tools

The scope is Linear task UIUC-21: seven Trello tools plus the account tools. The PR #72 review (Dec 1, 2026) removed
`list_boards`, `get_board`, `my_cards`, `search_cards`, `move_card`, `archive_card`, `restore_card`,
`add_checklist_item`, `check_item`, `assign_card` and `unassign_card`; `tests/manifest.test.ts` pins the tool list.
Board, list and member names are still resolved inside the server for the approved tools.

Every tool that changes something shows a confirmation card first, with Cancel. Before changing a card, the server
re-reads it and refuses if its name doesn't match what the card showed. The same goes for the target board and list
(`create_card`, `create_list`). `create_list` and `create_board` refuse a name that's already taken on that board (or
among the user's open boards), so a retry after an unconfirmed write can't make a duplicate. A write that times out,
gets no readable answer, or hits a Trello 5xx says the outcome is unknown, not that it failed.

| Tool | What the user can do | Confirms |
|---|---|---|
| `list_cards` | Cards on a board, or in one list, with members and due dates ("in progress" and "todo" match Doing and To Do). The result also names every list on the board, which is how the model finds a list for `create_card` | |
| `get_card` | One card: description, due date, members, checklists, latest comments (local dates, usernames), and the board's members; by id, short link or name ("the login ticket" works). Finds archived cards when no open card matches | |
| `create_card` | New card in a list, with optional description and due date, assigned to the user or to nobody | ✓ |
| `update_card` | Rename, replace or clear the description, set or clear the due date (a bare date keeps the card's time) | ✓ |
| `add_comment` | Comment on a card | ✓ |
| `create_list` | New list at the right end of a board | ✓ |
| `create_board` | New board with an optional description; the result names the lists Trello gave it | ✓ |
| `connect_account` / `connection_status` / `disconnect_account` | Manage the Composio connection; the sign-in link goes on the card only | disconnect ✓ |

The manifest's action descriptions are short, user-facing text for the VoiceOS Actions panel (100 characters at most,
UIUC-25; CI fails a PR over that). They live in `ACTION_DESCRIPTIONS` in `scripts/build-manifest.ts`. The agent's
routing instructions stay in each tool's MCP description in `server.ts`.

## Tests

`bun test` runs 234 tests against an in-memory Trello behind a fake Composio, calling the real server over MCP:

- `reads`, `writes`, `account`, `core`, `manifest`: each tool, the name checks, timeouts, the connect flow, dates
  across DST and time zones, key redaction, and the manifest staying in sync with `server.ts`.
- `hardening`: the second review's fixes and the gaps a mutation run found (whole-name rules for writes, which write
  failures are "unknown", due-date boundaries, the time budget).
- `ux-*`: the five QA passes: card layout in the notch (`ux-cards`), confirmation cards against VoiceOS's own schema
  and rendering rules (`ux-confirmations`), 40 voice conversations (`ux-flows`), edge cases, slow and failing
  services and Composio's real action schemas (`ux-edge`), and a pre-review (`ux-review`). Tests marked `// Fixed:`
  pin a deficiency QA found.

## Not done yet

- **Live run (Nov 22, 2026)**: every tool was run against a real Trello account through Composio on a scratch board
  ("VoiceOS Test"), and each change was checked in Trello afterward. That run was before the scope change, so
  `create_list` and `create_board` haven't been run live yet. Confirmed live:
  - Composio returns card `members` on search results, accepts `desc: ""` and `due: "null"` for clearing, and creates
    the managed Trello auth config on first connect.
  - `TRELLO_GET_BOARDS_MEMBERS_BY_ID_BOARD` is broken in Composio (every call fails with "unexpected keyword argument
    'metadata'"), so board members are read through `TRELLO_GET_BOARDS_BY_ID_BOARD` instead.
  - Trello search lags a few minutes behind changes. A card made a minute ago is found through the recently used
    boards; a card archived a minute ago (in Trello) is found by searching without `is:archived` and checking `closed`.
  - The first Composio call right after signing in took over 6 s once (two requests timed out); later calls took
    0.4-2.4 s. Name lookups take 1.5-4.5 s.
  - Not checked live: whether Composio supports `/refresh` for Trello, and disconnect (it would end the test
    connection).
- **New boards**: `TRELLO_ADD_BOARDS` is called with only a name and description, so Trello picks the workspace and
  its default lists. Check live that a board lands in the expected workspace.
- **Out of scope for UIUC-21**: moving, archiving, assigning, checklists and labels. Marking a card complete isn't
  possible either (`TRELLO_UPDATE_CARDS_BY_ID_CARD` has no `dueComplete` field).
- **Card heights**: declared heights are within 15 px of the rendered ones, but often 5–14 px off, so a card can
  shift slightly as it appears. The estimates come from the shared `widgetKit.ts` (`vList` row height, `vNote` line
  width, badges), which every integration copies unchanged, so the fix belongs there for all of them.
- **Confirmation cards for card writes don't name the board**, so two same-named cards on different boards look
  alike. The server still checks the card id against the name.
- **The `get_card` result card has no "open in Trello" link** (its name is the headline instead); list rows do.
- **Windows** has only been checked by running the Node/tsx path that `run.cmd` falls back to, on macOS.
- **Icon**: 256×256 on an opaque white background (1.1.0), so the install page's placeholder letter can't show
  through the rounded corners (issues #66, #70). Check the install page after republishing.
- **Before re-review**: a short spoken pass in VoiceOS, republishing 1.1.1 to the share link (it still serves 1.0.0),
  and new screenshots in `ui_images/`: each write's confirmation card with Cancel (create card, update card, add
  comment, create list, create board, disconnect) and the Connect card. The screenshots of removed tools
  (`boards.png`, `board.png`, `my-cards.png`, `search.png`, and `did-you-mean-error.png`, a Move card error) were
  taken out; `card-details.png`, `card-updated.png` and `connected.png` remain.

/**
 * Pre-review checks: what a reviewer or QA would try, beyond the main suites.
 * Tests marked `// Fixed:` pin down a bug QA found and the fix for it.
 */
import { expect, test } from "bun:test";
import { ComposioError } from "../server.ts";
import {
  B_HOME, C_DOCS, C_GROCERIES, connect, id, L_TODO, makeRequest, makeTrello, NOW,
} from "./fake.ts";

const timeout = () => new DOMException("The operation timed out.", "TimeoutError");

// ---------------------------------------------------------------- the user approves one thing, something else happens

// Fixed (review of PR #72): a same-named list on another board must not take the card.
test("create_card: a same-named list on another board isn't used unless that board was approved", async () => {
  const t = makeTrello();
  const homeDone = id("a", 9);
  t.lists.push({ id: homeDone, idBoard: B_HOME, name: "Done", pos: 2, closed: false });
  const { call } = await connect(t.execute);
  const r = await call("create_card", { board_name: "Launch", list_name: "Done", list_id: homeDone, name: "X" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

// ---------------------------------------------------------------- lookups that fail for ordinary names

// Fixed: any 8-letter word ("Homework", "Shopping", "Research", "Invoices") is taken for a short link.
test("get_card: a card whose name is one 8-letter word is found by name", async () => {
  const t = makeTrello();
  t.cards.push({ ...t.cards[2], id: id("c", 60), name: "Homework", url: "https://trello.com/c/HwRk5678/9-homework", shortUrl: "https://trello.com/c/HwRk5678" });
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "Homework" });
  expect(r.isError).toBe(false);
  expect(r.card?.name).toBe("Homework");
});

// ---------------------------------------------------------------- honest results

// Fixed: Composio says ACTIVE, Trello rejects the token, and connect_account still says "Trello is connected."
test("connect_account: doesn't claim a connection when Trello rejects the token", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("invalid token", "tool", 401));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a", status: "ACTIVE" }] }),
    "POST /connected_accounts/a/refresh": () => ({ redirect_url: "https://backend.composio.dev/link/x" }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r.connected).not.toBe(true);
});

test("every card write refused by Trello is flagged isError and never claims success", async () => {
  const cases: [string, string, Record<string, unknown>][] = [
    ["update_card", "TRELLO_UPDATE_CARDS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs", new_name: "X" }],
    ["add_comment", "TRELLO_ADD_CARDS_ACTIONS_COMMENTS_BY_ID_CARD", { card_id: C_DOCS, card_name: "Write docs", text: "hi" }],
    ["create_card", "TRELLO_ADD_CARDS", { board_name: "Launch", list_name: "To Do", name: "X" }],
    ["create_list", "TRELLO_ADD_BOARDS_LISTS_BY_ID_BOARD", { board_name: "Launch", name: "Review" }],
    ["create_board", "TRELLO_ADD_BOARDS", { name: "Wedding" }],
  ];
  for (const [tool, slug, args] of cases) {
    const t = makeTrello();
    t.failures.set(slug, new ComposioError("invalid value", "tool", 400));
    const { call } = await connect(t.execute);
    const r = await call(tool, args);
    expect(r.isError).toBe(true);
    expect(r.html).toContain("Didn");
    for (const flag of ["created", "updated", "moved", "commented", "added", "changed"]) expect(r[flag]).not.toBe(true);
  }
});

test("update_card: a timeout on the write is an unknown outcome, not a failure or a success", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_UPDATE_CARDS_BY_ID_CARD", timeout());
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_GROCERIES, card_name: "Groceries", due: "2026-11-20", due_label: "Fri, Nov 20" });
  expect(r).toMatchObject({ isError: true, outcome: "unknown" });
  expect(r.updated).toBeUndefined();
  expect(r.error).toContain("Check Trello before trying again");
});

// ---------------------------------------------------------------- error wording

// Fixed: no network gives the raw "fetch failed".
test("a dropped network says so in plain words, not \"fetch failed\"", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new TypeError("fetch failed"));
  const { call } = await connect(t.execute);
  const r = await call("list_cards", { board: "Launch" });
  expect(r.isError).toBe(true);
  expect(r.error).not.toBe("fetch failed");
  expect(r.error).toMatch(/reach|internet|network|connection/i);
});

test("the fake's clock is the one the tests assume (guards against a changed fixture)", () => {
  expect(NOW.toISOString()).toBe("2026-11-17T15:00:00.000Z");
  expect(L_TODO).toHaveLength(24);
});

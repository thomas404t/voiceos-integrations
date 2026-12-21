/**
 * Fixes from the second review: each test pins a bug the logic review found
 * or a behavior a mutation run showed no test protected.
 */
import { expect, spyOn, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ComposioError,
  createComposio,
  createServer,
  DEFAULT_BUDGET_MS,
  disconnect,
  OutOfTimeError,
  parseDue,
  pick,
  TIMEOUT_MS,
  withBudget,
} from "../server.ts";
import { B_LAUNCH, C_DOCS, C_LOGIN, C_OLD, connect, id, L_DOING, L_TODO, makeRequest, makeTrello, NOW, TZ } from "./fake.ts";

const timeout = () => new DOMException("The operation timed out.", "TimeoutError");
const bunRefused = () => Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ConnectionRefused" });

// ---------------------------------------------------------------- archived cards

test("an archived card can still be found by name, and says it's archived", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const found = await call("get_card", { card: "Old idea" });
  expect(found.isError).toBe(false);
  expect(found.card ?? found).toMatchObject({ id: C_OLD, archived: true });
  expect(found.html).toContain("Archived");
});

test("open cards still win over archived ones with the same words", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_OLD)!.name = "Write docs";
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "Write docs" });
  expect(r.ambiguous).toBeUndefined();
  expect(JSON.stringify(r)).toContain(C_DOCS);
});

// ---------------------------------------------------------------- what writes actually send

test("writes need the whole board and list name when no id is passed", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  for (const [board_name, list_name] of [["Laun", "To Do"], ["Launch", "To"], ["Launch", "Doi"]]) {
    const r = await call("create_card", { board_name, list_name, name: "N" });
    expect(r.isError).toBe(true);
  }
  expect(t.writes()).toEqual([]);
});

test("a list id passes with the same names that work without one (synonyms, a trailing \"list\")", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  for (const list_name of ["In Progress", "Doing list"]) {
    const r = await call("create_card", { board_name: "Launch", list_id: L_DOING, list_name, name: list_name });
    expect(r.isError).toBe(false);
    expect(r.card.list_id).toBe(L_DOING);
  }
});

test("the card's name must match in full: a fragment doesn't approve a change", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_LOGIN, card_name: "Fix", new_name: "Renamed" });
  expect(r.isError).toBe(true);
  expect(t.writes()).toEqual([]);
});

test("names made only of emoji are compared as typed, not as empty", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS)!.name = "🔥";
  const { call } = await connect(t.execute);
  expect((await call("update_card", { card_id: C_DOCS, card_name: "✅", new_name: "Hot" })).isError).toBe(true);
  expect(t.writes()).toEqual([]);
  expect((await call("update_card", { card_id: C_DOCS, card_name: "🔥", new_name: "Hot" })).isError).toBe(false);
});

// ---------------------------------------------------------------- member names

test("get_card's list of matches names each card's members even when search leaves them out", async () => {
  const t = makeTrello();
  t.cards.push({ ...t.cards.find((c) => c.id === C_DOCS), id: id("c", 77), name: "Write docs v2" });
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "docs" });
  expect(r.ambiguous).toBe(true);
  expect(r.matches.find((c: any) => c.id === C_DOCS).members.sort()).toEqual(["Pat Lee", "Sam Rivera"]);
});

// ---------------------------------------------------------------- write outcomes

const writeFailure = async (err: unknown) => {
  const t = makeTrello();
  t.failures.set("TRELLO_UPDATE_CARDS_BY_ID_CARD", err);
  const { call } = await connect(t.execute);
  return call("update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Docs" });
};

test("a Trello 500 or 503 on a write, or a timeout in Trello's text, means the outcome is unknown", async () => {
  for (const err of [
    new ComposioError("Internal Server Error", "tool", 500),
    new ComposioError("Service Unavailable", "tool", 503),
    new ComposioError("Request timed out", "tool"),
    new ComposioError("Composio HTTP 408: Tool execution timed out", "composio", 408),
    timeout(),
  ]) {
    const r = await writeFailure(err);
    expect(r.isError).toBe(true);
    expect(r.outcome).toBe("unknown");
  }
});

test("a plain refusal, a Composio 4xx, running out of time, or a refused connection is a definite failure", async () => {
  for (const err of [
    new ComposioError("invalid value for idList", "tool", 400),
    new ComposioError("Composio HTTP 400: bad arguments", "composio", 400),
    new OutOfTimeError(),
    bunRefused(),
  ]) {
    const r = await writeFailure(err);
    expect(r.isError).toBe(true);
    expect(r.outcome).toBeUndefined();
  }
});

test("Bun's own network errors read as \"couldn't reach Composio\"", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", bunRefused());
  const { call } = await connect(t.execute);
  const r = await call("list_cards", { board: "Launch" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Couldn't reach Composio");
});

test("Trello's status is read from \"404 Client Error\" style messages too", async () => {
  const fetch = (async () => new Response(JSON.stringify({ successful: false, data: {}, error: "404 Client Error: Not Found for url: https://api.trello.com/1/cards/x" }))) as any;
  const c = createComposio({ apiKey: "ak_123456", userId: "u", fetch });
  const err = await c.execute("TRELLO_GET_CARDS_BY_ID_CARD", {}).catch((e) => e);
  expect(err).toMatchObject({ source: "tool", status: 404 });
});

test("update_card says so when Trello still shows a description it was asked to clear", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_LOGIN)!.desc = "Old text";
  const execute: typeof t.execute = async (slug, args) => {
    if (slug === "TRELLO_UPDATE_CARDS_BY_ID_CARD") return { ...t.cards.find((c) => c.id === C_LOGIN) }; // the empty value was dropped
    return t.execute(slug, args);
  };
  const { call } = await connect(execute);
  const r = await call("update_card", { card_id: C_LOGIN, card_name: "Fix login bug", clear_description: true });
  expect(r.not_cleared).toEqual(["description"]);
  expect(r.html).toContain("still shows");
});

// ---------------------------------------------------------------- dates

test("parseDue on a DST-change day, later in the day", () => {
  expect(parseDue("2026-11-01T12:00", "America/Chicago")).toBe("2026-11-01T18:00:00.000Z");
  expect(parseDue("2026-11-01", "America/Chicago")).toBe("2026-11-01T18:00:00.000Z");
  expect(parseDue("2026-03-08T12:00", "America/Chicago")).toBe("2026-03-08T17:00:00.000Z");
});

test("parseDue in zones more than 12 hours from UTC: first time in the repeated hour, forward across the gap", () => {
  expect(parseDue("2026-04-05T02:30", "Pacific/Auckland")).toBe("2026-04-04T13:30:00.000Z"); // still NZDT
  expect(parseDue("2026-09-27T02:30", "Pacific/Auckland")).toBe("2026-09-26T14:30:00.000Z"); // 3:30 NZDT
  expect(parseDue("2026-04-05T02:00", "Pacific/Chatham")).toBe("2026-04-04T12:15:00.000Z"); // +13:45
});

test("parseDue accepts milliseconds without a zone", () => {
  expect(parseDue("2026-11-20T15:00:00.000", "America/Chicago")).toBe("2026-11-20T21:00:00.000Z");
});

test("a bare date keeps the card's time down to the minute", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS)!.due = "2026-11-20T21:30:00.000Z"; // Fri 3:30 PM in Chicago
  const { call } = await connect(t.execute);
  await call("update_card", { card_id: C_DOCS, card_name: "Write docs", due: "2026-11-27", due_label: "Fri, Nov 27" });
  expect(t.calls.at(-1)?.args.due).toBe("2026-11-27T21:30:00.000Z");
});

// ---------------------------------------------------------------- time budget

test("the budget and per-request limits stay under VoiceOS's ~20 s per tool call", () => {
  expect(DEFAULT_BUDGET_MS).toBeLessThanOrEqual(18_000);
  expect(TIMEOUT_MS).toBeLessThanOrEqual(DEFAULT_BUDGET_MS / 2);
});

test("a request late in the budget gets only what's left, not its full limit", async () => {
  const hanging = ((_: string, init: RequestInit) =>
    new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)))) as any;
  const c = createComposio({ apiKey: "ak_123456", userId: "u", fetch: hanging, timeoutMs: 5_000 });
  const start = Date.now();
  await withBudget(500, () => c.request("GET", "/x")).catch(() => undefined);
  expect(Date.now() - start).toBeLessThan(900);
});

// ---------------------------------------------------------------- names and account

test("pick ignores \"the\"/\"my\" in front and \"board\"/\"list\" after", () => {
  const boards = [{ id: B_LAUNCH, name: "Launch" }, { id: "h", name: "Home" }];
  expect(pick(boards, "the Launch board", "board").id).toBe(B_LAUNCH);
  expect(pick(boards, "my home board", "board").id).toBe("h");
  expect(pick([{ id: L_TODO, name: "To Do" }], "To Do list", "list", { exact: true }).id).toBe(L_TODO);
});

test("disconnect still deletes an account Composio won't revoke (409 for an unfinished sign-in)", async () => {
  const { request, calls } = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "INITIATED" }] }),
    "POST /connected_accounts/a1/revoke": () => {
      throw new ComposioError("Composio HTTP 409: not active", "composio", 409);
    },
    "DELETE /connected_accounts/a1": () => ({}),
  });
  expect(await disconnect(request, "u")).toEqual({ removed: 1, revokedAtTrello: false });
  expect(calls.at(-1)).toBe("DELETE /connected_accounts/a1");
});

// ---------------------------------------------------------------- the rest of the mutation survivors

test("spoken list synonyms: \"wip\" is Doing, \"finished\" is Done", async () => {
  const lists = [{ id: "1", name: "To Do" }, { id: "2", name: "Doing" }, { id: "3", name: "Done" }];
  expect(pick(lists, "wip", "list", { exact: true }).id).toBe("2");
  expect(pick(lists, "finished", "list", { exact: true }).id).toBe("3");
});

test("connect_account: listed as connected but Trello rejects the token gives a new sign-in link", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("invalid token", "tool", 401));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }),
    "POST /connected_accounts/a1/refresh": () => ({ redirect_url: "https://connect.composio.dev/link/x" }),
  });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r).toMatchObject({ connected: false, isError: false });
  expect(r.message).toContain("no longer accepts");
});

test("connect_account: any other failure is reported, not papered over with a sign-in link", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_ME", new ComposioError("Service Unavailable", "tool", 503));
  const api = makeRequest({ "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }) });
  const { call } = await connect(t.execute, api.request);
  const r = await call("connect_account");
  expect(r.isError).toBe(true);
  expect(api.calls.some((c) => c.includes("refresh") || c.includes("link"))).toBe(false);
});

test("disconnect forgets the cached Trello member, so the next account is looked up fresh", async () => {
  const t = makeTrello();
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1", status: "ACTIVE" }] }),
    "POST /connected_accounts/a1/revoke": () => ({}),
    "DELETE /connected_accounts/a1": () => ({}),
  });
  const { call } = await connect(t.execute, api.request);
  await call("create_card", { assign: "me", board_name: "Launch", list_name: "To Do", name: "One" });
  await call("disconnect_account");
  const before = t.calls.filter((c) => c.slug === "TRELLO_GET_MEMBERS_ME").length;
  await call("create_card", { assign: "me", board_name: "Launch", list_name: "To Do", name: "Two" });
  expect(t.calls.filter((c) => c.slug === "TRELLO_GET_MEMBERS_ME").length).toBe(before + 1);
});

test("a failed sign-in link is logged without the API key", async () => {
  const KEY = "ak_live_secret_987654";
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new ComposioError("No connected account found for this user", "composio", 400));
  const api = makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => {
      throw new ComposioError(`Composio HTTP 500: bad key ${KEY}`, "composio", 500);
    },
  });
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  try {
    const server = createServer({ execute: t.execute, request: api.request, userId: "u", apiKey: KEY, tz: TZ, now: () => NOW });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const res: any = await client.callTool({ name: "list_cards", arguments: { board: "Launch" } });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).not.toContain(KEY);
  } finally {
    spy.mockRestore();
  }
  expect(logged.some((l) => l.includes("connect link failed"))).toBe(true);
  expect(logged.join("\n")).not.toContain(KEY);
});

// ---------------------------------------------------------------- found in the live run

test("a card search hasn't indexed yet is still found by name, from the recently used boards", async () => {
  const t = makeTrello();
  const execute: typeof t.execute = async (slug, args) =>
    slug === "TRELLO_GET_SEARCH" ? { cards: [], boards: [] } : t.execute(slug, args); // Trello's index lags behind
  const { call } = await connect(execute);
  const created = await call("create_card", { assign: "me", board_name: "Launch", list_name: "To Do", name: "VoiceOS test" });
  const r = await call("get_card", { card: "the voiceos test card" });
  expect(r.isError).toBe(false);
  expect(JSON.stringify(r)).toContain(created.card.id);
  expect(r.card ?? r).toMatchObject({ name: "VoiceOS test" });
});

test("a name that shares one word with a card isn't offered as a match; an archived card with the name is", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_OLD)!.name = "Quarterly plan draft";
  t.cards.find((c) => c.id === C_LOGIN)!.name = "Plan the offsite";
  const { call } = await connect(t.execute);
  const r = await call("get_card", { card: "quarterly plan draft" });
  expect(r.ambiguous).toBeUndefined();
  expect(r.card ?? r).toMatchObject({ id: C_OLD, archived: true });
});

test("a card archived a moment ago is found by name even though Trello's search index still has it as open", async () => {
  const t = makeTrello();
  const execute: typeof t.execute = async (slug, args: any) => {
    if (slug !== "TRELLO_GET_SEARCH") return t.execute(slug, args);
    if (/\bis:archived\b/.test(args.query)) return { cards: [] }; // the index hasn't seen the archive yet
    const out = await t.execute(slug, { ...args, query: String(args.query).replace(/\bis:open\b/, "") });
    return out; // cards carry their real closed flag
  };
  const { call } = await connect(execute);
  t.cards.find((c) => c.id === C_DOCS)!.closed = true; // archived in Trello a moment ago
  const r = await call("get_card", { card: "Write docs" });
  expect(r.isError).toBe(false);
  expect(r.card ?? r).toMatchObject({ id: C_DOCS, archived: true });
});

test("a misheard list name gets a \"did you mean\", but only when one name is clearly closest", () => {
  const lists = [{ id: "1", name: "To Do" }, { id: "2", name: "Doing" }, { id: "3", name: "Done" }];
  expect(() => pick(lists, "Dun", "list", { exact: true })).toThrow('Did you mean "Done"?');
  expect(() => pick(lists, "Icebox", "list", { exact: true })).not.toThrow("Did you mean");
  expect(() => pick([{ id: "a", name: "Launch" }, { id: "b", name: "Lunch" }], "Lanch", "board", { exact: true })).not.toThrow("Did you mean");
});

test("requests to Composio refuse redirects, so the API key can't follow one to another host", async () => {
  let seen: RequestInit | undefined;
  const fetch = (async (_: string, init: RequestInit) => ((seen = init), Response.json({ items: [] }))) as any;
  await createComposio({ apiKey: "ak_123456", userId: "u", fetch }).request("GET", "/connected_accounts");
  expect(seen?.redirect).toBe("error");
});

import { expect, test } from "bun:test";
import { ComposioError } from "../server.ts";
import { B_LAUNCH, C_DOCS, C_LOGIN, connect, L_DONE, L_TODO, makeTrello } from "./fake.ts";

const timeout = () => new DOMException("The operation timed out.", "TimeoutError");

// ---------------------------------------------------------------- create_card

test("create_card: creates the card in the approved list, due at noon local time for a bare date", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { 
    list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1", description: "Tag the release", due: "2026-11-24", due_label: "Tue, Nov 24",
  });
  expect(r.isError).toBe(false);
  expect(r.card).toMatchObject({ name: "Ship v1", board: "Launch", list: "To Do", due: "2026-11-24T18:00:00.000Z" });
  expect(t.calls.at(-1)?.args).toEqual({ idList: L_TODO, name: "Ship v1", desc: "Tag the release", due: "2026-11-24T18:00:00.000Z", pos: "bottom" });
  expect(r.html).toContain("Card created");
});

test("create_card: refuses when the list id isn't the list the card showed, and creates nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { list_id: L_DONE, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain('"Done" on "Launch", not "To Do"');
  expect(t.writes()).toEqual([]);
});

test("create_card: a due date it can't read is refused before anything is created", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "X", due: "next Friday" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("YYYY-MM-DD");
  expect(t.writes()).toEqual([]);
});

test("create_card: a timeout on the write says the outcome is unknown, not failed", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_CARDS", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.isError).toBe(true);
  expect(r.outcome).toBe("unknown");
  expect(r.error).toContain("may or may not have gone through");
  expect(r.html).toContain("Unconfirmed");
});

test("create_card: a timeout before the write is an ordinary failure", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.outcome).toBeUndefined();
  expect(r.error).toContain("took too long");
  expect(t.writes()).toEqual([]);
});

test("a Trello refusal on a write is a failure, not an unknown outcome", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_CARDS", new ComposioError("unauthorized permission requested", "tool", 401));
  const { call } = await connect(t.execute);
  const r = await call("create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(r.outcome).toBeUndefined();
  expect(r.reconnect).toBe(false);
  expect(r.error).toContain("doesn't have permission");
});

// ---------------------------------------------------------------- the name check every card write shares

for (const [tool, extra] of [
  ["update_card", { new_name: "Renamed" }],
  ["add_comment", { text: "hi" }],
] as const) {
  test(`${tool}: refuses when the card id isn't the card the confirmation showed`, async () => {
    const t = makeTrello();
    const { call } = await connect(t.execute);
    const r = await call(tool, { card_id: C_LOGIN, card_name: "Write docs", ...extra });
    expect(r.isError).toBe(true);
    expect(r.error).toContain('The selected card is "Fix login bug", not "Write docs"');
    expect(t.writes()).toEqual([]);
  });
}

// ---------------------------------------------------------------- update

test("update_card: only the given fields change; \"none\" clears the due date", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_DOCS, card_name: "write docs", new_name: "Write the docs", due: "none", due_label: "Removed" });
  expect(r.changed).toEqual(["name", "due date removed"]);
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_DOCS, name: "Write the docs", due: "null" });
  expect(t.cards.find((c) => c.id === C_DOCS)).toMatchObject({ name: "Write the docs", due: null, desc: "" });
});

test("update_card: blank fields (as a cleared confirmation field sends them) change nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "", description: "", due: "" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Nothing to change");
  expect(t.writes()).toEqual([]);
});

test("update_card: only clear_description clears the description; \"none\" is just text", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS)!.desc = "Old text";
  const { call, client } = await connect(t.execute);
  expect((await call("update_card", { card_id: C_DOCS, card_name: "Write docs", description: "x", clear_description: true })).error).toContain("not both");
  expect((await client.callTool({ name: "update_card", arguments: { card_id: C_DOCS, card_name: "Write docs", clear_description: false } })).isError).toBe(true);
  expect(t.writes()).toEqual([]);
  expect((await call("update_card", { card_id: C_DOCS, card_name: "Write docs", description: "none" })).changed).toEqual(["description"]);
  expect(t.cards.find((c) => c.id === C_DOCS)!.desc).toBe("none");
  expect((await call("update_card", { card_id: C_DOCS, card_name: "Write docs", clear_description: true })).changed).toEqual(["description cleared"]);
  expect(t.cards.find((c) => c.id === C_DOCS)!.desc).toBe("");
});

test("due_label: required with due, must match it (zone optional), and refused before anything is read", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const card = { card_id: C_DOCS, card_name: "Write docs" };
  expect((await call("update_card", { ...card, due: "2026-11-24" })).error).toContain('due_label "Tue, Nov 24"');
  expect((await call("update_card", { ...card, due: "2026-11-24T17:30", due_label: "Tue, Nov 24" })).error).toContain('"Tue, Nov 24, 5:30 PM CST"');
  expect((await call("update_card", { ...card, new_name: "X", due_label: "Tue, Nov 24" })).error).toContain("without due");
  expect((await call("create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "X", due: "2026-11-25", due_label: "Tue, Nov 24" })).isError).toBe(true);
  expect(t.calls).toEqual([]);
  expect((await call("update_card", { ...card, due: "2026-11-24T17:30", due_label: "Tue, Nov 24, 5:30 PM CST" })).changed).toEqual(["due date"]);
});

test("update_card: a time is read as local time", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  await call("update_card", { card_id: C_DOCS, card_name: "Write docs", due: "2026-11-24T17:30", due_label: "Tue, Nov 24, 5:30 PM" });
  expect(t.calls.at(-1)?.args.due).toBe("2026-11-24T23:30:00.000Z");
});

// ---------------------------------------------------------------- comments

test("add_comment: posts the comment text as given", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("add_comment", { card_id: C_LOGIN, card_name: "Fix login bug", text: "  Fixed in #42 " });
  expect(r.commented).toBe(true);
  expect(t.calls.at(-1)?.args).toEqual({ idCard: C_LOGIN, text: "Fixed in #42" });
});

// ---------------------------------------------------------------- lists and boards

test("create_list: adds the list to the end of the approved board", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_list", { board_name: "launch", name: "  Review " });
  expect(r.isError).toBe(false);
  expect(r).toMatchObject({ created: true, list: { name: "Review" }, board: { id: B_LAUNCH, name: "Launch" } });
  expect(r.lists_on_board).toEqual(["To Do", "Doing", "Done", "Review"]);
  expect(t.calls.at(-1)).toEqual({ slug: "TRELLO_ADD_BOARDS_LISTS_BY_ID_BOARD", args: { idBoard: B_LAUNCH, name: "Review", pos: "bottom" } });
  expect(r.html).toContain("List created");
});

test("create_list: the board name must be whole, and a taken list name creates nothing", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const partial = await call("create_list", { board_name: "Laun", name: "Review" });
  expect(partial.isError).toBe(true);
  expect(partial.error).toContain('No board is named "Laun"');
  const taken = await call("create_list", { board_name: "Launch", name: "doing" });
  expect(taken.isError).toBe(true);
  expect(taken.error).toContain('already has a list named "Doing"');
  expect(t.writes()).toEqual([]);
});

test("create_list: a timeout on the write says the outcome is unknown", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_BOARDS_LISTS_BY_ID_BOARD", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_list", { board_name: "Launch", name: "Review" });
  expect(r).toMatchObject({ isError: true, outcome: "unknown" });
  expect(r.html).toContain("Unconfirmed");
});

test("create_board: creates the board and reports the lists Trello gave it", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("create_board", { name: "Wedding", description: "Planning" });
  expect(r.isError).toBe(false);
  expect(r).toMatchObject({ created: true, board: { name: "Wedding" }, lists: ["To Do", "Doing", "Done"] });
  expect(t.calls.find((c) => c.slug === "TRELLO_ADD_BOARDS")?.args).toEqual({ name: "Wedding", desc: "Planning" });
  expect(r.html).toContain("Board created");
  expect(r.html).toContain("To Do · Doing · Done");

  // The new board can take a card straight away.
  const card = await call("create_card", { board_name: "Wedding", list_name: "To Do", name: "Book venue" });
  expect(card.card).toMatchObject({ board: "Wedding", list: "To Do" });
});

test("create_board: a name the user already has creates nothing; no description is sent when none is given", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const taken = await call("create_board", { name: "home" });
  expect(taken.isError).toBe(true);
  expect(taken.error).toContain('already has an open board named "Home"');
  expect(t.writes()).toEqual([]);
  await call("create_board", { name: "Garden", description: "" });
  expect(t.calls.find((c) => c.slug === "TRELLO_ADD_BOARDS")?.args).toEqual({ name: "Garden" });
});

test("create_board: the board is created even when reading its lists afterward fails", async () => {
  const t = makeTrello();
  let created = false;
  const { call } = await connect(async (slug, args) => {
    if (created && slug === "TRELLO_GET_BOARDS_BY_ID_BOARD") throw timeout();
    if (slug === "TRELLO_ADD_BOARDS") created = true;
    return t.execute(slug, args);
  });
  const r = await call("create_board", { name: "Wedding" });
  expect(r).toMatchObject({ isError: false, created: true });
  expect(r.lists).toBeUndefined();
});

test("create_board: a timeout on the write says the outcome is unknown", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_ADD_BOARDS", timeout());
  const { call } = await connect(t.execute);
  const r = await call("create_board", { name: "Wedding" });
  expect(r).toMatchObject({ isError: true, outcome: "unknown" });
});

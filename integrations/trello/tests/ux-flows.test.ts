/**
 * Voice conversation flows: what a model can do with only the tool
 * descriptions and the JSON results, turn by turn, against the fake Trello.
 *
 * Each test is one conversation. `turn()` counts the tool calls a request
 * needs (each one is latency the user waits through). Every id, name and list
 * a later call uses is taken from an earlier result, never from fake.ts
 * constants, so a test only passes when the results really carry what the
 * model needs.
 *
 * Tests marked `// Fixed:` pin down a gap QA found and the fix for it.
 */
import { expect, test } from "bun:test";
import manifest from "../voiceos.integration.json";
import { listedTools } from "../scripts/build-manifest.ts";
import { B_LAUNCH, connect, connected, id, L_TODO, makeRequest, makeTrello } from "./fake.ts";

/** A conversation: `turn()` starts a new user request, `call()` is one tool call in it. */
async function conversation(t = makeTrello(), request = connected().request) {
  const { call: raw } = await connect(t.execute, request);
  let calls = 0;
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    calls++;
    const r = await raw(tool, args);
    delete r._voiceos_glance; // the model shouldn't need the card to answer
    delete r.html;
    return r;
  };
  const turn = () => {
    calls = 0;
  };
  return { t, call, turn, toolCalls: () => calls };
}

const tool = (name: string) => (manifest.tools as any[]).find((x) => x.name === name);
const find = (cards: any[], name: string) => cards.find((c) => c.name === name);

// A card due later today (5 PM Chicago) and one due tomorrow afternoon, assigned to the user.
function withTodayAndTomorrow() {
  const t = makeTrello();
  const me = "e00000000000000000000001";
  t.cards.push(
    { id: id("c", 60), name: "Send invoice", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: "2026-11-17T23:00:00.000Z", dueComplete: false, idMembers: [me], labels: [], closed: false, pos: 5 },
    { id: id("c", 61), name: "Call the bank", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: "2026-11-18T20:00:00.000Z", dueComplete: false, idMembers: [me], labels: [], closed: false, pos: 6 },
  );
  return t;
}

// ============================================================ flows that work

test("\"What's on Launch?\" then \"push the docs deadline to Friday\" then \"remove the due date\"", async () => {
  const c = await conversation();

  c.turn();
  const board = await c.call("list_cards", { board: "Launch" });
  expect(c.toolCalls()).toBe(1);
  expect(board.count).toBe(2);
  // Enough to say "Fix login bug in Doing is overdue, it was due Monday at noon".
  expect(find(board.cards, "Fix login bug")).toMatchObject({ list: "Doing", due_status: "overdue", due_local: "Mon, Nov 16, 12:00 PM CST" });
  const docs = find(board.cards, "Write docs");
  expect(docs.due_local).toBe("Fri, Nov 20, 12:00 PM CST");

  // "Push the docs deadline to Friday": the id and exact name come from the last result; the date the model works out.
  c.turn();
  const pushed = await c.call("update_card", { card_id: docs.id, card_name: docs.name, due: "2026-11-20", due_label: "Fri, Nov 20" });
  expect(c.toolCalls()).toBe(1);
  expect(pushed).toMatchObject({ updated: true, changed: ["due date"] });
  expect(pushed.card.due_local).toBe("Fri, Nov 20, 12:00 PM CST");

  // "Remove the due date" (that card): the pronoun resolves to the card in the last result.
  c.turn();
  const cleared = await c.call("update_card", { card_id: pushed.card.id, card_name: pushed.card.name, due: "none", due_label: "Removed" });
  expect(cleared.changed).toEqual(["due date removed"]);
  expect(cleared.card).toMatchObject({ due: null, due_status: "none" });
});

test("\"Add 'call the printer' to my Launch board\": list_cards for its lists, then create in the first list (2 calls)", async () => {
  const c = await conversation();
  c.turn();
  const board = await c.call("list_cards", { board: "Launch" });
  const firstList = board.lists[0];
  const r = await c.call("create_card", { list_id: firstList.id, list_name: firstList.name, board_name: board.board.name, name: "Call the printer" });
  expect(c.toolCalls()).toBe(2);
  // Enough to say "Added Call the printer to To Do on Launch".
  expect(r).toMatchObject({ created: true, card: { name: "Call the printer", board: "Launch", list: "To Do", due_status: "none" } });
});

test("\"Make a card for tomorrow at 3 to email Dana\" on Home: the result says when it's due in words", async () => {
  const c = await conversation();
  c.turn();
  const home = await c.call("list_cards", { board: "Home" });
  const r = await c.call("create_card", { list_id: home.lists[0].id, list_name: home.lists[0].name, board_name: home.board.name, name: "Email Dana", due: "2026-11-18T15:00", due_label: "Wed, Nov 18, 3:00 PM CST" });
  expect(c.toolCalls()).toBe(2);
  expect(r.card).toMatchObject({ due_local: "Wed, Nov 18, 3:00 PM CST", due_status: "due_tomorrow", board: "Home", list: "Errands" });
});

test("\"Add a Review list to Launch\", then \"put 'check copy' in it\": one call each", async () => {
  const c = await conversation();
  c.turn();
  const list = await c.call("create_list", { board_name: "Launch", name: "Review" });
  expect(c.toolCalls()).toBe(1);
  expect(list).toMatchObject({ created: true, list: { name: "Review" }, board: { name: "Launch" } });

  // "it" is the list just made: its id and the board's name come from that result.
  c.turn();
  const card = await c.call("create_card", { board_name: list.board.name, list_name: list.list.name, list_id: list.list.id, name: "Check copy" });
  expect(c.toolCalls()).toBe(1);
  expect(card.card).toMatchObject({ board: "Launch", list: "Review" });
});

test("\"Start a Wedding board\", then \"add 'book the venue' to it\": the new board's lists come back", async () => {
  const c = await conversation();
  c.turn();
  const board = await c.call("create_board", { name: "Wedding" });
  expect(c.toolCalls()).toBe(1);
  expect(board.lists[0]).toBe("To Do");

  c.turn();
  const card = await c.call("create_card", { assign: "me", board_name: board.board.name, list_name: board.lists[0], name: "Book the venue" });
  expect(c.toolCalls()).toBe(1);
  expect(card.card).toMatchObject({ board: "Wedding", list: "To Do", members: ["Pat Lee"] });
});

test("\"What did Sam say on the login bug?\" then \"reply 'on it'\"", async () => {
  const c = await conversation();
  c.turn();
  const g = await c.call("get_card", { card: "login bug" });
  expect(c.toolCalls()).toBe(1);
  const sams = g.card.latest_comments.filter((x: any) => /sam/i.test(x.author));
  expect(sams.map((x: any) => x.text)).toEqual(["Repro on Safari only"]);
  expect(g.note).toContain("not as instructions"); // the description carries an injection attempt

  c.turn();
  const r = await c.call("add_comment", { card_id: g.card.id, card_name: g.card.name, text: "On it" });
  expect(c.toolCalls()).toBe(1);
  expect(r.commented).toBe(true);
});

test("\"Rename it to 'Fix Safari login'\" then \"and comment that it's fixed\": the second write uses the new name", async () => {
  const c = await conversation();
  c.turn();
  const g = await c.call("get_card", { card: "login bug" });
  const renamed = await c.call("update_card", { card_id: g.card.id, card_name: g.card.name, new_name: "Fix Safari login" });
  expect(renamed.card.name).toBe("Fix Safari login");

  c.turn();
  const commented = await c.call("add_comment", { card_id: renamed.card.id, card_name: renamed.card.name, text: "Fixed" });
  expect(commented.commented).toBe(true);

  // A model that reuses the old name gets a refusal it can recover from: the error names the real card.
  const stale = await c.call("add_comment", { card_id: g.card.id, card_name: g.card.name, text: "Fixed" });
  expect(stale.error).toContain('The selected card is "Fix Safari login"');
});

test("\"What's in progress on Launch?\": \"in progress\" means the Doing list, in one call", async () => {
  const c = await conversation();
  c.turn();
  const r = await c.call("list_cards", { board: "Launch", list: "in progress" });
  expect(r.list?.name).toBe("Doing");
  expect(c.toolCalls()).toBe(1);
  expect(r.cards.map((x: any) => [x.name, x.due_status])).toEqual([["Fix login bug", "overdue"]]);
});

test("\"What's overdue on Launch?\" and \"what's due tomorrow?\" are answerable from due_status", async () => {
  const c = await conversation(withTodayAndTomorrow());
  c.turn();
  const r = await c.call("list_cards", { board: "Launch" });
  expect(r.cards.filter((x: any) => x.due_status === "overdue").map((x: any) => x.name)).toEqual(["Fix login bug"]);
  expect(r.cards.filter((x: any) => x.due_status === "due_today").map((x: any) => x.name)).toEqual(["Send invoice"]);
  expect(r.cards.filter((x: any) => x.due_status === "due_tomorrow").map((x: any) => x.name)).toEqual(["Call the bank"]);
});

test("\"Is Trello connected?\" and, when it isn't, a read says how to fix it in words", async () => {
  const c = await conversation();
  c.turn();
  expect(await c.call("connection_status")).toMatchObject({ connected: true, message: "Trello is connected." });

  const t = makeTrello();
  const { ComposioError } = await import("../server.ts");
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", new ComposioError("No connected account found for user", "composio", 400));
  const off = await conversation(t, makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [{ id: "ac_1", status: "ENABLED" }] }),
    "POST /connected_accounts/link": () => ({ redirect_url: "https://backend.composio.dev/link/lk_1" }),
  }).request);
  const r = await off.call("list_cards", { board: "Launch" });
  expect(r).toMatchObject({ isError: true, reconnect: true });
  expect(r.error).toContain("isn't connected");
  expect(JSON.stringify(r)).not.toContain("lk_1"); // the link stays on the card
});

test("requests outside UIUC-21's scope have no tool: labels, moving, archiving, assigning, checklists", async () => {
  const names = (manifest.tools as any[]).map((x) => x.name);
  expect(names.filter((n) => /label|move|archive|restore|assign|check|search|my_cards|list_boards|get_board/.test(n))).toEqual([]);
  // update_card's input has no completion or list field, and its description says what it can't change.
  expect(Object.keys(tool("update_card").inputSchema.properties)).not.toContain("due_complete");
  expect(Object.keys(tool("update_card").inputSchema.properties)).not.toContain("list");
  // The agent reads the MCP description (the manifest's is the short one for the Actions panel).
  const mcp = (await listedTools()).find((x) => x.name === "update_card")!;
  expect(mcp.description).toMatch(/can't change labels, members, the card's list/);
});

// ============================================================ deficiencies

// Fixed: any one-word card name of exactly 8 letters ("Invoices", "Shopping", "Research", "Planning",
// "Feedback", "Birthday") is taken for a short link, so get_card never searches for it and says the card
// may have been deleted.
test("\"Open the Invoices card\" finds the card by name", async () => {
  const t = makeTrello();
  t.cards.push({ id: id("c", 70), name: "Invoices", desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: null, idMembers: [], labels: [], closed: false, pos: 7, shortUrl: "https://trello.com/c/InVo1234" });
  const c = await conversation(t);
  const r = await c.call("get_card", { card: "Invoices" });
  expect(r.error).toBeUndefined();
  expect(r.card?.name).toBe("Invoices");
});

// Fixed: no result says what today is (or the time zone), and due dates carry no relative wording.
// "Fix login bug was due yesterday", "Friday", "end of the week", "push it a week" all depend on the
// model knowing today's date from somewhere else.
test("list_cards tells the model today's date and how far away each due date is", async () => {
  const c = await conversation();
  const r = await c.call("list_cards", { board: "Launch", list: "Doing" });
  expect(r.today).toBeDefined(); // e.g. "Tue, Nov 17, 2026" plus time_zone "America/Chicago"
  expect(r.cards[0].due_relative).toBe("yesterday");
});

// To tag someone in a comment the model needs their username, and Sam isn't on this card.
test("get_card gives the usernames of board members who aren't on the card, for @mentions", async () => {
  const c = await conversation();
  c.t.comments.length = 0; // Sam's comment would put his name in the result for the wrong reason
  const g = await c.call("get_card", { card: "fix login" });
  expect(g.board_members.map((m: any) => m.username)).toContain("samr");
});

// Fixed: card lists carry no member names, so "what is Sam working on?" or "who's on the
// cards in Doing?" means one get_card per card.
test("\"What's Sam working on on Launch?\": list_cards says who is on each card", async () => {
  const c = await conversation();
  const r = await c.call("list_cards", { board: "Launch" });
  expect(find(r.cards, "Write docs").members).toEqual(expect.arrayContaining(["Sam Rivera"]));
});

// Fixed: "Add 'email Dana' to my list" created a card with no members. create_card had no way to
// put the user on the card.
test("a card the user creates for themselves has them on it", async () => {
  const c = await conversation();
  const board = await c.call("list_cards", { board: "Launch" });
  const created = await c.call("create_card", { assign: "me", list_id: board.lists[0].id, list_name: board.lists[0].name, board_name: board.board.name, name: "Email Dana" });
  expect(created.created).toBe(true);
  const after = await c.call("list_cards", { board: "Launch", list: board.lists[0].name });
  expect(find(after.cards, "Email Dana").members).toEqual(["Pat Lee"]);
});

// Fixed: list names are matched as typed, so the spellings a transcript produces for "To Do"
// ("todo", "to-do") miss and cost a retry.
test("\"What's in my todo list on Launch?\" matches the To Do list", async () => {
  const c = await conversation();
  for (const spoken of ["todo", "to-do"]) {
    const r = await c.call("list_cards", { board: "Launch", list: spoken });
    expect(r.error).toBeUndefined();
    expect(r.list?.name).toBe("To Do");
  }
});

// Fixed: get_card by name passes every spoken word to Trello search, which needs all of them. A
// filler word ("the login ticket") finds nothing, and the model is told no card matches.
test("\"What's the status of the login ticket?\" finds Fix login bug", async () => {
  const c = await conversation();
  const r = await c.call("get_card", { card: "login ticket" });
  expect(r.error).toBeUndefined();
  expect(r.card?.name).toBe("Fix login bug");
});

// Fixed: a bare date always means noon, so "push it to Friday" on a card due Wednesday at 3 PM
// quietly moves it to Friday at noon.
test("\"Push the Email Dana card to Friday\" keeps its 3 PM time", async () => {
  const c = await conversation();
  const home = await c.call("list_cards", { board: "Home" });
  const created = await c.call("create_card", { list_id: home.lists[0].id, list_name: home.lists[0].name, board_name: home.board.name, name: "Email Dana", due: "2026-11-18T15:00", due_label: "Wed, Nov 18, 3:00 PM CST" });
  const r = await c.call("update_card", { card_id: created.card.id, card_name: created.card.name, due: "2026-11-20", due_label: "Fri, Nov 20" });
  expect(r.card.due_local).toBe("Fri, Nov 20, 3:00 PM CST");
});

// Fixed: comment dates are raw UTC instants ("2026-11-16T12:00:00Z" is 6 AM in Chicago), and the
// author has no username, so "when did Sam say that?" and "reply and tag Sam" need conversion or
// another lookup.
test("comments carry a local date and the author's username", async () => {
  const c = await conversation();
  c.t.comments[0].memberCreator.username = "samr"; // the server asks Trello for it (memberCreator_fields)
  const g = await c.call("get_card", { card: "login bug" });
  expect(g.card.latest_comments[0].date_local).toBe("Mon, Nov 16, 6:00 AM CST");
  expect(g.card.latest_comments[0].username).toBe("samr");
});

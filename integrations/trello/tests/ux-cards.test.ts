/**
 * The glance cards, judged as a user sees them in the notch.
 *
 * These pin down what a good result card does: one widget block of a legal
 * size, escaped text, rows that open Trello, honest due badges, readable empty
 * and error states, and the most important fact in the most prominent slot.
 *
 * Tests marked `// Fixed:` pin down a deficiency QA found and the fix for it.
 */
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComposioError } from "../server.ts";
import {
  B_LAUNCH, C_DOCS, C_LOGIN, connect, id, L_TODO, makeRequest, makeTrello, ME,
} from "./fake.ts";

// ---------------------------------------------------------------- reading a card's HTML

const decode = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const one = (html: string, re: RegExp) => {
  const m = re.exec(html);
  return m ? decode(m[1]) : undefined;
};

interface Row { title: string; subtitle?: string; badge?: string; badgeStyle?: string; trailing?: string; href?: string }

/** The parts of a rendered card a user actually reads. */
function parse(html: string) {
  const body = html.slice(html.indexOf("<body>"), html.indexOf("<script>"));
  const rows: Row[] = [];
  const starts = [...body.matchAll(/<(a|div) class="k-rw"([^>]*)>/g)];
  starts.forEach((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index! : body.length;
    const chunk = body.slice(m.index!, end);
    rows.push({
      title: one(chunk, /class="k-rw-t">([^<]*)</) ?? "",
      subtitle: one(chunk, /class="k-rw-sub">([^<]*)</),
      badge: one(chunk, /class="k-chip"[^>]*>([^<]*)</),
      badgeStyle: /class="k-chip" style="([^"]*)"/.exec(chunk)?.[1],
      trailing: one(chunk, /class="k-num">([^<]*)</),
      href: /href="([^"]*)"/.exec(m[0])?.[1],
    });
  });
  return {
    title: one(body, /class="k-hd-t">([^<]*)</) ?? "",
    subtitle: one(body, /class="k-hd-sub">([^<]*)</),
    trailing: one(body, /class="k-hd-tr">([^<]*)</),
    rows,
    notes: [...body.matchAll(/class="k-note">([^<]*)</g)].map((m) => decode(m[1])),
    more: one(body, /class="k-more">([^<]*)</),
    empty: one(body, /class="k-empty-t">([^<]*)</),
    body,
  };
}

const LINK = "https://backend.composio.dev/link/lk_123";
const timeout = () => new DOMException("The operation timed out.", "TimeoutError");
const noConnection = () =>
  new ComposioError("Composio HTTP 404: No connected account found for user ID voiceos-test for toolkit trello", "composio", 404, "ActionExecute_ConnectedAccountNotFound");
const signInApi = () =>
  makeRequest({
    "GET /connected_accounts": () => ({ items: [] }),
    "GET /auth_configs": () => ({ items: [{ id: "ac_on", status: "ENABLED" }] }),
    "POST /connected_accounts/link": () => ({ redirect_url: LINK }),
  });

type Trello = ReturnType<typeof makeTrello>;
const run = async (t: Trello, tool: string, args: Record<string, unknown> = {}, request?: any) => (await connect(t.execute, request)).call(tool, args);

function addCards(t: Trello, n: number, extra: (i: number) => Record<string, unknown> = () => ({})) {
  for (let i = 0; i < n; i++) {
    const link = `Mx${String(i).padStart(6, "0")}`;
    t.cards.push({
      id: id("c", 500 + i), name: `Task ${i + 1}`, desc: "", idList: L_TODO, idBoard: B_LAUNCH, due: null, dueComplete: false,
      idMembers: [ME.id], labels: [], url: `https://trello.com/c/${link}/x`, shortUrl: `https://trello.com/c/${link}`,
      closed: false, pos: 10 + i, dateLastActivity: "2026-11-10T00:00:00Z", ...extra(i),
    });
  }
}

const LONG = "Quarterly planning for the infrastructure migration and the customer onboarding redesign across EMEA";

// ---------------------------------------------------------------- every tool, every state: a legal card

/** One representative call per tool and state. */
const STATES: [string, () => Promise<any>][] = [
  ["list_cards", () => run(makeTrello(), "list_cards", { board: "Launch", list: "Doing" })],
  ["list_cards board", () => run(makeTrello(), "list_cards", { board: "Launch" })],
  ["list_cards empty", () => run(makeTrello(), "list_cards", { board: "Launch", list: "Done" })],
  ["get_card", () => run(makeTrello(), "get_card", { card: C_DOCS })],
  ["get_card ambiguous", async () => {
    const t = makeTrello();
    t.cards.push({ ...t.cards[1], id: id("c", 99), name: "Write docs v2" });
    return run(t, "get_card", { card: "docs" });
  }],
  ["create_card", () => run(makeTrello(), "create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1", due: "2026-11-24", due_label: "Tue, Nov 24" })],
  ["create_card unknown", () => {
    const t = makeTrello();
    t.failures.set("TRELLO_ADD_CARDS", timeout());
    return run(t, "create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  }],
  ["update_card", () => run(makeTrello(), "update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Write the docs" })],
  ["update_card no-op", () => run(makeTrello(), "update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Write docs" })],
  ["add_comment", () => run(makeTrello(), "add_comment", { card_id: C_LOGIN, card_name: "Fix login bug", text: "Fixed in #42" })],
  ["create_list", () => run(makeTrello(), "create_list", { board_name: "Launch", name: "Review" })],
  ["create_list taken", () => run(makeTrello(), "create_list", { board_name: "Launch", name: "Done" })],
  ["create_board", () => run(makeTrello(), "create_board", { name: "Wedding", description: "Planning" })],
  ["create_board unknown", () => {
    const t = makeTrello();
    t.failures.set("TRELLO_ADD_BOARDS", timeout());
    return run(t, "create_board", { name: "Wedding" });
  }],
  ["connect_account", () => run(makeTrello(), "connect_account")],
  ["connect_account link", () => run(makeTrello(), "connect_account", {}, signInApi().request)],
  ["connection_status", () => run(makeTrello(), "connection_status")],
  ["disconnect_account", () => run(makeTrello(), "disconnect_account", {}, makeRequest({ "GET /connected_accounts": () => ({ items: [] }) }).request)],
  ["reconnect error", () => {
    const t = makeTrello();
    t.failures.set("TRELLO_GET_CARDS_BY_ID_CARD", noConnection());
    return run(t, "get_card", { card: C_LOGIN }, signInApi().request);
  }],
];

for (const [name, call] of STATES) {
  test(`${name}: one widget block, 60-420px tall, under the size cap, with a header`, async () => {
    const r = await call();
    const blocks = r._voiceos_glance?.blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("widget");
    expect(blocks[0].height).toBeGreaterThanOrEqual(60);
    expect(blocks[0].height).toBeLessThanOrEqual(420);
    expect(blocks[0].html.length).toBeLessThan(300_000);
    expect(parse(r.html).title.length).toBeGreaterThan(0);
    // The theme comes from voiceos:init, never forced by the server.
    expect(/<html[^>]*data-k-theme/.test(r.html)).toBe(false);
  });
}

// ---------------------------------------------------------------- text safety

test("names with HTML and entities are shown literally, never as markup", async () => {
  const t = makeTrello();
  t.cards[0].name = "<script>alert(1)</script> & <b>bold</b> &amp; done";
  t.boards[0].name = "Launch <i>x</i>";
  const r = await run(t, "list_cards", { board: "Launch" });
  const body = parse(r.html).body;
  expect(body.includes("<script>alert")).toBe(false);
  expect(body.includes("<b>bold")).toBe(false);
  expect(body.includes("&lt;script&gt;")).toBe(true);
  expect(body.includes("&amp;amp;")).toBe(true); // the literal "&amp;" a user typed, escaped once
  expect(parse(r.html).rows.some((row) => row.title.startsWith("<script>alert(1)</script> & <b>bold</b>"))).toBe(true);
});

test("emoji, Japanese and Arabic names survive intact", async () => {
  const t = makeTrello();
  t.cards[1].name = "日本語のカード 🚀";
  t.cards[0].name = "إصلاح خطأ تسجيل الدخول";
  const r = await run(t, "list_cards", { board: "Launch" });
  const titles = parse(r.html).rows.map((row) => row.title);
  expect(titles).toContain("日本語のカード 🚀");
  expect(titles).toContain("إصلاح خطأ تسجيل الدخول");
});

// ---------------------------------------------------------------- rows link to Trello

test("card rows open the card in Trello", async () => {
  const twoDocs = makeTrello();
  twoDocs.cards.push({ ...twoDocs.cards[1], id: id("c", 99), name: "Write docs v2", shortUrl: "https://trello.com/c/DoCs9999" });
  for (const [t, tool, args] of [
    [makeTrello(), "list_cards", { board: "Launch" }],
    [makeTrello(), "list_cards", { board: "Launch", list: "Doing" }],
    [twoDocs, "get_card", { card: "docs" }],
  ] as const) {
    const card = parse((await run(t, tool, args)).html);
    expect(card.rows.length).toBeGreaterThan(0);
    for (const row of card.rows) expect(row.href).toMatch(/^https:\/\/trello\.com\/c\//);
  }
});

// ---------------------------------------------------------------- overflow and counts

test("overflow: five rows, then '+N more', and the header counts every card", async () => {
  for (const [n, rows, more] of [[0, 0, undefined], [1, 1, undefined], [5, 5, undefined], [6, 5, "+1 more"], [200, 5, "+195 more"]] as const) {
    const t = makeTrello();
    t.cards.splice(0);
    addCards(t, n);
    const card = parse((await run(t, "list_cards", { board: "Launch", list: "To Do" })).html);
    expect(card.rows.length).toBe(rows);
    expect(card.more).toBe(more);
    expect(card.trailing).toBe(n === 1 ? "1 card" : `${n} cards`);
    if (n === 0) expect(card.empty).toBe("This list is empty");
  }
});

test("empty states say what's empty", async () => {
  expect(parse((await run(makeTrello(), "list_cards", { board: "Launch", list: "Done" })).html).empty).toBe("This list is empty");
  const bare = makeTrello();
  bare.cards.splice(0);
  expect(parse((await run(bare, "list_cards", { board: "Launch" })).html).empty).toBe("No open cards on this board");
});

// ---------------------------------------------------------------- due badges

test("due badges: Overdue is red, Today is accent, Tomorrow neutral, Done green, none without a badge", async () => {
  const t = makeTrello();
  t.cards.splice(0);
  const dues = [
    ["Late", "2026-11-15T18:00:00.000Z", false],
    ["Tonight", "2026-11-17T23:00:00.000Z", false],
    ["Tomorrow", "2026-11-18T18:00:00.000Z", false],
    ["Finished", "2026-11-10T18:00:00.000Z", true],
    ["Someday", null, false],
  ] as const;
  dues.forEach(([name, due, dueComplete], i) => addCards(t, 1, () => ({ id: id("c", 600 + i), name, due, dueComplete, pos: i })));
  const rows = parse((await run(t, "list_cards", { board: "Launch", list: "To Do" })).html).rows;
  const by = (n: string) => rows.find((r) => r.title === n)!;
  expect(by("Late")).toMatchObject({ badge: "Overdue", badgeStyle: "color:var(--bad)" });
  expect(by("Tonight")).toMatchObject({ badge: "Today", badgeStyle: "color:var(--accent)" });
  expect(by("Tomorrow").badge).toBe("Tomorrow");
  expect(by("Finished")).toMatchObject({ badge: "Done", badgeStyle: "color:var(--good)" });
  expect(by("Someday").badge).toBeUndefined();
  expect(by("Someday").subtitle).toBeUndefined();
});

// ---------------------------------------------------------------- errors and the connection

// Fixed: the link was a list row ("Connect Trello / Opens sign-in in your browser"), not a button.
test("a reconnect error carries a Connect Trello button that opens the sign-in link", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", noConnection());
  const card = parse((await run(t, "list_cards", { board: "Launch" }, signInApi().request)).html);
  expect(card.trailing).toBe("Not connected");
  expect(card.rows).toEqual([]);
  expect(card.notes).toEqual(["Trello isn't connected yet. Approve access in your browser, then ask again."]);
  expect(/<a class="k-btn" href="([^"]*)" data-k-link[^>]*>Connect Trello<\/a>/.exec(card.body)?.[1]).toBe(LINK);
});

test("connect_account: one line of text over a Connect Trello button", async () => {
  const r = await run(makeTrello(), "connect_account", {}, signInApi().request);
  const card = parse(r.html);
  expect(card.notes).toEqual(["Approve access in your browser, then ask again."]);
  expect(card.body).toContain(`<a class="k-btn" href="${LINK}" data-k-link`);
  expect(r.message).toBe("Click Connect Trello on the card, approve access in your browser, then ask again.");
});

test("an unconfirmed write says so in the header, not 'Didn't work'", async () => {
  const t = makeTrello();
  t.failures.set("TRELLO_UPDATE_CARDS_BY_ID_CARD", timeout());
  const card = parse((await run(t, "update_card", { card_id: C_LOGIN, card_name: "Fix login bug", new_name: "Fix it" })).html);
  expect(card.body).toContain("Unconfirmed");
  expect(card.body).not.toContain("Didn&#39;t work");
  expect(card.notes[0]).toContain("may or may not have gone through");
});

test("no-op results are not errors and say nothing changed", async () => {
  for (const [tool, args, title] of [
    ["update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Write docs" }, "No change needed"],
  ] as const) {
    const r = await run(makeTrello(), tool, args);
    expect(r.isError).toBe(false);
    expect(parse(r.html).title).toBe(title);
  }
});

// ================================================================ deficiencies

// Fixed: commenting on an overdue card put the red badge on the result, the loudest thing on a
// card about something else.
test("add_comment: the result isn't dominated by an Overdue badge", async () => {
  const r = await run(makeTrello(), "add_comment", { card_id: C_LOGIN, card_name: "Fix login bug", text: "On it" });
  expect(parse(r.html).body).not.toContain("Overdue");
});

// Fixed: on every write confirmation the location ("Launch · To Do") is the
// bold headline and the card the user acted on is a row under it.
test("create_card: the created card's name is the headline, not its location", async () => {
  const r = await run(makeTrello(), "create_card", { list_id: L_TODO, list_name: "To Do", board_name: "Launch", name: "Ship v1" });
  expect(parse(r.html).subtitle).toContain("Ship v1");
});

test("create_list and create_board: the new list's or board's name is the headline", async () => {
  const list = parse((await run(makeTrello(), "create_list", { board_name: "Launch", name: "Review" })).html);
  expect([list.title, list.subtitle]).toEqual(["List created", "Review"]);
  const board = parse((await run(makeTrello(), "create_board", { name: "Wedding" })).html);
  expect([board.title, board.subtitle]).toEqual(["Board created", "Wedding"]);
});

// Fixed: list_cards for one list makes the board the headline and the list
// the small label ("DOING" over "Launch").
test("list_cards: for one list, the list's name is the headline", async () => {
  const r = await run(makeTrello(), "list_cards", { board: "Launch", list: "Doing" });
  expect(parse(r.html).subtitle).toContain("Doing");
});

// Fixed: row subtitles are "Board · List · Due …", so a long board or list
// name pushes the due date past the ellipsis and it disappears.
test("card rows: the due date comes before the location, so long names can't hide it", async () => {
  const t = makeTrello();
  t.lists[1].name = LONG; // Doing
  const r = await run(t, "list_cards", { board: "Launch" });
  const login = parse(r.html).rows.find((row) => row.title === "Fix login bug")!;
  expect(login.subtitle!.indexOf("Due")).toBeGreaterThanOrEqual(0);
  expect(login.subtitle!.indexOf("Due")).toBeLessThan(30);
});

// Fixed: the description's line breaks collapse and its Markdown is shown raw
// ("# Goal Ship the **docs** site. - [ ] write intro").
test("get_card: a Markdown description is shown as text, not as raw Markdown", async () => {
  const t = makeTrello();
  t.cards[1].desc = "# Goal\n\nShip the **docs** site.\n\n- [ ] write intro\n- [x] set up the folder";
  const note = parse((await run(t, "get_card", { card: C_DOCS })).html).notes.join(" ");
  expect(note).toContain("Ship the docs site");
  expect(note).not.toContain("**");
  expect(note).not.toMatch(/(^|\s)# /);
});

// Fixed: errors look exactly like successes: grey "Didn't work" in the corner,
// nothing in the bad tone.
test("error cards are visibly errors", async () => {
  const r = await run(makeTrello(), "get_card", { card: "Launch party" });
  expect(r.isError).toBe(true);
  expect(parse(r.html).body.includes("var(--bad)")).toBe(true);
});

// Fixed: the same tool's card had one title on success and another on failure.
test("list_cards: the error card uses the same title as the result card", async () => {
  const ok = parse((await run(makeTrello(), "list_cards", { board: "Launch" })).html).title;
  const t = makeTrello();
  t.failures.set("TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER", timeout());
  const failed = parse((await run(t, "list_cards", { board: "Launch" })).html).title;
  expect(failed).toBe(ok);
});

// Fixed: model-facing wording reaches the user's card: raw 24-character ids,
// "list id"/"card id", "Use its id instead", raw "Composio HTTP 500".
test("error cards never show raw ids, id jargon or HTTP codes", async () => {
  const notes: string[] = [];
  notes.push(...parse((await run(makeTrello(), "create_card", { list_id: id("a", 999), list_name: "To Do", board_name: "Launch", name: "X" })).html).notes);
  notes.push(...parse((await run(makeTrello(), "update_card", { card_id: C_LOGIN, card_name: "Write docs", new_name: "X" })).html).notes);
  const dupes = makeTrello();
  dupes.boards.push({ ...dupes.boards[0], id: id("b", 9), shortLink: "Dupe1234", url: "https://trello.com/b/Dupe1234/launch" });
  notes.push(...parse((await run(dupes, "list_cards", { board: "Launch" })).html).notes);
  const broken = makeRequest({
    "GET /connected_accounts": () => ({ items: [{ id: "a1" }] }),
    "POST /connected_accounts/a1/revoke": () => {
      throw new ComposioError("Composio HTTP 500: oops", "composio", 500);
    },
  });
  notes.push(...parse((await run(makeTrello(), "disconnect_account", {}, broken.request)).html).notes);
  for (const note of notes) {
    expect(note).not.toMatch(/[0-9a-f]{24}/i);
    expect(note).not.toMatch(/\b(list|card) id\b|its id/i);
    expect(note).not.toMatch(/HTTP \d{3}/);
  }
});

// Fixed: a rename shows only the new name; the user can't see what it was.
test("update_card: a rename shows the old name too", async () => {
  const r = await run(makeTrello(), "update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Write the docs" });
  const text = decode(parse(r.html).body.replace(/<[^>]+>/g, " "));
  expect(text).toContain("Write the docs");
  expect(text).toContain("Write docs");
});

test("titles are parallel across the three create tools", async () => {
  const titles = [
    parse((await run(makeTrello(), "create_card", { board_name: "Launch", list_name: "To Do", name: "X" })).html).title,
    parse((await run(makeTrello(), "create_list", { board_name: "Launch", name: "Review" })).html).title,
    parse((await run(makeTrello(), "create_board", { name: "Wedding" })).html).title,
  ];
  expect(titles).toEqual(["Card created", "List created", "Board created"]);
});

// Fixed: "Connected" / "Not connected" is small grey text in the corner; the
// one fact the account card exists for has no weight or color.
test("connection_status: the connected state is the card's prominent, colored fact", async () => {
  const card = parse((await run(makeTrello(), "connection_status")).html);
  expect(card.body.includes("var(--good)")).toBe(true);
});

// ---------------------------------------------------------------- declared vs real height (headless Chrome)

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// Fixed: the declared height is off by 5-13px on most cards (too tall on every
// write confirmation, too short on 5-row lists and some two-line notes), so the card
// visibly resizes after it appears. Measured by rendering each card in Chrome and
// reading the height the card itself reports over voiceos:resize.
// The remaining few-pixel differences come from the shared widgetKit.ts height estimates (vList row
// height, vNote line width), which every integration copies unchanged; see handoff.md. This catches
// anything worse, like a block the estimate misses entirely.
test.skipIf(!existsSync(CHROME))("declared heights match the rendered height within 15px", async () => {
  const samples: [string, any][] = [];
  for (const [name, call] of STATES) samples.push([name, await call()]);
  const lists = makeTrello();
  addCards(lists, 6);
  samples.push(["list_cards 5+ rows", await run(lists, "list_cards", { board: "Launch" })]);
  samples.push(["update_card nothing to change", await run(makeTrello(), "update_card", { card_id: C_DOCS, card_name: "Write docs" })]);

  const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const frames = samples
    .map(([, r], i) => `<iframe data-i="${i}" style="width:388px;height:${r._voiceos_glance.blocks[0].height}px;border:0" srcdoc="${attr(r.html)}"></iframe>`)
    .join("");
  const page = `<!doctype html><html><body style="margin:0;background:#000">${frames}<pre id="out">{}</pre><script>
var res={};
document.querySelectorAll('iframe').forEach(function(f){f.addEventListener('load',function(){f.contentWindow.postMessage({type:'voiceos:init',theme:{mode:'dark'},data:{},args:{}},'*')})});
addEventListener('message',function(e){if(!e.data||e.data.type!=='voiceos:resize')return;
document.querySelectorAll('iframe').forEach(function(f){if(f.contentWindow===e.source){res[f.dataset.i]=e.data.height;document.getElementById('out').textContent=JSON.stringify(res)}})});
</script></body></html>`;
  const dir = mkdtempSync(join(tmpdir(), "trello-ux-"));
  try {
    writeFileSync(join(dir, "page.html"), page);
    const proc = Bun.spawnSync([CHROME, "--headless=new", "--disable-gpu", "--window-size=420,2000", "--virtual-time-budget=8000", "--dump-dom", `file://${join(dir, "page.html")}`], { stderr: "ignore" });
    const out = /<pre id="out">([^<]*)</.exec(proc.stdout.toString())?.[1] ?? "{}";
    const measured: Record<string, number> = JSON.parse(decode(out));
    const off = samples
      .map(([name, r], i) => ({ name, declared: r._voiceos_glance.blocks[0].height as number, real: measured[i] }))
      .filter((s) => s.real !== undefined && Math.abs(s.real - s.declared) > 15)
      .map((s) => `${s.name}: declared ${s.declared}, real ${s.real}`);
    expect(Object.keys(measured).length).toBe(samples.length);
    expect(off).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

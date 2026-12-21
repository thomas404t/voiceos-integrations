/**
 * The confirmation cards, checked against what VoiceOS actually does with them.
 *
 * The contract below was read out of the installed VoiceOS app
 * (/Applications/VoiceOS.app, Contents/Resources/app.asar):
 *
 * - out/renderer/assets/index-*.js and out/main/main.js define the same zod
 *   `uiBlockSchema` / `toolSchema` / `manifestSchema`. The main process runs
 *   `validateManifest()` at install: one invalid prop anywhere fails the whole
 *   integration. The objects are plain `z.object` (not strict), so unknown
 *   props are silently stripped. VIEW_SCHEMA below mirrors that schema; it is
 *   strict here on purpose, because a prop VoiceOS strips does nothing.
 * - Text templates: `resolveText` replaces /\{\{\s*([\w.]+)\s*\}\}/ with
 *   `toDisplayString(arg)`, and a missing/null argument becomes "" (never raw
 *   braces). Card `title` and action `label` are NOT templated.
 * - textField: `currentInputValue` shows the edit if there is one, otherwise
 *   the argument. `label` is drawn above the input (with " *" when
 *   `required`); without a label only the placeholder shows, and only while
 *   the field is empty.
 * - `required`: `unmetRequiredBinds` disables the confirm button while a
 *   required field's value trims to "". Nothing explains why.
 * - Edits: `buildUpdatedInput` sends only the keys the user touched, as
 *   strings (a cleared field is ""); the host merges them over the model's
 *   arguments (`resolveIntentConfirmation`: `{ ...args, ...edits }`).
 * - Actions: the first confirm item is drawn as the glass primary button and
 *   its `color` is ignored; `color` only tints the other buttons.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { MANIFEST_PATH } from "../scripts/build-manifest.ts";
import { C_DOCS, connect, id, makeTrello } from "./fake.ts";

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const tools: any[] = manifest.tools;
const confirmed = tools.filter((t) => t.confirmation);
const tool = (name: string) => tools.find((t) => t.name === name);

// ---------------------------------------------------------------- VoiceOS's schema (renderer + main process)

const color = z.enum(["default", "muted", "subtle", "accent", "success", "warning", "danger", "onAccent"]);
const space = z.enum(["none", "xs", "sm", "md", "lg", "xl"]);
const base = { id: z.string().optional(), visibleIf: z.string().optional() };
const block: z.ZodType<any> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ ...base, type: z.literal("stack"), direction: z.enum(["vertical", "horizontal"]).optional(), gap: space.optional(), align: z.enum(["start", "center", "end", "stretch"]).optional(), children: z.array(block) }).strict(),
    z.object({ ...base, type: z.literal("card"), title: z.string().optional(), icon: z.string().optional(), children: z.array(block), footer: z.array(block).optional() }).strict(),
    z.object({ ...base, type: z.literal("text"), text: z.string(), variant: z.enum(["title", "subtitle", "body", "caption", "mono"]).optional(), color: color.optional(), maxLines: z.number().int().positive().optional() }).strict(),
    z.object({ ...base, type: z.literal("markdown"), text: z.string() }).strict(),
    z.object({ ...base, type: z.literal("keyValue"), rows: z.array(z.object({ label: z.string(), value: z.string(), color: color.optional() }).strict()) }).strict(),
    z.object({ ...base, type: z.literal("badge"), text: z.string(), color: color.optional() }).strict(),
    z.object({ ...base, type: z.literal("divider") }).strict(),
    z.object({ ...base, type: z.literal("textField"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional(), placeholder: z.string().optional(), multiline: z.boolean().optional() }).strict(),
    z.object({ ...base, type: z.literal("select"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional(), options: z.array(z.object({ label: z.string(), value: z.string() }).strict()) }).strict(),
    z.object({ ...base, type: z.literal("toggle"), bind: z.string(), label: z.string().optional(), required: z.boolean().optional() }).strict(),
    z.object({
      ...base,
      type: z.literal("actions"),
      items: z.array(z.object({ label: z.string(), role: z.enum(["confirm", "cancel", "copy", "openUrl", "custom"]).optional(), value: z.string().optional(), actionId: z.string().optional(), icon: z.string().optional(), color: color.optional() }).strict()),
    }).strict(),
  ]),
);
const VIEW_SCHEMA = z.object({ schemaVersion: z.number().int().positive(), root: block }).strict();
const TOOL_SCHEMA = z.object({
  name: z.string().min(1).regex(/^[a-z][a-z0-9_]*$/),
  title: z.string().optional(),
  description: z.string().min(1),
  inputSchema: z.record(z.unknown()),
  uiCallable: z.boolean().optional(),
  disabled: z.boolean().optional(),
  disabledReason: z.string().trim().min(1).max(200).optional(),
  visibility: z.enum(["user", "agent"]).optional(),
  hidePermissionToggle: z.boolean().optional(),
  execution: z.object({ mode: z.enum(["sync", "background"]), estimatedDurationMs: z.number().int().positive().optional() }).optional(),
  confirmation: VIEW_SCHEMA.optional(),
}).strict();
const MANIFEST_SCHEMA = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9]+(\.[a-z0-9-]+)+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  name: z.string().min(1),
  summary: z.string().min(1).max(140),
  description: z.string().optional(),
  icon: z.string().optional(),
  supportedPlatforms: z.array(z.enum(["darwin", "win32"])).min(1).max(2).optional(),
  publisher: z.object({ id: z.string().min(1), name: z.string().min(1), url: z.string().url().optional(), verified: z.boolean().optional() }),
  runtime: z.object({ kind: z.literal("local-mcp"), command: z.string().min(1), args: z.array(z.string()).optional() }),
  permissions: z.array(z.object({ kind: z.literal("network"), domains: z.array(z.string().min(1)) })).optional(),
  preferences: z.array(z.object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
    title: z.string().min(1),
    description: z.string().optional(),
    type: z.enum(["text", "password", "boolean", "select", "number"]),
    required: z.boolean().optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    placeholder: z.string().optional(),
  }).strict()).optional(),
  tools: z.array(TOOL_SCHEMA).min(1),
}).strict();

// ---------------------------------------------------------------- VoiceOS's card logic, ported from the renderer

const BINDING = /\{\{\s*([\w.]+)\s*\}\}/g;
const display = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));
const resolveText = (text: string, args: Record<string, unknown>) => text.replace(BINDING, (_m, k) => display(args[k]));
const bindKey = (bind: string) => /^\{\{\s*([\w.]+)\s*\}\}$/.exec(bind.trim())?.[1] ?? (/^[\w.]+$/.test(bind.trim()) ? bind.trim() : null);
const valueOf = (bind: string, args: Record<string, unknown>, edits: Record<string, string>) => {
  const k = bindKey(bind);
  if (k && Object.hasOwn(edits, k)) return edits[k];
  return k ? display(args[k]) : "";
};
const nodes = (n: any): any[] => [n, ...[...(n.children ?? []), ...(n.footer ?? [])].flatMap(nodes)];
const cardOf = (name: string) => tool(name).confirmation.root;
/** What the user reads on the card: every text line and every field's current value, in order. */
const rendered = (name: string, args: Record<string, unknown>, edits: Record<string, string> = {}) => {
  const root = cardOf(name);
  const lines: string[] = [root.title];
  for (const n of nodes(root)) {
    if (n.type === "text") lines.push(resolveText(n.text, args));
    if (n.type === "textField" || n.type === "select") lines.push(valueOf(n.bind, args, edits) || `(${n.placeholder ?? ""})`);
    if (n.type === "keyValue" && (!n.visibleIf || resolveText(n.visibleIf, args))) for (const r of n.rows) lines.push(`${r.label}: ${resolveText(r.value, args)}`);
  }
  return lines;
};
/** The confirm button is disabled while a required field is blank (unmetRequiredBinds). */
const canConfirm = (name: string, args: Record<string, unknown>, edits: Record<string, string> = {}) =>
  nodes(cardOf(name)).filter((n) => n.required).every((n) => valueOf(n.bind, args, edits).trim() !== "");
/** What runs after the user approves: their edits (strings, "" when cleared) over the model's arguments. */
const approved = (args: Record<string, unknown>, edits: Record<string, string>) => ({ ...args, ...edits });

// ---------------------------------------------------------------- the cards are valid VoiceOS

test("the manifest passes VoiceOS's install-time schema (one bad prop would fail the whole integration)", () => {
  const r = MANIFEST_SCHEMA.safeParse(manifest);
  expect(r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)).toEqual([]);
});

test("every card node and prop is one VoiceOS knows; nothing is silently stripped", () => {
  for (const t of confirmed) {
    const r = VIEW_SCHEMA.safeParse(t.confirmation);
    expect(r.success ? [] : r.error.issues.map((i) => `${t.name}: ${i.path.join(".")}: ${i.message}`)).toEqual([]);
  }
});

test("no custom actions, canvas or widget blocks (crossFieldChecks rejects or reroutes them)", () => {
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root)) {
      expect(["canvas", "widget", "button"]).not.toContain(n.type);
      for (const i of n.items ?? []) expect(i.role).not.toBe("custom");
    }
  }
});

test("card titles and button labels have no {{arg}}: VoiceOS doesn't template them", () => {
  for (const t of confirmed) {
    const root = t.confirmation.root;
    expect(root.title ?? "").not.toMatch(BINDING);
    for (const n of nodes(root)) for (const i of n.items ?? []) expect(i.label).not.toMatch(BINDING);
  }
});

test("every bind is a sole {{arg}} of a string argument, so the edited string is the right type", () => {
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root).filter((x) => "bind" in x)) {
      const k = bindKey(n.bind);
      expect(k).not.toBeNull();
      expect(t.inputSchema.properties[k!]?.type).toBe("string");
    }
  }
});

test("no text line goes blank or dangles when only the required arguments are given (a missing arg renders as \"\")", () => {
  for (const t of confirmed) {
    const props = t.inputSchema.properties ?? {};
    const args = Object.fromEntries((t.inputSchema.required ?? []).map((k: string) => [k, props[k].enum?.[0] ?? `<${k}>`]));
    for (const n of nodes(t.confirmation.root).filter((x) => x.type === "text")) {
      const line = resolveText(n.text, args);
      expect(line.trim()).not.toBe("");
      expect(line).not.toMatch(/(^|\s)[·:]\s*$|^\s*[·:]/);
    }
  }
});

// ---------------------------------------------------------------- what the user sees

// Fixed: no textField has a `label`. VoiceOS shows the placeholder only while the field is
// empty, so a pre-filled field ("2026-11-24", "Launch tasks") has nothing saying what it is, and
// `required: true` draws its " *" only next to a label.
test("every input says what it is, even when pre-filled (a label, not only a placeholder)", () => {
  const unlabeled = confirmed.flatMap((t) => nodes(t.confirmation.root).filter((n) => "bind" in n && !n.label).map((n) => `${t.name}:${n.bind}`));
  expect(unlabeled).toEqual([]);
});

test("pre-filled, update_card's two fields each carry a label", () => {
  const fields = nodes(cardOf("update_card")).filter((n) => n.type === "textField");
  expect(fields.map((n) => n.label)).toEqual(["New name", "New description (replaces the current one)"]);
});

// Fixed: "Due (your local time)" was an editable field showing 2026-12-30T14:00, and "Assign to"
// an editable select showing "No one". Both are read-only rows now, and left out when not asked for.
test("create_card: a New card header, the due date read-only and readable, the assignee only when it's the user", () => {
  const args = { list_name: "To Do", board_name: "VoiceOS Test", name: "Book the venue" };
  expect(rendered("create_card", args)).toEqual(["New card", "In", "To Do · VoiceOS Test", "Book the venue", "(Optional)"]);
  expect(rendered("create_card", { ...args, due: "2026-12-30T14:00", due_label: "Wed, Dec 30, 2:00 PM CST", assign: "me" }).slice(5))
    .toEqual(["Due: Wed, Dec 30, 2:00 PM CST", "Assign to: You"]);
  for (const name of ["create_card", "update_card"]) {
    expect(nodes(cardOf(name)).filter((n) => "bind" in n).map((n) => bindKey(n.bind))).not.toContain("due");
    expect(nodes(cardOf(name)).filter((n) => "bind" in n).map((n) => bindKey(n.bind))).not.toContain("assign");
  }
});

test("update_card: the due date is read-only, and a description clear shows as \"will be cleared\"", () => {
  const args = { card_id: C_DOCS, card_name: "Write docs" };
  expect(rendered("update_card", { ...args, new_name: "Docs" })).toEqual(["Update card", "Write docs", "Blank fields stay as they are.", "Docs", "(Keep the current description)"]);
  expect(rendered("update_card", { ...args, clear_description: true, due: "none", due_label: "Removed" }).slice(5)).toEqual(["Description: Will be cleared", "Due: Removed"]);
  expect(JSON.stringify(cardOf("update_card"))).not.toMatch(/\bnone\b/);
});

// Fixed: the confirm button ignores `color` (only non-primary buttons are tinted), so
// Disconnect looks exactly like "Create card". The only way to flag danger is text.
test("destructive cards say so in colored text, since the confirm button's danger color isn't drawn", () => {
  for (const name of ["disconnect_account"]) {
    const warned = nodes(cardOf(name)).some((n) => (n.type === "text" || n.type === "badge") && (n.color === "danger" || n.color === "warning"));
    expect({ name, warned }).toEqual({ name, warned: true });
  }
});

// Fixed: one card's button said "Confirm" while every other card's named its action.
test("every confirm button names the action", () => {
  for (const t of confirmed) {
    const confirm = nodes(t.confirmation.root).flatMap((n) => n.items ?? []).find((i: any) => i.role === "confirm");
    expect({ tool: t.name, label: confirm.label }).not.toEqual({ tool: t.name, label: "Confirm" });
  }
});

test("create_list shows which board the list goes on; create_board shows the name and description", () => {
  expect(rendered("create_list", { board_name: "Home", name: "Someday" }).join(" | ")).toBe("New list | On board | Home | Someday");
  expect(rendered("create_board", { name: "Wedding" }).join(" | ")).toBe("New board | Wedding | (Optional)");
});

// ---------------------------------------------------------------- edits do what the placeholder promises

test("create_card: Confirm stays disabled while the name is blank", () => {
  const args = { list_id: "x", list_name: "To Do", board_name: "Launch", name: "Ship v1" };
  expect(canConfirm("create_card", args)).toBe(true);
  expect(canConfirm("create_card", args, { name: "   " })).toBe(false);
  expect(canConfirm("add_comment", { card_id: "x", card_name: "y", text: "hi" }, { text: "" })).toBe(false);
  expect(canConfirm("create_list", { board_name: "Launch", name: "Review" }, { name: " " })).toBe(false);
  expect(canConfirm("create_board", { name: "Wedding" }, { name: "" })).toBe(false);
  expect(canConfirm("create_board", { name: "Wedding" }, { description: "" })).toBe(true);
});

test("create_card: clearing the optional description creates a card without it", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { list_id: id("a", 1), list_name: "To Do", board_name: "Launch", name: "Ship v1", description: "Tag it" };
  const r = await call("create_card", approved(args, { description: "" }));
  expect(r.isError).toBe(false);
  expect(t.calls.at(-1)?.args).toEqual({ idList: id("a", 1), name: "Ship v1", pos: "bottom" });
});

test("create_card: a description the model left out and the user fills in is used", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { list_id: id("a", 1), list_name: "To Do", board_name: "Launch", name: "Ship v1" };
  const r = await call("create_card", approved(args, { description: "Tag it" }));
  expect(t.calls.at(-1)?.args).toMatchObject({ desc: "Tag it" });
  expect(r.isError).toBe(false);
});

test("update_card: \"blank keeps it\" holds for each field the user clears", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const before = { ...t.cards.find((c) => c.id === C_DOCS) };
  const args = { card_id: C_DOCS, card_name: "Write docs", new_name: "Write the docs", description: "Cover setup" };
  const r = await call("update_card", approved(args, { description: "" }));
  expect(r.isError).toBe(false);
  expect(r.changed).toEqual(["name"]);
  const after = t.cards.find((c) => c.id === C_DOCS);
  expect(after).toMatchObject({ name: "Write the docs", desc: before.desc, due: before.due });
});

// Fixed: typing "none" into the description field cleared the description.
test("update_card: no edit on the card can clear the description", async () => {
  const t = makeTrello();
  t.cards.find((c) => c.id === C_DOCS).desc = "Keep me";
  const { call } = await connect(t.execute);
  const args = { card_id: C_DOCS, card_name: "Write docs", new_name: "Docs" };
  await call("update_card", approved(args, { description: "" }));
  expect(t.cards.find((c) => c.id === C_DOCS).desc).toBe("Keep me");
  await call("update_card", approved({ card_id: C_DOCS, card_name: "Docs" }, { description: "none" }));
  expect(t.cards.find((c) => c.id === C_DOCS).desc).toBe("none");
});

test("update_card: clearing the only changed field lets the user approve a no-op, which then fails", async () => {
  // Pins today's behavior: the card can't know, so the server's "Nothing to change" comes after approval.
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const args = { card_id: C_DOCS, card_name: "Write docs", description: "Cover setup" };
  expect(canConfirm("update_card", args, { description: "" })).toBe(true);
  const r = await call("update_card", approved(args, { description: "" }));
  expect(r.isError).toBe(true);
  expect(r.error).toContain("Nothing to change");
  expect(t.writes()).toEqual([]);
});

test("update_card: a spoken-style due date is refused before anything changes", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const r = await call("update_card", { card_id: C_DOCS, card_name: "Write docs", new_name: "Renamed", due: "Friday", due_label: "Fri, Nov 20" });
  expect(r.isError).toBe(true);
  expect(r.error).toContain("YYYY-MM-DD");
  expect(t.writes()).toEqual([]); // the rename didn't half-happen either
});

test("create_list and create_board: the name the user types on the card is the one created", async () => {
  const t = makeTrello();
  const { call } = await connect(t.execute);
  const list = await call("create_list", approved({ board_name: "Launch", name: "Revew" }, { name: "Review" }));
  expect(list.list.name).toBe("Review");
  const board = await call("create_board", approved({ name: "Weding", description: "Plans" }, { name: "Wedding", description: "" }));
  expect(board.board.name).toBe("Wedding");
  expect(t.calls.find((c) => c.slug === "TRELLO_ADD_BOARDS")?.args).toEqual({ name: "Wedding" });
});

// ---------------------------------------------------------------- the card never says something the server doesn't do

test("no argument the server re-checks against Trello is editable on the card", () => {
  const rechecked = ["card_name", "list_name", "board_name"];
  for (const t of confirmed) {
    for (const n of nodes(t.confirmation.root).filter((x) => "bind" in x)) expect(rechecked).not.toContain(bindKey(n.bind));
  }
});

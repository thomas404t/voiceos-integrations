/**
 * Writes voiceos.integration.json: the integration's identity, plus every tool
 * as server.ts registers it (name, title, input schema), its short description
 * for the Actions panel, and the confirmation cards below for the tools that
 * change something.
 *
 *   bun scripts/build-manifest.ts
 *
 * Local tooling, not shipped. Run it after changing a tool or a card, then
 * Reload the integration in VoiceOS (it caches the manifest at install).
 * tests/manifest.test.ts fails when the manifest and server.ts drift apart.
 *
 * Confirmations are declarative "card"s, not HTML widgets: VoiceOS gives a
 * card's footer a real Cancel button, while a widget confirmation only gets a
 * floating Confirm. `{{arg}}` shows an argument; a textField's `bind` lets the
 * user edit it, and the edited value is what runs.
 */
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, VERSION } from "../server.ts";

export const MANIFEST_PATH = new URL("../voiceos.integration.json", import.meta.url);

// VoiceOS draws the confirm button as its own glass button and ignores `color`
// on it, so a destructive card says so in red text instead (warning()).
const actions = (confirm: string) => [
  { type: "actions", items: [{ label: "Cancel", role: "cancel" }, { label: confirm, role: "confirm" }] },
];
const title = (text: string) => ({ type: "text", text, variant: "title", maxLines: 2 });
const subtitle = (text: string) => ({ type: "text", text, variant: "subtitle", maxLines: 2 });
const caption = (text: string) => ({ type: "text", text, variant: "caption" });
const muted = (text: string) => ({ type: "text", text, color: "muted" });
const warning = (text: string) => ({ type: "text", text, color: "danger" });
/** A labeled input: VoiceOS hides the placeholder once the field has a value, so the label says what it is. */
const field = (bind: string, label: string, placeholder: string, extra: object = {}) => ({ type: "textField", bind: `{{${bind}}}`, label, placeholder, ...extra });
/** A read-only row, drawn only when the model passed `arg`. */
const shown = (arg: string, label: string, value = `{{${arg}}}`) => ({ type: "keyValue", visibleIf: `{{${arg}}}`, rows: [{ label, value }] });
const column = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "md", children });
/** Two lines that belong together (a label line over its value). */
const pair = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "xs", children });
const card = (cardTitle: string, children: object[], confirm: string) => ({
  type: "card",
  title: cardTitle,
  children: [column(...children)],
  footer: actions(confirm),
});

export const CONFIRMATIONS: Record<string, object> = {
  create_card: card(
    "New card",
    [
      pair(caption("In"), subtitle("{{list_name}} · {{board_name}}")),
      field("name", "Name", "Card name", { required: true }),
      field("description", "Description", "Optional", { multiline: true }),
      shown("due_label", "Due"),
      shown("assign", "Assign to", "You"),
    ],
    "Create card",
  ),
  update_card: card(
    "Update card",
    [
      title("{{card_name}}"),
      muted("Blank fields stay as they are."),
      field("new_name", "New name", "Keep the current name"),
      field("description", "New description (replaces the current one)", "Keep the current description", { multiline: true }),
      shown("clear_description", "Description", "Will be cleared"),
      shown("due_label", "Due"),
    ],
    "Save changes",
  ),
  add_comment: card(
    "Add comment",
    [pair(caption("On"), subtitle("{{card_name}}")), field("text", "Comment", "Write a comment", { multiline: true, required: true })],
    "Add comment",
  ),
  create_list: card(
    "New list",
    [pair(caption("On board"), subtitle("{{board_name}}")), field("name", "Name", "List name", { required: true })],
    "Create list",
  ),
  create_board: card(
    "New board",
    [
      field("name", "Name", "Board name", { required: true }),
      field("description", "Description", "Optional", { multiline: true }),
    ],
    "Create board",
  ),
  disconnect_account: card(
    "Disconnect Trello",
    [
      warning("VoiceOS will stop working with your Trello boards and cards."),
      muted("Nothing in Trello is changed. You can connect again any time."),
    ],
    "Disconnect",
  ),
};

/**
 * What the VoiceOS Actions panel shows for each tool: short and user-facing, at most 100 characters
 * (UIUC-25; CI fails a PR over that). The agent's routing instructions stay in server.ts's MCP descriptions.
 */
export const ACTION_DESCRIPTIONS: Record<string, string> = {
  list_cards: "See the cards on a Trello board, or in one of its lists",
  get_card: "Open a Trello card: its description, due date, checklists and latest comments",
  create_card: "Add a card to a list on one of your Trello boards",
  update_card: "Rename a Trello card, or change its description or due date",
  add_comment: "Comment on a Trello card",
  create_list: "Add a list to one of your Trello boards",
  create_board: "Create a new Trello board",
  connect_account: "Connect your Trello account to VoiceOS",
  connection_status: "Check whether your Trello account is connected",
  disconnect_account: "Disconnect your Trello account from VoiceOS",
};

export const BASE = {
  schemaVersion: 1,
  id: "com.voiceos.generated.trello-composio",
  version: VERSION,
  name: "Trello",
  summary: "Read and create Trello cards, comment on them, and add lists and boards by voice.",
  description:
    "VoiceOS integration for Trello, connected through Composio: connect or disconnect Trello by voice. List the cards in a list or on a board, and open a card's description, checklists and comments. Create cards, rename them or change their description and due date, comment on them, and create lists and boards. Every change shows a confirmation card first, with Cancel.",
  supportedPlatforms: ["darwin", "win32"],
  publisher: { id: "pub_user", name: "Made in VoiceOS" },
  runtime: { kind: "local-mcp", command: "/bin/zsh", args: ["run.sh"] },
  permissions: [{ kind: "network", domains: ["backend.composio.dev"] }],
  preferences: [
    {
      name: "COMPOSIO_API_KEY",
      title: "Composio API key",
      description: "API key from API Keys in your Composio dashboard at platform.composio.dev (Platform workspace, not For You).",
      type: "password",
      required: true,
    },
  ],
  icon: "icon.png",
};

/** The tools exactly as the server lists them over MCP. */
export async function listedTools(): Promise<any[]> {
  const never = async () => {
    throw new Error("not called while listing tools");
  };
  const server = createServer({ execute: never, request: never, userId: "voiceos-build" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "build-manifest", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

/** A manifest tool entry: the listed tool with its short description, minus JSON Schema's `$schema`, plus its confirmation card. */
export function manifestTool(tool: any) {
  const { $schema, ...inputSchema } = tool.inputSchema ?? {};
  const confirmation = CONFIRMATIONS[tool.name];
  const description = ACTION_DESCRIPTIONS[tool.name];
  if (!description) throw new Error(`No short action description for ${tool.name} in ACTION_DESCRIPTIONS`);
  return {
    name: tool.name,
    title: tool.title,
    description,
    inputSchema,
    ...(confirmation ? { confirmation: { schemaVersion: 1, root: confirmation } } : {}),
  };
}

export async function buildManifest() {
  const tools = await listedTools();
  const unknown = [...Object.keys(CONFIRMATIONS), ...Object.keys(ACTION_DESCRIPTIONS)].filter((n) => !tools.some((t) => t.name === n));
  if (unknown.length) throw new Error(`Confirmation cards or descriptions for tools the server doesn't register: ${unknown.join(", ")}`);
  return { ...BASE, tools: tools.map(manifestTool) };
}

if (import.meta.main) {
  const manifest = await buildManifest();
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Wrote ${manifest.tools.length} tools (${Object.keys(CONFIRMATIONS).length} with confirmation cards) to voiceos.integration.json`);
}

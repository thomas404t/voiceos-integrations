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
 * calendly.test.ts fails when the manifest and server.ts drift apart.
 *
 * Confirmations are declarative "card"s, not HTML widgets: VoiceOS gives a
 * card's footer a real Cancel button and runs the tool once it's approved.
 * `{{arg}}` shows an argument; a textField's `bind` lets the user edit it, and
 * the edited value is what runs.
 */
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const MANIFEST_PATH = new URL("../voiceos.integration.json", import.meta.url);
const DIR = new URL("..", import.meta.url).pathname;

// VoiceOS draws the confirm button as its own glass button and ignores `color`
// on it, so a destructive card says so in red text instead (warning()).
const actions = (cancel: string, confirm: string) => [
  { type: "actions", items: [{ label: cancel, role: "cancel" }, { label: confirm, role: "confirm" }] },
];
const title = (text: string) => ({ type: "text", text, variant: "title", maxLines: 2 });
const subtitle = (text: string) => ({ type: "text", text, variant: "subtitle", maxLines: 2 });
const muted = (text: string) => ({ type: "text", text, color: "muted" });
const warning = (text: string) => ({ type: "text", text, color: "danger" });
/** A labeled input: VoiceOS hides the placeholder once the field has a value, so the label says what it is. */
const field = (bind: string, label: string, placeholder: string, extra: object = {}) => ({ type: "textField", bind: `{{${bind}}}`, label, placeholder, ...extra });
const column = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "md", children });
/** Two lines that belong together (a title over its time). */
const pair = (...children: object[]) => ({ type: "stack", direction: "vertical", gap: "xs", children });
const card = (cardTitle: string, children: object[], cancel: string, confirm: string) => ({
  type: "card",
  title: cardTitle,
  children: [column(...children)],
  footer: actions(cancel, confirm),
});

export const CONFIRMATIONS: Record<string, object> = {
  // The confirm button says "Yes, cancel it" so it can't be mistaken for the card's own Cancel.
  cancel_event: card(
    "Cancel this meeting?",
    [
      pair(title("{{event_name}}"), subtitle("{{when}}")),
      warning("Calendly cancels it and emails the invitees. This can't be undone."),
      field("reason", "Reason (sent to the invitees)", "Optional", { multiline: true }),
    ],
    "Cancel",
    "Yes, cancel it",
  ),
  disconnect_account: card(
    "Disconnect Calendly",
    [
      warning("VoiceOS will stop working with your Calendly."),
      muted("Your meetings in Calendly don't change. You can connect again any time."),
    ],
    "Cancel",
    "Disconnect",
  ),
};

/**
 * What the VoiceOS Actions panel shows for each tool: short and user-facing, at most 100 characters
 * (UIUC-25; CI fails a PR over that). The agent's routing instructions stay in server.ts's MCP descriptions.
 */
export const ACTION_DESCRIPTIONS: Record<string, string> = {
  list_event_types: "See your Calendly event types and their booking links",
  list_events: "See your upcoming or past Calendly meetings and who's on them",
  get_event: "Open one Calendly meeting: time, location, invitees and their answers",
  list_invitees: "See everyone invited to a Calendly meeting",
  get_invitee: "See one invitee's details and answers on a Calendly meeting",
  cancel_event: "Cancel a Calendly meeting, with an optional reason",
  create_scheduling_link: "Create a single-use link someone can use to book time with you",
  connect_account: "Connect your Calendly account to VoiceOS",
  connection_status: "Check whether your Calendly account is connected",
  disconnect_account: "Disconnect your Calendly account from VoiceOS",
};

export const BASE = {
  schemaVersion: 1,
  id: "com.voiceos.generated.calendly",
  name: "Calendly",
  summary: "See your Calendly meetings, event types and invitees, cancel meetings and share booking links by voice.",
  description:
    "VoiceOS integration for Calendly, connected through Composio (OAuth2): connect or disconnect Calendly by voice, and Composio keeps the sign-in fresh. List upcoming or past meetings with every invitee, open a meeting or one invitee's details and answers, list your event types and their booking links, create single-use scheduling links, and cancel meetings with an optional reason. Cancelling and disconnecting show a confirmation card first, with Cancel.",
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

/** The tools exactly as the server lists them over MCP, and its version. */
export async function listedTools(): Promise<{ tools: any[]; version: string }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("COMPOSIO_")) env[k] = v;
  const transport = new StdioClientTransport({ command: process.execPath, args: ["server.ts"], cwd: DIR, env, stderr: "inherit" });
  const client = new Client({ name: "build-manifest", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    return { tools, version: client.getServerVersion()?.version ?? "" };
  } finally {
    await client.close();
  }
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
  const { tools, version } = await listedTools();
  const unknown = [...Object.keys(CONFIRMATIONS), ...Object.keys(ACTION_DESCRIPTIONS)].filter((n) => !tools.some((t) => t.name === n));
  if (unknown.length) throw new Error(`Confirmation cards or descriptions for tools the server doesn't register: ${unknown.join(", ")}`);
  const { schemaVersion, id, ...rest } = BASE;
  return { schemaVersion, id, version, ...rest, tools: tools.map(manifestTool) };
}

if (import.meta.main) {
  const manifest = await buildManifest();
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Wrote ${manifest.tools.length} tools (${Object.keys(CONFIRMATIONS).length} with confirmation cards) to voiceos.integration.json`);
}

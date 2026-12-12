// What waits for the server on a hook file or a tool's manifest: each thing in the file that runs a command or
// calls out, with its switch (waiting, on, off) and, while it waits, the line to run on the server. No page
// switches one: only `rpe allow` and `rpe deny` on the server do (plan §16, R-46). For an MCP server that
// signs in (`mcp.json`), shows its sign-in status, called origins, and Sign-in / Sign-out controls beside it.

import { useState } from "preact/hooks";
import type { ExternalEntry, SwitchEntry } from "../../../shared/api";
import { Badge, Banner } from "../../../frontend/components";
import { useApp } from "../../app";
import { replyOf } from "../../client";
import { useRead } from "../../reading";
import { McpSignInPanel, useMcpSignIn } from "../settings/mcp-signin";

/** Whether a file holds definitions that run a command or call out: a hook, rule, agent definition, tool manifest, or MCP server list. */
export function runsThings(path: string): boolean {
  return /(^|\/)(\.?(hooks|rules|agents))\//.test(path) || /(^|\/)\.tools\/[^/]*\.(json|ya?ml)$/.test(path) || /(^|\/)(hooks\.yml|mcp\.json)$/.test(path);
}

/** The switches the file's text names. */
export function switchesIn(text: string, all: readonly SwitchEntry[]): SwitchEntry[] {
  return all.filter((entry) => text.includes(entry.name));
}

const STATE_WORDS: Readonly<Record<SwitchEntry["state"], string>> = { waiting: "waiting for rpe allow", on: "on", off: "off" };

export function SwitchList(props: { entries: readonly SwitchEntry[] }) {
  if (props.entries.length === 0) return null;
  return (
    <div class="lre-stack" data-switches>
      <span class="rpe-caption">What runs or calls out from this file</span>
      <ul class="rpe-reports">
        {props.entries.map((entry) => (
          <li key={`${entry.user}-${entry.kind}-${entry.name}-${entry.what}`} data-switch={entry.name}>
            <code class="lre-id">{entry.name}</code> <Badge tone={entry.state === "waiting" ? "warn" : entry.state === "on" ? "pos" : undefined}>{STATE_WORDS[entry.state]}</Badge> <span class="rpe-meta">{entry.what}</span>
            {entry.state === "waiting" ? <code class="lre-id"> rpe allow {entry.name}</code> : null}
          </li>
        ))}
      </ul>
      <p class="rpe-meta">Only the command line on the server switches one on; no page can.</p>
    </div>
  );
}

/** The switch and MCP sign-in state of each thing in the open file that runs a command or calls out, read when opened and again after saving or signing in. */
export function Waiting(props: { path: string; text: string }) {
  const app = useApp();
  const on = runsThings(props.path);
  const [reload, setReload] = useState(0);
  const read = useRead(on ? async () => replyOf(await app.client.call("GET /api/v1/switches", {})).switches : null, [props.path, props.text, on, reload]);
  const external = useRead(on ? async () => replyOf(await app.client.call("GET /api/v1/external", {})).entries : null, [props.path, props.text, on, reload]);
  const mcpSignIn = useMcpSignIn(external.value, () => setReload((n) => n + 1));
  if (!on) return null;
  if (read.problem !== null) {
    return (
      <Banner tone="neg" icon="alert" title="What waits for the server could not be read">
        <span>{read.problem}</span>
      </Banner>
    );
  }
  const servers = (external.value ?? []).filter((entry): entry is ExternalEntry & { signIn: NonNullable<ExternalEntry["signIn"]> } => entry.kind === "mcp-server" && entry.signIn !== undefined && props.text.includes(entry.name));
  return (
    <div class="lre-stack">
      <SwitchList entries={switchesIn(props.text, read.value ?? [])} />
      {servers.map((server) => (
        <div key={server.name} class="lre-stack rpe-entry">
          <p class="rpe-line">
            <strong>{server.name}</strong> sign-in
          </p>
          <McpSignInPanel
            name={server.name}
            serverState={server.state}
            signIn={server.signIn}
            local={mcpSignIn.local(server.name)}
            onStart={() => mcpSignIn.onStart(server.name)}
            onPasteUrl={(url) => mcpSignIn.onPasteUrl(server.name, url)}
            onFinish={(flowId, url) => mcpSignIn.onFinish(server.name, flowId, url)}
            onCancel={(flowId) => mcpSignIn.onCancel(server.name, flowId)}
            onOut={() => mcpSignIn.onOut(server.name)}
            onRefresh={() => mcpSignIn.onRefresh()}
          />
        </div>
      ))}
    </div>
  );
}

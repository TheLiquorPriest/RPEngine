// What waits for the server (plan §16, R-46): anything that runs a command or calls out is switched on by the
// server's own command line and by no page. This lists each name, waiting, on or off, with what it runs or calls,
// since when, and the line to run on the server.

import type { ExternalEntry, SwitchEntry } from "../../../shared/api";
import { Badge, Section } from "../../../frontend/components";
import { wallTime as when } from "../usage/presentation";
import { allowCommand, type McpSignInActions, McpSignInPanel, NO_MCP_SIGNIN } from "./mcp-signin";

const STATE_WORDS: Readonly<Record<SwitchEntry["state"], string>> = { waiting: "waiting for you", on: "on", off: "off" };

/** The line to run on the server that moves a name to where it is not now. */
export function lineFor(s: SwitchEntry): string {
  const name = /\s/.test(s.name) ? `"${s.name}"` : s.name;
  return s.state === "on" ? `rpe deny ${name}` : allowCommand(s.name);
}

export interface WaitingSectionProps {
  switches: readonly SwitchEntry[] | null;
  problem: string | null;
  external?: readonly ExternalEntry[] | null;
  externalProblem?: string | null;
  mcpSignIn?: McpSignInActions | null;
}

export function WaitingSection(props: WaitingSectionProps) {
  const { switches, external, mcpSignIn } = props;
  const serverEntries = new Map<string, ExternalEntry>();
  for (const entry of external ?? []) {
    if (entry.kind === "mcp-server") serverEntries.set(entry.name, entry);
  }
  const serverNames = new Set((switches ?? []).filter((s) => s.kind === "mcp-server").map((s) => s.name));
  const shownInServer = (s: SwitchEntry): boolean => {
    if (s.kind !== "mcp-sign-in" || !serverNames.has(s.name)) return false;
    return serverEntries.get(s.name)?.signIn?.calls.some((call) => call.origin === s.what) ?? false;
  };
  const visible = switches === null ? null : switches.filter((s) => !shownInServer(s));

  return (
    <Section title="Anything that runs a command or calls out" id="waiting">
      <p class="rpe-line">A page cannot switch these on: only the server's own command line does, with the line shown under each.</p>
      {props.problem === null ? null : (
        <p class="rpe-line" data-waiting-problem>
          {props.problem}
        </p>
      )}
      {props.externalProblem === undefined || props.externalProblem === null ? null : (
        <p class="rpe-line" data-external-problem>
          {props.externalProblem}
        </p>
      )}
      {visible === null ? null : visible.length === 0 ? (
        <p class="lre-muted rpe-line">Nothing runs a command or calls out.</p>
      ) : (
        <ul class="rpe-plain lre-stack" data-switches>
          {[...visible]
            .sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting") || a.name.localeCompare(b.name))
            .map((s) => {
              const ext = s.kind === "mcp-server" ? serverEntries.get(s.name) : undefined;
              return (
                <li key={`${s.user}:${s.kind}:${s.name}:${s.what}`} class="lre-stack rpe-entry" data-switch={s.name}>
                  <p class="rpe-line">
                    <strong>{s.name}</strong> <Badge tone={s.state === "waiting" ? "warn" : s.state === "on" ? "pos" : undefined}>{STATE_WORDS[s.state]}</Badge>
                  </p>
                  <p class="rpe-meta">
                    {s.kind}: {s.what} · listed {when(s.listed)}
                    {s.changed === null ? "" : ` · last switched ${when(s.changed)}`}
                  </p>
                  {ext?.problem === undefined ? null : <p class="rpe-meta">{ext.problem}</p>}
                  <p class="rpe-meta">
                    On the server: <code>{lineFor(s)}</code>
                  </p>
                  {ext?.signIn === undefined ? null : (
                    <McpSignInPanel
                      name={s.name}
                      serverState={s.state}
                      signIn={ext.signIn}
                      local={mcpSignIn?.local(s.name) ?? NO_MCP_SIGNIN}
                      onStart={() => mcpSignIn?.onStart(s.name)}
                      onPasteUrl={(url) => mcpSignIn?.onPasteUrl(s.name, url)}
                      onFinish={(flowId, url) => mcpSignIn?.onFinish(s.name, flowId, url)}
                      onCancel={(flowId) => mcpSignIn?.onCancel(s.name, flowId)}
                      onOut={() => mcpSignIn?.onOut(s.name)}
                      onRefresh={() => mcpSignIn?.onRefresh()}
                    />
                  )}
                </li>
              );
            })}
        </ul>
      )}
    </Section>
  );
}

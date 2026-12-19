// MCP server sign-in panel and state controller (plan §16, 4.109): displays where a server's
// sign-in stands (`needed`, `signedIn`, `until`, `flow`, `ended`), each external origin its sign-in
// calls with that origin's own `mcp-sign-in` switch status, waiting origins (`waits`), and the
// owner's presses to Sign in (passing RPE's callback route when direct, never `listen: true`),
// paste a final browser URL, Cancel an open flow, or Sign out. Never stores or displays tokens.

import { useEffect, useRef, useState } from "preact/hooks";
import { Badge, Banner, Button } from "../../../frontend/components";
import type { ExternalEntry, ServerSignInStart, ServerSignInState, SwitchEntry } from "../../../shared/api";
import { EXTERNAL_SIGNIN_CALLBACK_PATH } from "../../../shared/external";
import { useApp } from "../../app";
import type { ClientState, RpeClient } from "../../client";
import { errorWords } from "../../words";
import { wallTime as when } from "../usage/presentation";

const SWITCH_STATE_WORDS: Readonly<Record<SwitchEntry["state"], string>> = { waiting: "waiting for you", on: "on", off: "off" };

/** The `rpe allow <name>` command line for a switch name. */
export function allowCommand(name: string): string {
  return `rpe allow ${/\s/.test(name) ? `"${name}"` : name}`;
}

export interface McpSignInCalls {
  read(name: string): Promise<ServerSignInState>;
  start(name: string, redirect?: string): Promise<ServerSignInStart>;
  finishUrl(name: string, flow: string, url: string): Promise<ServerSignInState>;
  cancel(name: string, flow: string): Promise<void>;
  out(name: string): Promise<void>;
}

export function mcpSignInCalls(client: Pick<RpeClient, "call">): McpSignInCalls {
  return {
    read: (name) => client.call("GET /api/v1/external/servers/:name/signin", { name }),
    start: (name, redirect) => client.call("POST /api/v1/external/servers/:name/signin", { name }, { body: redirect === undefined ? {} : { redirect } }),
    finishUrl: (name, flow, url) => client.call("POST /api/v1/external/servers/:name/signin/finish", { name }, { body: { flow, url } }),
    cancel: (name, flow) => client.call("POST /api/v1/external/servers/:name/signin/cancel", { name }, { body: { flow } }),
    out: (name) => client.call("DELETE /api/v1/external/servers/:name/signin", { name }),
  };
}

/** RPE's own OAuth 2.1 callback URL when the browser reaches RPE directly; undefined on relay so pasted URL is used. */
export function mcpSignInRedirect(state: ClientState): string | undefined {
  return state.phase === "direct" ? new URL(EXTERNAL_SIGNIN_CALLBACK_PATH, state.address).href : undefined;
}

export interface McpSignInLocal {
  flow: Extract<ServerSignInStart, { flow: string }> | null;
  waits: readonly string[] | null;
  pasteUrl: string;
  busy: boolean;
  problem: string | null;
  overrides?: ServerSignInState;
}

export const NO_MCP_SIGNIN: McpSignInLocal = { flow: null, waits: null, pasteUrl: "", busy: false, problem: null };

export interface McpSignInSteps {
  start(name: string, was: McpSignInLocal, redirect?: string): Promise<McpSignInLocal>;
  finishUrl(name: string, flowId: string, was: McpSignInLocal, url: string): Promise<McpSignInLocal>;
  cancel(name: string, flowId: string, was: McpSignInLocal): Promise<McpSignInLocal>;
  out(name: string, was: McpSignInLocal): Promise<McpSignInLocal>;
}

export function mcpSignInSteps(calls: McpSignInCalls): McpSignInSteps {
  const failed = (was: McpSignInLocal, error: unknown): McpSignInLocal => ({ ...was, busy: false, problem: errorWords(error) });
  return {
    async start(name, was, redirect) {
      try {
        const started = await calls.start(name, redirect);
        if ("signedIn" in started) {
          const state = await calls.read(name).catch(() => undefined);
          return { ...NO_MCP_SIGNIN, ...(state === undefined ? {} : { overrides: state }) };
        }
        if ("waits" in started) {
          const state = await calls.read(name).catch(() => undefined);
          return { ...was, flow: null, waits: started.waits, busy: false, problem: null, ...(state === undefined ? {} : { overrides: state }) };
        }
        return { flow: started, waits: null, pasteUrl: "", busy: false, problem: null };
      } catch (error) {
        return failed(was, error);
      }
    },
    async finishUrl(name, flowId, was, url) {
      try {
        const state = await calls.finishUrl(name, flowId, url);
        return {
          flow: state.signedIn || state.flow !== flowId ? null : was.flow,
          waits: null,
          pasteUrl: state.signedIn ? "" : was.pasteUrl,
          busy: false,
          problem: state.signedIn ? null : (state.ended ?? "The sign-in did not finish."),
          overrides: state,
        };
      } catch (error) {
        return failed(was, error);
      }
    },
    async cancel(name, flowId, was) {
      try {
        await calls.cancel(name, flowId);
        const state = await calls.read(name).catch(() => undefined);
        return { ...NO_MCP_SIGNIN, ...(state === undefined ? {} : { overrides: state }) };
      } catch (error) {
        return failed(was, error);
      }
    },
    async out(name, was) {
      try {
        await calls.out(name);
        const state = await calls.read(name).catch(() => undefined);
        return { ...NO_MCP_SIGNIN, ...(state === undefined ? {} : { overrides: state }) };
      } catch (error) {
        return failed(was, error);
      }
    },
  };
}

export interface McpSignInActions {
  local(name: string): McpSignInLocal;
  onStart(name: string): void;
  onPasteUrl(name: string, url: string): void;
  onFinish(name: string, flowId: string, url: string): void;
  onCancel(name: string, flowId: string): void;
  onOut(name: string): void;
  onRefresh(): void;
}

const POLL_MS = 1500;

/**
 * Interactive controller for MCP server sign-ins on Settings and Files pages: tracks per-server
 * open flows, pasted URLs, waiting origins, and polls open flows until browser callback finishes.
 */
export function useMcpSignIn(entries: readonly ExternalEntry[] | null, onReload: () => void): McpSignInActions {
  const app = useApp();
  const calls = mcpSignInCalls(app.client);
  const steps = mcpSignInSteps(calls);
  const [byServer, setByServer] = useState<ReadonlyMap<string, McpSignInLocal>>(new Map());
  const byServerRef = useRef(byServer);
  byServerRef.current = byServer;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (entries === null) return;
    setByServer((prev) => {
      let changed = false;
      const next = new Map<string, McpSignInLocal>();
      for (const [name, local] of prev) {
        if (local.overrides !== undefined) {
          const { overrides: _drop, ...rest } = local;
          next.set(name, rest);
          changed = true;
        } else {
          next.set(name, local);
        }
      }
      return changed ? next : prev;
    });
  }, [entries]);

  const setOne = (name: string, next: McpSignInLocal): void => {
    if (!alive.current) return;
    setByServer((prev) => new Map(prev).set(name, next));
  };
  const current = (name: string): McpSignInLocal => byServerRef.current.get(name) ?? NO_MCP_SIGNIN;

  // Poll any server with an open flow so a completed browser callback updates the page automatically.
  const openServers = (entries ?? [])
    .filter((e) => e.kind === "mcp-server" && (current(e.name).flow !== null || e.signIn?.flow !== null))
    .map((e) => e.name);
  const openKey = openServers.join("\0");

  useEffect(() => {
    if (openServers.length === 0) return;
    let handle: unknown = null;
    let stopped = false;
    const poll = async (): Promise<void> => {
      let changed = false;
      for (const name of openServers) {
        if (stopped) return;
        const state = await calls.read(name).catch(() => null);
        if (stopped || state === null) continue;
        const prev = current(name);
        if (state.flow === null && (prev.flow !== null || state.signedIn || state.ended !== null)) {
          setOne(name, { ...NO_MCP_SIGNIN, overrides: state, problem: !state.signedIn && state.ended !== null ? state.ended : null });
          changed = true;
        }
      }
      if (changed) onReload();
      else if (!stopped) handle = app.timers.setTimeout(() => void poll(), POLL_MS);
    };
    handle = app.timers.setTimeout(() => void poll(), POLL_MS);
    const onFocus = (): void => void poll();
    globalThis.window?.addEventListener?.("focus", onFocus);
    return () => {
      stopped = true;
      app.timers.clearTimeout(handle);
      globalThis.window?.removeEventListener?.("focus", onFocus);
    };
  }, [openKey]);

  return {
    local: (name) => byServer.get(name) ?? NO_MCP_SIGNIN,
    onStart(name) {
      const prev = current(name);
      setOne(name, { ...prev, busy: true, problem: null });
      const redirect = mcpSignInRedirect(app.client.state.get());
      void steps.start(name, prev, redirect).then((next) => {
        setOne(name, next);
        onReload();
      });
    },
    onPasteUrl(name, pasteUrl) {
      setOne(name, { ...current(name), pasteUrl });
    },
    onFinish(name, flowId, url) {
      const prev = current(name);
      setOne(name, { ...prev, busy: true, problem: null });
      void steps.finishUrl(name, flowId, prev, url).then((next) => {
        setOne(name, next);
        if (next.overrides?.signedIn || next.flow === null) onReload();
      });
    },
    onCancel(name, flowId) {
      const prev = current(name);
      setOne(name, { ...prev, busy: true, problem: null });
      void steps.cancel(name, flowId, prev).then((next) => {
        setOne(name, next);
        onReload();
      });
    },
    onOut(name) {
      const prev = current(name);
      setOne(name, { ...prev, busy: true, problem: null });
      void steps.out(name, prev).then((next) => {
        setOne(name, next);
        onReload();
      });
    },
    onRefresh() {
      onReload();
    },
  };
}

export interface McpSignInPanelProps {
  name: string;
  serverState: SwitchEntry["state"];
  signIn: ServerSignInState;
  local?: McpSignInLocal;
  onStart(): void;
  onPasteUrl(url: string): void;
  onFinish(flowId: string, url: string): void;
  onCancel(flowId: string): void;
  onOut(): void;
  onRefresh(): void;
}

/** Sign-in status, per-origin switch list, and Sign-in / Paste-URL / Cancel / Sign-out controls for one MCP server. */
export function McpSignInPanel(props: McpSignInPanelProps) {
  const local = props.local ?? NO_MCP_SIGNIN;
  const state = local.overrides ?? props.signIn;
  const openFlow = local.flow;
  const flowId = openFlow?.flow ?? state.flow;
  const waits = local.waits;
  const busy = local.busy;
  const problem = local.problem;
  const allowLine = allowCommand(props.name);

  return (
    <div class="lre-stack" data-mcp-signin={props.name}>
      <p class="rpe-line" data-mcp-signin-state={props.name}>
        {state.signedIn ? (
          <>
            <Badge tone="pos">signed in</Badge> {state.until === null ? "Signed in." : `Until ${when(state.until)}; RPH renews it when a call needs it.`}
          </>
        ) : flowId !== null ? (
          <>
            <Badge tone="warn">sign-in open</Badge> Open the sign-in address or paste the final address from your browser.
          </>
        ) : state.needed ? (
          <>
            <Badge tone="warn">sign-in needed</Badge> This server asked for a sign-in.
          </>
        ) : (
          <>
            <Badge>not signed in</Badge> Not signed in yet.
          </>
        )}
      </p>
      {state.ended !== null && !state.signedIn ? (
        <p class="rpe-meta" data-mcp-signin-ended={props.name}>
          {state.ended}
        </p>
      ) : null}
      {state.calls.length === 0 ? null : (
        <div class="lre-stack" data-mcp-signin-calls={props.name}>
          <span class="rpe-meta">Origins this sign-in calls:</span>
          <ul class="rpe-plain lre-stack">
            {state.calls.map((call) => (
              <li key={call.origin} class="rpe-meta" data-mcp-signin-origin={call.origin}>
                mcp-sign-in: <code>{call.origin}</code>{" "}
                <Badge tone={call.state === "waiting" ? "warn" : call.state === "on" ? "pos" : undefined}>{SWITCH_STATE_WORDS[call.state]}</Badge>
                {call.state === "on" ? null : (
                  <>
                    {" "}
                    · On the server: <code>{allowLine}</code>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {waits === null || waits.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="Sign-in waits for origins to be allowed">
          <span data-mcp-signin-waits={props.name}>
            Nothing was sent to: {waits.join(", ")}. Run <code>{allowLine}</code> on the server, then press Sign in again.
          </span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="warn" icon="alert" title="Sign-in did not finish">
          <span>{problem}</span>
        </Banner>
      )}
      {props.serverState === "on" ? null : (
        <p class="rpe-meta" data-mcp-signin-locked={props.name}>
          Nothing calls out until this server is allowed on the server: run <code>{allowLine}</code> first.
        </p>
      )}
      {flowId === null ? (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" busy={busy} disabled={busy || props.serverState !== "on"} onClick={props.onStart}>
            {state.signedIn ? "Sign in again" : "Sign in"}
          </Button>
          {state.signedIn ? (
            <Button size="sm" variant="ghost" busy={busy} disabled={busy} onClick={props.onOut}>
              Sign out
            </Button>
          ) : null}
          {props.serverState !== "on" || waits !== null ? (
            <Button size="sm" variant="ghost" onClick={props.onRefresh}>
              Refresh
            </Button>
          ) : null}
        </div>
      ) : (
        <div class="lre-stack" data-mcp-signin-flow={props.name}>
          {openFlow === null ? null : (
            <>
              <p class="rpe-line">
                Open this address and sign in:{" "}
                <a href={openFlow.url} target="_blank" rel="noreferrer noopener">
                  {openFlow.url}
                </a>
              </p>
              <p class="rpe-meta">
                {openFlow.redirect.includes(EXTERNAL_SIGNIN_CALLBACK_PATH)
                  ? "Your browser will come back to RPE to finish. If it cannot reach that address directly, paste the final address from your browser's address bar below."
                  : `After signing in, your browser will end at ${openFlow.redirect}. Copy that whole address from your browser's address bar and paste it below.`}
              </p>
            </>
          )}
          <label class="lre-field">
            <span>Paste the final address from your browser</span>
            <input
              class="lre-input"
              name="url"
              type="text"
              value={local.pasteUrl}
              placeholder="https://..."
              autoComplete="off"
              autoCapitalize="off"
              spellcheck={false}
              onInput={(event) => props.onPasteUrl((event.currentTarget as HTMLInputElement).value)}
            />
          </label>
          <div class="lre-inline rpe-wrap">
            <Button size="sm" busy={busy} disabled={busy || local.pasteUrl.trim() === ""} onClick={() => props.onFinish(flowId, local.pasteUrl.trim())}>
              Finish signing in
            </Button>
            <Button size="sm" variant="ghost" busy={busy} disabled={busy} onClick={() => props.onCancel(flowId)}>
              Cancel
            </Button>
            <Button size="sm" variant="ghost" onClick={props.onRefresh}>
              Refresh
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

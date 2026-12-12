// MCP server sign-in UI (4.109): WaitingSection renders sign-in state, per-origin mcp-sign-in
// switches, waiting-origins notices (`waits`), Sign-in / Paste-URL / Cancel / Sign-out presses,
// and never exposes tokens, secrets, or codes.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { ExternalEntry, ServerSignInState, SwitchEntry } from "../../src/shared/api";
import { EXTERNAL_SIGNIN_CALLBACK_PATH } from "../../src/shared/external";
import { mcpSignInCalls, McpSignInPanel, mcpSignInRedirect, mcpSignInSteps, NO_MCP_SIGNIN } from "../../src/ui/pages/settings/mcp-signin";
import { WaitingSection } from "../../src/ui/pages/settings/waiting";
import { askingClient, settle } from "./asking";
import { banners, elements, expand, press, textOf } from "./vnodes";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const SERVER_SWITCH: SwitchEntry = {
  user: "user-owner",
  name: "vault",
  kind: "mcp-server",
  what: "https://vault.example/mcp",
  state: "on",
  listed: NOW,
  changed: NOW,
};

const ORIGIN_SWITCH: SwitchEntry = {
  user: "user-owner",
  name: "vault",
  kind: "mcp-sign-in",
  what: "https://auth.example",
  state: "waiting",
  listed: NOW,
  changed: null,
};

const SIGN_IN_STATE: ServerSignInState = {
  needed: true,
  signedIn: false,
  until: null,
  flow: null,
  ended: null,
  calls: [{ origin: "https://auth.example", state: "waiting" }],
};

const SERVER_ENTRY: ExternalEntry = {
  kind: "mcp-server",
  name: "vault",
  runs: "https://vault.example/mcp",
  path: ".tools/mcp.json",
  level: "global",
  state: "on",
  signIn: SIGN_IN_STATE,
};

describe("MCP server sign-in UI", () => {
  test("WaitingSection shows sign-in status, per-origin mcp-sign-in switch beside the server, and locks Sign in until the server switch is on", () => {
    const waitingServer = expand(
      h(WaitingSection, {
        switches: [{ ...SERVER_SWITCH, state: "waiting", changed: null }],
        problem: null,
        external: [{ ...SERVER_ENTRY, state: "waiting", signIn: { ...SIGN_IN_STATE, calls: [] } }],
      }),
    );
    const waitingText = textOf(waitingServer);
    expect(waitingText).toContain("vault");
    expect(waitingText).toContain("sign-in needed");
    expect(waitingText).toContain("Nothing calls out until this server is allowed on the server: run rpe allow vault first.");
    const disabledSignIn = elements(waitingServer).find((e) => e.type === "button" && textOf(e.props.children) === "Sign in");
    expect(disabledSignIn?.props.disabled).toBe(true);

    // Once server is on and auth origin is discovered as waiting: origin is shown beside the server (not duplicated as a separate entry).
    const withCalls = expand(
      h(WaitingSection, {
        switches: [SERVER_SWITCH, ORIGIN_SWITCH],
        problem: null,
        external: [SERVER_ENTRY],
      }),
    );
    const callsText = textOf(withCalls);
    expect(callsText).toContain("Origins this sign-in calls:");
    expect(callsText).toContain("mcp-sign-in: https://auth.example");
    expect(callsText).toContain("waiting for you");
    expect(callsText).toContain("rpe allow vault");
    expect(elements(withCalls).filter((e) => e.props["data-switch"] === "vault")).toHaveLength(1);
    const enabledSignIn = elements(withCalls).find((e) => e.type === "button" && textOf(e.props.children) === "Sign in");
    expect(enabledSignIn?.props.disabled).toBe(false);
  });

  test("mcpSignInSteps handles waits, direct redirect start, pasted-URL finish, cancel, and sign-out", async () => {
    const { client, asked } = askingClient();
    const calls = mcpSignInCalls(client);
    const steps = mcpSignInSteps(calls);

    expect(mcpSignInRedirect({ phase: "direct", address: "https://rpe.example" })).toBe(`https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}`);
    expect(mcpSignInRedirect({ phase: "relay", why: "behind firewall" })).toBeUndefined();

    // 1. Start returns waits when an OAuth origin switch is not on.
    const waitsStart = steps.start("vault", NO_MCP_SIGNIN, `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}`);
    asked.at(-1)?.answer({ waits: ["https://auth.example"] });
    await settle();
    asked.at(-1)?.answer(SIGN_IN_STATE);
    const withWaits = await waitsStart;
    expect(withWaits.waits).toEqual(["https://auth.example"]);

    const waitsTree = expand(
      h(McpSignInPanel, {
        name: "vault",
        serverState: "on",
        signIn: SIGN_IN_STATE,
        local: withWaits,
        onStart: () => undefined,
        onPasteUrl: () => undefined,
        onFinish: () => undefined,
        onCancel: () => undefined,
        onOut: () => undefined,
        onRefresh: () => undefined,
      }),
    );
    expect(banners(waitsTree).map((b) => b.text)).toContain("Sign-in waits for origins to be allowedNothing was sent to: https://auth.example. Run rpe allow vault on the server, then press Sign in again.");

    // 2. Start returns an open flow; panel renders link, paste input, Finish and Cancel buttons.
    const flowStart = steps.start("vault", withWaits, `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}`);
    const startReq = asked.at(-1)!;
    expect(startReq.body).toEqual({ redirect: `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    startReq.answer({ flow: "flow-1", url: "https://auth.example/authorize?state=s1", redirect: `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    const withFlow = await flowStart;
    expect(withFlow.flow?.flow).toBe("flow-1");

    const events: unknown[] = [];
    const flowTree = expand(
      h(McpSignInPanel, {
        name: "vault",
        serverState: "on",
        signIn: { ...SIGN_IN_STATE, calls: [{ origin: "https://auth.example", state: "on" }] },
        local: { ...withFlow, pasteUrl: `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}?code=c1&state=s1` },
        onStart: () => events.push("start"),
        onPasteUrl: (url) => events.push({ paste: url }),
        onFinish: (flowId, url) => events.push({ finish: flowId, url }),
        onCancel: (flowId) => events.push({ cancel: flowId }),
        onOut: () => events.push("out"),
        onRefresh: () => events.push("refresh"),
      }),
    );
    expect(textOf(flowTree)).toContain("https://auth.example/authorize?state=s1");
    press(flowTree, "Finish signing in");
    press(flowTree, "Cancel");
    expect(events).toEqual([
      { finish: "flow-1", url: `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}?code=c1&state=s1` },
      { cancel: "flow-1" },
    ]);

    // 3. Finish with pasted URL completes sign-in and clears pasted URL & flow.
    const finished = steps.finishUrl("vault", "flow-1", withFlow, `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}?code=c1&state=s1`);
    const finishReq = asked.at(-1)!;
    expect(finishReq.key).toBe("POST /api/v1/external/servers/:name/signin/finish");
    expect(finishReq.body).toEqual({ flow: "flow-1", url: `https://rpe.example${EXTERNAL_SIGNIN_CALLBACK_PATH}?code=c1&state=s1` });
    finishReq.answer({ needed: false, signedIn: true, until: NOW + 3_600_000, flow: null, ended: null, calls: [{ origin: "https://auth.example", state: "on" }] });
    const signedIn = await finished;
    expect(signedIn.flow).toBeNull();
    expect(signedIn.pasteUrl).toBe("");
    expect(signedIn.overrides?.signedIn).toBe(true);

    // Signed-in panel shows Sign in again + Sign out, and zero tokens.
    const signedInTree = expand(
      h(McpSignInPanel, {
        name: "vault",
        serverState: "on",
        signIn: signedIn.overrides!,
        local: signedIn,
        onStart: () => events.push("start"),
        onPasteUrl: () => undefined,
        onFinish: () => undefined,
        onCancel: () => undefined,
        onOut: () => events.push("out"),
        onRefresh: () => undefined,
      }),
    );
    expect(textOf(signedInTree)).toContain("signed in Until");
    press(signedInTree, "Sign out");
    expect(events.at(-1)).toBe("out");

    // 4. Sign out calls DELETE and reads updated state.
    const outDone = steps.out("vault", signedIn);
    expect(asked.at(-1)?.key).toBe("DELETE /api/v1/external/servers/:name/signin");
    asked.at(-1)?.answer(undefined);
    await settle();
    asked.at(-1)?.answer({ ...SIGN_IN_STATE, calls: [{ origin: "https://auth.example", state: "on" }] });
    const afterOut = await outDone;
    expect(afterOut.overrides?.signedIn).toBe(false);
  });
});

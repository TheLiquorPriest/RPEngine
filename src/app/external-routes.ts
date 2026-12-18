// External tools and MCP server sign-in routes (plan §16, 4.109): lists what the user's files
// name that runs a command or calls out (`Harness.external.list`), exposes MCP server sign-in state
// and user-driven Start / Finish / Cancel / Sign-out actions (`Harness.external.signIn`), and serves
// RPE's own OAuth 2.1 browser callback route so same-origin and private-server browser redirects
// complete without a machine loopback listener. Tokens and client secrets stay in RPH's secrets
// document (`SecretsFile`) and never reach a response, page view, log line, or file tree.

import type { Log } from "rp-harness/contracts";
import type { ExternalApi, ExternalEntry, Scope, ServerSignInStart, ServerSignInState } from "./host-contracts";
import { EXTERNAL_SIGNIN_CALLBACK_PATH } from "../shared/external";
import { layerLevel } from "./live";
import { type Exactly, type Holds, type Infer, rawRoute, route, RouteError, shape } from "./routes";

export const EXTERNAL_PATH = "/api/v1/external";
export const EXTERNAL_SERVER_SIGNIN_PATH = "/api/v1/external/servers/:name/signin";
export const EXTERNAL_SERVER_SIGNIN_FINISH_PATH = "/api/v1/external/servers/:name/signin/finish";
export const EXTERNAL_SERVER_SIGNIN_CANCEL_PATH = "/api/v1/external/servers/:name/signin/cancel";
export { EXTERNAL_SIGNIN_CALLBACK_PATH };

const T = shape.text();
const opt = shape.optional;
const switchState = shape.oneOf("on", "waiting", "off");

const serverSignInState = shape.named(
  "ServerSignInState",
  "Where signing in to an MCP server stands: whether a sign-in is needed, whether signed in, until when tokens hold, any open flow, why the last flow ended without signing in, and each origin its sign-in calls with that origin's switch state.",
  shape.object({
    needed: shape.yesNo(),
    signedIn: shape.yesNo(),
    until: shape.nullable(shape.number()),
    flow: shape.nullable(T),
    ended: shape.nullable(T),
    calls: shape.list(shape.object({ origin: T, state: switchState })),
  }),
);

const serverSignInStart = shape.named(
  "ServerSignInStart",
  "What starting an MCP server sign-in came to: renewed at once, waiting on origins whose mcp-sign-in switch is not on, or an open flow with the authorization address to open and the redirect URI.",
  shape.union(
    shape.object({ signedIn: shape.literal(true) }),
    shape.object({ waits: shape.list(T) }),
    shape.object({ flow: T, url: T, redirect: T }),
  ),
);

const externalEntry = shape.named(
  "ExternalEntry",
  "One thing a scope's files name that runs a command or calls out: a rule's command, a command or HTTP tool, an MCP server, a sign-in origin it calls, a hook, or code mode.",
  shape.object({
    kind: shape.oneOf("hook", "rule-command", "command-tool", "mcp-server", "http-tool", "mcp-sign-in", "code-mode"),
    name: T,
    runs: T,
    path: T,
    level: layerLevel,
    state: switchState,
    problem: opt(T),
    signIn: opt(serverSignInState),
  }),
);

const externalShown = shape.named(
  "ExternalShown",
  "Everything the user's files name that runs a command or calls out, with where each MCP server's sign-in stands.",
  shape.object({
    entries: shape.field(shape.list(externalEntry), "Each external entry listed by RPH for the scope."),
  }),
);

type ServerSignInStateMirrored = Holds<Exactly<Infer<typeof serverSignInState>, ServerSignInState>>;
type ServerSignInStartMirrored = Holds<Exactly<Infer<typeof serverSignInStart>, ServerSignInStart>>;
type ExternalEntryMirrored = Holds<Exactly<Infer<typeof externalEntry>, ExternalEntry>>;

export type ExternalShown = Infer<typeof externalShown>;

export interface ExternalRoutesDeps {
  readonly external: ExternalApi;
  readonly owner: () => string;
  readonly scope: (user: string, chat: string | null) => Scope;
  readonly log: Log;
}

interface OpenFlow {
  readonly user: string;
  readonly server: string;
  readonly flow: string;
}

const CALLBACK_POLICY = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'; script-src 'none'; object-src 'none'; base-uri 'none'",
} as const;

function escapedHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function callbackHtml(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapedHtml(title)}</title></head><body><h1>${escapedHtml(title)}</h1><p>${escapedHtml(body)}</p></body></html>`;
  return new Response(html, { status, headers: CALLBACK_POLICY });
}

function stripSecretsFromMessage(message: string, code: string | null): string {
  if (code !== null && code.length >= 4) return message.split(code).join("[code]");
  return message;
}

/** Validates an explicit redirect URL so it points strictly to RPE's own callback route. */
function validatedRedirect(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new RouteError(400, "The redirect address is not a valid URL.");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.pathname !== EXTERNAL_SIGNIN_CALLBACK_PATH || parsed.search !== "" || parsed.hash !== "") {
    throw new RouteError(400, `The redirect address must be an http or https URL ending in ${EXTERNAL_SIGNIN_CALLBACK_PATH}.`);
  }
  return parsed.href;
}

async function runExternal<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof RouteError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("There is no server named ") ? 404 : 400;
    throw new RouteError(status, message);
  }
}

export function externalRoutes(deps: ExternalRoutesDeps) {
  /** Maps OAuth `state` parameter -> open RPH sign-in flow so the browser callback route can finish it. */
  const flowsByState = new Map<string, OpenFlow>();

  const dropServerFlows = (user: string, server: string): void => {
    for (const [state, entry] of flowsByState) {
      if (entry.user === user && entry.server === server) flowsByState.delete(state);
    }
  };

  const dropFlow = (flow: string): void => {
    for (const [state, entry] of flowsByState) {
      if (entry.flow === flow) flowsByState.delete(state);
    }
  };

  return [
    route({
      method: "GET",
      path: EXTERNAL_PATH,
      access: "page",
      group: "service",
      does: "Lists everything the user's files name that runs a command or calls out, including MCP server sign-in states and per-origin switches.",
      query: { chat: opt(shape.text({ blank: false }), "Optional chat id; when absent, reads the user's shared levels.") },
      reply: externalShown,
      handle: async ({ query }) => {
        const user = deps.owner();
        const entries = await runExternal(() => deps.external.list(deps.scope(user, query.chat ?? null)));
        return { entries };
      },
    }),
    route({
      method: "GET",
      path: EXTERNAL_SERVER_SIGNIN_PATH,
      access: "page",
      group: "service",
      does: "Where an MCP server's sign-in stands: whether needed, signed in, until when, open flow, last failure, and called origins.",
      reply: serverSignInState,
      handle: async ({ params }) => {
        const user = deps.owner();
        return await runExternal(() => deps.external.signIn(user).state(params.name));
      },
    }),
    route({
      method: "POST",
      path: EXTERNAL_SERVER_SIGNIN_PATH,
      access: "page",
      group: "service",
      does: "Starts or renews an MCP server's sign-in (never opening a harness localhost listener): returns signedIn, waiting origins, or an authorization flow URL.",
      body: shape.object({
        redirect: opt(shape.text({ blank: false }), "RPE's callback URL for the browser's return; omitted when the browser ends at a pasted address."),
      }),
      reply: serverSignInStart,
      handle: async ({ params, body }) => {
        const user = deps.owner();
        const redirect = body.redirect !== undefined ? validatedRedirect(body.redirect) : undefined;
        dropServerFlows(user, params.name);
        // Never pass `listen: true`: RPE handles browser redirects through its own callback route or pasted URLs.
        const started = await runExternal(() => deps.external.signIn(user).start(params.name, redirect !== undefined ? { redirect } : {}));
        if ("flow" in started) {
          const oauthState = new URL(started.url).searchParams.get("state");
          if (oauthState !== null && oauthState !== "") flowsByState.set(oauthState, { user, server: params.name, flow: started.flow });
        }
        return started;
      },
    }),
    route({
      method: "POST",
      path: EXTERNAL_SERVER_SIGNIN_FINISH_PATH,
      access: "page",
      group: "service",
      does: "Finishes an open MCP server sign-in flow with the final browser redirect URL (or code and state), storing tokens only in the secrets file.",
      body: shape.union(
        shape.object({ flow: shape.text({ blank: false }), url: shape.text({ blank: false }) }),
        shape.object({ flow: shape.text({ blank: false }), code: shape.text({ blank: false }), state: shape.text({ blank: false }), iss: opt(shape.text({ blank: false })) }),
      ),
      reply: serverSignInState,
      handle: async ({ params, body }) => {
        const user = deps.owner();
        const answer = "url" in body ? { url: body.url } : { code: body.code, state: body.state, ...(body.iss !== undefined ? { iss: body.iss } : {}) };
        try {
          const state = await deps.external.signIn(user).finish(body.flow, answer);
          dropFlow(body.flow);
          return state;
        } catch (error) {
          const current = await deps.external.signIn(user).state(params.name).catch(() => null);
          if (current === null || current.flow !== body.flow) dropFlow(body.flow);
          const message = stripSecretsFromMessage(error instanceof Error ? error.message : String(error), "code" in body ? body.code : null);
          throw new RouteError(400, message);
        }
      },
    }),
    route({
      method: "POST",
      path: EXTERNAL_SERVER_SIGNIN_CANCEL_PATH,
      access: "page",
      group: "service",
      does: "Cancels an open MCP server sign-in flow.",
      body: shape.object({ flow: shape.text({ blank: false }) }),
      reply: shape.nothing(),
      handle: async ({ body }) => {
        const user = deps.owner();
        dropFlow(body.flow);
        await runExternal(() => deps.external.signIn(user).cancel(body.flow));
      },
    }),
    route({
      method: "DELETE",
      path: EXTERNAL_SERVER_SIGNIN_PATH,
      access: "page",
      group: "service",
      does: "Signs out of an MCP server, forgetting its stored tokens and registered client.",
      reply: shape.nothing(),
      handle: async ({ params }) => {
        const user = deps.owner();
        dropServerFlows(user, params.name);
        await runExternal(() => deps.external.signIn(user).out(params.name));
      },
    }),
    rawRoute({
      method: "GET",
      path: EXTERNAL_SIGNIN_CALLBACK_PATH,
      access: "public",
      group: "service",
      does: "Receives an MCP server OAuth 2.1 browser redirect, completes the sign-in with the authorization code and state, and returns a completion page.",
      answers: "an HTML completion page stating whether signing in to the MCP server succeeded or why it did not, with no tokens or codes",
      raw: async (request) => {
        const params = new URL(request.url).searchParams;
        const oauthState = params.get("state");
        const open = oauthState !== null && oauthState !== "" ? flowsByState.get(oauthState) : undefined;
        if (oauthState === null || open === undefined) {
          return callbackHtml("Sign-in not open", "This sign-in is no longer open or its state is missing. Return to RPE and start the sign-in again.", 400);
        }
        // Single-use: remove before completing so a reload cannot replay the callback.
        flowsByState.delete(oauthState);
        const oauthError = params.get("error");
        if (oauthError !== null && oauthError !== "") {
          await deps.external.signIn(open.user).cancel(open.flow).catch(() => undefined);
          const description = params.get("error_description");
          const details = description !== null && description.trim() !== "" ? description : oauthError;
          return callbackHtml(`Sign-in to ${open.server} did not finish`, `The authorization server said: ${details}. You can close this window and return to RPE.`, 200);
        }
        const code = params.get("code");
        if (code === null || code.trim() === "") {
          await deps.external.signIn(open.user).cancel(open.flow).catch(() => undefined);
          return callbackHtml(`Sign-in to ${open.server} did not finish`, "The authorization response did not include a code. Return to RPE and start the sign-in again.", 400);
        }
        const iss = params.get("iss");
        try {
          const result = await deps.external.signIn(open.user).finish(open.flow, {
            code,
            state: oauthState,
            ...(iss !== null && iss !== "" ? { iss } : {}),
          });
          if (result.signedIn) {
            return callbackHtml(`Signed in to ${open.server}`, "You can close this window and return to RPE.", 200);
          }
          return callbackHtml(`Sign-in to ${open.server} did not finish`, result.ended ?? "The sign-in did not complete. Return to RPE and try again.", 400);
        } catch (error) {
          const safe = stripSecretsFromMessage(error instanceof Error ? error.message : String(error), code);
          deps.log.warn("An MCP server sign-in callback did not finish.", { server: open.server, error: safe });
          return callbackHtml(`Sign-in to ${open.server} did not finish`, `${safe} You can close this window and return to RPE.`, 400);
        }
      },
    }),
  ] as const;
}

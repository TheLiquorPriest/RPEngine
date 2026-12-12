// End-to-end MCP server sign-in over RPE's routes and browser callback (4.109), against a local
// scripted HTTP MCP server and a separate-origin OAuth 2.1 authorization server:
// 1. Unallowed server / OAuth origins make zero outbound network calls and report `waits`.
// 2. Once allowed on the server (`rpe allow`), sign-in completes both via RPE's HTTP callback route
//    (`code` + `state` + `iss`) AND via a pasted redirect URL (`{ url }`), never opening a listener.
// 3. Sign-out clears tokens, and zero tokens, secrets, or raw codes appear in route responses,
//    logs, or the agents' file tree (`SecretsFile` alone holds them).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { App, RunningServer } from "../../src/app";
import { compose } from "../../src/app/compose";
import { runCli } from "../../src/app/cli";
import type { ExternalShown, ServerSignInStart, ServerSignInState } from "../../src/shared/api";
import { EXTERNAL_SIGNIN_CALLBACK_PATH } from "../../src/shared/external";
import { bearer, type Bed, cliIo, makeBed, makeKey, OWNER, writeConfig } from "./helpers";

const ACCESS_TOKEN = "fixture-mcp-access-token-8421";
const REFRESH_TOKEN = "fixture-mcp-refresh-token-3197";
const CLIENT_SECRET = "fixture-mcp-client-secret-6504";
const AUTH_CODE = "fixture-auth-code-7732";

async function allFilesIn(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await allFilesIn(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

describe("MCP server sign-in routes and callback", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;
  let pageHeaders: Record<string, string>;
  let servers: Server<undefined>[] = [];
  let mcpAsked: string[] = [];
  let authAsked: string[] = [];
  let mcpUrl = "";
  let authOrigin = "";
  let tokenCount = 0;

  async function rpe(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
    const io = cliIo();
    const code = await runCli([...argv, "--data", bed.paths.root], io, { version: "1.0.0" });
    return { code, out: io.outs.join("\n"), err: io.errs.join("\n") };
  }

  async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${server.url}${path}`, {
      method,
      headers: { ...pageHeaders, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: (text === "" ? undefined : JSON.parse(text)) as T };
  }

  beforeEach(async () => {
    servers = [];
    mcpAsked = [];
    authAsked = [];
    tokenCount = 0;

    const authServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        authAsked.push(url.pathname);
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          return Response.json({
            issuer: authOrigin,
            authorization_endpoint: `${authOrigin}/authorize`,
            token_endpoint: `${authOrigin}/token`,
            registration_endpoint: `${authOrigin}/register`,
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
          });
        }
        if (url.pathname === "/register") {
          const payload = (await req.json()) as Record<string, unknown>;
          return Response.json({ client_id: "fixture-client", client_secret: CLIENT_SECRET, ...payload }, { status: 201 });
        }
        if (url.pathname === "/authorize") {
          const redirectUri = url.searchParams.get("redirect_uri") ?? "http://127.0.0.1/callback";
          const state = url.searchParams.get("state") ?? "";
          const back = new URL(redirectUri);
          back.searchParams.set("code", `${AUTH_CODE}-${++tokenCount}`);
          back.searchParams.set("state", state);
          back.searchParams.set("iss", authOrigin);
          return Response.redirect(back.href, 302);
        }
        if (url.pathname === "/token") {
          return Response.json({
            access_token: `${ACCESS_TOKEN}-${tokenCount}`,
            refresh_token: `${REFRESH_TOKEN}-${tokenCount}`,
            token_type: "Bearer",
            expires_in: 3600,
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    servers.push(authServer);
    authOrigin = `http://localhost:${authServer.port}`;

    const mcpServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        mcpAsked.push(url.pathname);
        if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
          return Response.json({ resource: `${url.origin}/mcp`, authorization_servers: [authOrigin] });
        }
        if (req.headers.get("authorization") !== `Bearer ${ACCESS_TOKEN}-${tokenCount}`) {
          return new Response(null, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
        }
        return new Response(null, { status: 200 });
      },
    });
    servers.push(mcpServer);
    mcpUrl = `http://localhost:${mcpServer.port}/mcp`;

    bed = await makeBed();
    await mkdir(bed.paths.root, { recursive: true });
    await writeConfig(bed.paths, { lumiverse: { url: null, user: OWNER } });
    const composition = compose({
      fetch: async () => {
        throw new Error("no lumiverse in test");
      },
      open: () => {
        throw new Error("no lumiverse socket in test");
      },
      sleep: async () => undefined,
      seat: false,
      resumeOnStart: false,
    });
    app = await bed.open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
    // Put an MCP server that signs in at the global level of the agents' file tree.
    await mkdir(join(bed.paths.files, ".tools"), { recursive: true });
    await writeFile(join(bed.paths.files, ".tools/mcp.json"), JSON.stringify({ mcpServers: { vault: { url: mcpUrl } } }, null, 2));
    server = await app.start();
    pageHeaders = bearer(await makeKey(app, "web"));
  });

  afterEach(async () => {
    for (const s of servers) s.stop(true);
    servers = [];
    await bed.remove();
  });

  test("unallowed server and OAuth origins make zero outbound calls and report waits; callback and pasted URL both complete sign-in with zero token exposure", async () => {
    const responses: string[] = [];

    // 1. Before allowing the server: external listing marks it waiting and starting sign-in makes ZERO outbound calls.
    const listedBefore = await api<ExternalShown>("GET", "/api/v1/external");
    responses.push(JSON.stringify(listedBefore.body));
    expect(listedBefore.status).toBe(200);
    const vaultBefore = listedBefore.body.entries.find((e) => e.kind === "mcp-server" && e.name === "vault");
    expect(vaultBefore).toMatchObject({ kind: "mcp-server", name: "vault", runs: mcpUrl, state: "waiting", signIn: { signedIn: false, flow: null, calls: [] } });

    const refusedUnallowed = await api<{ error: string }>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    responses.push(JSON.stringify(refusedUnallowed.body));
    expect(refusedUnallowed.status).toBe(400);
    expect(refusedUnallowed.body.error).toContain("not switched on");
    expect(mcpAsked).toEqual([]);
    expect(authAsked).toEqual([]);

    // 2. Allow the MCP server, then start sign-in: discovery discovers authOrigin, sees mcp-sign-in is waiting, makes ZERO calls to authOrigin, and surfaces `waits`.
    expect((await rpe("allow", "vault")).code).toBe(0);
    const waitingOrigins = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    responses.push(JSON.stringify(waitingOrigins.body));
    expect(waitingOrigins.status).toBe(200);
    expect(waitingOrigins.body).toEqual({ waits: [authOrigin] });
    expect(authAsked).toEqual([]);

    const stateWaiting = await api<ServerSignInState>("GET", "/api/v1/external/servers/vault/signin");
    responses.push(JSON.stringify(stateWaiting.body));
    expect(stateWaiting.body.calls).toEqual([{ origin: authOrigin, state: "waiting" }]);

    // 3. Allow the mcp-sign-in origin on the server (`rpe allow vault`), then start sign-in with RPE's callback URL.
    expect((await rpe("allow", "vault")).code).toBe(0);
    const started = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    responses.push(JSON.stringify(started.body));
    expect(started.status).toBe(200);
    if (!("flow" in started.body)) throw new Error(`Expected open flow, got ${JSON.stringify(started.body)}`);
    expect(started.body.redirect).toBe(`${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}`);
    const authUrl = new URL(started.body.url);
    expect(authUrl.origin).toBe(authOrigin);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}`);

    // Follow the authorization endpoint to get the 302 redirect back to RPE's callback route (no machine listener!).
    const authRedirect = await fetch(authUrl.href, { redirect: "manual" });
    expect(authRedirect.status).toBe(302);
    const callbackLocation = authRedirect.headers.get("location")!;
    expect(new URL(callbackLocation).origin).toBe(new URL(server.url).origin);
    expect(new URL(callbackLocation).pathname).toBe(EXTERNAL_SIGNIN_CALLBACK_PATH);

    const callbackPage = await fetch(callbackLocation);
    const callbackHtml = await callbackPage.text();
    responses.push(callbackHtml);
    expect(callbackPage.status).toBe(200);
    expect(callbackPage.headers.get("content-type")).toContain("text/html");
    expect(callbackHtml).toContain("Signed in to vault");

    // Replaying the callback URL is rejected as single-use.
    const replay = await fetch(callbackLocation);
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain("Sign-in not open");

    const afterCallback = await api<ExternalShown>("GET", "/api/v1/external");
    responses.push(JSON.stringify(afterCallback.body));
    expect(afterCallback.body.entries.find((e) => e.kind === "mcp-server" && e.name === "vault")?.signIn).toMatchObject({
      signedIn: true,
      needed: false,
      flow: null,
      calls: [{ origin: authOrigin, state: "on" }],
    });

    // Verify secrets.json holds the token.
    const secretsText = await readFile(bed.paths.secrets, "utf8");
    expect(secretsText).toContain(`${ACCESS_TOKEN}-1`);
    expect(secretsText).toContain(`${REFRESH_TOKEN}-1`);

    // 4. Sign out clears tokens from secrets.json and state becomes signedIn: false.
    const signedOut = await api<undefined>("DELETE", "/api/v1/external/servers/vault/signin");
    expect(signedOut.status).toBe(204);
    const stateAfterOut = await api<ServerSignInState>("GET", "/api/v1/external/servers/vault/signin");
    responses.push(JSON.stringify(stateAfterOut.body));
    expect(stateAfterOut.body.signedIn).toBe(false);
    expect(await readFile(bed.paths.secrets, "utf8")).not.toContain(`${ACCESS_TOKEN}-1`);

    // 5. Pasted-URL completion (`{ url }`) without a reachable callback redirect works end-to-end.
    const startedPaste = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", {});
    responses.push(JSON.stringify(startedPaste.body));
    expect(startedPaste.status).toBe(200);
    if (!("flow" in startedPaste.body)) throw new Error(`Expected open flow, got ${JSON.stringify(startedPaste.body)}`);
    expect(startedPaste.body.redirect).toBe("http://127.0.0.1/callback");

    const pasteRedirect = await fetch(startedPaste.body.url, { redirect: "manual" });
    const finalUrl = pasteRedirect.headers.get("location")!;
    const finishedPaste = await api<ServerSignInState>("POST", "/api/v1/external/servers/vault/signin/finish", { flow: startedPaste.body.flow, url: finalUrl });
    responses.push(JSON.stringify(finishedPaste.body));
    expect(finishedPaste.status).toBe(200);
    expect(finishedPaste.body.signedIn).toBe(true);
    expect(finishedPaste.body.flow).toBeNull();
    expect(await readFile(bed.paths.secrets, "utf8")).toContain(`${ACCESS_TOKEN}-2`);

    // 6. Calling start while signed in refreshes tokens immediately (`{ signedIn: true }`).
    const refreshed = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    responses.push(JSON.stringify(refreshed.body));
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toEqual({ signedIn: true });

    // Sign out again, then verify Cancel flow and callback error path.
    expect((await api<undefined>("DELETE", "/api/v1/external/servers/vault/signin")).status).toBe(204);
    const startedCancel = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    if (!("flow" in startedCancel.body)) throw new Error(`Expected open flow, got ${JSON.stringify(startedCancel.body)}`);
    const cancelled = await api<undefined>("POST", "/api/v1/external/servers/vault/signin/cancel", { flow: startedCancel.body.flow });
    expect(cancelled.status).toBe(204);
    const afterCancel = await api<ServerSignInState>("GET", "/api/v1/external/servers/vault/signin");
    responses.push(JSON.stringify(afterCancel.body));
    expect(afterCancel.body.flow).toBeNull();
    expect(afterCancel.body.ended).toBe("The sign-in was cancelled.");

    const startedErr = await api<ServerSignInStart>("POST", "/api/v1/external/servers/vault/signin", { redirect: `${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}` });
    if (!("flow" in startedErr.body)) throw new Error("Expected open flow");
    const errState = new URL(startedErr.body.url).searchParams.get("state")!;
    const errPage = await fetch(`${server.url}${EXTERNAL_SIGNIN_CALLBACK_PATH}?error=access_denied&error_description=User+denied+access&state=${encodeURIComponent(errState)}`);
    const errHtml = await errPage.text();
    responses.push(errHtml);
    expect(errPage.status).toBe(200);
    expect(errHtml).toContain("Sign-in to vault did not finish");
    expect(errHtml).toContain("User denied access");

    // 7. Zero token/secret/code exposure across all API responses, logs, and the agents' file tree.
    const treeFiles = await allFilesIn(bed.paths.files);
    const treeContents = await Promise.all(treeFiles.map((f) => readFile(f, "utf8")));
    const surfaces = [...responses, ...bed.logs, ...treeContents].join("\n");
    for (const secret of [ACCESS_TOKEN, REFRESH_TOKEN, CLIENT_SECRET, AUTH_CODE]) {
      expect(surfaces).not.toContain(secret);
    }
  });

  test("rejects an invalid redirect URL that does not point to RPE's callback path", async () => {
    expect((await rpe("allow", "vault")).code).toBe(0);
    const bad = await api<{ error: string }>("POST", "/api/v1/external/servers/vault/signin", { redirect: "https://evil.example/steal" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain(EXTERNAL_SIGNIN_CALLBACK_PATH);
    expect(mcpAsked).toEqual([]);
    expect(authAsked).toEqual([]);
  });
});

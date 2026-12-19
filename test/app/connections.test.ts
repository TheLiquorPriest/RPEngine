// Connections: the model layer's two documents kept exactly as it gives them, each user's under his
// own name, where the plan puts them (the connections, with their headers' names, in the global config;
// every key, sign-in and header value in the secrets file and nowhere else); documents written before,
// which name no user, moved under the install's user at the first start; a file written the earlier
// way, with the headers' values kept apart, read in the form the layer moves at its next save; the
// user's own lines in the global config kept as they wrote them; and routes that add, change, list
// and remove a connection for the owner without ever giving a key back. The route tests start the
// server in-process on a free loopback port.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OAuthCredential, ProviderAuthInteraction, ProviderStreams } from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { YAML } from "bun";
import { modelsApi, resolveConnectionSecret } from "../../src/turn/rph/models-api";
import type { App, ConnectionShown, ConnectionsShown, RunningServer } from "../../src/app";
import type { SignInStart, SignInState } from "../../src/shared/api";
import { connectionRoutes, prepareDataFolder } from "../../src/app";
import { walk } from "../../src/app/archive";
import { bearer, type Bed, makeBed, makeKey, NO_TAG_CHECKS, OWNER } from "./helpers";

const KEY = "sk-invented-key-0123456789abcdef";
const HEADER_VALUE = "proxy-secret-value-fedcba9876543210";
/** The owner's scope, as the model layer gives it; and a user this RPE does not belong to. */
const MINE = { user: OWNER };
const OTHER = "user-tamsin";

const FLOOR = { id: "floor", name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", effort: "high", limits: { "deepseek-v4-flash": { contextWindow: 128_000 } } };
const LOCAL = { id: "local", name: "Local server", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:1234/v1", reported: { "local-model": { maxTokens: 4096 } } };
const SIGNINS = { anthropic: { type: "oauth", access: "invented-access", refresh: "invented-refresh", expires: 1 } };
// As the layer gives them (RPH `src/model/book.ts`): a connection's headers by name alone, their values with the secrets by the connection's id. The contract's document types do not say so yet.
const DOC = { v: 1, default: "floor", connections: [{ ...FLOOR, headers: ["X-Proxy-Token", "X-Dropped"] }, LOCAL] };
const SECRETS = { v: 1, keys: { floor: KEY }, headers: { floor: { "X-Proxy-Token": HEADER_VALUE } }, signins: SIGNINS };

/** Every file of the tree agents see, as text. */
async function treeText(app: App): Promise<string> {
  const files = await walk(app.paths.files);
  return (await Promise.all(files.map((f) => readFile(join(app.paths.files, f.path), "utf8")))).join("\n");
}

/** The connection routes as the composition mounts them: over a layer, for the user the app's config names. */
function routesOf(app: App) {
  return connectionRoutes(modelsApi(app), NO_TAG_CHECKS, () => app.config.lumiverse.user ?? "", app.log);
}

describe("connections", () => {
  let bed: Bed;
  let app: App;

  beforeEach(async () => {
    bed = await makeBed();
    app = await bed.open({ areas: [{ name: "connections", mount: (a) => a.routes.add("connections", routesOf(a)) }] });
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("each document is given back exactly as the layer gave it: the connections, with their headers' names, in the global config; keys, sign-ins and header values in the secrets file alone", async () => {
    await app.models.saveSecrets(MINE, SECRETS);
    await app.models.saveConnections(MINE, DOC);
    expect(await app.models.loadConnections(MINE)).toEqual(DOC);
    expect(await app.models.loadSecrets(MINE)).toEqual(SECRETS);
    const global = await readFile(app.paths.globalConfig, "utf8");
    for (const kept of ["Floor model", "deepseek-v4-flash", "X-Proxy-Token"]) expect(global).toContain(kept);
    const tree = await treeText(app);
    for (const secret of [KEY, HEADER_VALUE, "invented-refresh"]) expect(tree).not.toContain(secret);
    const secrets = await readFile(app.paths.secrets, "utf8");
    for (const secret of [KEY, HEADER_VALUE, "invented-refresh"]) expect(secrets).toContain(secret);
    expect(statSync(app.paths.secrets).mode & 0o777).toBe(0o600);
    expect(statSync(app.paths.root).mode & 0o777).toBe(0o700);
  });

  test("a file written the earlier way gives the headers' values back in the connections, and once the layer has saved, none are left in the old place", async () => {
    // The earlier way: the connections without their headers, and the values apart, by connection id.
    await writeFile(app.paths.globalConfig, YAML.stringify({ models: { v: 1, default: "floor", connections: [FLOOR, LOCAL] } }, null, 2));
    await writeFile(app.paths.secrets, JSON.stringify({ v: 1, parts: { models: { v: 1, keys: { floor: KEY }, signins: SIGNINS }, headers: { floor: { "X-Proxy-Token": HEADER_VALUE, "X-Dropped": null } } } }));
    expect(await app.models.loadConnections(MINE)).toEqual({ v: 1, default: "floor", connections: [{ ...FLOOR, headers: { "X-Proxy-Token": HEADER_VALUE, "X-Dropped": null } }, LOCAL] });
    // The layer's next save moves them: its secrets first, the values with them, then the connections with the names alone.
    await app.models.saveSecrets(MINE, SECRETS);
    await app.models.saveConnections(MINE, DOC);
    expect(await app.models.loadConnections(MINE)).toEqual(DOC);
    expect(await app.models.loadSecrets(MINE)).toEqual(SECRETS);
    expect(Object.keys(JSON.parse(await readFile(app.paths.secrets, "utf8")).parts)).toEqual(["models"]);
    expect(await treeText(app)).not.toContain(HEADER_VALUE);
  });

  test("the user's own lines in the global config are kept as they wrote them", async () => {
    const mine = ["# My global settings.", "off:", "  - WORLD.md", "", "# The connections, kept by RPE:", "models:", "  # an old note under the block", "  v: 1", "  connections: []", "", "# How much history the prompt keeps.", "history:", "  keep: 40", ""].join("\n");
    await Bun.write(app.paths.globalConfig, mine);
    await app.models.saveConnections(MINE, DOC);
    await app.models.saveConnections(MINE, { ...DOC, default: "local" });
    const lines = (await readFile(app.paths.globalConfig, "utf8")).split("\n");
    expect(lines.slice(0, 5)).toEqual(["# My global settings.", "off:", "  - WORLD.md", "", "# The connections, kept by RPE:"]);
    expect(lines.slice(-5)).toEqual(["", "# How much history the prompt keeps.", "history:", "  keep: 40", ""]);
    const read = YAML.parse(lines.join("\n")) as Record<string, unknown>;
    expect(read.off).toEqual(["WORLD.md"]);
    expect(read.history).toEqual({ keep: 40 });
    expect(await app.models.loadConnections(MINE)).toEqual({ ...DOC, default: "local" });
  });

  test("a connection saved for one user is not listed for another, and its key is not given for another", async () => {
    const layer = modelsApi(app), otherLayer = modelsApi(app);
    const storedKey = async (user: string, id: string) =>
      (await app.models.loadSecrets({ user }) as typeof SECRETS | null)?.keys[id as keyof typeof SECRETS.keys] ?? null;
    const mine = await layer.save(OWNER, { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, KEY);
    expect((await otherLayer.list(OTHER)).connections).toEqual([]);
    expect(await storedKey(OTHER, mine.id)).toBeNull();
    const theirs = await otherLayer.save(OTHER, { name: "Local server", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:1234/v1" });
    expect([(await layer.list(OWNER)).connections.map((c) => c.id), (await otherLayer.list(OTHER)).connections.map((c) => c.id)]).toEqual([[mine.id], [theirs.id]]);
    expect([await storedKey(OWNER, mine.id), await storedKey(OTHER, mine.id)]).toEqual([KEY, null]);
    // Each one's document stands under his own name in the global config.
    const global = YAML.parse(await readFile(app.paths.globalConfig, "utf8")) as { models: Record<string, typeof DOC> };
    expect(Object.fromEntries(Object.entries(global.models).map(([user, doc]) => [user, doc.connections.map((c) => c.id)]))).toEqual({ [OWNER]: [mine.id], [OTHER]: [theirs.id] });
  });

  test("today's documents, which name no user, stand under the install's user after the first start, and nothing is left outside him", async () => {
    const fresh = await makeBed();
    try {
      await prepareDataFolder(fresh.paths);
      // As a build before this one left them: the connections document itself under `models`, the secrets document itself in its part, and the headers' values the earlier way.
      const earlier = { floor: { "X-Proxy-Token": HEADER_VALUE, "X-Dropped": null } };
      const older = { v: 1, default: "floor", connections: [FLOOR, LOCAL] };
      await writeFile(fresh.paths.globalConfig, YAML.stringify({ history: { keep: 40 }, models: older }, null, 2));
      await writeFile(fresh.paths.secrets, JSON.stringify({ v: 1, parts: { models: { v: 1, keys: { floor: KEY }, signins: SIGNINS }, headers: earlier, lumiverse: { token: "invented-session" } } }));
      const opened = await fresh.open();
      expect(YAML.parse(await readFile(fresh.paths.globalConfig, "utf8"))).toEqual({ history: { keep: 40 }, models: { [OWNER]: older } });
      expect(JSON.parse(await readFile(fresh.paths.secrets, "utf8")).parts).toEqual({ models: { [OWNER]: { v: 1, keys: { floor: KEY }, signins: SIGNINS } }, headers: { [OWNER]: earlier }, lumiverse: { token: "invented-session" } });
      // His, as the layer reads them; nobody else's.
      expect(await opened.models.loadConnections(MINE)).toEqual({ ...older, connections: [{ ...FLOOR, headers: earlier.floor }, LOCAL] });
      expect(await opened.models.loadSecrets(MINE)).toEqual({ v: 1, keys: { floor: KEY }, signins: SIGNINS });
      expect([await opened.models.loadConnections({ user: OTHER }), await opened.models.loadSecrets({ user: OTHER })]).toEqual([null, null]);
    } finally {
      await fresh.remove();
    }
  });

  describe("the routes", () => {
    let server: RunningServer;
    let page: Record<string, string>;

    beforeEach(async () => {
      server = await app.start();
      page = { ...bearer(await makeKey(app, "web")), "content-type": "application/json" };
    });

    test("add, change, list and remove a connection, and never give a key back, nor any of it", async () => {
      const added = await fetch(`${server.url}/api/v1/connections`, { method: "POST", headers: page, body: JSON.stringify({ connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-flash" }, key: KEY }) });
      expect(added.status).toBe(200);
      const addedText = await added.text();
      expect(addedText).not.toContain(KEY.slice(-4));
      const view = JSON.parse(addedText) as { id: string; key: { set: boolean; waiting: boolean } };
      expect(view.key).toEqual({ set: true, waiting: false });
      const changed = await fetch(`${server.url}/api/v1/connections/${view.id}`, { method: "PUT", headers: page, body: JSON.stringify({ connection: { name: "Floor model", provider: "deepseek", auth: "key", model: "deepseek-v4-pro" } }) });
      expect(await changed.json()).toMatchObject({ model: "deepseek-v4-pro", key: { set: true } });
      expect((await fetch(`${server.url}/api/v1/connections/${view.id}/default`, { method: "PUT", headers: page })).status).toBe(204);
      const listed = await (await fetch(`${server.url}/api/v1/connections`, { headers: page })).text();
      expect(listed).not.toContain(KEY.slice(-4));
      expect(JSON.parse(listed)).toMatchObject({ default: view.id, connections: [{ id: view.id, model: "deepseek-v4-pro", default: true }] });
      expect(await treeText(app)).not.toContain(KEY);
      expect(await readFile(app.paths.secrets, "utf8")).toContain(KEY);
      expect((await fetch(`${server.url}/api/v1/connections/${view.id}`, { method: "DELETE", headers: page })).status).toBe(204);
      expect(await (await fetch(`${server.url}/api/v1/connections`, { headers: page })).json()).toMatchObject({ connections: [] });
      expect(await readFile(app.paths.secrets, "utf8")).not.toContain(KEY);
    });

    test("every connection route acts for the owner, and a call made in another user's scope finds none of his connections", async () => {
      // Another user's connection and key, kept under his own name.
      await app.models.saveConnections({ user: OTHER }, { v: 1, default: "theirs", connections: [{ id: "theirs", name: "Their server", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:1234/v1" }] });
      await app.models.saveSecrets({ user: OTHER }, { v: 1, keys: { theirs: "sk-theirs-invented-0000" } });
      const theirs = async () => [await app.models.loadConnections({ user: OTHER }), await app.models.loadSecrets({ user: OTHER })];
      const before = await theirs();
      const body = (connection: unknown) => JSON.stringify({ connection });
      const answers = [
        // A user named in the query or the body is no part of what a route takes.
        await fetch(`${server.url}/api/v1/connections?user=${OTHER}`, { headers: page }),
        await fetch(`${server.url}/api/v1/connections`, { method: "POST", headers: page, body: JSON.stringify({ user: OTHER, connection: { name: "Mine", provider: "deepseek", auth: "none" } }) }),
        // His connection's id, asked for by the owner's credential: each route acts on the owner's connections alone.
        await fetch(`${server.url}/api/v1/connections/theirs/default`, { method: "PUT", headers: page }),
        await fetch(`${server.url}/api/v1/connections/theirs/test`, { method: "POST", headers: page }),
        await fetch(`${server.url}/api/v1/connections/theirs`, { method: "PUT", headers: page, body: body({ name: "Mine", provider: "deepseek", auth: "none" }) }),
        await fetch(`${server.url}/api/v1/connections/theirs`, { method: "DELETE", headers: page }),
      ];
      expect(answers[1]?.status).toBe(400);
      for (const answer of answers) {
        const text = await answer.text();
        expect({ url: answer.url, his: text.includes("Their server") || text.includes("sk-theirs") }).toEqual({ url: answer.url, his: false });
      }
      expect(await (await fetch(`${server.url}/api/v1/connections`, { headers: page })).text()).not.toContain("Their server");
      expect(await theirs()).toEqual(before);
    });

    test("refuse what is not a connection, a new one with an id, and a caller without a page's token", async () => {
      const post = (body: unknown, headers = page) => fetch(`${server.url}/api/v1/connections`, { method: "POST", headers, body: JSON.stringify(body) });
      expect((await post({ connection: { provider: "deepseek", auth: "key" } })).status).toBe(400);
      expect((await post({ connection: { name: "x", provider: "deepseek", auth: "password" } })).status).toBe(400);
      expect((await post({ connection: { name: "x", provider: "deepseek", auth: "key" }, key: "" })).status).toBe(400);
      expect((await post({ connection: { id: "chosen", name: "x", provider: "deepseek", auth: "none" } })).status).toBe(400);
      expect((await post({ connection: { name: "x", provider: "deepseek", auth: "none" } }, { "content-type": "application/json" })).status).toBe(401);
      expect((await fetch(`${server.url}/api/v1/connections/nowhere`, { method: "PUT", headers: page, body: JSON.stringify({ connection: { name: "x", provider: "deepseek", auth: "none" } }) })).status).toBe(400);
    });
  });
});

const UNUSED_STREAMS: ProviderStreams = {
  stream: () => {
    throw new Error("unused in connection route tests");
  },
  streamSimple: () => {
    throw new Error("unused in connection route tests");
  },
};

function scriptedOAuthProvider(id: string, name: string, login: (interaction: ProviderAuthInteraction) => Promise<OAuthCredential>) {
  return createProvider({
    id,
    name,
    models: [],
    api: UNUSED_STREAMS,
    auth: {
      oauth: {
        name: `${name} scripted`,
        login,
        refresh: async (credential) => credential,
        toAuth: async (credential) => ({ apiKey: credential.access }),
      },
    },
  });
}

describe("provider offers, provider settings, and sign-in routes over RPH's model layer", () => {
  test("lists all offered providers in harness order, saves a provider with ProviderOffer.settings when complete and refuses when missing, and completes device-code (paste: null), paste-code and paste-address sign-in flows", async () => {
    const bed = await makeBed();
    const deviceGrants: { resolve(): void; reject(reason: unknown): void }[] = [];
    const receivedPastes: Record<string, string[]> = { anthropic: [], openai: [] };
    const DEVICE_ACCESS = "invented-device-access-secret-9911";
    const DEVICE_REFRESH = "invented-device-refresh-secret-9922";
    const CODE_ACCESS = "invented-code-access-secret-8811";
    const ADDR_ACCESS = "invented-addr-access-secret-7711";

    const providers = [
      scriptedOAuthProvider("github-copilot", "Copilot", async interaction => {
        await interaction.prompt({ type: "select", message: "Choose method", options: [{ id: "browser", label: "Browser" }] });
        interaction.notify({ type: "auth_url", url: "https://scripted.example/login" });
        await interaction.prompt({ type: "manual_code", message: "Paste the confirmation" });
        return { type: "oauth", access: CODE_ACCESS, refresh: "invented-refresh", expires: Date.UTC(2031, 0, 1) };
      }),
      scriptedOAuthProvider("openai-codex", "OpenAI Codex", async (interaction) => {
        interaction.notify({ type: "device_code", verificationUri: "https://scripted.example/device", userCode: "WREN-4242" });
        const grant = Promise.withResolvers<void>();
        deviceGrants.push(grant);
        interaction.signal.addEventListener("abort", () => grant.reject(interaction.signal.reason ?? new Error("aborted")), { once: true });
        await grant.promise;
        return { type: "oauth", access: DEVICE_ACCESS, refresh: DEVICE_REFRESH, expires: Date.UTC(2099, 0, 1) };
      }),
      scriptedOAuthProvider("anthropic", "Anthropic", async (interaction) => {
        interaction.notify({ type: "auth_url", url: "https://scripted.example/authorize?client=test" });
        const pasted = await interaction.prompt({ type: "manual_code", message: "Paste code" });
        receivedPastes.anthropic?.push(pasted);
        return { type: "oauth", access: CODE_ACCESS, refresh: "invented-code-refresh", expires: Date.UTC(2027, 0, 2) };
      }),
      scriptedOAuthProvider("openai", "OpenAI", async (interaction) => {
        interaction.notify({ type: "auth_url", url: "https://scripted.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fcallback" });
        const pasted = await interaction.prompt({ type: "manual_code", message: "Paste address" });
        receivedPastes.openai?.push(pasted);
        return { type: "oauth", access: ADDR_ACCESS, refresh: "invented-addr-refresh", expires: Date.UTC(2027, 0, 3) };
      }),
    ];

    let layer: ReturnType<typeof modelsApi> | undefined;
    try {
      const app = await bed.open({
        areas: [
          {
            name: "connections",
            mount: (a) => {
              layer = modelsApi(a, providers);
              a.routes.add("connections", connectionRoutes(layer, NO_TAG_CHECKS, () => a.config.lumiverse.user ?? "", a.log));
            },
          },
        ],
      });
      const server = await app.start();
      const page = { ...bearer(await makeKey(app, "web")), "content-type": "application/json" };
      const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T; text: string }> => {
        let res = await fetch(`${server.url}${path}`, { method, headers: page, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        let text = await res.text();
        // Long routes (`signin/finish`) answer 202 with `{ answer: id }` and deliver the real answer on `/api/v1/answers/:id`.
        while (res.status === 202) {
          const pending = JSON.parse(text) as { answer?: string };
          if (typeof pending.answer !== "string") break;
          await Bun.sleep(5);
          res = await fetch(`${server.url}/api/v1/answers/${encodeURIComponent(pending.answer)}`, { headers: page });
          text = await res.text();
        }
        return { status: res.status, body: (text === "" ? undefined : JSON.parse(text)) as T, text };
      };

      // 1. All offered providers returned in exact harness order.
      const harnessList = await layer!.list(OWNER);
      const listed = await call<ConnectionsShown>("GET", "/api/v1/connections");
      expect(listed.status).toBe(200);
      expect(listed.body.providers).toEqual(harnessList.providers);
      const cfOffer = listed.body.providers.find((p) => p.id === "cloudflare-ai-gateway");
      expect(cfOffer?.settings.map((s) => s.name)).toEqual(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"]);

      // 2. Saving a connection for a provider with ProviderOffer.settings: refused without required settings, saved with them.
      const missingAll = await call<{ error: string }>("POST", "/api/v1/connections", {
        connection: { name: "CF Missing", provider: "cloudflare-ai-gateway", auth: "key" },
        key: KEY,
      });
      expect(missingAll.status).toBe(400);
      expect(missingAll.body.error).toContain("Cloudflare account ID");

      const missingOne = await call<{ error: string }>("POST", "/api/v1/connections", {
        connection: { name: "CF Partial", provider: "cloudflare-ai-gateway", auth: "key", settings: { CLOUDFLARE_ACCOUNT_ID: "acct-123" } },
        key: KEY,
      });
      expect(missingOne.status).toBe(400);
      expect(missingOne.body.error).toContain("AI Gateway ID");

      const savedCf = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: {
          name: "CF Complete",
          provider: "cloudflare-ai-gateway",
          auth: "key",
          api: "anthropic-messages",
          settings: { CLOUDFLARE_ACCOUNT_ID: "acct-123", CLOUDFLARE_GATEWAY_ID: "gw-alpha" },
        },
        key: KEY,
      });
      expect(savedCf.status).toBe(200);
      expect(savedCf.body.settings).toEqual({ CLOUDFLARE_ACCOUNT_ID: "acct-123", CLOUDFLARE_GATEWAY_ID: "gw-alpha" });
      expect(savedCf.text).not.toContain(KEY);
      expect(await resolveConnectionSecret(app, savedCf.body.id, "example", OWNER)).toMatchObject({
        authKind: "api_key", apiKey: KEY, env: savedCf.body.settings,
      });
      const afterCf = await call<ConnectionsShown>("GET", "/api/v1/connections");
      expect(afterCf.body.connections.find((c) => c.id === savedCf.body.id)?.settings).toEqual({ CLOUDFLARE_ACCOUNT_ID: "acct-123", CLOUDFLARE_GATEWAY_ID: "gw-alpha" });
      expect(await readFile(app.paths.globalConfig, "utf8")).toContain("CLOUDFLARE_ACCOUNT_ID");
      expect(await readFile(app.paths.globalConfig, "utf8")).not.toContain(KEY);

      // 3. Sign-in flow with paste: null + device code against scripted provider (openai-codex).
      const codex = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: { name: "Codex Sign-In", provider: "openai-codex", auth: "signin" },
      });
      expect(codex.status).toBe(200);

      const deviceStart = await call<SignInStart>("POST", `/api/v1/connections/${codex.body.id}/signin`);
      expect(deviceStart.status).toBe(200);
      expect(deviceStart.body).toMatchObject({ url: "https://scripted.example/device", paste: null, code: "WREN-4242" });

      const devicePending = await call<SignInState>("GET", `/api/v1/connections/${codex.body.id}/signin`);
      expect(devicePending.status).toBe(200);
      expect(devicePending.body).toMatchObject({ provider: "openai-codex", signedIn: false, flow: deviceStart.body.flow, until: null });

      // Complete the scripted device grant and verify state reaches signedIn: true without any paste/finish call.
      deviceGrants[0]?.resolve();
      let deviceDone: SignInState | null = null;
      for (let i = 0; i < 40; i++) {
        const polled = await call<SignInState>("GET", `/api/v1/connections/${codex.body.id}/signin`);
        expect(polled.text).not.toContain(DEVICE_ACCESS);
        expect(polled.text).not.toContain(DEVICE_REFRESH);
        if (polled.body.signedIn && polled.body.flow === null) {
          deviceDone = polled.body;
          break;
        }
        await Bun.sleep(10);
      }
      expect(deviceDone).toMatchObject({ provider: "openai-codex", signedIn: true, flow: null, ended: null });
      expect(deviceDone?.until).toBe(Date.UTC(2099, 0, 1));
      expect(await resolveConnectionSecret(app, "connection:" + codex.body.id, "gpt-6.3-astra", OWNER))
        .toMatchObject({ authKind: "oauth", apiKey: DEVICE_ACCESS });

      // Cancel a second open device-code flow cleanly.
      const deviceStart2 = await call<SignInStart>("POST", `/api/v1/connections/${codex.body.id}/signin`);
      expect(deviceStart2.status).toBe(200);
      expect((await call<undefined>("POST", `/api/v1/connections/${codex.body.id}/signin/cancel`, { flow: deviceStart2.body.flow })).status).toBe(204);
      const afterCancel = await call<SignInState>("GET", `/api/v1/connections/${codex.body.id}/signin`);
      expect(afterCancel.body.flow).toBeNull();
      expect(afterCancel.body.ended).toContain("cancelled");

      // 4. Sign-in flow with paste: "code" (anthropic).
      const anth = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: { name: "Anthropic Sign-In", provider: "anthropic", auth: "signin" },
      });
      expect(anth.status).toBe(200);
      const codeStart = await call<SignInStart>("POST", `/api/v1/connections/${anth.body.id}/signin`);
      expect(codeStart.status).toBe(200);
      expect(codeStart.body).toMatchObject({ url: "https://scripted.example/authorize?client=test", paste: "code" });
      expect(codeStart.body.code).toBeUndefined();
      const codeDone = await call<SignInState>("POST", `/api/v1/connections/${anth.body.id}/signin/finish`, { flow: codeStart.body.flow, code: "auth-code-123" });
      expect(codeDone.status).toBe(200);
      expect(codeDone.body).toMatchObject({ provider: "anthropic", signedIn: true, flow: null });
      expect(receivedPastes.anthropic).toEqual(["auth-code-123"]);

      // 5. Sign-in flow with paste: "address" (openai).
      const oai = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: { name: "OpenAI Sign-In", provider: "openai", auth: "signin" },
      });
      expect(oai.status).toBe(200);
      const addrStart = await call<SignInStart>("POST", `/api/v1/connections/${oai.body.id}/signin`);
      expect(addrStart.status).toBe(200);
      expect(addrStart.body).toMatchObject({ paste: "address" });
      expect(addrStart.body.code).toBeUndefined();
      const addrDone = await call<SignInState>("POST", `/api/v1/connections/${oai.body.id}/signin/finish`, { flow: addrStart.body.flow, code: "http://127.0.0.1:1455/callback?code=xyz" });
      expect(addrDone.status).toBe(200);
      expect(addrDone.body).toMatchObject({ provider: "openai", signedIn: true, flow: null });
      expect(receivedPastes.openai).toEqual(["http://127.0.0.1:1455/callback?code=xyz"]);

      const copilot = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: { name: "Select first", provider: "github-copilot", auth: "signin" },
      });
      const path = `/api/v1/connections/${copilot.body.id}/signin`;
      const { body: selection } = await call<SignInStart>("POST", path);
      expect(selection.prompt).toMatchObject({ kind: "select", options: [{ value: "browser", label: "Browser" }] });
      const choice = { flow: selection.flow, stepId: selection.prompt!.id, code: "browser" };
      expect((await call("POST", `/api/v1/connections/${anth.body.id}/signin/finish`, choice)).status).toBe(400);
      const manual = await call<SignInState>("POST", path + "/finish", choice);
      expect(manual.body).toMatchObject({ step: "prompt", url: "https://scripted.example/login", prompt: { kind: "manual_code" } });
      expect((await call("POST", path + "/finish", choice)).status).toBe(400);
      const done = await call<SignInState>("POST", path + "/finish", { ...choice, stepId: manual.body.stepId, code: "answer" });
      expect(done.body).toMatchObject({ signedIn: true, step: "done", flow: null });
      expect(await app.secrets.read("provider-device")).toMatch(/^[a-f0-9-]{36}$/);

      // 6. Provider without sign-in is refused on sign-in routes, and secrets never leak into logs or file tree.
      const keyed = await call<ConnectionShown>("POST", "/api/v1/connections", {
        connection: { name: "Keyed DeepSeek", provider: "deepseek", auth: "key" },
        key: KEY,
      });
      expect((await call<{ error: string }>("POST", `/api/v1/connections/${keyed.body.id}/signin`)).status).toBe(400);

      const tree = await treeText(app);
      const logged = bed.logs.join("\n");
      const secretsFile = await readFile(app.paths.secrets, "utf8");
      for (const secret of [KEY, DEVICE_ACCESS, DEVICE_REFRESH, CODE_ACCESS, ADDR_ACCESS]) {
        expect(tree).not.toContain(secret);
        expect(logged).not.toContain(secret);
        expect(secretsFile).toContain(secret);
      }
    } finally {
      await bed.remove();
    }
  });

  test("POST /api/v1/connections/models for openai-codex (signin) and openai (signin) includes gpt-6.3-astra with xhigh effort", async () => {
    const bed = await makeBed();
    let layer: ReturnType<typeof modelsApi> | undefined;
    let server: RunningServer | undefined;
    try {
      const app = await bed.open({
        areas: [
          {
            name: "connections",
            mount: (a) => {
              layer = modelsApi(a);
              a.routes.add("connections", connectionRoutes(layer, NO_TAG_CHECKS, () => a.config.lumiverse.user ?? "", a.log));
            },
          },
        ],
      });
      server = await app.start();
      const headers = { ...bearer(await makeKey(app, "web")), "content-type": "application/json" };

      for (const provider of ["openai-codex", "openai"] as const) {
        const res = await fetch(`${server.url}/api/v1/connections/models`, {
          method: "POST",
          headers,
          body: JSON.stringify({ provider, auth: "signin" }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { connection: string; models: { id: string; name?: string; efforts?: readonly string[] }[] };
        expect(body.connection).toBe(provider);
        const astra = body.models.find((m) => m.id === "gpt-6.3-astra");
        expect(astra).toBeDefined();
        expect(astra?.name).toBe("GPT-6.3 Astra");
        expect(astra?.efforts).toContain("xhigh");
        expect(astra).toMatchObject({ maxReply: 128_000, maxReplySource: "catalog" });

        const saved = await layer!.save(OWNER, {
          name: provider, provider, auth: "signin", model: "gpt-6.3-astra",
          limits: { "gpt-6.3-astra": { maxTokens: 12_345 } },
        });
        const base = `${server.url}/api/v1/connections`;
        for (const response of [
          await fetch(`${base}/${saved.id}/models`, { headers }),
          await fetch(`${base}/models`, { method: "POST", headers, body: JSON.stringify({ provider, connection: saved.id, auth: "signin" }) }),
        ]) {
          expect(response.status).toBe(200);
          const reply: { models: { id: string; maxReplySource?: string }[] } = await response.json();
          expect(reply.models.find((m) => m.id === "gpt-6.3-astra")).toMatchObject({ maxReply: 12_345, maxReplySource: "override" });
          expect(reply.models.some((m) => m.id !== "gpt-6.3-astra" && m.maxReplySource === "catalog")).toBe(true);
        }
      }
    } finally {
      await server?.stop();
      await bed.remove();
    }
  });
});

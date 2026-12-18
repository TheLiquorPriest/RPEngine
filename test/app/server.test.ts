// The server holds every request to its Host, its Origin and its body limit before any route's code
// runs, answers a page from an allowed origin with what CORS needs, and keeps routes where their
// access allows. A route in the form is held to its declaration: what it does not take is refused,
// when it is added and when it is asked. Each test starts the server in-process on a free loopback port.

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { App, QueryFields, Route, RunningServer } from "../../src/app";
import { appRoutes, connectionRoutes, lineLog, RouteTable, rawRoute, route, shape, WritesClosed } from "../../src/app";
import { Answers } from "../../src/app/answers";
import { secretHash } from "../../src/app/auth";
import { closedErrorsOf, WriteRefused } from "../../src/app/database";
import { TaskTimedOut, Workers, WorkersClosed } from "../../src/app/workers/pool";
import { startServer } from "../../src/app/server";
import { ARRIVED_PATH, serviceRoutes } from "../../src/app/service-routes";
import { Builds } from "../../src/app/update";
import { JoinedTurnError } from "../../src/store/types";
import { bearer, type Bed, LUMIVERSE, makeBed, makeKey, NO_TAG_CHECKS, OWNER, testModelLayer } from "./helpers";

/** A page route that says how much it was sent, held to 1 KiB. */
const echo = route({
  method: "POST",
  path: "/api/v1/probe/echo",
  access: "page",
  group: "service",
  does: "Says how long the text it was sent is.",
  maxBody: 1024,
  body: shape.object({ text: shape.text() }),
  reply: shape.object({ length: shape.whole() }),
  handle: ({ body }) => ({ length: body.text.length }),
});

/** How many times a probe's handler ran: a request refused before it runs leaves this as it was. */
let ran = 0;

/** A harbor's notes, by tag and how many; one is written with a body that says what it takes. */
const notes = [
  route({
    method: "GET",
    path: "/api/v1/probe/notes",
    access: "page",
    group: "service",
    does: "The harbor's notes, by tag.",
    query: { tag: shape.optional(shape.oneOf("harbor", "market")), most: shape.optional(shape.whole({ least: 1, most: 20 })) },
    reply: shape.object({ tag: shape.nullable(shape.text()), most: shape.nullable(shape.whole()) }),
    handle: ({ query }) => {
      ran++;
      return { tag: query.tag ?? null, most: query.most ?? null };
    },
  }),
  route({
    method: "PUT",
    path: "/api/v1/probe/notes",
    access: "page",
    group: "service",
    does: "Writes a note.",
    body: shape.object({ text: shape.text({ blank: false }), pinned: shape.optional(shape.yesNo()) }),
    reply: shape.nothing(),
    handle: () => {
      ran++;
    },
  }),
  route({
    method: "POST",
    path: "/api/v1/probe/notes/tidy",
    access: "page",
    group: "service",
    does: "Tidies the notes.",
    reply: shape.nothing(),
    handle: () => {
      ran++;
    },
  }),
];

/** The harbor's places, in the list's own order: by name, which is each one's place in it. */
const HARBOR = ["the chandlery", "the customs house", "the fish market", "the lighthouse", "the quay", "the ropewalk", "the tide pool"];
/** The boats moored at each harbor, by name. */
const MOORED: Readonly<Record<string, readonly string[]>> = { north: ["the Gannet", "the Heron", "the Kittiwake", "the Puffin", "the Tern"], south: ["the Albatross", "the Curlew", "the Petrel", "the Skua"] };

/** How many pages the paged probes read: a cursor refused before its handler runs leaves this as it was. */
let pagesRead = 0;

/** A page of a list kept in order by name: the names after the place `after` (from the start without one), and as `next` the place of its last, or null at the end. */
function pageAfter(list: readonly string[], after: string | undefined, limit: number): { items: string[]; next: string | null } {
  pagesRead++;
  const from = after === undefined ? 0 : list.filter((name) => name <= after).length;
  const items = list.slice(from, from + limit);
  return { items, next: from + limit < list.length ? (items.at(-1) ?? null) : null };
}

/** The harbor's places, a page at a time: 3 a page unless the caller asks, and at most 4. */
const places = route({
  method: "GET",
  path: "/api/v1/probe/places",
  access: "page",
  group: "places",
  does: "The harbor's places, a page at a time.",
  paged: { sizes: () => ({ default: 3, most: 4 }) },
  reply: shape.page(shape.text()),
  handle: ({ query }) => pageAfter(HARBOR, query.after, query.limit),
});

/** The boats moored at a harbor, a page at a time: each harbor's list is a list of its own. */
const moored = route({
  method: "GET",
  path: "/api/v1/probe/harbors/:harbor/boats",
  access: "page",
  group: "places",
  does: "The boats moored at a harbor, a page at a time.",
  paged: { sizes: () => ({ default: 2, most: 4 }) },
  reply: shape.page(shape.text()),
  handle: ({ params, query }) => pageAfter(MOORED[params.harbor] ?? [], query.after, query.limit),
});

/** The harbor's lights, a page at a time: a list of another route, at no params, as the places are. */
const lights = route({
  method: "GET",
  path: "/api/v1/probe/lights",
  access: "page",
  group: "places",
  does: "The harbor's lights, a page at a time.",
  paged: {},
  reply: shape.page(shape.text()),
  handle: ({ query }) => pageAfter(["the breakwater light", "the harbor light", "the point light"], query.after, query.limit ?? 2),
});

/** Routes whose code finds a turn joined to another: the store's refusal is thrown under a JSON route and under a raw one. */
const joinedProbes = [
  route({
    method: "POST",
    path: "/api/v1/probe/turns/:turn/note",
    access: "page",
    group: "service",
    does: "Notes a turn.",
    joined: true,
    body: shape.object({ text: shape.text() }),
    reply: shape.object({ noted: shape.yesNo() }),
    handle: ({ params }) => {
      ran++;
      throw new JoinedTurnError(params.turn, "turn-first");
    },
  }),
  rawRoute({
    method: "GET",
    path: "/api/v1/probe/turns/:turn/raw",
    access: "page",
    group: "service",
    does: "Answers a turn in its own way.",
    answers: "whatever the turn holds",
    joined: true,
    raw: () => {
      ran++;
      throw new JoinedTurnError("turn-held", "turn-first");
    },
  }),
  route({
    method: "GET",
    path: "/api/v1/probe/breaks",
    access: "page",
    group: "service",
    does: "Fails, as a bug does.",
    reply: shape.nothing(),
    handle: () => {
      throw new Error("the harbor ledger is torn");
    },
  }),
  // Reads on past the moment the server stops, and fails there, as a read of what RPE's stop has closed does.
  route({
    method: "GET",
    path: "/api/v1/probe/slow",
    access: "page",
    group: "service",
    does: "Reads the tide table, slowly.",
    reply: shape.nothing(),
    handle: async () => {
      slow.began.resolve();
      await slow.go.promise;
      throw slow.fails;
    },
  }),
];

/** The slow probe's hold: `began` once its code runs, and it goes on to throw `fails` once `go` resolves. */
const slow = { began: Promise.withResolvers<void>(), go: Promise.withResolvers<void>(), fails: new Error("the tide table is shut") };

/** A request written by hand on a connection of its own, for what `fetch` will not send (a GET with a body), and what came back. */
async function byHand(server: RunningServer, request: { method: string; path: string; headers: Record<string, string>; body: string }): Promise<{ status: number; body: unknown }> {
  const chunks: Buffer[] = [];
  const ended = Promise.withResolvers<void>();
  const socket = await Bun.connect({ hostname: "127.0.0.1", port: server.port, socket: { data: (_socket, chunk) => void chunks.push(Buffer.from(chunk)), close: () => ended.resolve(), end: () => ended.resolve() } });
  const head = [`${request.method} ${request.path} HTTP/1.1`, `Host: 127.0.0.1:${server.port}`, "Connection: close", ...Object.entries(request.headers).map(([name, value]) => `${name}: ${value}`), `Content-Length: ${Buffer.byteLength(request.body)}`];
  socket.write(`${head.join("\r\n")}\r\n\r\n${request.body}`);
  await ended.promise;
  const text = Buffer.concat(chunks).toString("utf8");
  const answer = text.slice(text.indexOf("\r\n\r\n") + 4);
  return { status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0), body: answer === "" ? null : JSON.parse(answer) };
}

describe("the server", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;
  let page: Record<string, string>;

  beforeEach(async () => {
    ran = 0;
    pagesRead = 0;
    bed = await makeBed();
    app = await bed.open({
      config: { hosts: ["rpe.example"], origins: ["https://lumiverse.example"] },
      areas: [
        { name: "probe", mount: (a) => a.routes.add("probe", [echo, ...notes, places, moored, lights, ...joinedProbes]) },
        { name: "connections", mount: (a) => a.routes.add("connections", connectionRoutes(testModelLayer(a.models), NO_TAG_CHECKS, () => a.config.lumiverse.user ?? "", a.log)) },
      ],
    });
    server = await app.start();
    page = bearer(await makeKey(app, "web"));
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("says to whoever reaches it only that RPE answers and which build; when it started and its builds are a page's", async () => {
    const res = await fetch(`${server.url}/api/v1/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "rpe", version: "1.0.0", lumiverse: "http://127.0.0.1:7860" });
    expect((await fetch(`${server.url}/api/v1/status/builds`)).status).toBe(401);
    const builds = await fetch(`${server.url}/api/v1/status/builds`, { headers: page });
    expect(await builds.json()).toMatchObject({ name: "rpe", version: "1.0.0", started: bed.clock.now, builds: { running: "1.0.0", agree: true } });
  });

  test("refuses a request addressed to it by a name that is not its own, and takes one its config lists", async () => {
    const rebound = await fetch(`${server.url}/api/v1/status`, { headers: { host: `rebound.example:${server.port}` } });
    expect(rebound.status).toBe(421);
    expect(await rebound.json()).toMatchObject({ error: expect.stringContaining('"hosts"') });
    expect((await fetch(`${server.url}/api/v1/status`, { headers: { host: `localhost:${server.port}` } })).status).toBe(200);
    expect((await fetch(`${server.url}/api/v1/status`, { headers: { host: "rpe.example" } })).status).toBe(200);
    // Its own address on another port is not this server.
    expect((await fetch(`${server.url}/api/v1/status`, { headers: { host: `127.0.0.1:${server.port + 1}` } })).status).toBe(421);
  });

  test("refuses a page from a foreign origin before any route runs, and lets Lumiverse's pages in", async () => {
    const foreign = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, origin: "https://elsewhere.example", "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
    for (const origin of [new URL(LUMIVERSE).origin, "https://lumiverse.example", server.url]) {
      const res = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, origin, "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    }
  });

  test("allows loopback aliases of Lumiverse's origin on the same port and scheme and rejects mismatches", async () => {
    for (const origin of ["http://localhost:7860", "http://[::1]:7860"]) {
      const res = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, origin, "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("vary")).toContain("Origin");
    }
    for (const origin of ["http://localhost:7861", "https://localhost:7860", "http://evil.example:7860"]) {
      const res = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, origin, "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("answers an allowed page's preflight, a loopback call from a public page included", async () => {
    const res = await fetch(`${server.url}/api/v1/probe/echo`, {
      method: "OPTIONS",
      headers: { origin: "https://lumiverse.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type", "access-control-request-private-network": "true" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://lumiverse.example");
    expect(res.headers.get("access-control-allow-methods")).toBe("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
    expect(res.headers.get("access-control-allow-private-network")).toBe("true");
    const refused = await fetch(`${server.url}/api/v1/probe/echo`, { method: "OPTIONS", headers: { origin: "https://elsewhere.example", "access-control-request-method": "POST" } });
    expect(refused.status).toBe(403);
  });

  test("refuses an oversized body, whether its length is declared or it is streamed without one", async () => {
    const fits = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, "content-type": "application/json" }, body: JSON.stringify({ text: "x".repeat(900) }) });
    expect(await fits.json()).toEqual({ length: 900 });
    const declared = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: { ...page, "content-type": "application/json" }, body: JSON.stringify({ text: "x".repeat(2000) }) });
    expect(declared.status).toBe(413);
    expect(await declared.json()).toMatchObject({ error: expect.stringContaining("takes at most 1 KiB") });
    const chunks = [JSON.stringify({ text: "x".repeat(600) }).slice(0, 400), "x".repeat(400), "x".repeat(400)];
    const streamed = await fetch(`${server.url}/api/v1/probe/echo`, {
      method: "POST",
      headers: { ...page, "content-type": "application/json" },
      body: new ReadableStream({
        pull(controller) {
          const next = chunks.shift();
          if (next === undefined) controller.close();
          else controller.enqueue(new TextEncoder().encode(next));
        },
      }),
    });
    expect(streamed.status).toBe(413);
  });

  test("says what it has not got, in the shape each caller reads", async () => {
    const provider = await fetch(`${server.url}/v1/nothing`, { method: "POST" });
    expect(provider.status).toBe(404);
    expect(await provider.json()).toMatchObject({ error: { type: "not_found_error" } });
    const wrongMethod = await fetch(`${server.url}/api/v1/status`, { method: "DELETE" });
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("GET");
    const noBody = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: page });
    expect(noBody.status).toBe(400);
    const notJson = await fetch(`${server.url}/api/v1/probe/echo`, { method: "POST", headers: page, body: "{" });
    expect(notJson.status).toBe(400);
  });

  test("takes routes only where their access allows, never twice, and none once it has started", () => {
    const table = new RouteTable();
    const reply = shape.object({ chat: shape.nullable(shape.text()) });
    /** A route at `path` that answers nothing in particular: only where the table takes it is in question. */
    const at = (method: "GET" | "POST", path: string, access: "page" | "public") => route({ method, path, access, group: "chats", does: "A route of a test's.", reply, handle: () => ({ chat: null }) });
    const ok = route({ method: "GET", path: "/api/v1/chats/:chat", access: "page", group: "chats", does: "A chat's id.", reply, handle: ({ params }) => ({ chat: params.chat }) });
    table.add("chats", [ok]);
    expect(() => table.add("other", [at("GET", "/api/v1/chats/:id", "page")])).toThrow("already answers");
    expect(() => table.add("other", [at("POST", "/api/v1/chats/:id", "page")])).toThrow("name its params as /api/v1/chats/:chat");
    expect(() => table.add("other", [at("POST", "/v1/chat/completions", "page")])).toThrow("for provider");
    expect(() => table.add("other", [at("POST", "/api/v1/ext/ask", "page")])).toThrow("for extension");
    expect(() => table.add("other", [at("GET", "/elsewhere", "public")])).toThrow("routes live under");
    expect(() => app.routes.add("late", [rawRoute({ method: "GET", path: "/ui/*", access: "public", group: "ui", does: "A late page.", answers: "a page", raw: () => new Response("ui") })])).toThrow("after the server started");
  });

  test("a route that reads a query or a body it does not declare is refused when it is added to the table", () => {
    const table = new RouteTable();
    const reply = shape.object({ chat: shape.text() });
    // A handler is given only what its route declares, typed by it: one that reads more does not compile, so it never reaches the table.
    table.add("chats", [
      route({
        method: "GET",
        path: "/api/v1/chats/:chat/notes",
        access: "page",
        group: "chats",
        does: "A chat's notes, by tag.",
        query: { tag: shape.optional(shape.text()) },
        reply,
        // @ts-expect-error `day` is no name its query declares.
        handle: ({ params, query }) => ({ chat: `${params.chat} ${query.day}` }),
      }),
      route({
        method: "POST",
        path: "/api/v1/chats/:chat/notes",
        access: "page",
        group: "chats",
        does: "Adds a note to a chat.",
        reply,
        // @ts-expect-error It declares no body, so it is given none to read.
        handle: ({ params, body }) => ({ chat: `${params.chat} ${body.text}` }),
      }),
    ]);
    // What the compiler cannot see is refused as the route is added: a body read by a reader of its own (the server could not hold a request to it),
    // a query a query string cannot carry, a name the path already gives, a body on a GET.
    const declared = { access: "page", group: "chats", does: "Reads a chat's marks.", reply, handle: () => ({ chat: "chat-harbor" }) } as const;
    const refused: [Route, string][] = [
      [{ ...declared, method: "PUT", path: "/api/v1/chats/:chat/notes", body: (value: unknown) => value } as unknown as Route, "declares its body as a shape"],
      [{ ...declared, method: "GET", path: "/api/v1/chats/:chat/marks", query: { at: shape.list(shape.text()) } as unknown as QueryFields } as Route, "a query string carries nothing else"],
      [{ ...declared, method: "GET", path: "/api/v1/chats/:chat/marks", query: { chat: shape.text() } } as Route, "chat is a param of its path"],
      [{ ...declared, method: "GET", path: "/api/v1/chats/:chat/marks", body: shape.object({ text: shape.text() }) } as unknown as Route, "a GET takes no body"],
      [{ ...declared, method: "GET", path: "/api/v1/chats/:chat/marks", group: "ui" } as unknown as Route, "not in the ui group"],
    ];
    for (const [r, words] of refused) expect(() => table.add("marks", [r])).toThrow(words);
    // A route in the form may end in *: a turn's file, say, is a typed route.
    table.add("files", [route({ method: "GET", path: "/api/v1/chats/:chat/files/*", access: "page", group: "files", does: "A file of a chat.", reply: shape.object({ name: shape.text() }), handle: ({ params }) => ({ name: params["*"] }) })]);
    expect(table.list().map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/v1/chats/:chat/notes", "POST /api/v1/chats/:chat/notes", "GET /api/v1/chats/:chat/files/*"]);
  });

  test("a request whose query or body its route does not take is refused with 400 before the handler runs", async () => {
    const ask = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> => {
      const res = await fetch(`${server.url}${path}`, { method, headers: { ...page, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
      return { status: res.status, body: res.status === 204 ? null : await res.json() };
    };
    expect(await ask("GET", "/api/v1/probe/notes?tag=harbor&most=5")).toEqual({ status: 200, body: { tag: "harbor", most: 5 } });
    expect(await ask("PUT", "/api/v1/probe/notes", { text: "The ferry runs at dawn.", pinned: true })).toEqual({ status: 204, body: null });
    expect(ran).toBe(2);
    const refusals: [string, string, unknown, string][] = [
      ["GET", "/api/v1/probe/notes?colour=red", undefined, "GET /api/v1/probe/notes takes no colour in its query: it takes tag, most."],
      ["GET", "/api/v1/probe/notes?tag=forest", undefined, 'The query\'s tag is one of "harbor" or "market", not "forest".'],
      ["GET", "/api/v1/probe/notes?most=50", undefined, 'The query\'s most is a whole number from 1 to 20, not "50".'],
      ["GET", "/api/v1/probe/notes?most=two", undefined, 'The query\'s most is a whole number from 1 to 20, not "two".'],
      ["GET", "/api/v1/probe/notes?tag=harbor&tag=market", undefined, "The query gives tag 2 times, and GET /api/v1/probe/notes takes it once."],
      ["PUT", "/api/v1/probe/notes", { text: "The ferry runs at dawn.", colour: "red" }, "body has colour, which it does not take."],
      ["PUT", "/api/v1/probe/notes", { text: "   " }, "body.text must be text that is not blank."],
      ["PUT", "/api/v1/probe/notes", { pinned: "yes" }, "body needs text: text that is not blank. body.pinned must be true or false."],
      ["PUT", "/api/v1/probe/notes", undefined, "PUT /api/v1/probe/notes takes a JSON body: an object of text, pinned."],
      ["PUT", "/api/v1/probe/notes", "{", "The request's body is not JSON."],
      ["POST", "/api/v1/probe/notes/tidy", { all: true }, "POST /api/v1/probe/notes/tidy takes no body."],
    ];
    for (const [method, path, body, words] of refusals) {
      const answer = await ask(method, path, body);
      expect({ method, path, answer }).toEqual({ method, path, answer: { status: 400, body: { error: expect.stringContaining(words) } } });
    }
    expect(ran).toBe(2);
  });

  test("a GET with a body is refused with 400 and its handler does not run", async () => {
    const asked = await byHand(server, { method: "GET", path: "/api/v1/probe/notes?tag=harbor", headers: { ...page, "content-type": "application/json" }, body: JSON.stringify({ tag: "market" }) });
    expect(asked).toEqual({ status: 400, body: { error: "GET /api/v1/probe/notes takes no body." } });
    expect(ran).toBe(0);
    // The same request without its body is answered.
    expect(await byHand(server, { method: "GET", path: "/api/v1/probe/notes?tag=harbor", headers: page, body: "" })).toEqual({ status: 200, body: { tag: "harbor", most: null } });
    expect(ran).toBe(1);
  });

  test("a DELETE with an undeclared body, a malformed one, or one over the limit is refused with 400, 400 and 413, and the connection stays", async () => {
    const json = { ...page, "content-type": "application/json" };
    const made = await fetch(`${server.url}/api/v1/connections`, { method: "POST", headers: json, body: JSON.stringify({ connection: { name: "Harbor watch", provider: "deepseek", auth: "none" } }) });
    const { id } = (await made.json()) as { id: string };
    const remove = async (body: string): Promise<{ status: number; error: unknown }> => {
      const res = await fetch(`${server.url}/api/v1/connections/${id}`, { method: "DELETE", headers: json, body });
      const answered: { error?: unknown } = await res.json();
      return { status: res.status, error: answered.error };
    };
    expect(await remove(JSON.stringify({ zzz: 1 }))).toEqual({ status: 400, error: `DELETE /api/v1/connections/:id takes no body.` });
    expect(await remove("{")).toEqual({ status: 400, error: `DELETE /api/v1/connections/:id takes no body.` });
    expect(await remove("x".repeat(1024 * 1024 + 1))).toEqual({ status: 413, error: "This request's body is 1048577 bytes, and DELETE /api/v1/connections/:id takes at most 1048576 bytes." });
    const listed = (await (await fetch(`${server.url}/api/v1/connections`, { headers: page })).json()) as { connections: { id: string }[] };
    expect(listed.connections.map((c) => c.id)).toEqual([id]);
    // Without a body it goes.
    expect((await fetch(`${server.url}/api/v1/connections/${id}`, { method: "DELETE", headers: page })).status).toBe(204);
  });

  test("a paged route refuses a limit above its most and answers next until the end", async () => {
    /** What the places route answers: a page, or a refusal. */
    type Answer = { items?: string[]; next?: string | null; error?: string };
    const get = async (query: string): Promise<{ status: number; body: Answer }> => {
      const res = await fetch(`${server.url}/api/v1/probe/places${query}`, { headers: page });
      // The route's own answer, which this test then holds to what it should be.
      const body = (await res.json()) as Answer;
      return { status: res.status, body };
    };
    expect(await get("?limit=5")).toEqual({ status: 400, body: { error: "GET /api/v1/probe/places gives at most 4 a page, and this asks for 5." } });
    // A cursor is a place sealed by the server, not a count: what it says is the server's, and only whether there is one is the page's.
    expect(await get("")).toEqual({ status: 200, body: { items: ["the chandlery", "the customs house", "the fish market"], next: expect.any(String) } });
    const walked: Answer[] = [];
    let cursor: string | null = null;
    do {
      const at = await get(`?limit=4${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      expect(at.status).toBe(200);
      walked.push(at.body);
      cursor = at.body.next ?? null;
    } while (cursor !== null);
    expect(walked).toEqual([
      { items: ["the chandlery", "the customs house", "the fish market", "the lighthouse"], next: expect.any(String) },
      { items: ["the quay", "the ropewalk", "the tide pool"], next: null },
    ]);
    expect((await get("?cursor=")).status).toBe(400);
  });

  /** A page of a paged probe at `path`, or its refusal. */
  const pageOf = async (path: string, cursor?: string): Promise<{ status: number; body: { items?: string[]; next?: string | null; error?: string } }> => {
    const res = await fetch(`${server.url}${path}${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`, { headers: page });
    return { status: res.status, body: (await res.json()) as { items?: string[]; next?: string | null; error?: string } };
  };

  test("a cursor from another route is refused with 400", async () => {
    const from = (await pageOf("/api/v1/probe/places")).body.next ?? "";
    expect(await pageOf("/api/v1/probe/lights", from)).toEqual({ status: 400, body: { error: "This cursor is not one GET /api/v1/probe/lights gave for this list: read the list again from its start, with no cursor." } });
    // Refused before the handler ran; its own route takes it.
    expect(pagesRead).toBe(1);
    expect(await pageOf("/api/v1/probe/places", from)).toEqual({ status: 200, body: { items: ["the lighthouse", "the quay", "the ropewalk"], next: expect.any(String) } });
  });

  test("a cursor this route gave for another list is refused with 400", async () => {
    const north = (await pageOf("/api/v1/probe/harbors/north/boats")).body.next ?? "";
    expect((await pageOf("/api/v1/probe/harbors/south/boats", north)).status).toBe(400);
    expect(pagesRead).toBe(1);
    expect(await pageOf("/api/v1/probe/harbors/north/boats", north)).toEqual({ status: 200, body: { items: ["the Kittiwake", "the Puffin"], next: expect.any(String) } });
  });

  test("a cursor changed by one character is refused with 400", async () => {
    const cursor = (await pageOf("/api/v1/probe/places")).body.next ?? "";
    // Every place in it, the place it names and its seal alike.
    const changed = [...cursor].map((ch, i) => `${cursor.slice(0, i)}${ch === "A" ? "B" : "A"}${cursor.slice(i + 1)}`);
    const answers = await Promise.all(changed.map(async (c) => (await pageOf("/api/v1/probe/places", c)).status));
    expect(answers).toEqual(changed.map(() => 400));
    expect(pagesRead).toBe(1);
    expect((await pageOf("/api/v1/probe/places", cursor)).status).toBe(200);
  });

  test("a cursor another start of the server gave is refused with 400", async () => {
    const cursor = (await pageOf("/api/v1/probe/places")).body.next ?? "";
    const other = await makeBed();
    try {
      const otherApp = await other.open({ areas: [{ name: "probe", mount: (a) => a.routes.add("probe", [places]) }] });
      const again = await otherApp.start();
      const key = bearer(await makeKey(otherApp, "web"));
      const ask = async (cursor?: string): Promise<{ status: number; next: unknown }> => {
        const res = await fetch(`${again.url}/api/v1/probe/places${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`, { headers: key });
        const body: unknown = await res.json();
        return { status: res.status, next: typeof body === "object" && body !== null && "next" in body ? body.next : undefined };
      };
      expect((await ask(cursor)).status).toBe(400);
      // The same server's own cursor it takes.
      const own = (await ask()).next;
      expect(typeof own).toBe("string");
      expect((await ask(String(own))).status).toBe(200);
    } finally {
      await other.remove();
    }
  });

  test("queued JSON follows the socket, overload never starts generation or retries a write, and a late answer survives handoff", async () => {
    const log = lineLog(() => undefined);
    const answers = new Answers(60_000);
    const workers = new Workers({ threads: 1, backlog: 1, log, name: "parse" });
    const table = new RouteTable();
    let admitted = Promise.withResolvers<void>();
    let returning = false;
    const release = Promise.withResolvers<void>();
    const shutdown = new AbortController();
    let generated = 0;
    let writes = 0;
    let gets = 0;
    table.add("app", appRoutes("1.0.0", 0, null, new Builds({ version: "1.0.0", file: null, log }), answers));
    table.add("service", serviceRoutes(app));
    table.add("probe", [
      ...notes,
      rawRoute({
        method: "POST", path: "/v1/chat/completions", access: "provider", group: "provider", does: "Probe.", answers: "JSON",
        raw: async (_request, call) => {
          try { await call.json(); } catch { return new Response(null, { status: 400 }); }
          generated++;
          return Response.json({});
        },
      }),
      route({
        method: "POST", path: "/api/v1/probe/stale", access: "page", group: "service", does: "Probe.", reply: shape.nothing(),
        handle: () => { writes++; throw new WriteRefused("stale"); },
      }),
      route({
        method: "GET", path: "/api/v1/probe/late", access: "page", group: "service", does: "Probe.", reply: shape.whole(),
        handle: async ({ signal }) => { gets++; await release.promise; signal.throwIfAborted(); return gets; },
      }),
    ]);
    const own = startServer({
      config: { ...app.config, port: 0, server: { ...app.config.server, workerParseBytes: 1, answerLateSeconds: 0 } },
      routes: table, auth: app.auth, live: app.live, log, now: Date.now, workers, answers,
      deadline: shutdown.signal, admitted: () => admitted.resolve(), restarting: () => returning,
    });
    const busy = new AbortController();
    const held = workers.run("grepLines", { text: "a".repeat(60), source: "(a+)+b", flags: "", lineChars: 1000, most: 10 },
      [], { signal: busy.signal }).catch((e: unknown) => e);
    const controller = new AbortController();
    const endpoint = own.loopback + "/api/v1/probe/";
    const put = { method: "PUT", headers: page, body: JSON.stringify({ text: "harbor" }) };
    const receive = spyOn(app.builds, "receive");
    const hash = "aB".repeat(32);
    const arrival = own.loopback + ARRIVED_PATH;
    const post = { method: "POST", headers: { ...bearer(await makeKey(app, "extension")), "x-rpe-user": OWNER }, body: JSON.stringify({ hash }) };
    try {
      const waiting = fetch(endpoint + "notes", { ...put, signal: controller.signal }).catch(() => null);
      await admitted.promise;
      const full = await fetch(endpoint + "notes", put);
      expect(full.status).toBe(503);
      expect(full.headers.has("retry-after")).toBe(true);
      expect(await full.json()).toMatchObject({ reason: "overload", retryable: true });
      expect(workers.pending).toBe(2);
      returning = true;
      const overloaded = await fetch(arrival, post);
      expect(overloaded.status).toBe(503);
      expect(await overloaded.json()).not.toHaveProperty("taken");
      returning = false;
      const provider = { method: "POST", headers: bearer(await makeKey(app, "provider")), body: "{}" };
      const raw = await fetch(own.loopback + "/v1/chat/completions", provider);
      expect(raw.status).toBe(503);
      expect(await raw.json()).toEqual({ error: { message: "overload", type: "server_error" } });
      expect(generated).toBe(0);
      const stale = await fetch(endpoint + "stale", { method: "POST", headers: page });
      expect(stale.status).toBe(503);
      expect(await stale.json()).toMatchObject({ reason: "stale", retryable: true });
      expect(writes).toBe(1);
      controller.abort();
      expect(await waiting).toBeNull();
      await own.drained();
      expect(workers.pending).toBe(1);
      expect(ran).toBe(0);
      admitted = Promise.withResolvers<void>();
      const cancel = new AbortController();
      const interrupted = fetch(arrival, { ...post, signal: cancel.signal }).catch(() => null);
      await admitted.promise;
      expect((await fetch(own.loopback + "/api/v1/status")).status).toBe(200);
      expect(workers.pending).toBe(2);
      returning = true;
      cancel.abort();
      expect(await interrupted).toBeNull();
      await own.drained();
      expect(workers.pending).toBe(1);
      busy.abort();
      await held;
      for (const body of [post.body.slice(0, -1), JSON.stringify({ hash, extra: true })]) {
        const malformed = await fetch(arrival, { ...post, body });
        expect(malformed.status).toBe(400);
        expect(await malformed.json()).not.toHaveProperty("taken");
      }
      const other = await fetch(arrival, { ...post, headers: { ...post.headers, "x-rpe-user": "another" } });
      expect(other.status).toBe(403);
      expect(await other.json()).not.toHaveProperty("taken");
      const refused = await fetch(arrival, post);
      expect(refused.status).toBe(503);
      expect(await refused.json()).toMatchObject({ taken: false, hash, user: OWNER, retryAfterMs: app.config.service.heartbeatMs });
      expect(receive).not.toHaveBeenCalled();
      returning = false;
      expect((await fetch(arrival, post)).status).toBe(200);
      expect(receive).toHaveBeenCalledTimes(1);
      expect(receive).toHaveBeenCalledWith(hash);
      const later = await fetch(endpoint + "late", { headers: page });
      expect(later.status).toBe(202);
      const { answer } = await later.json() as { answer: string };
      const read = () => fetch(own.loopback + "/api/v1/answers/" + answer, { headers: page });
      expect((await read()).status).toBe(202);
      release.resolve();
      await own.drained();
      expect(await (await read()).json()).toBe(1);
      expect((await read()).status).toBe(410);
      expect(gets).toBe(1);
      expect((await fetch(endpoint + "notes", { ...put, body: "!!" })).status).toBe(400);
      expect((await fetch(own.loopback + "/v1/chat/completions", { ...provider, body: "!!" })).status).toBe(400);
      expect((await fetch(endpoint + "notes", put)).status).toBe(204);
      expect(ran).toBe(1);
      expect((await fetch(own.loopback + "/v1/chat/completions", provider)).status).toBe(200);
      expect(generated).toBe(1);
    } finally {
      receive.mockRestore();
      release.resolve();
      controller.abort();
      shutdown.abort();
      busy.abort();
      await held;
      await own.stop();
      await workers.close();
      answers.close();
    }
  });

  test("a handler is handed what auth answered for its call, whole, and never a credential's text", async () => {
    // The app's own routes, each handler watched for what it is handed, on a server of their own over this app's auth and hub.
    const handed = new Map<string, unknown>();
    const watched = appRoutes("1.0.0", 0, null, new Builds({ version: "1.0.0", file: null, log: lineLog(() => undefined) }), new Answers(60_000)).map((r: Route): Route => {
      if ("raw" in r) return r;
      const handle = r.handle as (call: Record<string, unknown>) => unknown;
      return { ...r, handle: (call: Record<string, unknown>) => (handed.set(`${r.method} ${r.path}`, { auth: call.auth, credential: "credential" in call }), handle(call)) } as Route;
    });
    const table = new RouteTable();
    table.add("app", watched);
    const own = startServer({ config: { ...app.config, port: 0 }, routes: table, auth: app.auth, live: app.live, log: lineLog(() => undefined), now: () => bed.clock.now, workers: app.workers, answers: new Answers(60_000) });
    try {
      const token = await makeKey(app, "web");
      for (const [method, path] of [["GET", "/api/v1/status"], ["GET", "/api/v1/status/session"]] as const) {
        expect({ path, status: (await fetch(`${own.url}${path}`, { method, headers: bearer(token) })).status }).toEqual({ path, status: 200 });
      }
      const user = app.auth.owner;
      expect(Object.fromEntries(handed)).toEqual({
        "GET /api/v1/status": { auth: { user, access: "public", listener: "tcp", credential: null }, credential: false },
        "GET /api/v1/status/session": { auth: { user, access: "page", listener: "tcp", credential: { kind: "web", hash: secretHash(token), madeBy: "command line", until: null } }, credential: false },
      });
    } finally {
      await own.stop();
    }
  });

  test("a JoinedTurnError thrown under a route is answered 409 in the one place, never 500, and nothing more is read or written", async () => {
    const changes = (): number => app.db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n ?? -1;
    const failures = (): string[] => bed.logs.filter((line) => line.includes(" error "));
    // What one ordinary request of a page costs the database, for what a refused one is held to.
    const first = changes();
    expect((await fetch(`${server.url}/api/v1/probe/notes`, { headers: page })).status).toBe(200);
    const ordinary = changes() - first;
    ran = 0;

    const before = changes();
    const noted = await fetch(`${server.url}/api/v1/probe/turns/turn-held/note`, { method: "POST", headers: { ...page, "content-type": "application/json" }, body: JSON.stringify({ text: "A note." }) });
    expect(noted.status).toBe(409);
    expect(noted.headers.get("cache-control")).toBe("no-store");
    expect(await noted.json()).toEqual({ joined: { turn: "turn-held", joined: "turn-first" } });
    // A raw route's code is under the same place.
    const raw = await fetch(`${server.url}/api/v1/probe/turns/turn-held/raw`, { headers: page });
    expect(raw.status).toBe(409);
    expect(await raw.json()).toEqual({ joined: { turn: "turn-held", joined: "turn-first" } });
    // Each handler ran once and stopped where it threw; the database was written no more than a request that answered.
    expect(ran).toBe(2);
    expect(changes() - before).toBeLessThanOrEqual(2 * ordinary);
    expect(failures()).toEqual([]);

    // A failure of the server's own is still one: 500, and logged.
    const broken = await fetch(`${server.url}/api/v1/probe/breaks`, { headers: page });
    expect(broken.status).toBe(500);
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toContain("the harbor ledger is torn");
  });

  /** The slow probe asked, the server stopped while it is answered, then its code failing with `fails`: the log's line for it. */
  async function stoppedWhileAnswering(fails: Error): Promise<string | undefined> {
    slow.began = Promise.withResolvers<void>();
    slow.go = Promise.withResolvers<void>();
    slow.fails = fails;
    const asked = fetch(`${server.url}/api/v1/probe/slow`, { headers: page }).catch(() => null);
    await slow.began.promise;
    await server.stop();
    slow.go.resolve();
    await asked;
    await server.drained();
    return bed.logs.find((l) => l.includes("GET /api/v1/probe/slow"));
  }

  test("a request still being answered when the server stops, failed by a part the stop closed, is told at info as let go as RPE stopped", async () => {
    const said = await stoppedWhileAnswering(new WritesClosed("RPE is stopping, so writing the tide table was not made."));
    expect(said).toContain(" info GET /api/v1/probe/slow was still being answered when RPE stopped");
    expect(said).toContain("writing the tide table was not made");
    expect(bed.logs.filter((line) => line.includes(" error "))).toEqual([]);
  });

  test("an explicitly closed worker is a shutdown refusal", async () => {
    expect(await stoppedWhileAnswering(new WorkersClosed("pool closed"))).toContain(" info GET /api/v1/probe/slow");
  });

  test("a worker deadline remains an error during shutdown", async () => {
    expect(await stoppedWhileAnswering(new TaskTimedOut("parseJson", 15))).toContain(" error GET /api/v1/probe/slow");
  });

  test("a request still being answered when the server stops, failed by anything else, is a failure at error, said to come while RPE stopped", async () => {
    const said = await stoppedWhileAnswering(new Error("the tide table is torn"));
    expect(said).toContain(" error GET /api/v1/probe/slow failed while RPE stopped");
    expect(said).toContain("the tide table is torn");
  });
});

describe("where the server listens", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("set to an address other than 127.0.0.1, it answers there and on 127.0.0.1 at the same port, where its extension in Lumiverse reaches it", async () => {
    const server = await (await bed.open({ config: { address: "::1" } })).start();
    expect(server.url).toBe(`http://[::1]:${server.port}`);
    expect(server.loopback).toBe(`http://127.0.0.1:${server.port}`);
    for (const at of [server.url, server.loopback]) expect({ at, status: (await fetch(`${at}/api/v1/status`)).status }).toEqual({ at, status: 200 });
  });

  test("when another program holds 127.0.0.1 at its port, it does not start, and says why in one plain sentence", async () => {
    const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("another program") });
    try {
      const app = await bed.open({ config: { address: "::1", port: taken.port } });
      const refused: unknown = await app.start().then(
        () => null,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(Error);
      const words = (refused as Error).message;
      expect(words).toMatch(/^[A-Z][^\n]*\.$/);
      expect(words).toContain(`127.0.0.1:${taken.port}`);
      expect(app.listening()).toBeNull();
      // Nothing is left listening on the address it was set to.
      await expect(fetch(`http://[::1]:${taken.port}/api/v1/status`)).rejects.toThrow();
    } finally {
      void taken.stop(true);
    }
  });
});

test("an error of RPE's database once it is closed is told as the closed database's, by the kind and the words its handle threw, and no other error is", () => {
  const db = new Database(":memory:");
  const asked = db.query("SELECT 1");
  const read = db.query("SELECT 2");
  db.close();
  const closed = closedErrorsOf(db, asked);
  const thrown = (ask: () => unknown): unknown => {
    try {
      ask();
    } catch (error) {
      return error;
    }
    return null;
  };
  expect(closed(thrown(() => db.query("SELECT 3").get()))).toBe(true);
  expect(closed(thrown(() => read.get()))).toBe(true);
  expect(closed(new Error("the tide table is torn"))).toBe(false);
});

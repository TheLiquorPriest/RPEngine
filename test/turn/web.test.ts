// RPE's own web searcher and the Connections page's Test press: a SearXNG instance's answer read to hits with
// their excerpts (the old list and `{results}` with `snippet` still read, an address that names a `format`
// keeps it); each way a search fails a cause the contract names, the address and the key in none of them, in
// no error, no log line and no reply; and the press answering in the lines of `connections-answers.md`
// (`web_works`, `web_fails`) and changing nothing. The provider here is a local server of invented answers.

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFile } from "node:fs/promises";
import type { Server } from "bun";
import type { RunScope, WebQuery } from "../../src/shared/host-contracts";
import { type App, connectionRoutes, type RunningServer } from "../../src/app";
import { readConfig } from "../../src/app/config-read";
import { Lines, shippedTexts } from "../../src/iface/texts";
import { WEB_PART, webRoutes, webSearcher } from "../../src/turn/web";
import { callRoute } from "../app/call";
import { bearer, type Bed, makeBed, makeKey, NO_TAG_CHECKS, OWNER, testModelLayer } from "../app/helpers";

const KEY = "sk-invented-search-key-0123456789";
const SCOPE: RunScope = { user: OWNER, session: "s1" };

/** What the provider was asked, in order. */
const seen: { url: URL; authorization: string | null }[] = [];

const RESULTS = [
  { url: "https://search.example/bells", title: "Harbour bells", content: "Bells hung in the harbour tower.", engine: "invented" },
  { url: "https://search.example/tides", title: "Tide tables", content: "", description: "Tables by the quarter." },
  { url: "https://search.example/bare", title: "A page with no words" },
];

/** A provider of invented answers: a SearXNG instance's JSON at `/searx/search`, the old shapes, and each way of not answering. */
let provider: Server<undefined>;
function localProvider() {
  return provider ??= Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({ url, authorization: request.headers.get("authorization") });
      switch (url.pathname) {
        case "/searx/search":
          return Response.json({ query: url.searchParams.get("q"), results: RESULTS });
        case "/old/list":
          return Response.json([{ url: "https://search.example/a", title: "Old list", snippet: "From the snippet.", content: "From the content.", description: "From the description." }]);
        case "/old/results":
          return Response.json({ results: [{ url: "https://search.example/b", title: "Old results", snippet: "Also from the snippet." }] });
        case "/one":
          return Response.json({ results: [RESULTS[0]] });
        case "/bare":
          return Response.json({ results: [RESULTS[2], { url: "https://search.example/bare-too", title: "Another" }] });
        case "/none":
          return Response.json([]);
        case "/down":
          return new Response("Service unavailable.", { status: 503 });
        case "/page":
          return new Response("<html><body>Please sign in.</body></html>", { headers: { "content-type": "text/html" } });
        case "/moved":
          return new Response(null, { status: 302, headers: { location: "/searx/search" } });
        case "/slow":
          // Never answers: the wait the setting gives ends it.
          return await new Promise<never>(() => {});
        default:
          return new Response("Not here.", { status: 404 });
      }
    },
  });
}
afterAll(async () => {
  await provider?.stop(true);
});
beforeEach(() => {
  seen.length = 0;
});

const BASE = (): string => `http://localhost:${localProvider().port}`;
/** The levels every chat shares, as the owner's own file sets the wait: the shortest the setting takes. */
const CONFIG = () => readConfig([{ level: "global", file: "RPE-global.yml", text: "web:\n  timeoutSeconds: 1\n" }], null);

describe("the searcher", () => {
  let bed: Bed;
  let app: App;

  beforeEach(async () => {
    bed = await makeBed();
    app = await bed.open();
  });
  afterEach(async () => {
    await bed.remove();
  });

  const searcher = () => webSearcher({ secrets: app.secrets, config: CONFIG });
  const provide = (address: string, key: string | null = KEY) => app.secrets.write(WEB_PART, { address, key });

  test("a SearXNG instance's answer is read to hits, each excerpt from its content or its description, and the search asks for JSON with the key as a header alone", async () => {
    await provide(`${BASE()}/searx/search`);

    const hits = await searcher().search(SCOPE, { text: "harbour bells", limit: 5 });

    expect(hits).toEqual([
      { ref: "https://search.example/bells", title: "Harbour bells", snippet: "Bells hung in the harbour tower.", how: "words" },
      { ref: "https://search.example/tides", title: "Tide tables", snippet: "Tables by the quarter.", how: "words" },
      { ref: "https://search.example/bare", title: "A page with no words", snippet: "", how: "words" },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url.search).toBe("?q=harbour+bells&limit=5&format=json");
    expect(seen[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]?.url.href).not.toContain(KEY);
  });

  test("a provider that answers the old way is still read: a list or `{results}`, the snippet before the content and the description", async () => {
    await provide(`${BASE()}/old/list`);
    expect(await searcher().search(SCOPE, { text: "bells" })).toEqual([{ ref: "https://search.example/a", title: "Old list", snippet: "From the snippet.", how: "words" }]);
    await provide(`${BASE()}/old/results`, null);
    expect(await searcher().search(SCOPE, { text: "bells" })).toEqual([{ ref: "https://search.example/b", title: "Old results", snippet: "Also from the snippet.", how: "words" }]);
    expect(seen[1]?.authorization).toBeNull();
  });

  test("an address that already names a format keeps its own, and no second is added", async () => {
    await provide(`${BASE()}/searx/search?format=rss&lang=en`);

    await searcher().search(SCOPE, { text: "bells" });

    expect(seen[0]?.url.searchParams.getAll("format")).toEqual(["rss"]);
    expect(seen[0]?.url.searchParams.get("lang")).toBe("en");
    expect(seen[0]?.url.searchParams.get("q")).toBe("bells");
  });

  test("with no provider set nothing is asked and nothing is found", async () => {
    expect(await searcher().enabled(SCOPE)).toBe(false);
    expect(await searcher().search(SCOPE, { text: "bells" })).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("each way a search fails is a cause the contract names, in an error that holds neither the address nor the key, and nothing is logged here", async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const gone = closed.port;
    const away = `http://localhost:${gone}/search`;
    await closed.stop(true);
    const cases: [string, unknown][] = [
      [`${BASE()}/down`, { kind: "status", status: 503 }],
      [`${BASE()}/page`, { kind: "page" }],
      [`${BASE()}/moved`, { kind: "moved" }],
      // A real second, the least the setting takes.
      [`${BASE()}/slow`, { kind: "late", seconds: 1 }],
      [away, { kind: "unreachable" }],
      ["a provider, not an address", { kind: "other", words: "the provider's address is not a web address" }],
    ];
    for (const [address, cause] of cases) {
      await provide(`${address}${address.includes("?") ? "&" : "?"}token=${KEY}`);
      const failure = await searcher()
        .search(SCOPE, { text: "bells" })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).cause).toEqual(cause);
      for (const held of [(failure as Error).message, JSON.stringify((failure as Error).cause)]) {
        expect(held).not.toContain(KEY);
        expect(held).not.toContain(String(provider.port));
        expect(held).not.toContain(String(gone));
        expect(held).not.toContain("localhost");
      }
    }
    expect(bed.logs.join("\n")).not.toContain(KEY);
  });
});

describe("the Test press", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;
  let page: Record<string, string>;
  /** Whether the guidance in force has no line for the answer: the owner deleted it. */
  let deaf = false;
  const lines = async (): Promise<Lines> => Lines.parse((await shippedTexts().read("prompts", "connections-answers")) ?? "", ".prompts/connections-answers.md");
  const words = async (line: string, fields: Parameters<Lines["line"]>[1]): Promise<string | undefined> => (deaf ? undefined : (await lines()).line(line, fields));

  beforeEach(async () => {
    deaf = false;
    bed = await makeBed();
    app = await bed.open({
      areas: [
        { name: "connections", mount: (a) => a.routes.add("connections", connectionRoutes(testModelLayer(a.models), NO_TAG_CHECKS, () => OWNER, a.log)) },
        { name: "web", mount: (a) => a.routes.add("web", webRoutes({ secrets: a.secrets, config: CONFIG, words })) },
      ],
    });
    server = await app.start();
    page = { ...bearer(await makeKey(app, "web")), "content-type": "application/json" };
  });
  afterEach(async () => {
    await bed.remove();
  });

  const press = async (): Promise<{ ok: boolean; ms: number; said: string | null }> => {
    const answer = await fetch(`${server.url}/api/v1/connections/web/test`, { method: "POST", headers: page });
    expect(answer.status).toBe(200);
    return (await answer.json()) as { ok: boolean; ms: number; said: string | null };
  };
  const provide = (address: string) => app.secrets.write(WEB_PART, { address, key: KEY });

  test("a provider that answers is said with how many results it gave, in the line web_works; one that gave none with an excerpt says so", async () => {
    await provide(`${BASE()}/searx/search`);
    const works = await press();
    expect(works).toMatchObject({ ok: true });
    expect(works.said).toBe(`The web search provider answered a test search in ${works.ms} ms with 3 results.`);
    expect(seen[0]?.url.searchParams.get("q")).toBe("test");
    expect(seen[0]?.url.searchParams.get("format")).toBe("json");

    await provide(`${BASE()}/one`);
    const one = await press();
    expect(one.said).toBe(`The web search provider answered a test search in ${one.ms} ms with 1 result.`);
    await provide(`${BASE()}/bare`);
    const bare = await press();
    expect(bare.said).toBe(`The web search provider answered a test search in ${bare.ms} ms with 2 results, none of which carries an excerpt.`);
    await provide(`${BASE()}/none`);
    const none = await press();
    expect(none.said).toBe(`The web search provider answered a test search in ${none.ms} ms with 0 results.`);
  });

  test("each cause is said in its own words of web_fails, the provider's address and key in none of them", async () => {
    const PAGE = "it answered with a web page where results were asked for, so its address is not that of a search that answers in JSON (a SearXNG instance answers at /search, with JSON switched on in its own settings)";
    const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
    const away = `http://localhost:${closed.port}/search`;
    await closed.stop(true);
    const cases: [string, string][] = [
      [`${BASE()}/down`, "it answered 503"],
      [`${BASE()}/page`, PAGE],
      [`${BASE()}/moved`, "it sent the search to another address, which is not followed"],
      [`${BASE()}/slow`, "it gave no answer within 1 seconds"],
      [away, "it could not be reached"],
      ["a provider, not an address", "the provider's address is not a web address"],
    ];
    for (const [address, cause] of cases) {
      await provide(address);
      const failed = await press();

      expect(failed.ok).toBe(false);
      expect(failed.said).toBe(`The web search provider did not answer a test search: ${cause}.`);
      expect(JSON.stringify(failed)).not.toContain(KEY);
      expect(JSON.stringify(failed)).not.toContain("localhost");
    }
    expect(bed.logs.join("\n")).not.toContain(KEY);
  });

  test("with no provider saved it says so in the line web_none, and asks nobody", async () => {
    const none = await press();

    expect(none).toEqual({ ok: false, ms: 0, said: "No web search provider is set, so web_search is off. The user sets one on the Connections page." });
    expect(seen).toEqual([]);
  });

  test("a line the owner deleted is no sentence at all, and the press still says whether the provider answered", async () => {
    deaf = true;
    await provide(`${BASE()}/searx/search`);
    expect(await press()).toMatchObject({ ok: true, said: null });
    await provide(`${BASE()}/down`);
    expect(await press()).toMatchObject({ ok: false, said: null });
  });

  test("it makes one search and changes no setting: the secrets file, the global config and what the page reads of the provider stand as they were", async () => {
    await provide(`${BASE()}/searx/search`);
    const before = [await readFile(app.paths.secrets, "utf8"), await readFile(app.paths.globalConfig, "utf8").catch(() => null)];
    const shown = await (await fetch(`${server.url}/api/v1/connections/web`, { headers: page })).text();

    await press();

    expect(seen).toHaveLength(1);
    expect([await readFile(app.paths.secrets, "utf8"), await readFile(app.paths.globalConfig, "utf8").catch(() => null)]).toEqual(before);
    expect(await (await fetch(`${server.url}/api/v1/connections/web`, { headers: page })).text()).toBe(shown);
    expect(shown).not.toContain(KEY);
  });
});

describe("simulated web provider", () => {
  let bed: Bed;
  let app: App;
  const address = "https://search.example/find?format=json&lang=en";
  const text = "invented query";
  const privateReason = "invented private instruction";
  const bytes = new TextEncoder().encode(JSON.stringify([{ url: "a", content: "🌊" }, { url: "b".repeat(1024) }]));
  const query = (signal: AbortSignal, maxBytes = bytes.length): WebQuery =>
    Object.defineProperties({ text, limit: 1 }, { signal: { value: signal }, maxBytes: { value: maxBytes } });
  const config = (cap: number) => () => readConfig([{ level: "global", file: "RPE-global.yml",
    text: `tools:\n  maxAnswerBytes: ${cap}\nweb:\n  hits: 2\n  timeoutSeconds: 1\n` }], null);
  const port = (cap = bytes.length) => webSearcher({ secrets: app.secrets, config: config(cap) });
  let respond: (request: Request) => Promise<Response>;
  const requests: Request[] = [];
  const simulate = () => spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (...[input, init]: Parameters<typeof fetch>) => {
    const request = new Request(input, init);
    requests.push(request);
    return respond(request);
  }, { preconnect: fetch.preconnect }));
  let stub: ReturnType<typeof simulate>;

  beforeEach(async () => {
    bed = await makeBed();
    app = await bed.open();
    await app.secrets.write(WEB_PART, { address, key: KEY });
    requests.length = 0;
    respond = async () => Response.json({ results: RESULTS });
    stub = simulate();
  });
  afterEach(async () => {
    stub.mockRestore();
    await bed.remove();
  });

  async function failed(result: Promise<unknown>, cause: unknown) {
    const error = await result.then(() => null, (reason: unknown) => reason);
    if (!(error instanceof Error)) throw new Error("Expected a failed search");
    expect(error.cause).toEqual(cause);
    for (const value of [KEY, address, text, privateReason]) {
      expect([error.message, JSON.stringify(error.cause), ...bed.logs].join("\n")).not.toContain(value);
    }
  }

  test("a disabled provider, pre-abort, abort during lookup and invalid operation caps never dispatch", async () => {
    const caller = new AbortController();
    for (const cap of [0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await failed(port().search(SCOPE, query(caller.signal, cap)), { kind: "page" });
    }
    const pending = port().search(SCOPE, query(caller.signal));
    caller.abort(privateReason);
    await failed(pending, { kind: "unreachable" });
    await failed(port().search(SCOPE, query(caller.signal)), { kind: "unreachable" });
    await app.secrets.write(WEB_PART, null);
    expect(await port().enabled(SCOPE)).toBe(false);
    expect(await port().search(SCOPE, { text })).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  test("hidden controls bound bytes across split UTF-8 and never reach the provider", async () => {
    const signal = new AbortController().signal;
    const cancelled: unknown[] = [];
    respond = async () => new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        if (requests.length === 1) controller.close();
      },
      cancel(reason) { cancelled.push(reason); },
    }));
    expect(await port().search(SCOPE, query(signal))).toEqual([{ ref: "a", title: "a", snippet: "🌊", how: "words" }]);
    expect(requests[0].url).toBe(address + "&q=invented+query&limit=1");
    expect(requests[0].redirect).toBe("error");
    expect(requests[0].headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(requests[0].body).toBeNull();
    await failed(port().search(SCOPE, query(signal, bytes.length - 1)), { kind: "page" });
    await failed(port(bytes.length - 1).search(SCOPE, query(signal)), { kind: "page" });
    await failed(port(bytes.length - 1).search(SCOPE, { text }), { kind: "page" });
    expect(cancelled).toEqual([undefined, undefined, undefined]);
  });

  test("a transport ignoring stop cannot keep headers pending or leak a late body", async () => {
    const caller = new AbortController();
    const started = Promise.withResolvers<void>();
    const late = Promise.withResolvers<Response>();
    const cancelled = Promise.withResolvers<unknown>();
    respond = () => { started.resolve(); return late.promise; };
    const pending = port().search(SCOPE, query(caller.signal));
    await started.promise;
    caller.abort(privateReason);
    await failed(pending, { kind: "unreachable" });
    expect(requests[0].signal.aborted).toBe(true);
    expect(requests[0].signal.reason).not.toBe(privateReason);
    late.resolve(new Response(new ReadableStream({ cancel: cancelled.resolve })));
    expect(await cancelled.promise).toBeUndefined();
  });

  test("caller cancellation and the shorter provider deadline stop hanging body reads and release locks", async () => {
    for (const abort of [true, false]) {
      const caller = new AbortController();
      const reading = Promise.withResolvers<void>();
      const cancelled: unknown[] = [];
      const stream = new ReadableStream({
        start(controller) { controller.enqueue(bytes.slice(0, 1)); },
        pull() { reading.resolve(); },
        cancel(reason) { cancelled.push(reason); return new Promise<void>(() => {}); },
      });
      respond = async () => new Response(stream);
      const pending = port().search(SCOPE, query(caller.signal));
      await reading.promise;
      if (abort) caller.abort(privateReason);
      await failed(pending, abort ? { kind: "unreachable" } : { kind: "late", seconds: 1 });
      expect(cancelled).toEqual([undefined]);
      expect(stream.locked).toBe(false);
    }
    respond = () => new Promise<never>(() => {});
    await failed(port().search(SCOPE, { text }), { kind: "late", seconds: 1 });
  });

  test("refused, malformed, empty and non-progressing responses expose only the named cause", async () => {
    const cancelled: unknown[] = [];
    for (const status of [302, 503, 200]) {
      respond = async () => new Response(new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array()); },
        cancel(reason) { cancelled.push(reason); },
      }), { status });
      await failed(port(2).search(SCOPE, { text }), status === 302 ? { kind: "moved" } : status === 503 ? { kind: "status", status } : { kind: "page" });
    }
    expect(cancelled).toEqual([undefined, undefined, undefined]);
    for (const body of [null, "", "<html>"]) {
      respond = async () => new Response(body);
      await failed(port().search(SCOPE, { text }), { kind: "page" });
    }
    respond = async () => { throw Object.assign(new Error(privateReason), { code: "UnexpectedRedirect" }); };
    await failed(port().search(SCOPE, { text }), { kind: "moved" });
    const error = new Error([KEY, text, address, privateReason].join(" "), { cause: { kind: "other", words: privateReason } });
    respond = async () => { throw error; };
    await failed(port().search(SCOPE, { text }), { kind: "unreachable" });
    respond = async () => new Response(new ReadableStream({ start(controller) { controller.error(error); } }));
    await failed(port().search(SCOPE, { text }), { kind: "unreachable" });
  });

  test("legacy and Connections searches use global hits and the configured answer cap", async () => {
    const calls: string[] = [];
    const press = (cap: number) => callRoute(webRoutes({ secrets: app.secrets, config: config(cap),
      words: async (line) => { calls.push(line); return undefined; } })[2], { user: OWNER });
    expect(await port(2048).search(SCOPE, { text })).toMatchObject([{ snippet: RESULTS[0].content }, { snippet: RESULTS[1].description }]);
    // The global byte setting accepts 1024 and above.
    respond = async () => Response.json({ results: RESULTS, extra: "x".repeat(1024) });
    expect(await press(2048)).toMatchObject({ ok: true });
    expect(await press(1024)).toMatchObject({ ok: false });
    expect(requests[1].url).toBe(address + "&q=test&limit=2");
    expect(requests).toHaveLength(3);
    await app.secrets.write(WEB_PART, null);
    expect(await press(1024)).toMatchObject({ ok: false });
    expect(requests).toHaveLength(3);
    expect(calls).toEqual(["web_works", "web_fails", "web_none"]);
    await app.secrets.write(WEB_PART, { address, key: null });
    respond = async () => Response.json([{ url: "a", snippet: "first", content: "second" }]);
    expect(await port(2048).search(SCOPE, { text })).toEqual([{ ref: "a", title: "a", snippet: "first", how: "words" }]);
    expect(requests[3].headers.has("authorization")).toBe(false);
  });
});

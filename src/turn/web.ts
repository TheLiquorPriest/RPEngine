// RPE's own web searcher (plan §6.8 `web_search`, §16; R-71, R-125): a search provider he sets on the Connections page, its address and
// its key kept together in the secrets file (part `web`), the key sent to that address alone (R-53: a key follows the address it was
// given for, so an address set anew takes no key but one given with it). Off until he sets one: RPH's `web_search` then answers that it
// is off, and nothing leaves the machine. A search asks `<address>?q=<words>&limit=<n>&format=json` (a `format` the address already
// names stands) and reads a JSON list of `{ url, title, snippet }` or one under `results`, a result's excerpt from its `snippet`, else
// its `content` (a SearXNG instance's), else its `description`; no redirect is followed, and the provider's answer is waited for as long
// as `web.timeoutSeconds` or the operation allows. Both tools.maxAnswerBytes and the operation bound the raw response.
// A search that fails rejects with an error whose `cause` is one of the contract's (`WebSearchCause`) and
// whose words hold neither the address nor the key; the harness logs it. His press of Test on the Connections page makes one search for
// the word "test" on the saved provider and answers in the words of `.prompts/connections-answers.md` (`web_works`, `web_fails`).

import type { SearchHit, WebQuery, WebSearchCause, WebSearchPort } from "../app/host-contracts";
import { SETTINGS } from "rp-harness/helpers";
import { type App, route, RouteError, shape } from "../app";
import type { ConfigRead } from "../app/config-read";
import type { Fields } from "../app/guidance";
import { isRecord, type JsonValue } from "../shared/json";

/** The Assistant's connections answers (`.prompts/connections-answers.md`), whose lines `web_works` and `web_fails` the Test press is answered in. */
export const CONNECTIONS_ANSWERS = "connections-answers";

/** The secrets file's part the provider is kept in. */
export const WEB_PART = "web";

const GLOBAL = ["shipped", "global"] as const;

export const WEB_SETTING_DEFS = {
  hits: { key: "web.hits", default: 10, takes: { type: "whole", least: 1 }, levels: GLOBAL, perConnection: false, name: "Web search hits", about: "The hits a web search gives when the agent names no number.", effect: "use" },
  timeout: { key: "web.timeoutSeconds", default: 30, takes: { type: "number", least: 1 }, levels: GLOBAL, perConnection: false, name: "Web search wait", about: "Seconds a web search waits for the provider's answer before it says the search failed.", effect: "use" },
} as const;

/** The provider as the secrets file keeps it: its address, and the key given for that address, if any. */
interface WebProvider {
  address: string;
  key: string | null;
}

function providerOf(value: JsonValue | null): WebProvider | null {
  if (!isRecord(value) || typeof value.address !== "string" || value.address.trim() === "") return null;
  return { address: value.address, key: typeof value.key === "string" && value.key !== "" ? value.key : null };
}

/** What Bun's fetch says when it meets a redirect it was told not to follow. */
const REDIRECT_REFUSED = /\bUnexpectedRedirect\b/;

/** The error a failed search rejects with: its `cause` is the contract's, and its words hold nothing of the address or the key. */
function failure(cause: WebSearchCause): Error {
  return new Error(`The web search failed: ${JSON.stringify(cause)}`, { cause });
}

/** Why a search that got no answer did not: the wait ran out, a redirect was met and not followed, or no server was reached. The fetch's own words are never kept. */
function unanswered(error: unknown, seconds: number): WebSearchCause {
  if (error instanceof Error && error.name === "TimeoutError") return { kind: "late", seconds };
  const details = error instanceof Error ? [error.name, error.message, "code" in error && error.code] : [error];
  return details.some((value) => typeof value === "string" && REDIRECT_REFUSED.test(value)) ? { kind: "moved" } : { kind: "unreachable" };
}

/** A result's excerpt: its `snippet`, else its `content`, else its `description`; none where it has no text in any. */
function excerptOf(result: Record<string, unknown>): string {
  for (const name of ["snippet", "content", "description"]) {
    const value = result[name];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}

export interface WebDeps {
  secrets: App["secrets"];
  /** The levels every chat shares, read at each search. */
  config(): ConfigRead;
}

const ANSWER_MAX = SETTINGS.find((setting) => setting.key === "tools.maxAnswerBytes");

/** Stop the stream itself on cancellation. A response can outlive fetch, and its
 * source need not settle cancellation. Never forward the caller's reason. */
async function readResults(body: ReadableStream<Uint8Array>, signal: AbortSignal, remaining: number, expires: number): Promise<unknown> {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    const decoder = new TextDecoder();
    let text = "";
    // Bound non-progress separately, without charging empty chunks as bytes.
    let empty = remaining;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      // A continuously ready stream can starve the timer.
      if (performance.now() >= expires) throw new DOMException("", "TimeoutError");
      if (done) {
        complete = true;
        return JSON.parse(text + decoder.decode());
      }
      if (value.byteLength === 0) empty--;
      if (empty < 0 || value.byteLength > remaining) throw new SyntaxError();
      remaining -= value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete && !signal.aborted) cancel();
    reader.releaseLock();
  }
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

/** One search on `set`: its hits, or why it was not answered. */
async function ask(deps: WebDeps, set: WebProvider, { text, limit, signal: caller, maxBytes }: WebQuery): Promise<{ hits: SearchHit[] } | { cause: WebSearchCause }> {
  const config = deps.config();
  const { hits, timeout: seconds } = config.numbers(WEB_SETTING_DEFS);
  const most = limit ?? hits;
  const local = ANSWER_MAX && config.value(ANSWER_MAX);
  const budget = maxBytes === undefined ? local : maxBytes;
  if (typeof local !== "number" || !Number.isSafeInteger(local) || local < 1 ||
      typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 1) return { cause: { kind: "page" } };
  const url = URL.parse(set.address);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    return { cause: { kind: "other", words: "the provider's address is not a web address" } };
  }
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(most));
  if (!url.searchParams.has("format")) url.searchParams.set("format", "json");
  const headers: Record<string, string> = { accept: "application/json", ...(set.key !== null ? { authorization: `Bearer ${set.key}` } : {}) };
  if (caller?.aborted) return { cause: { kind: "unreachable" } };
  const controller = new AbortController();
  const { signal } = controller;
  const stopped = Promise.withResolvers<void>();
  const stop = () => {
    stopped.resolve();
    controller.abort();
  };
  const expires = performance.now() + seconds * 1000;
  const timer = setTimeout(stop, seconds * 1000);
  caller?.addEventListener("abort", stop, { once: true });
  let body: unknown;
  try {
    // Settle even if the transport ignores abort, disposing any late response.
    const pending = fetch(url, { headers, redirect: "error", signal });
    const response = await Promise.race([pending, stopped.promise]);
    if (!response) {
      void pending.then(discard, () => {});
      return { cause: caller?.aborted ? { kind: "unreachable" } : { kind: "late", seconds } };
    }
    if (performance.now() >= expires) stop();
    if (signal.aborted || response.redirected || !response.ok) {
      discard(response);
      signal.throwIfAborted();
      const { status } = response;
      if (response.redirected || (status >= 300 && status < 400)) return { cause: { kind: "moved" } };
      if (!Number.isInteger(status) || status < 100 || status > 599) return { cause: { kind: "unreachable" } };
      return { cause: { kind: "status", status } };
    }
    if (!response.body) return { cause: { kind: "page" } };
    body = await readResults(response.body, signal, Math.min(local, budget), expires);
    signal.throwIfAborted();
    if (performance.now() >= expires) return { cause: { kind: "late", seconds } };
  } catch (error) {
    if (caller?.aborted) return { cause: { kind: "unreachable" } };
    if (signal.aborted) return { cause: { kind: "late", seconds } };
    return { cause: error instanceof SyntaxError ? { kind: "page" } : unanswered(error, seconds) };
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", stop);
  }
  const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.results) ? body.results : [];
  return { hits: list.slice(0, most).flatMap((r): SearchHit[] => (isRecord(r) && typeof r.url === "string" ? [{ ref: r.url, title: typeof r.title === "string" ? r.title : r.url, snippet: excerptOf(r), how: "words" }] : [])) };
}

export function webSearcher(deps: WebDeps): WebSearchPort {
  const provider = async (): Promise<WebProvider | null> => providerOf(await deps.secrets.read(WEB_PART));
  return {
    enabled: async () => (await provider()) !== null,
    async search(_scope, query) {
      if (query.signal?.aborted) throw failure({ kind: "unreachable" });
      const set = await provider();
      if (query.signal?.aborted) throw failure({ kind: "unreachable" });
      if (set === null) return [];
      const found = await ask(deps, set, query);
      if ("cause" in found) throw failure(found.cause);
      return found.hits;
    },
  };
}

/** What the Test press is answered with, and the words it is answered in. */
export interface WebTestDeps extends WebDeps {
  /** A line of `.prompts/connections-answers.md` as the guidance in force words it, filled with `fields`; none where the file has no such line. */
  words(line: string, fields: Fields): Promise<string | undefined>;
}

/** The fields of `web_fails` a cause fills: its own section's, and the number or words that section reads. */
function failsFields(cause: WebSearchCause): Fields {
  switch (cause.kind) {
    case "status":
      return { status: cause.status };
    case "late":
      return { late: true, seconds: cause.seconds };
    case "other":
      return { other: cause.words };
    case "page":
      return { page: true };
    case "unreachable":
      return { unreachable: true };
    case "moved":
      return { moved: true };
  }
}

/** One search for the word "test" on the saved provider: whether it answered and how long it took, and the sentence that says how it went. Nothing is changed. */
async function tested(deps: WebTestDeps): Promise<{ ok: boolean; ms: number; said: string | null }> {
  const set = providerOf(await deps.secrets.read(WEB_PART));
  if (set === null) return { ok: false, ms: 0, said: (await deps.words("web_none", {})) ?? null };
  const began = performance.now();
  const found = await ask(deps, set, { text: "test" });
  const ms = Math.round(performance.now() - began);
  if ("cause" in found) return { ok: false, ms, said: (await deps.words("web_fails", failsFields(found.cause))) ?? null };
  const count = found.hits.length;
  return { ok: true, ms, said: (await deps.words("web_works", { ms, count, one: count === 1, bare: count > 0 && found.hits.every((hit) => hit.snippet === "") })) ?? null };
}

const T = shape.text();
const webShown = shape.named("WebProviderShown", "The web search provider he set, as the Connections page shows it: its address (null: none, so web_search is off) and whether a key is kept for it; never the key.", shape.object({ address: shape.nullable(T), key: shape.yesNo() }));
const webSet = shape.named(
  "WebProviderSet",
  "The web search provider he sets: its address (null takes it away and web_search is off), and a key for it (left out: the kept key stays only if the address is the same; null: no key).",
  shape.object({ address: shape.nullable(T), key: shape.optional(shape.nullable(T)) }),
);
const webTested = shape.object({
  ok: shape.field(shape.yesNo(), "Whether the provider answered the test search."),
  ms: shape.field(shape.whole(), "How long the test search took, in milliseconds."),
  said: shape.field(shape.nullable(T), "The sentence the page shows: that it answered, with how many results, or why it did not."),
});

/** The web search provider as the page shows it: its address (null: none) and whether a key is kept for it; never the key. */
const shown = (set: WebProvider | null) => ({ address: set?.address ?? null, key: set?.key !== null && set?.key !== undefined });

/** The web search provider he set, as the Connections page reads it, as a function, for the parts of RPE that read it as the page does (the Assistant's tools): its address and whether a key is kept, never the key. */
export async function webShownOf(secrets: App["secrets"]) {
  return shown(providerOf(await secrets.read(WEB_PART)));
}

/** The Connections page's routes of the web search provider: read it (never its key), set or take it away (his own press), and test it with one search. */
export function webRoutes(deps: WebTestDeps) {
  const { secrets } = deps;
  return [
    route({
      method: "GET",
      path: "/api/v1/connections/web",
      access: "page",
      group: "connections",
      does: "The web search provider web_search asks: its address, and whether a key is kept for it.",
      reply: webShown,
      handle: () => webShownOf(secrets),
    }),
    route({
      method: "PUT",
      path: "/api/v1/connections/web",
      access: "page",
      group: "connections",
      does: "Sets the web search provider web_search asks, or takes it away; a key follows the address it was given for.",
      body: webSet,
      reply: webShown,
      handle: async ({ body }) => {
        if (body.address === null || body.address.trim() === "") {
          await secrets.write(WEB_PART, null);
          return shown(null);
        }
        let url: URL;
        try {
          url = new URL(body.address.trim());
        } catch {
          throw new RouteError(400, `${body.address} is not an address.`);
        }
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new RouteError(400, `A web search provider is asked over http or https, not ${url.protocol}.`);
        const was = providerOf(await secrets.read(WEB_PART));
        const address = url.toString();
        const key = body.key === undefined ? (was?.address === address ? was.key : null) : body.key === null || body.key === "" ? null : body.key;
        const set: WebProvider = { address, key };
        await secrets.write(WEB_PART, { address, key });
        return shown(set);
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/connections/web/test",
      access: "page",
      group: "connections",
      does: "Makes one test search on the saved web search provider and says whether it answered and, where it did not, why. Changes nothing.",
      reply: webTested,
      handle: () => tested(deps),
    }),
  ] as const;
}

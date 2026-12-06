// RPE's own web searcher (plan §6.8 `web_search`, §16; R-71, R-125): a search provider he sets on the Connections page, its address and
// its key kept together in the secrets file (part `web`), the key sent to that address alone (R-53: a key follows the address it was
// given for, so an address set anew takes no key but one given with it). Off until he sets one: RPH's `web_search` then answers that it
// is off, and nothing leaves the machine. A search asks `<address>?q=<words>&limit=<n>&format=json` (a `format` the address already
// names stands) and reads a JSON list of `{ url, title, snippet }` or one under `results`, a result's excerpt from its `snippet`, else
// its `content` (a SearXNG instance's), else its `description`; no redirect is followed, and the provider's answer is waited for as long
// as `web.timeoutSeconds` says. A search that fails rejects with an error whose `cause` is one of the contract's (`WebSearchCause`) and
// whose words hold neither the address nor the key; the harness logs it. His press of Test on the Connections page makes one search for
// the word "test" on the saved provider and answers in the words of `.prompts/connections-answers.md` (`web_works`, `web_fails`).

import type { SearchHit, WebSearchPort } from "rp-harness/contract";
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

/**
 * The contract's `WebSearchCause` (`rp-harness/contract`), which the RPH this build pins does not carry yet: this declaration is to be
 * replaced by that import when the pin moves.
 */
export type WebSearchCause =
  | { kind: "status"; status: number }
  | { kind: "page" }
  | { kind: "late"; seconds: number }
  | { kind: "unreachable" }
  | { kind: "moved" }
  | { kind: "other"; words: string };

/** What Bun's fetch says when it meets a redirect it was told not to follow. */
const REDIRECT_REFUSED = /\bUnexpectedRedirect\b/;

/** The error a failed search rejects with: its `cause` is the contract's, and its words hold nothing of the address or the key. */
function failure(cause: WebSearchCause): Error {
  return new Error(`The web search failed: ${JSON.stringify(cause)}`, { cause });
}

/** Why a search that got no answer did not: the wait ran out, a redirect was met and not followed, or no server was reached. The fetch's own words are never kept. */
function unanswered(error: unknown, seconds: number): WebSearchCause {
  if (error instanceof Error && error.name === "TimeoutError") return { kind: "late", seconds };
  const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
  return REDIRECT_REFUSED.test(said) ? { kind: "moved" } : { kind: "unreachable" };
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

/** One search on `set`: its hits, or why it was not answered. */
async function ask(deps: WebDeps, set: WebProvider, text: string, limit?: number): Promise<{ hits: SearchHit[] } | { cause: WebSearchCause }> {
  const config = deps.config();
  const most = limit ?? (config.value(WEB_SETTING_DEFS.hits) as number);
  const seconds = config.value(WEB_SETTING_DEFS.timeout) as number;
  let url: URL;
  try {
    url = new URL(set.address);
  } catch {
    return { cause: { kind: "other", words: "the provider's address is not a web address" } };
  }
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(most));
  if (!url.searchParams.has("format")) url.searchParams.set("format", "json");
  const headers: Record<string, string> = { accept: "application/json", ...(set.key !== null ? { authorization: `Bearer ${set.key}` } : {}) };
  let response: Response;
  try {
    response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(seconds * 1000) });
  } catch (error) {
    return { cause: unanswered(error, seconds) };
  }
  if (!response.ok) return { cause: { kind: "status", status: response.status } };
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // An answer that is no JSON is a page; one that stopped coming is one of the others.
    return { cause: error instanceof SyntaxError ? { kind: "page" } : unanswered(error, seconds) };
  }
  const list = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.results) ? body.results : [];
  return { hits: list.slice(0, most).flatMap((r): SearchHit[] => (isRecord(r) && typeof r.url === "string" ? [{ ref: r.url, title: typeof r.title === "string" ? r.title : r.url, snippet: excerptOf(r), how: "words" }] : [])) };
}

export function webSearcher(deps: WebDeps): WebSearchPort {
  const provider = async (): Promise<WebProvider | null> => providerOf(await deps.secrets.read(WEB_PART));
  return {
    enabled: async () => (await provider()) !== null,
    async search(_scope, query) {
      const set = await provider();
      if (set === null) return [];
      const found = await ask(deps, set, query.text, query.limit);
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
  const found = await ask(deps, set, "test");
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

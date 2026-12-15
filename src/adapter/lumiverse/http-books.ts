// One request's view through the signed-in routes. No memo or index fallback.
// Lumiverse offers offset pages, not a read transaction. Pin every response used
// for selection and projection and compare it again before disclosing the result.
import { isDeepStrictEqual } from "node:util";
import type { Workers } from "../../app/workers/pool";
import { checked, type ReadBrief, ReadRefused } from "../../app/workers/reads";
import { isRecord } from "../../shared/json";
import { attachedBooks, type UserBooks } from "./books";
import { bookFrom, characterFrom, chatFrom, entryFrom, personaFrom, type LvBook, type LvEntry } from "./rows";
import type { LumiverseSession } from "./session";

export interface HttpBooks {
  books: Pick<UserBooks, "attached" | "book" | "entries" | "entry">;
  current(): boolean;
  verify(): Promise<void>;
}

function stale(): never { throw new ReadRefused("stale"); }
function oversized(): never { throw new ReadRefused("oversized"); }
function unavailable(): never { throw new ReadRefused("unavailable"); }

function segment(id: string) {
  if (!id || id === "." || id === "..") unavailable();
  return encodeURIComponent(id);
}

export function httpBooks(session: LumiverseSession, user: string, brief: ReadBrief, workers: Workers, signal: AbortSignal, mounted: () => boolean, pageSize: number): HttpBooks {
  const reader = session.bookReader(user) ?? unavailable();
  const most = brief.limits.readSources;
  const limit = Math.min(pageSize, most);
  const evidence = new Map<string, string>();
  const current = () => mounted() && reader.current();
  const check = (asker = user) => {
    signal.throwIfAborted();
    if (user !== asker || !current()) stale();
  };
  // Never consume an unbounded success or error body. Charge decoded transport
  // bytes once as they arrive, including the verification pass. Only the first
  // pass retains a buffer and transfers it to a cancellable JSON worker.
  async function fetchPage(path: string, verify: boolean) {
    check();
    const response = await reader.get(path, signal) ?? stale();
    const stream = response.body?.getReader();
    const cancel = () => { void stream?.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      check();
      if (response.redirected || (response.status !== 200 && response.status !== 404)) unavailable();
      const length = response.headers.get("content-length");
      if (length !== null && Number(length) > brief.remaining) oversized();
      const hash = new Bun.CryptoHasher("sha256");
      const sink = verify || response.status === 404 ? null : new Bun.ArrayBufferSink();
      sink?.start();
      let size = 0;
      let chunks = 0;
      if (stream) for (;;) {
        const chunk = await stream.read();
        check();
        if (chunk.done) break;
        if (!chunk.value.byteLength) unavailable();
        size += chunk.value.byteLength;
        brief.remaining -= chunk.value.byteLength;
        if (brief.remaining < 0) oversized();
        hash.update(chunk.value);
        sink?.write(chunk.value);
        if (++chunks % pageSize === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          check();
        }
      }
      if (length !== null && !response.headers.has("content-encoding") && Number(length) !== size) unavailable();
      const stamp = [response.status, size, hash.digest("hex"), response.headers.get("etag")].join("/");
      if (verify || evidence.has(path)) {
        if (stamp !== evidence.get(path)) stale();
        if (verify) return null;
      }
      evidence.set(path, stamp);
      if (!sink) return null;
      const buffer = sink.end();
      const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
      if (bytes.byteLength !== size) unavailable();
      const result = await workers.run("bookPage", { bytes, remaining: brief.remaining }, [bytes.buffer], { signal });
      check();
      const body = checked(brief, result, signal);
      if (!isRecord(body)) unavailable();
      return body;
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
      stream?.releaseLock();
    }
  }
  function row(value: unknown, id?: string) {
    if (!isRecord(value) || typeof value.id !== "string" || !value.id) unavailable();
    if ((id !== undefined && value.id !== id) || ("user_id" in value && value.user_id !== user)) stale();
    return value;
  }
  function page(value: unknown, offset: number, count?: number, size = limit) {
    if (!isRecord(value) || !Array.isArray(value.data) || typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0) unavailable();
    if (("user_id" in value && value.user_id !== user) || value.limit !== size || value.offset !== offset || (count !== undefined && value.total !== count) ||
        value.data.length !== Math.min(size, value.total - offset)) stale();
    if (value.total > most * limit) oversized();
    return { rows: value.data.map((item: unknown) => row(item)), total: value.total };
  }

  // Use the same speaker, persona, group and temporary-chat rules as the file reader.
  const attachments = {
    async chat(id: string) {
      const item = row(await fetchPage(`/api/v1/chats/${segment(id)}?messages=false`, false), id);
      if (item.user_id !== user || !isRecord(item.metadata) ||
          !(item.character_id === null || typeof item.character_id === "string")) unavailable();
      return chatFrom(item);
    },
    async character(id: string) {
      const item = await fetchPage(`/api/v1/characters/${segment(id)}`, false);
      if (!item) return null;
      if (!isRecord(item.extensions) || !("user_id" in item)) unavailable();
      return characterFrom({ id: row(item, id).id, extensions: item.extensions });
    },
    async persona(id: string) {
      const item = await fetchPage(`/api/v1/personas/${segment(id)}`, false);
      return item && persona(row(item, id));
    },
    async defaultPersona() {
      const seen = new Set<string>();
      let total: number | undefined;
      let found = null;
      for (let offset = 0; total === undefined || offset < total; offset += limit) {
        const result = page(await fetchPage(`/api/v1/personas?limit=${limit}&offset=${offset}`, false), offset, total);
        total = result.total;
        for (const item of result.rows) {
          const p = persona(item);
          if (seen.has(p.id)) stale();
          seen.add(p.id);
          if (p.isDefault) {
            if (found) stale();
            found = p;
          }
        }
      }
      return found;
    },
    async setting(key: string) {
      const item = await fetchPage(`/api/v1/settings/${segment(key)}`, false);
      if (!item) return null;
      if (item.key !== key || ("user_id" in item && item.user_id !== user)) stale();
      const value = item.value;
      if (value !== null && !(key === "activePersonaId" ? typeof value === "string" :
        Array.isArray(value) && value.every((id: unknown) => typeof id === "string"))) unavailable();
      return { key, value: typeof value === "string" ? value : Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : null, updatedAt: 0 };
    },
  };
  function persona(item: Record<string, unknown>) {
    if (!("user_id" in item) || !(item.attached_world_book_id === null || typeof item.attached_world_book_id === "string") ||
        !(typeof item.is_default === "boolean" || item.is_default === 0 || item.is_default === 1)) unavailable();
    return personaFrom({ id: item.id, attached_world_book_id: item.attached_world_book_id, is_default: item.is_default });
  }

  const books = new Map<string, { book: LvBook; entries: LvEntry[] } | null>();
  const byId = new Map<string, LvEntry>();
  let pages = 0;
  // No route looks up one entry. Fetch only a named book, once, including for
  // secret originals. A duplicate, skipped or short page invalidates the read.
  async function load(id: string) {
    check();
    if (books.has(id)) return books.get(id) ?? null;
    if (books.size >= most) oversized();
    const path = `/api/v1/world-books/${segment(id)}`;
    const detail = await fetchPage(path + "?limit=1&offset=0", false);
    if (!detail) {
      books.set(id, null);
      return null;
    }
    if (typeof detail.name !== "string" || !isRecord(detail.metadata) || !Number.isSafeInteger(detail.updated_at)) unavailable();
    const book = bookFrom(row(detail, id));
    const first = page(detail.entries, 0, undefined, 1);
    const entries: LvEntry[] = [];
    if (Math.ceil(first.total / limit) > most - pages) oversized();
    for (let offset = 0; offset < first.total; offset += limit) {
      pages++;
      const result = page(await fetchPage(`${path}/entries?limit=${limit}&offset=${offset}`, false), offset, first.total);
      if (offset === 0 && !isDeepStrictEqual(first.rows[0], result.rows[0])) stale();
      for (const item of result.rows) {
        if (item.world_book_id !== id) stale();
        if (!Number.isSafeInteger(item.revision) || typeof item.revision !== "number" || item.revision < 1 ||
            !Number.isSafeInteger(item.order_value) || typeof item.content !== "string" || typeof item.comment !== "string" ||
            !Array.isArray(item.key) || !Array.isArray(item.keysecondary) || !isRecord(item.extensions) ||
            typeof item.disabled !== "boolean" || typeof item.constant !== "boolean" ||
            typeof item.selective !== "boolean" || typeof item.vectorized !== "boolean" ||
            !Number.isSafeInteger(item.updated_at)) unavailable();
        const entry = entryFrom(item);
        const prev = entries.at(-1);
        if (byId.has(entry.id) || (prev && (entry.order < prev.order || (entry.order === prev.order && entry.id <= prev.id)))) stale();
        byId.set(entry.id, entry);
        entries.push(entry);
      }
    }
    const result = { book, entries };
    books.set(id, result);
    return result;
  }

  return {
    current,
    async verify() {
      for (const path of evidence.keys()) await fetchPage(path, true);
      check();
    },
    books: {
      attached: async (asker, chat, at) => { check(asker); return attachedBooks(attachments, chat, at, most); },
      book: async (asker, id) => { check(asker); return (await load(id))?.book ?? null; },
      entries: async (asker, id) => { check(asker); return (await load(id))?.entries ?? []; },
      entry: async (asker, id, book) => {
        check(asker);
        if (!book) unavailable();
        await load(book);
        check(asker);
        const entry = byId.get(id);
        return entry?.book === book ? entry : null;
      },
    },
  };
}

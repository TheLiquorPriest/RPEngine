// The Assistant's `lore_pages` family: what the user reads and does on the Lore pages beyond his books, entries, pins and proposals (`lore_owner`): Make
// secret and Make public on an entry, the world's lore index written as an entry, the book-by-book move to secret marks (read, apply, confirm, restore),
// a chat's lore index (its entries with the lines the index holds, where indexing stands, the user's own lines for an entry), the overlays on its path, the
// projection book (read, applied now), and the record of every write RPE made to his lore with the entry put back. Each calls the functions the page's routes
// call (`buildLoreOps`, `loreIndexOps`, `projectionOps`, and the writes of `proposalOwner`, the `loreproposals` service `lore_owner` reads its proposals
// through), which the build and lore areas give once their routes are made, so each does what the
// page does, in the same words of refusal. RPE writes the user's lore only on his word: each writing tool's text says he is asked first. Words:
// `.tools/<tool>.md`, `.tools/lore_pages.md`, `.prompts/lore_pages-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { BuildLoreOps } from "../../build/lore/routes";
import { oneOf, type Reply, TEXT, WHOLE } from "../../iface/kit";
import type { LoreIndexOps } from "../../lore/index-routes";
import type { ProjectionOps } from "../../lore/projection-routes";
import { isRecord } from "../../shared/json";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What Build's lore routes do to his lore (`buildLoreOps`), which the build area gives once its routes are made. */
    lorebooks: () => BuildLoreOps;
    /** What the lore index's routes read and edit (`loreIndexOps`), which the lore area gives once its routes are made. */
    loreindex: () => LoreIndexOps;
    /** What the projection book's routes do (`projectionOps`), which the lore area gives once its routes are made. */
    loreprojection: () => ProjectionOps;
  }
}

const NULLABLE_TEXT: JsonObject = { anyOf: [TEXT, { type: "null" }] };
const NULLABLE_STRINGS: JsonObject = { anyOf: [{ type: "array", items: TEXT }, { type: "null" }] };
const NULLABLE_BINDINGS: JsonObject = { anyOf: [{ type: "array", items: { type: "object", properties: { what: TEXT, aspect: TEXT }, required: ["what"] } }, { type: "null" }] };

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** Runs a tool on a service an area gives; a refusal in RPE's words (a `RouteError`) is said to the model as the answer. */
async function serving<S>(call: AssistantCall, service: S | undefined, work: (service: S, user: string) => Promise<Reply>): Promise<Reply> {
  if (service === undefined) return call.reply().line("not_given").fail();
  return await refusing(call, () => work(service, call.scope.user));
}

/** A view read at a pointer, as one answer holds it, in the family's lines. */
function seen(call: AssistantCall, line: string, view: JsonValue, args: JsonObject, base: JsonObject): Reply {
  const lines = { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
  return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, base, base);
}

/** The services an area gives, each read when a tool is called: absent where no area gives it. */
const books = (call: AssistantCall): BuildLoreOps | undefined => call.deps.services.lorebooks?.();
const index = (call: AssistantCall): LoreIndexOps | undefined => call.deps.services.loreindex?.();

export const family: AssistantFamily = {
  name: "lore_pages",
  tools: [
    {
      name: "lore_mark",
      tier: "write",
      properties: { book: TEXT, entry: TEXT, change: { type: "object" }, revision: WHOLE },
      required: ["book", "entry", "change", "revision"],
      example: { book: "a-book-id", entry: "an-entry-id", change: { kind: "secret" }, revision: 3 },
      async run(args, call) {
        return await serving(call, books(call), async (lore, user) => {
          const book = text(args.book);
          const entry = text(args.entry);
          const revision = whole(args.revision);
          if (book === "" || entry === "" || revision === undefined || !isRecord(args.change)) return call.reply().line("mark_needs").fail();
          const entries = await lore.mark(user, book, entry, args.change, revision);
          return receipt(call.reply().line("marked", { book, entry }).data({ book, entry, entries: plain(entries) }), { changed: [`lore:${book}:${entry}`], changes: [] });
        });
      },
    },
    {
      name: "lore_index_entry_write",
      tier: "write",
      properties: { world: TEXT, book: TEXT },
      required: ["world"],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await serving(call, books(call), async (lore, user) => {
          const world = text(args.world);
          if (world === "") return call.reply().line("index_needs_world").fail();
          const book = text(args.book);
          const written = await lore.indexWrite(user, world, book === "" ? undefined : book);
          return receipt(call.reply().line("index_written", { world }).data({ world, index: plain(written) }), { changed: [`lore:index:${world}`], changes: [] });
        });
      },
    },
    {
      name: "lore_secrecy_books",
      tier: "read",
      replay: "safe",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await serving(call, books(call), async (lore, user) => seen(call, "secrecy_books_read", plain(await lore.secrecyBooks(user)), args, {}));
      },
    },
    {
      name: "lore_secrecy_book",
      tier: "read",
      replay: "safe",
      properties: { book: TEXT, at: TEXT, offset: WHOLE },
      required: ["book"],
      example: { book: "a-book-id" },
      async run(args, call) {
        return await serving(call, books(call), async (lore, user) => {
          const book = text(args.book);
          if (book === "") return call.reply().line("book_needed").fail();
          return seen(call, "secrecy_book_read", plain(await lore.secrecyBook(user, book)), args, { book });
        });
      },
    },
    {
      name: "lore_secrecy_step",
      tier: "write",
      properties: { step: oneOf(["apply", "confirm", "restore"]), book: TEXT, version: TEXT },
      required: ["step", "book", "version"],
      example: { step: "apply", book: "a-book-id", version: "a-version" },
      async run(args, call) {
        return await serving(call, books(call), async (lore, user) => {
          const named = text(args.step);
          const step = (["apply", "confirm", "restore"] as const).find((each) => each === named);
          const book = text(args.book);
          const version = text(args.version);
          if (step === undefined || book === "" || version === "") return call.reply().line("step_needs").fail();
          const done = await lore.secrecyStep(user, step, book, version);
          return receipt(call.reply().line(`secrecy_${step}`, { book }).data({ book, step, move: plain(done) }), { changed: [`lore:secrecy:${book}`], changes: [] });
        });
      },
    },
    {
      name: "lore_chat_index",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        return await serving(call, index(call), async (lore, user) => {
          const chat = chatOf(call);
          const after = text(args.after);
          const sizes = lore.sizes();
          const page = await lore.list(user, chat, { after: after === "" ? undefined : after, limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most) });
          return call.reply().line("index_listed", { chat, n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ chat, page: plain(page) });
        });
      },
    },
    {
      name: "lore_chat_index_edit",
      tier: "write",
      at: "chat",
      properties: { entry: TEXT, kind: NULLABLE_TEXT, line: NULLABLE_TEXT, defines: NULLABLE_BINDINGS, related: NULLABLE_STRINGS },
      required: ["entry"],
      example: { entry: "an-entry-id", kind: "a place", line: "One line saying what it is." },
      async run(args, call) {
        return await serving(call, index(call), async (lore, user) => {
          const entry = text(args.entry);
          if (entry === "") return call.reply().line("entry_needed").fail();
          const chat = chatOf(call);
          const strings = (value: JsonValue | undefined): string[] | null | undefined => (value === null ? null : Array.isArray(value) ? value.flatMap((v) => (typeof v === "string" ? [v] : [])) : undefined);
          const bindings = (value: JsonValue | undefined): { what: string; aspect: string }[] | null | undefined =>
            value === null ? null : Array.isArray(value) ? value.flatMap((v) => (isRecord(v) && typeof v.what === "string" ? [{ what: v.what, aspect: typeof v.aspect === "string" ? v.aspect : "" }] : [])) : undefined;
          const body: Parameters<LoreIndexOps["edit"]>[3] = {};
          if (args.kind === null || typeof args.kind === "string") body.kind = args.kind;
          if (args.line === null || typeof args.line === "string") body.line = args.line;
          const defines = bindings(args.defines);
          if (defines !== undefined) body.defines = defines;
          const related = strings(args.related);
          if (related !== undefined) body.related = related;
          if (Object.keys(body).length === 0) return call.reply().line("edit_needs_one").fail();
          const row = await lore.edit(user, chat, entry, body);
          return receipt(call.reply().line("index_edited", { chat, entry }).data({ chat, entry: plain(row) }), { changed: [`chat:${chat}:lore:index:${entry}`], changes: [] });
        });
      },
    },
    {
      name: "lore_index_status",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await serving(call, index(call), async (lore, user) => {
          const chat = chatOf(call);
          const status = await lore.status(user, chat);
          return call.reply().line("index_status", { chat, entries: status.entries, unindexed: status.unindexed, stale: status.stale }).data({ chat, status: plain(status) });
        });
      },
    },
    {
      name: "lore_overlays",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await serving(call, index(call), async (lore, user) => {
          const chat = chatOf(call);
          return seen(call, "overlays_read", plain(await lore.overlays(user, chat)), args, { chat });
        });
      },
    },
    {
      name: "lore_projection",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await serving(call, call.deps.services.loreprojection?.(), async (projection, user) => {
          const chat = chatOf(call);
          const state = await projection.state(user, chat);
          return call.reply().line(state.on ? "projection_on" : "projection_off", { chat }).data({ chat, projection: plain(state) });
        });
      },
    },
    {
      name: "lore_projection_refresh",
      tier: "write",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await serving(call, call.deps.services.loreprojection?.(), async (projection, user) => {
          const chat = chatOf(call);
          const done = await projection.refresh(user, chat);
          return receipt(call.reply().line(done.on ? "projection_applied" : "projection_removed", { chat, written: done.written }).data({ chat, projection: plain(done) }), { changed: [`chat:${chat}:lore:projection`], changes: [] });
        });
      },
    },
    {
      name: "lore_writes",
      tier: "read",
      replay: "safe",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        return await serving(call, call.deps.services.loreproposals?.(), async (owner, user) => {
          const after = text(args.after);
          const page = await owner.writes(user, { ...(after === "" ? {} : { after }), limit: whole(args.limit) ?? 20 });
          return call.reply().line("writes_listed", { n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ page: plain(page) });
        });
      },
    },
    {
      name: "lore_put_back",
      tier: "write",
      properties: { write: TEXT },
      required: ["write"],
      example: { write: "7" },
      async run(args, call) {
        return await serving(call, call.deps.services.loreproposals?.(), async (writes, user) => {
          const write = text(args.write);
          if (write === "") return call.reply().line("write_needed").fail();
          const done = await writes.putBack(user, write);
          return receipt(call.reply().line("put_back", { write }).data({ write, done: plain(done) }), { changed: [`lore:write:${write}`], changes: [] });
        });
      },
    },
  ],
};

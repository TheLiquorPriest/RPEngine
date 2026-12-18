// The Assistant's `lore_owner` family: the user's lore, as Build → Lore and the chat's lore pages let him work with it. The reads are his World
// Info books and their entries (one whole), the pins of a world's draft or of the revision a chat plays, and a world's lore index; the writes
// are RPE's own fields on an entry of his (its visibility, links and aliases), a passage of the chat saved as a new lore entry in the world's
// draft, and what the turn proposed for his books, accepted (as it is or edited) or dismissed; and Index now starts a chat's lore indexing job.
// Each calls the service the routes call (`src/build/lore/owner.ts`, `src/lore/owner.ts`, the lore index's `loreIndexOps`), which the build
// and lore areas give once their routes are made. RPE writes the user's lore, and starts a job on his account, only on his word: each such
// tool's text says he is asked first, with what will be done before him. Words: `.tools/<tool>.md`, `.tools/lore_owner.md`,
// `.prompts/lore_owner-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { RouteError } from "../../app";
import type { LoreOwner } from "../../build/lore/owner";
import type { Reply } from "../../iface/kit";
import { OBJECT, oneOf, TEXT, TEXTS, WHOLE } from "../../iface/kit";
import type { LoreProposalOwner } from "../../lore/owner";
import { type AssistantCall, type AssistantFamily, type AssistantSpec, receipt } from "../kit";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** Build's lore as functions (`src/build/lore/owner.ts`), which the build area gives once its routes are made; throws before then. */
    lorebuild: () => LoreOwner;
    /** His lore's proposals and writes as functions (`src/lore/owner.ts`), which the lore area gives once its routes are made; throws before then. */
    loreproposals: () => LoreProposalOwner;
  }
}

function textOf(args: JsonObject, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function wholeOf(args: JsonObject, name: string): number | undefined {
  const value = args[name];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** What a service replied with, as the JSON it is: a reply's views hold nothing undefined, so nothing is lost by writing it out. */
function jsonOf(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

/** What a refusal of the service says, in the lore's words: nothing was changed. */
function refused(call: AssistantCall, error: RouteError): Reply {
  return call.reply().line("refused", { words: error.message, status: error.status }).fail();
}

/** Runs a tool's work on the service the lore's routes call; a refusal in words (a `RouteError`) is said to the model as the answer, any other throw is a fault the kit answers and logs. */
async function acting<S>(call: AssistantCall, service: S | undefined, work: (service: S) => Promise<Reply>): Promise<Reply> {
  if (service === undefined) return call.reply().line("unavailable").fail();
  try {
    return await work(service);
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
    return refused(call, error);
  }
}

const building = (call: AssistantCall, work: (lore: LoreOwner) => Promise<Reply>): Promise<Reply> => acting(call, call.deps.services.lorebuild?.(), work);
const proposing = (call: AssistantCall, work: (proposals: LoreProposalOwner) => Promise<Reply>): Promise<Reply> => acting(call, call.deps.services.loreproposals?.(), work);

/** A page of a list from `from`, `limit` of them at most. */
function pageOf<T>(items: readonly T[], from: number | undefined, limit: number | undefined): { items: T[]; from: number; to: number; count: number } {
  const start = Math.min(Math.max(0, from ?? 0), items.length);
  const end = limit === undefined ? items.length : Math.min(items.length, start + Math.max(1, limit));
  return { items: items.slice(start, end), from: start, to: end, count: items.length };
}

const loreBooksList: AssistantSpec = {
  name: "lore_books_list",
  tier: "read",
  replay: "safe",
  properties: { chat: TEXT },
  required: [],
  example: {},
  async run(args, call) {
    return await building(call, async (lore) => {
      const books = jsonOf(await lore.books(call.scope.user, textOf(args, "chat") ?? call.chat)) as JsonValue[];
      const reply = call.reply();
      if (books.length === 0) return reply.line("books_none");
      return reply.line("books_listed", { n: books.length, one: books.length === 1 }).data({ books });
    });
  },
};

const loreEntriesList: AssistantSpec = {
  name: "lore_entries_list",
  tier: "read",
  replay: "safe",
  properties: { book: TEXT, from: WHOLE, limit: WHOLE },
  required: ["book"],
  example: { book: "b-notes", limit: 50 },
  async run(args, call) {
    const book = textOf(args, "book");
    if (book === undefined) return call.reply().line("needs_book").fail();
    return await building(call, async (lore) => {
      const page = pageOf((jsonOf(await lore.entries(call.scope.user, book)) as JsonValue[]), wholeOf(args, "from"), wholeOf(args, "limit"));
      const reply = call.reply();
      if (page.count === 0) return reply.line("entries_none", { book });
      return reply.line("entries_listed", { book, n: page.items.length, one: page.items.length === 1, count: page.count, from: page.from, to: page.to, more: page.to < page.count }).data({ book, entries: page.items, from: page.from, to: page.to, count: page.count });
    });
  },
};

const loreEntryRead: AssistantSpec = {
  name: "lore_entry_read",
  tier: "read",
  replay: "safe",
  properties: { book: TEXT, entry: TEXT },
  required: ["book", "entry"],
  example: { book: "b-notes", entry: "e-1" },
  async run(args, call) {
    const book = textOf(args, "book");
    const entry = textOf(args, "entry");
    if (book === undefined || entry === undefined) return call.reply().line("needs_entry").fail();
    return await building(call, async (lore) => {
      const read = await lore.entry(call.scope.user, book, entry);
      return call
        .reply()
        .line("entry_read", { title: read.title, chars: read.text.length, has_revision: read.view.revision !== undefined, revision: read.view.revision ?? 0 })
        .data({ book, entry, title: read.title, keys: read.keys, text: read.text, view: jsonOf(read.view) });
    });
  },
};

const loreFieldsSet: AssistantSpec = {
  name: "lore_fields_set",
  tier: "write",
  properties: { book: TEXT, entry: TEXT, fields: { anyOf: [OBJECT, { type: "null" }] }, revision: WHOLE },
  required: ["book", "entry", "fields", "revision"],
  example: { book: "b-notes", entry: "e-1", fields: { visibility: "known_by", links: ["danny_okafor"] }, revision: 3 },
  async run(args, call) {
    const book = textOf(args, "book");
    const entry = textOf(args, "entry");
    const revision = wholeOf(args, "revision");
    const fields = args.fields;
    if (book === undefined || entry === undefined || revision === undefined || (fields !== null && (typeof fields !== "object" || Array.isArray(fields) || fields === undefined))) return call.reply().line("needs_fields").fail();
    return await building(call, async (lore) => {
      const entries = jsonOf(await lore.fields(call.scope.user, { book, entry, fields: fields as never, revision })) as { id?: string }[];
      const now = entries.find((e) => e.id === entry) ?? null;
      return receipt(call.reply().line("fields_set", { book, entry, taken_off: fields === null }).data({ book, entry, now }), { changed: [`lore ${book}/${entry}`], changes: [] });
    });
  },
};

const loreIndexRead: AssistantSpec = {
  name: "lore_index_read",
  tier: "read",
  replay: "safe",
  properties: { world: TEXT },
  required: [],
  example: { world: "world-thornbury" },
  async run(args, call) {
    const named = textOf(args, "world");
    const world = named ?? (call.chat === null ? null : (await call.deps.turns().store.user(call.scope.user).chat(call.chat))?.world ?? null);
    if (world === null || world === undefined) return call.reply().line("needs_world").fail();
    return await building(call, async (lore) => call.reply().line("index_read", { world }).data({ world, index: jsonOf(await lore.index(call.scope.user, world)) }));
  },
};

const loreIndexNow: AssistantSpec = {
  name: "lore_index_now",
  tier: "write",
  at: "chat",
  properties: {},
  required: [],
  example: {},
  async run(_args, call) {
    const chat = call.chat ?? "";
    return await acting(call, call.deps.services.loreindex?.(), async (index) => {
      const started = await index.start(call.scope.user, chat);
      return receipt(call.reply().line("index_started", { job: started.job, chat, state: started.state }).data(started), { changed: [`job:${started.job}`], changes: [] });
    });
  },
};

const lorePinsRead: AssistantSpec = {
  name: "lore_pins_read",
  tier: "read",
  replay: "safe",
  properties: { world: TEXT, chat: TEXT },
  required: [],
  example: { chat: "chat-gannet" },
  async run(args, call) {
    const world = textOf(args, "world");
    const chat = textOf(args, "chat") ?? (world === undefined ? call.chat : null);
    if (world === undefined && chat === null) return call.reply().line("needs_world_or_chat").fail();
    return await building(call, async (lore) => {
      const pins = jsonOf(await lore.pins(call.scope.user, { ...(world === undefined ? {} : { world }), ...(chat === null || world !== undefined ? {} : { chat }) }));
      return call.reply().line("pins_read", { of: world ?? chat ?? "", of_world: world !== undefined }).data({ pins });
    });
  },
};

const loreSave: AssistantSpec = {
  name: "lore_save",
  tier: "write",
  at: "chat",
  properties: { text: TEXT },
  required: [],
  example: { text: "The bell in the square rings only for the dead." },
  async run(args, call) {
    return await building(call, async (lore) => {
      const saved = await lore.save(call.scope.user, call.chat ?? "", textOf(args, "text"));
      return receipt(call.reply().line("lore_saved", { world: saved.world, id: saved.id }).data({ world: saved.world, id: saved.id }), { changed: [`world ${saved.world} lore ${saved.id}`], changes: [] });
    });
  },
};

const loreProposalsList: AssistantSpec = {
  name: "lore_proposals_list",
  tier: "read",
  replay: "safe",
  properties: { chat: TEXT, status: oneOf(["open", "approved", "rejected", "refused"]), after: TEXT, limit: WHOLE },
  required: [],
  example: { status: "open" },
  async run(args, call) {
    return await proposing(call, async (proposals) => {
      const status = (["open", "approved", "rejected", "refused"] as const).find((s) => s === args.status);
      const chat = textOf(args, "chat") ?? call.chat ?? undefined;
      const after = textOf(args, "after");
      const page = await proposals.list(call.scope.user, { ...(chat === undefined ? {} : { chat }), ...(status === undefined ? {} : { status }), ...(after === undefined ? {} : { after }), limit: wholeOf(args, "limit") ?? proposals.sizes().default });
      const reply = call.reply();
      if (page.items.length === 0) return reply.line("proposals_none", { filtered: status !== undefined, status: status ?? "" });
      return reply.line("proposals_listed", { n: page.items.length, one: page.items.length === 1, filtered: status !== undefined, status: status ?? "", more: page.next !== null, next: page.next ?? "" }).data({ proposals: jsonOf(page.items), next: page.next });
    });
  },
};

const loreProposalAnswer: AssistantSpec = {
  name: "lore_proposal_answer",
  tier: "write",
  properties: { id: WHOLE, answer: oneOf(["accept", "dismiss"]), text: TEXT, title: TEXT, keys: TEXTS, book: TEXT },
  required: ["id", "answer"],
  example: { id: 4, answer: "accept" },
  async run(args, call) {
    const id = wholeOf(args, "id");
    if (id === undefined) return call.reply().line("needs_proposal").fail();
    return await proposing(call, async (proposals) => {
      const reply = call.reply();
      if (textOf(args, "answer") === "dismiss") {
        const { proposal } = await proposals.reject(call.scope.user, String(id));
        // The page's Reject answers the proposal as it stands: one decided before is not made rejected, and is said as it is.
        if (proposal.status !== "rejected") return reply.line("proposal_decided", { id, status: proposal.status }).data({ proposal: jsonOf(proposal) }).fail();
        return receipt(reply.line("proposal_dismissed", { id }).data({ proposal: jsonOf(proposal) }), { changed: [`lore proposal ${id}`], changes: [] });
      }
      const text = textOf(args, "text");
      const title = textOf(args, "title");
      const book = textOf(args, "book");
      const keys = Array.isArray(args.keys) && args.keys.every((k) => typeof k === "string") ? (args.keys as string[]) : undefined;
      const { proposal, write } = await proposals.approve(call.scope.user, String(id), { ...(text === undefined ? {} : { text }), ...(title === undefined ? {} : { title }), ...(keys === undefined ? {} : { keys }), ...(book === undefined ? {} : { book }) });
      const where = write.world === null ? `${write.book}/${write.entry}` : `world ${write.world}/${write.entry}`;
      return receipt(reply.line("proposal_accepted", { id, kind: write.kind, where, edited: text !== undefined || title !== undefined || keys !== undefined || book !== undefined }).data({ proposal: jsonOf(proposal), write: jsonOf(write) }), { changed: [`lore ${where}`], changes: [] });
    });
  },
};

export const family: AssistantFamily = {
  name: "lore_owner",
  tools: [loreBooksList, loreEntriesList, loreEntryRead, loreFieldsSet, loreIndexRead, loreIndexNow, lorePinsRead, loreSave, loreProposalsList, loreProposalAnswer],
};

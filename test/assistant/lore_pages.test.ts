// The Assistant's `lore_pages` family: each tool is called once through a talk of a chat, as RPH calls a host tool, over a World Info book in the
// stand-in Lumiverse and a chat that plays a world made from a starter, and answers true: an entry made secret, the world's lore index written as an
// entry, the secrecy move of a book read and taken, a chat's lore index read and a line of it written, where indexing stands, the overlays, the
// projection book read and applied, and the writes RPE made to the lore listed and one put back. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { LEDGER_NAMESPACE } from "../../src/shared/ledger";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** An answer that is true: no error, and a line that says what it did. */
function true_(name: string, answer: ToolResult | undefined): void {
  expect({ name, error: answer?.error, said: linesOf(answer).length > 0, lines: answer?.error ? linesOf(answer) : [] }).toEqual({ name, error: undefined, said: true, lines: [] });
}

test("every tool of the lore_pages family answers true when it is called once through a talk of a chat", async () => {
  const b: TurnBed = await openTurnBed({ answers: [] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  b.host.db?.run("INSERT INTO world_books (id, name, user_id, metadata, created_at, updated_at) VALUES (?, ?, ?, '{}', 1, 1)", "book-keys", "Keys", USER);
  b.host.db?.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment, revision) VALUES ('e-key', 'book-keys', 'u1', ?, 'Helen keeps the spare key under the mat.', 'The key', 1)", JSON.stringify(["key"]));
  // An entry as LRE's old secrecy left it, which the book's move turns into a secret mark.
  const old = { [LEDGER_NAMESPACE]: { lore: { secret: true, gate: "stage.shop_debt == 'out'", holders: ["marcus", "danny"], audience: ["judge"] } } };
  b.host.db?.run("INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment, revision, disabled, extensions) VALUES ('e-debt', 'book-keys', 'u2', ?, 'Marcus owes the bank four thousand dollars on the shop.', 'The shop debt', 1, 1, ?)", JSON.stringify(["debt"]), JSON.stringify(old));
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const entries = (await b.page<{ entries: { id: string; revision: number }[] }>("GET", "/api/v1/build/lore/books/book-keys/entries")).body.entries;
  const entry = entries.find((e) => e.id === "e-key");
  if (entry === undefined) throw new Error("the book holds no entry");

  true_("lore_mark", await offer.call("lore_mark", { book: "book-keys", entry: entry.id, change: { kind: "secret", knownTo: ["helen"], keptFrom: "everyone" }, revision: entry.revision }));

  const made = await offer.call("world_create", { name: "The Fen", starter: "modern_slice_of_life" });
  const world = String(held(made).world);
  true_("lore_index_entry_write", await offer.call("lore_index_entry_write", { world, book: "book-keys" }));

  true_("lore_secrecy_books", await offer.call("lore_secrecy_books", {}));
  const move = await offer.call("lore_secrecy_book", { book: "book-keys" });
  true_("lore_secrecy_book", move);
  const version = String((held(move).value as JsonObject | undefined)?.version ?? "");
  true_("lore_secrecy_step", await offer.call("lore_secrecy_step", { step: "apply", book: "book-keys", version }));

  const index = await offer.call("lore_chat_index", { limit: 5 });
  true_("lore_chat_index", index);
  const first = ((held(index).page as JsonObject).items as JsonObject[])[0];
  true_("lore_chat_index_edit", await offer.call("lore_chat_index_edit", { entry: String(first?.id ?? ""), line: "One line saying what it is." }));
  true_("lore_index_status", await offer.call("lore_index_status", {}));
  true_("lore_overlays", await offer.call("lore_overlays", {}));
  true_("lore_projection", await offer.call("lore_projection", {}));
  true_("lore_projection_refresh", await offer.call("lore_projection_refresh", {}));

  const writes = await offer.call("lore_writes", { limit: 5 });
  true_("lore_writes", writes);
  const written = ((held(writes).page as JsonObject).items as JsonObject[])[0];
  true_("lore_put_back", await offer.call("lore_put_back", { write: String(written?.id ?? "") }));
}, 60_000);

// The Assistant's `lore_owner` family, the user's lore as Build → Lore and the chat's lore pages let him work with it: a talk of a chat and a talk
// of no chat each find the tools in their family; the reads give his books, their entries, one entry whole, the index, the pins and the
// proposals; the writes (an entry's own fields, a passage saved to the world's draft, a proposal answered) change what the routes change, and a
// stale revision writes nothing; Index now starts the chat's indexing job as the Lore page's press does. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { EntryNumbers } from "../../src/lore/ids";
import { LoreProposals } from "../../src/lore/proposals";
import type { WorldDoc } from "../../src/shared/world";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TOOLS = ["lore_books_list", "lore_entries_list", "lore_entry_read", "lore_fields_set", "lore_index_read", "lore_index_now", "lore_pins_read", "lore_save", "lore_proposals_list", "lore_proposal_answer"];
const BOOK = "b-notes";

/** A bed whose chat plays a stored world of the user's, with a book of his of two entries. */
async function bed(): Promise<{ b: TurnBed; world: string }> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const made = await b.page<{ world: { id: string } }>("POST", "/api/v1/worlds", { name: "Fernwick", template: "fantasy_town" });
  expect(made.status).toBe(200);
  const stored = await b.page<{ world: WorldDoc }>("GET", `/api/v1/worlds/${made.body.world.id}`);
  await playsWorld(b, stored.body.world);
  b.host.library.addBook({
    id: BOOK,
    name: "The inn's notes",
    user: USER,
    entries: [
      { id: "e-bell", book: BOOK, content: "A bell hangs in the market square.", comment: "The bell", keys: ["bell"] },
      { id: "e-cask", book: BOOK, content: "A cask of cider sits in the cellar.", comment: "The cask", keys: ["cask"] },
    ],
  });
  return { b, world: stored.body.world.id };
}

test("a talk of a chat and a talk of no chat each find every tool of the user's lore in the lore_owner family", async () => {
  const { b } = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of TOOLS) expect(offer.family(name)).toBe("lore_owner");
  }
});

test("the user's books, a book's entries, one entry whole, a world's index and the pins are read as the routes read them", async () => {
  const { b, world } = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    const books = await offer.call("lore_books_list");
    expect(dataOf(books)[0]).toMatchObject({ books: [{ id: BOOK, name: "The inn's notes" }] });
    const entries = await offer.call("lore_entries_list", { book: BOOK });
    expect(linesOf(entries)[0]).toBe("2 entries of the book b-notes, 0 to 2 of 2.");
    const page = await offer.call("lore_entries_list", { book: BOOK, from: 1, limit: 1 });
    expect(dataOf(page)[0]).toMatchObject({ from: 1, to: 2, count: 2, entries: [{ id: "e-cask" }] });
    const read = await offer.call("lore_entry_read", { book: BOOK, entry: "e-bell" });
    expect(dataOf(read)[0]).toMatchObject({ title: "The bell", keys: ["bell"], text: "A bell hangs in the market square.", view: { id: "e-bell", revision: 1 } });
    expect((await offer.call("lore_entry_read", { book: BOOK, entry: "e-nobody" }))?.error).toBeDefined();
    const index = await offer.call("lore_index_read", { world });
    expect(dataOf(index)[0]).toMatchObject({ world, index: { books: [] } });
    const pins = await offer.call("lore_pins_read", { world });
    expect(dataOf(pins)[0]).toMatchObject({ pins: { characters: {}, places: {}, steps: {} } });
  }
  // A thread of the chat reads the world and the pins of the chat it plays with no more said.
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(dataOf(await offer.call("lore_index_read"))[0]).toMatchObject({ world });
  expect(linesOf(await offer.call("lore_pins_read"))[0]).toContain(`the revision the chat plays ${CHAT}`);
  expect(linesOf(await (await talkOffer(b, TALK_OF_NONE)).call("lore_index_read"))[0]).toContain("names a world");
});

test("an entry's own fields are set at the revision read, a stale revision writes nothing, and a passage of the chat is saved to the world's draft", async () => {
  const { b, world } = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const fields = { visibility: "known_by", links: ["wren"] };
  const set = await offer.call("lore_fields_set", { book: BOOK, entry: "e-bell", fields, revision: 1 });
  expect(set?.error).toBeUndefined();
  expect(dataOf(set)[0]).toMatchObject({ now: { id: "e-bell", revision: 2, lore: fields } });
  expect((set?.details as { receipt: { changed: string[] } }).receipt.changed).toEqual([`lore ${BOOK}/e-bell`]);
  const read = await offer.call("lore_entry_read", { book: BOOK, entry: "e-bell" });
  expect(dataOf(read)[0]).toMatchObject({ text: "A bell hangs in the market square.", view: { revision: 2, lore: fields } });

  // The revision of the first read is stale now: nothing is written, and the answer says why.
  const stale = await offer.call("lore_fields_set", { book: BOOK, entry: "e-bell", fields: null, revision: 1 });
  expect(stale?.error).toBeDefined();
  expect(linesOf(stale)[0]).toContain("changed in Lumiverse since you read it");
  expect(dataOf(await offer.call("lore_entry_read", { book: BOOK, entry: "e-bell" }))[0]).toMatchObject({ view: { lore: fields } });
  const off = await offer.call("lore_fields_set", { book: BOOK, entry: "e-bell", fields: null, revision: 2 });
  expect(off?.error).toBeUndefined();
  expect(linesOf(off)[0]).toContain("taken off");
  expect(linesOf(await offer.call("lore_fields_set", { book: BOOK, entry: "e-bell", revision: 3 }))[0]).toContain("takes `book`, `entry`, `revision` and `fields`");

  const saved = await offer.call("lore_save", { text: "The well in the yard never runs dry." });
  expect(saved?.error).toBeUndefined();
  const { id } = dataOf(saved)[0] as { id: string };
  expect(dataOf(saved)[0]).toMatchObject({ world });
  const draft = await b.page<unknown>("GET", `/api/v1/worlds/${world}/draft`);
  expect(JSON.stringify(draft.body)).toContain("The well in the yard never runs dry.");
  expect(JSON.stringify(draft.body)).toContain(id);
  // A thread of no chat names a chat to save a passage of it.
  expect(linesOf(await (await talkOffer(b, TALK_OF_NONE)).call("lore_save"))[0]).toContain("works on a chat");
});

test("lore_index_now starts the chat's lore indexing job as Index now does: the indexer's, the user's own, tied to no turn", async () => {
  const { b } = await bed();
  const started = await (await talkOffer(b, TALK_OF_CHAT)).call("lore_index_now");
  expect(started?.error).toBeUndefined();
  const { job, state } = dataOf(started)[0] as { job: string; state: string };
  expect(typeof state).toBe("string");
  expect(linesOf(started)[0]).toStartWith(`The lore indexing job ${job} is started for the chat ${CHAT}`);
  expect((started?.details as { receipt?: unknown } | undefined)?.receipt).toEqual({ changed: [`job:${job}`], changes: [] });
  expect(await b.turns.harness.jobs.get(USER, job)).toMatchObject({ agent: "indexer", startedBy: "user", brief: "Index this chat's lore." });
  // A thread of no chat names the chat to index.
  expect(linesOf(await (await talkOffer(b, TALK_OF_NONE)).call("lore_index_now"))[0]).toContain("works on a chat");
});

test("what the turn proposed for the user's books is listed, accepted edited or dismissed, and one decided is not decided again", async () => {
  const { b } = await bed();
  const scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
  const author = { id: "lead-1", definition: "author" };
  // What an agent's `suggest` keeps as a proposal, kept the same way over the bed's own database: a new entry touches no book to be kept.
  const keeping = new LoreProposals({ db: b.app.db, writes: b.app.writes, numbers: new EntryNumbers(b.app.db, b.app.writes), books: {} as never, write: {} as never });
  const filed = async (title: string, text: string): Promise<number> => {
    const proposal = await keeping.suggested(scope, author, { target: { newLore: true }, text, reason: "The scene made it so.", draft: { book: BOOK, title, keys: [title.toLowerCase()] } });
    if (proposal === null) throw new Error("not kept");
    return proposal.id;
  };
  const well = await filed("Well", "A well stands in the yard.");
  const gate = await filed("Gate", "An iron gate shuts the lane.");

  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const listed = await (await talkOffer(b, scope)).call("lore_proposals_list", { status: "open" });
    expect(listed?.error).toBeUndefined();
    expect(linesOf(listed)[0]).toBe("2 proposals, newest first, all open.");
    expect((dataOf(listed)[0] as { proposals: { id: number; title: string; status: string }[] }).proposals.map((p) => [p.id, p.title, p.status])).toEqual([[gate, "Gate", "open"], [well, "Well", "open"]]);
  }

  const offer = await talkOffer(b, TALK_OF_CHAT);
  const accepted = await offer.call("lore_proposal_answer", { id: well, answer: "accept", text: "A well stands in the yard, and never runs dry." });
  expect(accepted?.error).toBeUndefined();
  expect(linesOf(accepted)[0]).toContain("with your edits in place of the agent's");
  const { write } = dataOf(accepted)[0] as { write: { entry: string; book: string } };
  expect(write.book).toBe(BOOK);
  const entry = await offer.call("lore_entry_read", { book: BOOK, entry: write.entry });
  expect(dataOf(entry)[0]).toMatchObject({ title: "Well", text: "A well stands in the yard, and never runs dry." });
  expect((accepted?.details as { receipt: { changed: string[] } }).receipt.changed).toEqual([`lore ${BOOK}/${write.entry}`]);
  expect(dataOf(await offer.call("lore_entries_list", { book: BOOK }))[0]).toMatchObject({ count: 3 });

  const dismissed = await offer.call("lore_proposal_answer", { id: gate, answer: "dismiss" });
  expect(dismissed?.error).toBeUndefined();
  expect(linesOf(dismissed)[0]).toBe(`Dismissed proposal ${gate}: nothing was written.`);
  expect(dataOf(await offer.call("lore_entries_list", { book: BOOK }))[0]).toMatchObject({ count: 3 });

  const again = await offer.call("lore_proposal_answer", { id: well, answer: "dismiss" });
  expect(again?.error).toBeDefined();
  expect(linesOf(again)[0]).toBe(`Proposal ${well} was approved already: it is not decided again, and nothing was written.`);
  // Accepting one decided is refused in the Lore page's words.
  const twice = await offer.call("lore_proposal_answer", { id: well, answer: "accept" });
  expect(twice?.error).toBeDefined();
  expect(linesOf(twice)[0]).toContain("That proposal was decided already.");
  expect(linesOf(await offer.call("lore_proposals_list", { status: "open" }))[0]).toBe("There are no proposals that are open.");
});

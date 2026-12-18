// The Assistant's `migration_acts` family: the Migration page's read (its summary), and the presses. Each tool is called once through a talk of a chat, as RPH calls a host tool, over invented attached files in RPE's
// files folder, the migration test's invented tree of today's data, and an engine book in the stand-in Lumiverse. An attached file is switched on, a connection
// is picked for an attached agent, a rehearsal is read and the engine book is removed (after the user's word that he will not go back, which the page keeps)
// and each answers true. The answer to a chat left paused needs a real run of the migration into RPE's store, which this bed does not make
// (test/migrate/answers.test.ts plays that function itself): here the tool is called and answers in RPE's own words that no run has read the data, which shows
// it reached the page's function. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { buildFixture, CHAT } from "../migrate/fixture";
import { openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** An answer that is true: no error, and a line that says what it did. */
function true_(name: string, answer: ToolResult | undefined): void {
  expect({ name, error: answer?.error, said: linesOf(answer).length > 0, lines: answer?.error ? linesOf(answer) : [] }).toEqual({ name, error: undefined, said: true, lines: [] });
}

test("each tool of the migration_acts family answers when it is called once through a talk of a chat", async () => {
  const b: TurnBed = await openTurnBed({ answers: [] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  const files = b.app.paths.files;
  const attached = join(files, "imported/agents/keeper.md");
  await mkdir(dirname(attached), { recursive: true });
  await writeFile(attached, "---\nmodel: old\n---\nAn invented agent.\n");
  b.host.db?.run("INSERT INTO world_books (id, name, user_id, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)", "book-engine", "Engine", USER, JSON.stringify({ lumi_rp_engine: true }));
  const fixture = await buildFixture("operator");
  try {
    const offer = await talkOffer(b, TALK_OF_CHAT);
    true_("migration_read", await offer.call("migration_read", { what: "summary" }));
    true_("migration_switch_on", await offer.call("migration_switch_on", { path: "imported/agents/keeper.md" }));
    true_("migration_connection_pick", await offer.call("migration_connection_pick", { agent: "keeper", connection: "a-connection" }));
    true_("migration_rehearse", await offer.call("migration_rehearse", { lumiverse: fixture.sources.lumiverse, runtime: fixture.sources.runtime === undefined || fixture.sources.runtime === null ? null : { configDir: fixture.sources.runtime.configDir, dataDir: fixture.sources.runtime.dataDir } }));
    // The page keeps the user's word that he will not go back; only after it is the book removed.
    expect((await b.page("POST", "/api/v1/migration/going-back", { sure: true })).status).toBe(200);
    true_("engine_book_remove", await offer.call("engine_book_remove", { book: "book-engine" }));
    const answered = await offer.call("migration_answer", { chat: CHAT.classic, choice: "keep" });
    expect(answered?.error).toBe(true);
    expect(linesOf(answered).join(" ")).toStartWith("RPE did not do it, and nothing was changed: ");
  } finally {
    await fixture.remove();
  }
}, 60_000);

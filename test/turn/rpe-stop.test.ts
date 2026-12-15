// RPE's own stop while a turn is at work (the stop `rpe serve` makes on SIGTERM: `app.close()`): the turn's run is stopped, its record
// says RPE stopped while it went on, in the turn-errors part's words, and the Turn page says it; its wrap-up (its record, its turn's,
// its folder's prune) lands before RPE's writes and database close, so the stop writes no error. Every name is invented.

import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import type { ReplyError } from "rp-harness/contract";
import { gate } from "rp-harness/testing/rig";
import { whyEnded } from "../../src/ui/trace-view";
import { CHAT, CONNECTION, openTurnBed, PRESET, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("a stop of RPE while a turn is at work ends its run stopped, saying RPE stopped while it went on, and leaves no error in the log", async () => {
  const b = await openTurnBed({ answers: [{ pieces: [{ text: "<intent>One exchange.</intent>" }, { text: "<reply>The lamp turns. " }, { hold: gate() }] }] });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  void b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const run = await b.until("the turn to be at work", () => (b.model.requests.length > 0 ? b.turns.runs.ofChat(USER, CHAT)[0] : undefined));
  const { paths } = b.app;

  // A replacement that settles first must not remove its predecessor from the drain.
  const older = Promise.withResolvers<void>();
  const newer = Promise.withResolvers<void>();
  b.turns.runs.hold({ ...run, over: older.promise });
  b.turns.runs.hold({ ...run, over: newer.promise });
  newer.resolve();
  await newer.promise;
  expect(b.turns.runs.going).toBe(2);
  const closing = b.app.close();
  await run.over;
  expect(b.turns.runs.going).toBe(1);
  expect(b.turns.runs.chatsGoing()).toContain(CHAT);
  await b.app.writes.run((db) => db.run("CREATE TABLE last_note (note TEXT)"));
  older.resolve();
  await closing;
  expect(b.turns.runs.going).toBe(0);

  expect(b.logged.filter((l) => (l.level === "error" || l.level === "warn") && /stopping|closed database/i.test(`${l.message} ${JSON.stringify(l.fields ?? {})}`))).toEqual([]);
  const db = new Database(paths.database, { readonly: true });
  try {
    const kept = db.query<{ status: string; error: string | null }, [string]>("SELECT status, error FROM turn_run WHERE id = ?").get(run.id);
    expect(kept?.status).toBe("stopped");
    const error: ReplyError = JSON.parse(kept?.error ?? "null");
    expect(error).toEqual({ code: "stopped", detail: "RPE stopped while this run was going on." });
    // The Turn page says why.
    expect(whyEnded(error, "stopped")).toContain("RPE stopped while this run was going on.");
  } finally {
    db.close();
  }
});

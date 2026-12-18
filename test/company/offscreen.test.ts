// Who is due off-screen (task 4.9): the gm lane's view `offscreen:due`, played on the cast's invented chat. Wren's scene opens in the
// common room; Bram and Tam are away at the market square together, Odile in the cellar, Nell (an extra) somewhere; two hours of story
// time pass. Every name and word here is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, JobView } from "../../src/shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
import { guidanceFiles } from "../tree/fixtures";
import { loadGuidance } from "../../src/app/guidance";
import { charactersOf, setSheetSetting } from "../../src/cast/record";
import { OFFSCREEN_PART, OFFSCREEN_VIEW, type OffscreenDeps, offscreenView } from "../../src/company/offscreen";
import { COMPANY_DEFAULTS, type OffscreenSettings } from "../../src/company/settings";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import type { TurnRow } from "../../src/store";
import type { FoldJob, StoreBrief } from "../../src/store/away";
import { foldAway } from "../../src/store/away-thread";
import { CAST_MIGRATIONS, CAST_STORE_AREA } from "../../src/cast";
import { STORY_STORE_AREA, writeStory } from "../../src/story";
import { type Bench, CHAT, openBench, USER } from "../cast/rig";
import { engine, goTo, play, POV, testStore, tick } from "../store/fixtures";
import { addCharacter, castingItemId, writeCast } from "../../src/cast/record";

const GM: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };

let dir = "";
let parts: OffscreenDeps["parts"] = () => {
  throw new Error("not loaded");
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rpe-company-offscreen-"));
  mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
  copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", `${OFFSCREEN_PART}.md`), join(dir, "files", "defaults", ".prompts", `${OFFSCREEN_PART}.md`));
  mkdirSync(join(dir, "files", "chats", "hero", "c1"), { recursive: true });
  mkdirSync(join(dir, "host", "chats", "c1"), { recursive: true });
  writeFileSync(join(dir, "host", "chats", "c1", "chat.json"), JSON.stringify({ character: "hero" }));
  const files = guidanceFiles(dir, "u1");
  const guidance = loadGuidance(files, { user: "u1", chat: "c1", session: "s1" });
  parts = () => guidance;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Played {
  b: Bench;
  /** The turn that passed two hours, and the open turn after it. */
  two: TurnRow;
  now: TurnRow;
}

/** The first turn opens Wren's scene and sends the others away; the second passes two hours; the third is open. */
async function played(): Promise<Played> {
  const b = await openBench();
  const one = await b.t.begin();
  await b.t.writes.run(() => writeStory(b.t.store, { user: USER, chat: CHAT, turn: one.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { title: "Morning at the inn", place: "The Common Room", who: ["Wren"] } }]));
  const cast = await b.call(
    "cast_update",
    {
      operations: [
        { op: "cast", who: "Bram", as: "principal" },
        { op: "cast", who: "Tam", as: "principal" },
        { op: "cast", who: "Odile", as: "supporting" },
        { op: "cast", who: "Nell", as: "extra" },
        { op: "away", who: "Bram", place: "Market Square", whereabouts: "At the fish stall.", intention: "Buy the week's herring." },
        { op: "away", who: "Tam", place: "Market Square", intention: "Find a buyer for the satchel.", until: "in two days" },
        { op: "away", who: "Odile", place: "The Cellar", intention: "Count the casks." },
      ],
    },
    one.id,
  );
  expect(cast.error).toBeUndefined();
  await b.t.tie(one);
  const two = await b.t.begin();
  await b.t.writes.run(() => b.t.s.addChanges(two.id, engine(tick(120))));
  await b.t.tie(two);
  return { b, two, now: await b.t.begin() };
}

function deps(p: Played, settings: Partial<OffscreenSettings> = {}, jobs: JobView[] = []): OffscreenDeps {
  return {
    store: p.b.t.store,
    parts,
    settings: async () => ({ ...COMPANY_DEFAULTS.offscreen, ...settings }),
    jobs: async () => jobs,
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

const scopeAt = (turn: TurnRow): Scope => ({ user: USER, chat: CHAT, session: "s-1", turn: turn.id });

const idOf = (p: Played, name: string): string => charactersOf(p.b.t.db, USER, [CHAT]).find((c) => c.name === name)?.id ?? "";

describe("offscreen:due", () => {
  test("principals away at one place are played together; a supporting character is told; an extra and the owner's character are not listed; the minutes since they left are counted", async () => {
    const p = await played();
    const text = (await offscreenView(deps(p), scopeAt(p.now), GM, OFFSCREEN_VIEW)) ?? "";
    expect(text).toContain("The scene's clock:");
    expect(text).toContain("#### At Market Square: principals together");
    expect(text).toContain(`- Bram (principal, session character:${idOf(p, "Bram")}): played by their session, at a table.`);
    expect(text).toContain(`- Tam (principal, session character:${idOf(p, "Tam")}): played by their session, at a table.`);
    expect(text).toContain("  - Meaning to: Find a buyer for the satchel. (by Mon 3 Mar 2031, 8:00 AM)");
    expect(text).toContain("  - Whereabouts: At the fish stall.");
    expect(text).toContain("#### At The Cellar");
    expect(text).toContain(`- Odile (supporting, session character:${idOf(p, "Odile")}): told: the Co-writer settles it in a few lines.`);
    // They left as the first turn's clock stood; the second passed two hours.
    expect(text.match(/120 story minutes not yet played/g)).toHaveLength(3);
    expect(text).not.toContain("Nell");
    expect(text).not.toContain("Wren");
    // The world's own step and resting realities now belong to the GM's `world:due` view (task 4.68 (g)).
    expect(text).not.toContain("The world's own step is taken");
    // Read again with nothing changed, the text is the same: a session is handed nothing new.
    expect(await offscreenView(deps(p), scopeAt(p.now), GM, OFFSCREEN_VIEW)).toBe(text);
  });

  test("a principal alone at its place takes the dial for one alone; a sheet's choice stands over the dial; a parked one is not listed", async () => {
    const p = await played();
    const parked = await p.b.call("cast_update", { operations: [{ op: "cast", who: "Tam", parked: true }] }, p.now.id);
    expect(parked.error).toBeUndefined();
    await p.b.t.writes.run((db) => setSheetSetting(db, USER, CHAT, idOf(p, "Odile"), "offscreen", "engine", 9));
    const text = (await offscreenView(deps(p), scopeAt(p.now), GM, OFFSCREEN_VIEW)) ?? "";
    expect(text).not.toContain("Tam");
    expect(text).not.toContain("principals together");
    expect(text).toContain(`- Bram (principal, session character:${idOf(p, "Bram")}): told: the Co-writer settles it in a few lines.`);
    expect(text).toContain("the world's own step alone, which the GM takes with the clock, as their sheet says.");
  });

  test("played to a time, the span runs from there; short of the shortest it is marked; past the longest, the scenes it takes are counted", async () => {
    const p = await played();
    const wrote = await p.b.call("cast_update", { operations: [{ op: "away", who: "Tam", played_to: "2031-03-01T09:30" }] }, p.now.id);
    expect(wrote.error).toBeUndefined();
    const text = (await offscreenView(deps(p, { longestMinutes: 50 }), scopeAt(p.now), GM, OFFSCREEN_VIEW)) ?? "";
    expect(text).toContain("A span shorter than 60 story minutes waits and grows; one longer than 50 is played as several tables");
    expect(text).toMatch(/Played to [^\n]*: 30 story minutes not yet played, short of the shortest worth playing\./);
    expect(text).toMatch(/Left the scene at [^\n]*, never played since: 120 story minutes not yet played, past the longest one table plays: 3 tables in order\./);
  });

  test("an extra is listed where its dial plays it, with nothing recorded of where it is; the scenes under way are listed, other jobs not", async () => {
    const p = await played();
    const job = (id: string, purpose: string): JobView => ({ id, agent: "director", for: purpose, brief: "Bram and Tam at the market.\nPlay two hours.", state: "running", scope: { user: USER, chat: CHAT, session: "j", turn: p.two.id }, startedBy: GM, started: 1, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }) as JobView;
    const text = (await offscreenView(deps(p, { extras: "told" }, [job("j-1", "offscreen"), job("j-2", "index")]), scopeAt(p.now), GM, OFFSCREEN_VIEW)) ?? "";
    expect(text).toContain("#### Somewhere not recorded");
    expect(text).toContain("- Nell (extra): told: the Co-writer settles it in a few lines.");
    expect(text).toContain("Nothing is recorded of where they are or since when");
    expect(text).toContain("#### Tables off stage under way");
    expect(text).toMatch(/- Job j-1 \(running, director\), started at message \d+: Bram and Tam at the market\./);
    expect(text).not.toContain("j-2");
  });

  test("with off-screen life off the view says so and lists nobody; an agent that plays a character is given nothing", async () => {
    const p = await played();
    const off = (await offscreenView(deps(p, { on: false }), scopeAt(p.now), GM, OFFSCREEN_VIEW)) ?? "";
    expect(off).toContain("Life off stage is off");
    expect(off).not.toContain("Bram");
    expect(await offscreenView(deps(p), scopeAt(p.now), { id: "c-1", definition: "character", plays: "Bram" }, OFFSCREEN_VIEW)).toBeNull();
    expect(await offscreenView(deps(p), scopeAt(p.now), GM, "world:since")).toBeNull();
  });

  test("offscreen:due guards both merely-cold snapshot reads and over-bar folds via Store.afar without replaying async settings/jobs I/O", async () => {
    const file = join(dir, "offscreen-afar.db");
    const jobs: FoldJob[] = [];
    const away = {
      path: file,
      run: async (brief: StoreBrief, job: FoldJob) => {
        jobs.push(job);
        return foldAway({ brief, job }, [STORY_STORE_AREA, CAST_STORE_AREA]);
      },
    };
    const said: string[] = [];
    const { store, s, world, revision } = testStore({
      db: file,
      away,
      areas: [STORY_STORE_AREA, CAST_STORE_AREA],
      workerFoldAt: 40,
      snapshotEvery: 5,
      turnStatesKept: 0,
      log: (message) => said.push(message),
    });
    for (const step of CAST_MIGRATIONS) {
      if ("sql" in step && typeof step.sql === "string") store.db.exec(step.sql);
      else if ("up" in step && typeof step.up === "function") step.up(store.db, USER);
    }
    try {
      s.putWorld(revision, world);
      s.createChat({ id: CHAT, revision });
      const turns: TurnRow[] = [];
      for (let i = 1; i <= 6; i++) {
        // 15 changes per turn on turns 1..4 -> 60 changes (> workerFoldAt 40) for over-bar check; snapshot at turn 5 -> turn 6 has only 2 changes (<= 40, merely cold).
        const changes = i <= 4 ? Array.from({ length: 15 }, () => tick(5)) : [tick(60), goTo(POV, "common_room")];
        turns.push(play(s, CHAT, `mo-${i}`, `Offscreen turn ${i}.`, i, engine(...changes)));
      }
      const bram = addCharacter(store.db, USER, CHAT, "Bram", 1, "bram").id;
      writeStory(store, { user: USER, chat: CHAT, turn: turns[0]!.id, by: "author", agent: "author-1", job: null }, [
        { part: "scene", item: null, value: { title: "Morning at the inn", place: "The Common Room", who: ["Wren"] } },
      ]);
      writeCast(store, { user: USER, chat: CHAT, turn: turns[0]!.id, by: "author", agent: "author-1", job: null, at: null, now: 1 }, [
        { character: bram, part: "casting", item: castingItemId(bram), value: { as: "principal" } },
        { character: bram, part: "away", item: `away:${bram}`, value: { place: "Market Square", intention: "Check the stalls." } },
      ]);
      // Persist snapshot at turn 5 so turn 6 is merely cold (2 changes <= 40).
      s.stateAt(turns[4]!.id);
      s.storeHeld();

      let settingsCalls = 0;
      let jobsCalls = 0;
      const offDeps: OffscreenDeps = {
        store,
        parts,
        settings: async () => {
          settingsCalls++;
          return { ...COMPANY_DEFAULTS.offscreen };
        },
        jobs: async () => {
          jobsCalls++;
          return [];
        },
        log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      };

      // 1. Over-bar (turn 4, > 40 changes, no prior snapshot).
      store.dropCaches();
      jobs.length = 0;
      said.length = 0;
      settingsCalls = 0;
      jobsCalls = 0;
      const overBar = (await offscreenView(offDeps, scopeAt(turns[3]!), GM, OFFSCREEN_VIEW)) ?? "";
      expect(overBar).toContain("Bram");
      expect(jobs.length).toBeGreaterThan(0);
      expect(settingsCalls).toBe(1);
      expect(jobsCalls).toBe(1);
      expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);

      // 2. Merely cold (turn 6, 2 changes <= workerFoldAt 40 after snapshot at turn 5).
      store.dropCaches();
      jobs.length = 0;
      said.length = 0;
      settingsCalls = 0;
      jobsCalls = 0;
      const cold = (await offscreenView(offDeps, scopeAt(turns[5]!), GM, OFFSCREEN_VIEW)) ?? "";
      expect(cold).toContain("Bram");
      expect(jobs.length).toBeGreaterThan(0);
      expect(settingsCalls).toBe(1);
      expect(jobsCalls).toBe(1);
      expect(said.filter((m) => m.includes("A fold over the bar ran on RPE's thread"))).toEqual([]);
    } finally {
      store.close();
    }
  });
});

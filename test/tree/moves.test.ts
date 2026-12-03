// A user's own copy of a shipped file an update moved, carried to the new name at his press (`src/tree/moves.ts`, and the service's
// `updatesWaiting` and `updateApply` with `carry`). The moves lists read together: a chain followed, a loop, a `from` named twice and a
// move to nothing the shipped level holds each offered nothing, with why. Then over a real tree: a copy at the global level, a
// character's and a chat's each carried to the new name at its own level with the update's changes merged in, its config's names carried
// with their comments, and his text kept as an earlier version; nothing written before the press; a copy kept staying where it is; a copy
// with places to settle written nowhere; a copy he never changed taken away for the shipped file at the new name; and a file of his at the
// new name never written over. Every name and text is invented.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { YAML } from "bun";
import { type App, RouteError } from "../../src/app";
import { ChatMeasurer, type DefaultsDeps, layDefaults, TREE_MIGRATIONS, TreeChats, type TreeRoutesDeps, treeRoutes, TreeSuggestions } from "../../src/tree/index";
import { movesOf, placeOfShipped } from "../../src/tree/moves";
import { routeKit } from "../../src/tree/route-kit";
import { type YourFiles, yourFiles } from "../../src/tree/service";
import type { FileUpdate } from "../../src/tree/updates";
import { type Bed, makeBed, OWNER } from "../app/helpers";

describe("the shippers' moves lists, read together", () => {
  test("a move's new place at each of the user's levels is the same whether the shipped level names its folder of workflows by the kind's word or with a dot", () => {
    for (const to of ["workflows/swipe.md", ".workflows/swipe.md"]) {
      expect([placeOfShipped(to, "global"), placeOfShipped(to, "character"), placeOfShipped(to, "chat")]).toEqual([[".workflows", "swipe.md"], ["workflows", "swipe.md"], ["workflows", "swipe.md"]]);
    }
    expect(placeOfShipped("SWIPE.md", "character")).toEqual(["SWIPE.md"]);
  });

  const holds = (paths: string[]) => (path: string) => paths.includes(path);

  test("a move is followed down its chain, and a split says where its parts went", () => {
    const moves = movesOf(
      [
        { list: "moves/rph.yml", text: "moves:\n  - from: OLD.md\n    to: MIDDLE.md\n" },
        { list: "moves/rpe.yml", text: "moves:\n  - from: MIDDLE.md\n    to: workflows/end.md\n  - from: ./SWIPE.md\n    to: workflows/swipe.md\nsplits:\n  - from: TURN.md\n    into: [workflows/direct.md, workflows/full.md]\n" },
      ],
      holds(["workflows/end.md", "workflows/swipe.md"]),
    );
    expect(Object.fromEntries(moves.moved)).toEqual({ "OLD.md": "workflows/end.md", "MIDDLE.md": "workflows/end.md", "SWIPE.md": "workflows/swipe.md" });
    expect(Object.fromEntries(moves.split)).toEqual({ "TURN.md": ["workflows/direct.md", "workflows/full.md"] });
    expect(moves.problems).toEqual([]);
  });

  test("a loop, a from named twice, a move to nothing the shipped level holds and an entry of no shape are offered nothing, each with why", () => {
    const moves = movesOf(
      [
        { list: "moves/rpe.yml", text: "moves:\n  - from: A.md\n    to: B.md\n  - from: B.md\n    to: A.md\n  - from: TWICE.md\n    to: one.md\n  - from: GONE.md\n    to: workflows/none.md\n  - from: ../OUT.md\n    to: in.md\n  - to: nowhere.md\n" },
        { list: "moves/rph.yml", text: "splits:\n  - from: TWICE.md\n    into: [two.md]\n" },
        { list: "moves/odd.yml", text: "moves: [unclosed\n" },
      ],
      holds(["one.md", "two.md", "in.md"]),
    );
    expect(moves.moved.size).toBe(0);
    expect(moves.split.size).toBe(0);
    expect(moves.problems.map((p) => [p.list, p.from, p.kind, p.kind === "unread" ? "…" : p.detail])).toEqual([
      ["moves/rpe.yml", "../OUT.md", "malformed", null],
      ["moves/rpe.yml", null, "malformed", null],
      ["moves/odd.yml", null, "unread", "…"],
      ["moves/rpe.yml", "TWICE.md", "twice", null],
      ["moves/rph.yml", "TWICE.md", "twice", null],
      ["moves/rpe.yml", "A.md", "loop", null],
      ["moves/rpe.yml", "B.md", "loop", null],
      ["moves/rpe.yml", "GONE.md", "missing", "workflows/none.md"],
    ]);
    // No list at all is no moves.
    expect(movesOf([], holds([]))).toEqual({ moved: new Map(), split: new Map(), problems: [] });
  });
});

const CHAT = "chat-quay";
const NAMES = { character: { id: "char-osk", name: "Osk Fenwright" }, chat: { name: "The Salt Ledger" } };
const SWIPE = "---\nmodes: [again, other]\n---\nA swipe asks for the same moment told again.\n\nKeep what was settled before it.\n";
const SWIPE_NEW = "---\nmodes: [again, other]\nsituations: [swipe, regenerate]\n---\nA swipe asks for the same moment told again.\n\nKeep what was settled before it.\n";
const DELETE = "---\nsituations: [delete]\n---\nA deleted turn never happened.\n";
const MINE = SWIPE.replace("Keep what was settled before it.\n", "Keep what was settled before it.\nThe tide tables never change on a swipe.\n");
const MERGED = SWIPE_NEW.replace("Keep what was settled before it.\n", "Keep what was settled before it.\nThe tide tables never change on a swipe.\n");
const MOVES = "# The files this update moved.\nmoves:\n  - from: SWIPE.md\n    to: workflows/swipe.md\n  - from: DELETE.md\n    to: workflows/delete.md\nsplits:\n  - from: TURN.md\n    into: [workflows/full.md]\n";
const TURN = "How a turn runs.\n\nRun it in full when the story turns.\n";
const SHIPPED: Record<string, string> = { "RPE-global.yml": "stack:\n  layered: [AGENTS]\n  off: []\n", "SWIPE.md": SWIPE, "DELETE.md": DELETE, "TURN.md": TURN };
const CONFIG = "# My own switches for this chat.\nstack:\n  # Swipes are mine to run.\n  off:\n    - SWIPE\n    - rules/quiet\n  pins:\n    - file: SWIPE.md\n      agent: author\n";

async function put(folder: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

describe("a copy of a moved shipped file, carried to its new name at his press", () => {
  let bed: Bed;
  let app: App;
  let files: YourFiles;
  let defaults: DefaultsDeps;
  let rph: string;
  let chatFolder: string;
  let characterFolder: string;

  const waiting = async (chat: string | null = null): Promise<Map<string, FileUpdate>> => new Map((await files.updatesWaiting(OWNER, { chat })).files.map((f) => [f.path, f]));
  /** The update that moves SWIPE.md and DELETE.md, splits TURN.md, and brings the new files. */
  const update = async (swipeNew = SWIPE_NEW): Promise<void> => {
    await Promise.all(["SWIPE.md", "DELETE.md"].map((p) => rm(join(rph, p))));
    await put(rph, { "workflows/swipe.md": swipeNew, "workflows/delete.md": DELETE, "workflows/full.md": "Run it in full when the story turns.\n", "TURN.md": "How a turn runs.\n", "moves/rpe.yml": MOVES });
    await layDefaults(defaults);
  };

  beforeEach(async () => {
    bed = await makeBed();
    const sources = { rph: join(bed.root, "rph"), rpe: join(bed.root, "rpe") };
    rph = sources.rph;
    await put(sources.rph, SHIPPED);
    await mkdir(sources.rpe, { recursive: true });
    app = await bed.open({
      areas: [
        {
          name: "tree",
          tables: [{ area: "files", migrations: TREE_MIGRATIONS }],
          async mount(a) {
            defaults = { files: a.paths.files, scratch: a.paths.root, sources, writes: a.writes, user: OWNER, now: () => Date.now() };
            await layDefaults(defaults);
            const chats = new TreeChats(a.db, a.writes, a.paths.files);
            const none = async (): Promise<never[]> => [];
            const deps: TreeRoutesDeps = { files: a.paths.files, chats, db: a.db, writes: a.writes, now: () => Date.now(), backups: a.paths.backups, copiesKept: 3, measurer: new ChatMeasurer({ files: a.paths.files, chats, now: a.now }), suggestions: new TreeSuggestions({ db: a.db, writes: a.writes, now: a.now }), turning: () => false, stack: none, preview: async () => ({ part: { fields: [], missing: [], problems: [] }, values: null }), apply: async () => ({ session: null }), sessions: none, jobsOfNoChat: none, guidance: () => ({ rules: none, definitions: none, stack: none, external: none, problems: none }) };
            const kit = routeKit(deps);
            files = yourFiles(kit);
            a.routes.add("tree", treeRoutes(deps, kit));
          },
        },
      ],
    });
    const folders = await new TreeChats(app.db, app.writes, app.paths.files).place(OWNER, CHAT, NAMES);
    characterFolder = join(app.paths.files, "chats", folders.character);
    chatFolder = join(characterFolder, folders.chat);
    await app.start();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("a copy at the global level, a character's and a chat's is each carried to the new name at its own level, with the update's changes merged in and its config's names carried", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/SWIPE.md", level: "global", text: MINE });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/SWIPE.md", level: "character", text: MINE });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/SWIPE.md", level: "chat", text: MINE });
    await files.write(OWNER, { chat: CHAT, path: "RPE.yml", level: "chat", text: CONFIG });
    await update();

    // Listed as moved, each to the new place at its own level; nothing is written by the reading.
    const rows = await waiting();
    expect([...rows.keys()].sort()).toEqual(["@character/SWIPE.md", "@global/SWIPE.md", "SWIPE.md"]);
    expect(rows.get("@global/SWIPE.md")).toMatchObject({ gone: true, shipped: null, untouched: false, base: true, merge: { clean: true, conflicts: 0, same: false }, moved: { to: "@global/.workflows/swipe.md", shipped: "@shipped/workflows/swipe.md", taken: false, placed: true, configs: [] } });
    expect(rows.get("@character/SWIPE.md")?.moved?.to).toBe("@character/workflows/swipe.md");
    expect(rows.get("SWIPE.md")?.moved).toMatchObject({
      to: "workflows/swipe.md",
      configs: [
        { level: "chat", key: "stack.off", entry: "SWIPE", to: "workflows/swipe" },
        { level: "chat", key: "stack.pins", entry: "SWIPE.md", to: "workflows/swipe.md" },
      ],
    });
    expect((await files.updatesWaiting(OWNER, { chat: null })).moveProblems).toEqual([]);
    const one = (await files.updatesWaiting(OWNER, { chat: CHAT, path: "SWIPE.md" })).files[0];
    expect(one?.merged).toEqual({ text: MERGED, conflicts: [] });
    expect(one?.lines?.filter((l) => l.op === "added").map((l) => l.text)).toEqual(["situations: [swipe, regenerate]"]);
    for (const at of [join(app.paths.files, "SWIPE.md"), join(characterFolder, "SWIPE.md"), join(chatFolder, "SWIPE.md")]) expect(await readFile(at, "utf8")).toBe(MINE);
    expect(existsSync(join(app.paths.files, ".workflows", "swipe.md"))).toBe(false);
    expect(await readFile(join(chatFolder, "RPE.yml"), "utf8")).toBe(CONFIG);

    // Carried, one press each, each at its own level.
    const global = await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "carry", expect: rows.get("@global/SWIPE.md")?.hash });
    expect(global).toMatchObject({ did: "carried", to: "@global/.workflows/swipe.md", names: 0, file: { path: "@global/.workflows/swipe.md" } });
    expect(await readFile(join(app.paths.files, ".workflows", "swipe.md"), "utf8")).toBe(MERGED);
    expect(existsSync(join(app.paths.files, "SWIPE.md"))).toBe(false);
    // His copy at the old name is kept as an earlier version, which brings it back.
    expect((await files.versionsOf(OWNER, { chat: null, path: "@global/SWIPE.md", at: global.version ?? -1 })).version?.text).toBe(MINE);

    expect(await files.updateApply(OWNER, { chat: CHAT, path: "@character/SWIPE.md", how: "carry" })).toMatchObject({ did: "carried", to: "@character/workflows/swipe.md" });
    expect(await readFile(join(characterFolder, "workflows", "swipe.md"), "utf8")).toBe(MERGED);
    expect(existsSync(join(characterFolder, "SWIPE.md"))).toBe(false);

    const chat = await files.updateApply(OWNER, { chat: CHAT, path: "SWIPE.md", how: "carry" });
    expect(chat).toMatchObject({ did: "carried", to: "workflows/swipe.md", names: 2 });
    expect(await readFile(join(chatFolder, "workflows", "swipe.md"), "utf8")).toBe(MERGED);
    expect(existsSync(join(chatFolder, "SWIPE.md"))).toBe(false);
    // The switch and the pin follow the file, in place in their lists, and his comments stay; the config as it was is kept as a version.
    const config = await readFile(join(chatFolder, "RPE.yml"), "utf8");
    expect(config).toContain("# My own switches for this chat.");
    expect(config).toContain("# Swipes are mine to run.");
    expect(YAML.parse(config)).toEqual({ stack: { off: ["workflows/swipe", "rules/quiet"], pins: [{ file: "workflows/swipe.md", agent: "author" }] } });
    const kept = await files.versionsOf(OWNER, { chat: CHAT, path: "RPE.yml" });
    expect(kept.versions.length).toBe(1);
    expect((await files.versionsOf(OWNER, { chat: CHAT, path: "RPE.yml", at: kept.versions[0]?.at ?? -1 })).version?.text).toBe(CONFIG);

    expect(await files.updatesWaiting(OWNER, { chat: null })).toMatchObject({ waiting: 0, files: [] });
  });

  test("a copy kept stays where it is; one with places to settle is written nowhere until he settles it; one he never changed is taken away for the shipped file at the new name", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/DELETE.md", level: "global", text: `${DELETE}Say nothing of it.\n` });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/SWIPE.md", level: "chat", text: SWIPE.replace("told again.", "told again, word for word.") });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/DELETE.md", level: "character", text: DELETE });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/TURN.md", level: "chat", text: `${TURN}My own closing line.\n` });
    await update(SWIPE_NEW.replace("told again.", "told again, from its start."));
    const rows = await waiting();

    // Kept where it is: nothing moves, and it is settled.
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/DELETE.md", how: "keep" })).toMatchObject({ did: "kept" });
    expect(await readFile(join(app.paths.files, "DELETE.md"), "utf8")).toBe(`${DELETE}Say nothing of it.\n`);
    expect(existsSync(join(app.paths.files, ".workflows", "delete.md"))).toBe(false);
    expect((await waiting()).get("@global/DELETE.md")?.settled).not.toBeNull();

    // Both changed the same line: nothing is written anywhere, and the merged text comes back with the place marked.
    const swipe = rows.get("SWIPE.md");
    expect(swipe?.merge).toMatchObject({ clean: false, conflicts: 1 });
    const unsettled = await files.updateApply(OWNER, { chat: CHAT, path: "SWIPE.md", how: "carry", expect: swipe?.hash });
    expect(unsettled).toMatchObject({ did: "none", version: null });
    expect(unsettled.merged?.conflicts.length).toBe(1);
    expect(existsSync(join(chatFolder, "workflows", "swipe.md"))).toBe(false);
    expect(await readFile(join(chatFolder, "SWIPE.md"), "utf8")).toBe(SWIPE.replace("told again.", "told again, word for word."));
    // Settled by hand, it is carried as he wrote it.
    const settled = SWIPE_NEW.replace("told again.", "told again, word for word, from its start.");
    expect(await files.updateApply(OWNER, { chat: CHAT, path: "SWIPE.md", how: "carry", text: settled, expect: swipe?.hash })).toMatchObject({ did: "carried", to: "workflows/swipe.md" });
    expect(await readFile(join(chatFolder, "workflows", "swipe.md"), "utf8")).toBe(settled);
    expect(existsSync(join(chatFolder, "SWIPE.md"))).toBe(false);

    // A copy he never changed holds nothing of his: it is taken away, and the shipped file at the new name is in force.
    expect(rows.get("@character/DELETE.md")).toMatchObject({ untouched: true, moved: { to: "@character/workflows/delete.md" } });
    expect(await files.updateApply(OWNER, { chat: CHAT, path: "@character/DELETE.md", how: "carry" })).toMatchObject({ did: "shipped", to: "@shipped/workflows/delete.md", hash: null });
    expect(existsSync(join(characterFolder, "DELETE.md"))).toBe(false);
    expect(existsSync(join(characterFolder, "workflows", "delete.md"))).toBe(false);

    // A split is said beside the update offered for his copy, and nothing is carried.
    expect(rows.get("TURN.md")).toMatchObject({ gone: false, splitInto: ["@shipped/workflows/full.md"] });
    expect(rows.get("TURN.md")?.moved).toBeUndefined();
    const refused = await files.updateApply(OWNER, { chat: CHAT, path: "TURN.md", how: "carry" }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409 });
  });

  test("a file of his at the new name is never written over: carrying is not offered, and is offered once he has moved that file away", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/SWIPE.md", level: "global", text: MINE });
    await update();
    await files.write(OWNER, { chat: null, path: "@global/.workflows/swipe.md", level: "global", text: "My own swipe workflow.\n" });
    const row = (await waiting()).get("@global/SWIPE.md");
    expect(row?.moved).toMatchObject({ taken: true, to: "@global/.workflows/swipe.md" });
    const refused = await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "carry", expect: row?.hash }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409 });
    expect(await readFile(join(app.paths.files, ".workflows", "swipe.md"), "utf8")).toBe("My own swipe workflow.\n");
    expect(await readFile(join(app.paths.files, "SWIPE.md"), "utf8")).toBe(MINE);
    // A merge is not the way for a moved file: it says to carry it.
    expect(String(await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "merge" }).catch((error: unknown) => error))).toContain("carry yours to @global/.workflows/swipe.md");

    await files.relocate(OWNER, { chat: null, from: "@global/.workflows/swipe.md", to: "@global/.workflows/my-swipe.md", copy: false });
    expect((await waiting()).get("@global/SWIPE.md")?.moved?.taken).toBe(false);
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "carry" })).toMatchObject({ did: "carried" });
    expect(await readFile(join(app.paths.files, ".workflows", "swipe.md"), "utf8")).toBe(MERGED);
  });

  test("a setting that names a moved file is offered carried at every level whose config holds it, copy or no copy, and is carried in one write at his press", async () => {
    const global = "# Mine.\nstack:\n  off: [SWIPE, rules/quiet]\n";
    const character = "stack:\n  # The author keeps the swipe rules at hand.\n  pins:\n    - file: '@shipped/SWIPE.md'\n      agent: author\n";
    await files.write(OWNER, { chat: null, path: "@global/RPE-global.yml", level: "global", text: global });
    await files.write(OWNER, { chat: CHAT, path: "@character/RPE.yml", level: "character", text: character });
    await files.write(OWNER, { chat: CHAT, path: "RPE.yml", level: "chat", text: CONFIG });
    await update();

    // No copy of the file at any level, and each config is its own row; nothing is written by the reading.
    const listed = await files.updatesWaiting(OWNER, { chat: null });
    expect(listed.files).toEqual([]);
    expect(listed.settings.map((c) => [c.path, c.level, c.names.map((n) => [n.key, n.entry, n.to, n.from, n.moved])])).toEqual([
      ["@global/RPE-global.yml", "global", [["stack.off", "SWIPE", "workflows/swipe", "@shipped/SWIPE.md", "@shipped/workflows/swipe.md"]]],
      ["@character/RPE.yml", "character", [["stack.pins", "@shipped/SWIPE.md", "@shipped/workflows/swipe.md", "@shipped/SWIPE.md", "@shipped/workflows/swipe.md"]]],
      [
        "RPE.yml",
        "chat",
        [
          ["stack.off", "SWIPE", "workflows/swipe", "@shipped/SWIPE.md", "@shipped/workflows/swipe.md"],
          ["stack.pins", "SWIPE.md", "workflows/swipe.md", "@shipped/SWIPE.md", "@shipped/workflows/swipe.md"],
        ],
      ],
    ]);
    expect(listed.settings[2]).toMatchObject({ chat: CHAT, chats: [CHAT] });
    expect(await readFile(join(app.paths.files, "RPE-global.yml"), "utf8")).toBe(global);
    const one = await files.updatesWaiting(OWNER, { chat: CHAT, path: "@character/RPE.yml" });
    expect(one.settings.map((c) => c.path)).toEqual(["@character/RPE.yml"]);

    // A config that changed since it was read is not written.
    const stale = await files.updateApply(OWNER, { chat: null, path: "@global/RPE-global.yml", how: "carry", expect: "0".repeat(64) }).catch((error: unknown) => error);
    expect(stale).toMatchObject({ status: 409 });
    expect(await readFile(join(app.paths.files, "RPE-global.yml"), "utf8")).toBe(global);
    // Only carrying is offered for a config.
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/RPE-global.yml", how: "merge" }).catch((error: unknown) => error)).toMatchObject({ status: 409 });

    // Carried, each config in one write, at its own level; the text before is kept as a version, and the comments stay.
    const carried = await files.updateApply(OWNER, { chat: null, path: "@global/RPE-global.yml", how: "carry", expect: listed.settings[0]?.hash });
    expect(carried).toMatchObject({ did: "carried", names: 1, level: "global" });
    const written = await readFile(join(app.paths.files, "RPE-global.yml"), "utf8");
    expect(written).toContain("# Mine.");
    expect(YAML.parse(written)).toEqual({ stack: { off: ["workflows/swipe", "rules/quiet"] } });
    expect((await files.versionsOf(OWNER, { chat: null, path: "@global/RPE-global.yml", at: carried.version ?? -1 })).version?.text).toBe(global);
    expect(await files.updateApply(OWNER, { chat: CHAT, path: "@character/RPE.yml", how: "carry" })).toMatchObject({ did: "carried", names: 1 });
    const pinned = await readFile(join(characterFolder, "RPE.yml"), "utf8");
    expect(pinned).toContain("# The author keeps the swipe rules at hand.");
    expect(YAML.parse(pinned)).toEqual({ stack: { pins: [{ file: "@shipped/workflows/swipe.md", agent: "author" }] } });
    expect(await files.updateApply(OWNER, { chat: CHAT, path: "RPE.yml", how: "carry" })).toMatchObject({ did: "carried", names: 2 });
    expect(YAML.parse(await readFile(join(chatFolder, "RPE.yml"), "utf8"))).toEqual({ stack: { off: ["workflows/swipe", "rules/quiet"], pins: [{ file: "workflows/swipe.md", agent: "author" }] } });
    expect((await files.updatesWaiting(OWNER, { chat: null })).settings).toEqual([]);
  });

  test("a carry whose config names cannot be written as the config stands writes nothing at all, and the row says why and what to mend", async () => {
    const config = "stack: {off: [SWIPE,\n rules/quiet]}\n";
    await files.write(OWNER, { chat: CHAT, path: "@shipped/SWIPE.md", level: "chat", text: MINE });
    await files.write(OWNER, { chat: CHAT, path: "RPE.yml", level: "chat", text: config });
    await update();
    const row = (await waiting()).get("SWIPE.md");
    expect(row?.moved?.configs.map((c) => c.entry)).toEqual(["SWIPE"]);
    expect(row?.moved?.blocked).toContain("RPE cannot change stack.off without losing your comments");
    const refused = await files.updateApply(OWNER, { chat: CHAT, path: "SWIPE.md", how: "carry", expect: row?.hash }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409 });
    expect(String(refused)).toContain("nothing was written. Mend that in RPE.yml, then carry it again.");
    expect(await readFile(join(chatFolder, "SWIPE.md"), "utf8")).toBe(MINE);
    expect(existsSync(join(chatFolder, "workflows", "swipe.md"))).toBe(false);
    expect(await readFile(join(chatFolder, "RPE.yml"), "utf8")).toBe(config);
  });

  test("a carry that stops after it wrote the file at the new name says by path what was written and what was not, and stays offered", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/SWIPE.md", level: "global", text: MINE });
    await files.write(OWNER, { chat: null, path: "@global/RPE-global.yml", level: "global", text: "stack:\n  off: [SWIPE]\n" });
    await update();
    const row = (await waiting()).get("@global/SWIPE.md");
    expect(row?.moved).toMatchObject({ blocked: null, configs: [{ entry: "SWIPE" }] });
    // The global level's own folder made read-only: the file in its folder of workflows is written, the config beside his copy is not.
    await chmod(app.paths.files, 0o555);
    let stopped: unknown;
    try {
      stopped = await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "carry", expect: row?.hash }).catch((error: unknown) => error);
    } finally {
      await chmod(app.paths.files, 0o755);
    }
    expect(stopped).toBeInstanceOf(RouteError);
    expect(stopped).toMatchObject({
      fields: {
        partway: {
          written: [{ path: "@global/.workflows/swipe.md", what: "file" }],
          left: [
            { path: "@global/RPE-global.yml", what: "names" },
            { path: "@global/SWIPE.md", what: "copy" },
          ],
        },
      },
    });
    const words = String(stopped);
    expect(words).toContain("Carrying @global/SWIPE.md stopped partway:");
    expect(words).toContain("Written: @global/.workflows/swipe.md, the file at the new name.");
    expect(words).toContain("Not done: the names in @global/RPE-global.yml were not carried; @global/SWIPE.md was not taken away and stands as it is.");
    expect(await readFile(join(app.paths.files, ".workflows", "swipe.md"), "utf8")).toBe(MERGED);
    expect(await readFile(join(app.paths.files, "SWIPE.md"), "utf8")).toBe(MINE);
    expect(await readFile(join(app.paths.files, "RPE-global.yml"), "utf8")).toBe("stack:\n  off: [SWIPE]\n");
    // Still offered: his copy is listed, and so are the config's names; taking the copy away and carrying the names finish it.
    const after = await files.updatesWaiting(OWNER, { chat: null });
    expect(after.files.map((f) => [f.path, f.moved?.taken])).toEqual([["@global/SWIPE.md", true]]);
    expect(after.settings.map((c) => c.path)).toEqual(["@global/RPE-global.yml"]);
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/SWIPE.md", how: "shipped" })).toMatchObject({ did: "shipped" });
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/RPE-global.yml", how: "carry" })).toMatchObject({ did: "carried", names: 1 });
    expect(await files.updatesWaiting(OWNER, { chat: null })).toMatchObject({ files: [], settings: [] });
  });
});


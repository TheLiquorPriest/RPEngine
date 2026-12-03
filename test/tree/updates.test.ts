// What an update leaves waiting for the user's own files, and what he does with it (D58; `src/tree/updates.ts`, and the service's
// `updatesWaiting` and `updateApply`). How a copy stands is told by its lines: the shipped text it is nearest to is the one it was made
// from, whenever it was last saved; a copy that is a shipped text to the byte holds nothing of his; one like no shipped text is offered no
// merge; one whose shipped file an update took away has nothing to merge with. Then over a real tree: a shipped level laid, copies written,
// the shipped files changed and laid again, and each choice made: the merge written with the earlier text kept as a version, a merge that
// leaves places to settle writing nothing until he settles it, his file kept until the next change, and the shipped file taken in its
// place. Every name and text is invented.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { App, RunningServer } from "../../src/app";
import { RouteError } from "../../src/app";
import { ChatMeasurer, type DefaultsDeps, layDefaults, TREE_MIGRATIONS, TreeChats, type TreeRoutesDeps, treeRoutes, TreeSuggestions } from "../../src/tree/index";
import { MERGE_MARKS } from "../../src/tree/merge";
import { routeKit } from "../../src/tree/route-kit";
import { type YourFiles, yourFiles } from "../../src/tree/service";
import { alikeness, type FileUpdate, standingOf } from "../../src/tree/updates";
import { answeredProblems } from "../app/call";
import { bearer, type Bed, makeBed, makeKey, OWNER } from "../app/helpers";

const GM = `---
name: gm
description: Rules the scene.
model: default
tools: [roll, map_view]
---
You rule the scene.

Roll when the outcome is in doubt.
`;
const GM_MINE = `${GM.replace("model: default", "model: brine-large")}\nAt my table the dice are rolled in the open.\n`;
const GM_NEW = GM.replace("tools: [roll, map_view]", 'tools: [roll, map_view, skill_load]\nskills:\n  "*": listed').replace("Roll when the outcome is in doubt.", "Roll when the outcome is in doubt.\nSay what was rolled.");
const GM_MERGED = `---
name: gm
description: Rules the scene.
model: brine-large
tools: [roll, map_view, skill_load]
skills:
  "*": listed
---
You rule the scene.

Roll when the outcome is in doubt.
Say what was rolled.

At my table the dice are rolled in the open.
`;

describe("how a copy of the user's stands behind the shipped file of its name", () => {
  const row = (seq: number, before: string, removed = false) => ({ seq, at: seq * 100, removed, before });
  const ask = { cells: 4_000_000, alike: 50, written: undefined, changed: 0 };

  test("the shipped text a copy was made from is the one its lines are nearest, whatever the time it was last saved points at", () => {
    const second = GM.replace("Rules the scene.", "Rules the scene, and keeps the map.");
    // Saved again after the first update, with a line of his own: the save's time points at the second text, and his copy is still the first.
    const standing = standingOf({ ...ask, mine: GM_MINE, history: [row(1, GM), row(2, second)], now: GM_NEW.replace("Rules the scene.", "Rules the scene, and keeps the map."), written: { seen: 1, at: 150 }, changed: 150 });
    expect(standing).toMatchObject({ base: GM, since: 100, at: 200, updates: 2, untouched: false, known: true });
    expect(standing?.merged?.clean).toBe(true);
    expect(standing?.merged?.text).toBe(GM_MERGED.replace("Rules the scene.", "Rules the scene, and keeps the map."));
    // A copy nearest the shipped file as it is now holds what the updates brought: nothing waits for it.
    expect(standingOf({ ...ask, mine: `${GM_NEW}\nMine.\n`, history: [row(1, GM)], now: GM_NEW })).toBeNull();
    expect(standingOf({ ...ask, mine: GM_MINE, history: [], now: GM_NEW })).toBeNull();
  });

  test("a copy that is a shipped text to the byte holds nothing of his, and its merge is the shipped file itself", () => {
    const standing = standingOf({ ...ask, mine: GM, history: [row(1, GM)], now: GM_NEW });
    expect(standing).toMatchObject({ untouched: true, known: true, since: 100 });
    expect(standing?.merged).toEqual({ text: GM_NEW, clean: true, conflicts: [] });
    expect(standing?.changes.filter((line) => line.op !== "same").map((line) => `${line.op}: ${line.text}`)).toEqual(["removed: tools: [roll, map_view]", "added: tools: [roll, map_view, skill_load]", "added: skills:", 'added:   "*": listed', "added: Say what was rolled."]);
  });

  test("a copy like no text the shipped file has held has no base to merge from, and between texts equally far the time it was written says which", () => {
    const own = "---\nname: gm\ndescription: A referee of my own making.\n---\nThe harbour never sleeps.\nBells at every hour.\n";
    expect(alikeness(GM, own, ask.cells)).toBeLessThan(50);
    // Every line of the shipped text but the one he changed is in his copy; a copy he only added to is wholly of it.
    expect(alikeness(GM, GM_MINE, ask.cells)).toBe(83);
    expect(alikeness(GM, `${GM}\nA block of my own.\n`, ask.cells)).toBe(100);
    const same = GM.replace("You rule the scene.", "You rule this scene.");
    // Written before the update: it stands behind, and no merge is offered. Written after it: nothing waits.
    expect(standingOf({ ...ask, mine: own, history: [row(1, GM)], now: same, written: { seen: 0, at: 50 }, changed: 50 })).toMatchObject({ known: false, merged: null, untouched: false });
    expect(standingOf({ ...ask, mine: own, history: [row(1, GM)], now: same, written: { seen: 1, at: 150 }, changed: 150 })).toBeNull();
    // With the setting at 0 a merge is offered for every copy.
    expect(standingOf({ ...ask, alike: 0, mine: own, history: [row(1, GM)], now: same, written: { seen: 0, at: 50 }, changed: 50 })?.merged).not.toBeNull();
  });

  test("a shipped file an update took away leaves nothing to merge with: his copy is told so, changed or not", () => {
    expect(standingOf({ ...ask, mine: GM_MINE, history: [row(1, GM, true)], now: null })).toMatchObject({ theirs: null, merged: null, untouched: false, known: true, at: 100 });
    expect(standingOf({ ...ask, mine: GM, history: [row(1, GM, true)], now: null })).toMatchObject({ theirs: null, merged: null, untouched: true });
  });

  test("a copy nearest the shipped file now still waits where an update since he wrote it added lines it lacks: its base is the text he wrote against, and the merge brings them in", () => {
    // Written against the first text, then changed by his own hand toward what the update brought, all but its last line.
    const near = GM_NEW.replace("Say what was rolled.\n", "");
    const written = { written: { seen: 0, at: 50 }, changed: 50 };
    const standing = standingOf({ ...ask, ...written, mine: near, history: [row(1, GM)], now: GM_NEW });
    expect(standing).toMatchObject({ base: GM, since: 100, updates: 1, untouched: false, known: true });
    expect(standing?.merged).toMatchObject({ clean: true, text: GM_NEW });
    // One that holds every line the update added has nothing waiting.
    expect(standingOf({ ...ask, ...written, mine: `${GM_NEW}My own closing line.\n`, history: [row(1, GM)], now: GM_NEW })).toBeNull();
  });
});

const CHAT = "chat-bell";
const NAMES = { character: { id: "char-wren", name: "Wren Alder" }, chat: { name: "The Drowned Bell" } };
const CONSENT = "---\ndescription: Asks before a hard turn.\nagents: all\n---\nAsk first.\n";
const QUIET = "---\ndescription: Keeps the night quiet.\nagents: all\n---\nNo bells after dusk.\nNo lamps on the quay.\n";
const SHIPPED: Record<string, string> = { "RPE-global.yml": "stack:\n  layered: [AGENTS]\n  off: []\n", "ALL-AGENTS.md": "Every agent reads this.\n", ".agents/gm.md": GM, ".rules/consent.md": CONSENT, ".rules/quiet.md": QUIET };

async function put(folder: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

describe("the updates that wait for the user's own files, over a real tree", () => {
  let bed: Bed;
  let app: App;
  let server: RunningServer;
  let files: YourFiles;
  /** How the shipped level is laid at the app's start, and again by a test as an update would lay it. */
  let defaults: DefaultsDeps;
  /** The folder standing for the shipped files. */
  let rph: string;
  let chatFolder: string;

  const waiting = async (chat: string | null = null): Promise<Map<string, FileUpdate>> => new Map((await files.updatesWaiting(OWNER, { chat })).files.map((f) => [f.path, f]));
  const update = async (changed: Record<string, string | null>): Promise<void> => {
    for (const [path, text] of Object.entries(changed)) await (text === null ? rm(join(rph, path)) : writeFile(join(rph, path), text));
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
    chatFolder = join(app.paths.files, "chats", folders.character, folders.chat);
    server = await app.start();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("a shipped file changed under his copy is listed with what a merge comes to; the merge is written and his earlier text kept as a version; a copy he never changed is taken away for the shipped file", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/.agents/gm.md", level: "global", text: GM_MINE });
    await files.write(OWNER, { chat: null, path: "@shipped/ALL-AGENTS.md", level: "global", text: SHIPPED["ALL-AGENTS.md"] ?? "" });
    await files.write(OWNER, { chat: null, path: "@shipped/.rules/quiet.md", level: "global", text: "---\ndescription: A rule of my own under its name.\nagents: [gm]\n---\nThe harbour never sleeps.\nBells at every hour.\n" });
    expect(await files.updatesWaiting(OWNER, { chat: null })).toEqual({ waiting: 0, files: [], done: [], moveProblems: [], settings: [] });

    await update({ ".agents/gm.md": GM_NEW, "ALL-AGENTS.md": "Every agent reads this, at every turn.\n", ".rules/quiet.md": QUIET.replace("No bells after dusk.", "No bells after the evening gun.") });
    const listed = await files.updatesWaiting(OWNER, { chat: null });
    expect(listed.waiting).toBe(3);
    const rows = new Map(listed.files.map((f) => [f.path, f]));
    expect(rows.get("@global/.agents/gm.md")).toMatchObject({ chat: null, chats: [], level: "global", character: null, folder: null, shipped: "@shipped/.agents/gm.md", updates: 1, gone: false, untouched: false, base: true, added: 4, removed: 1, merge: { clean: true, conflicts: 0, same: false }, settled: null });
    expect(rows.get("@global/ALL-AGENTS.md")).toMatchObject({ untouched: true, base: true, merge: { clean: true, conflicts: 0, same: true } });
    expect(rows.get("@global/.rules/quiet.md")).toMatchObject({ untouched: false, base: false, merge: null });
    // One file alone is answered with the update's changes line by line and the merged text; nothing was written.
    const one = (await files.updatesWaiting(OWNER, { chat: null, path: "@shipped/.agents/gm.md", level: "global" })).files[0];
    expect(one?.merged).toEqual({ text: GM_MERGED, conflicts: [] });
    expect(one?.lines?.filter((line) => line.op === "added").map((line) => line.text)).toContain("Say what was rolled.");
    const own = join(app.paths.files, ".agents", "gm.md");
    expect(await readFile(own, "utf8")).toBe(GM_MINE);

    // A file that changed since the list was read is not written over.
    const stale = await files.updateApply(OWNER, { chat: null, path: "@global/.agents/gm.md", how: "merge", expect: "0".repeat(64) }).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(RouteError);
    expect(stale).toMatchObject({ status: 409, fields: { hash: rows.get("@global/.agents/gm.md")?.hash } });
    expect(await readFile(own, "utf8")).toBe(GM_MINE);

    const merged = await files.updateApply(OWNER, { chat: null, path: "@global/.agents/gm.md", how: "merge", expect: rows.get("@global/.agents/gm.md")?.hash });
    expect(merged).toMatchObject({ path: "@global/.agents/gm.md", level: "global", chat: null, did: "merged", merged: null });
    expect(await readFile(own, "utf8")).toBe(GM_MERGED);
    const versions = await files.versionsOf(OWNER, { chat: null, path: "@global/.agents/gm.md", at: merged.version ?? -1 });
    expect(versions.version?.text).toBe(GM_MINE);
    expect((await waiting()).has("@global/.agents/gm.md")).toBe(false);

    // No merge is offered for a copy made from no shipped text: it is said so, and nothing is written.
    const refused = await files.updateApply(OWNER, { chat: null, path: "@global/.rules/quiet.md", how: "merge" }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409 });
    expect(String(refused)).toContain("not made from any shipped text");

    // A copy he never changed: applying the update takes it away, the shipped file is in force, and what it held is kept.
    const taken = await files.updateApply(OWNER, { chat: null, path: "@global/ALL-AGENTS.md", how: "merge" });
    expect(taken).toMatchObject({ did: "shipped", hash: null, file: null });
    expect(existsSync(join(app.paths.files, "ALL-AGENTS.md"))).toBe(false);
    expect((await files.inForce(OWNER, { chat: null, path: "@shipped/ALL-AGENTS.md" })).text).toBe("Every agent reads this, at every turn.\n");
    expect((await files.versionsOf(OWNER, { chat: null, path: "@global/ALL-AGENTS.md", at: taken.version ?? -1 })).version?.text).toBe("Every agent reads this.\n");
    expect([...(await waiting()).keys()]).toEqual(["@global/.rules/quiet.md"]);
  });

  test("a shipped file an update brings new under the name of a file he made before is offered to compare, take or keep; what he settled since the last update is listed, and a file gone since is not", async () => {
    await files.write(OWNER, { chat: null, path: "@global/.rules/tides.md", level: "global", text: "---\ndescription: My tides.\nagents: all\n---\nHigh water at noon.\n" });
    await files.write(OWNER, { chat: null, path: "@global/.rules/lamps.md", level: "global", text: "---\ndescription: My lamps.\nagents: all\n---\nNo lamps on the quay.\n" });
    await update({ ".rules/tides.md": "---\ndescription: The tides.\nagents: all\n---\nHigh water at dawn.\nLow water at dusk.\n", ".rules/lamps.md": "---\ndescription: The lamps.\nagents: all\n---\nLamps lit at dusk.\n" });
    const rows = await waiting();
    expect(rows.get("@global/.rules/tides.md")).toMatchObject({ shipped: "@shipped/.rules/tides.md", arrived: true, gone: false, untouched: false, base: false, merge: null, settled: null });
    // Compared from his file to the shipped one; nothing to merge.
    const one = (await files.updatesWaiting(OWNER, { chat: null, path: "@global/.rules/tides.md" })).files[0];
    expect(one?.lines?.filter((line) => line.op === "added").map((line) => line.text)).toContain("Low water at dusk.");
    expect(one?.lines?.filter((line) => line.op === "removed").map((line) => line.text)).toContain("High water at noon.");

    await files.updateApply(OWNER, { chat: null, path: "@global/.rules/tides.md", how: "keep" });
    await files.updateApply(OWNER, { chat: null, path: "@global/.rules/lamps.md", how: "keep" });
    await rm(join(app.paths.files, ".rules", "lamps.md"));
    const after = await files.updatesWaiting(OWNER, { chat: null });
    expect(after.waiting).toBe(0);
    expect(after.done.map((d) => d.path)).toEqual(["@global/.rules/tides.md"]);
    expect(after.done[0]).toMatchObject({ level: "global", chat: null, chats: [] });
  });

  test("a merge that leaves a place to settle writes nothing until he settles it; a file he keeps waits again only when the shipped file changes again; taking the shipped file removes his", async () => {
    const mine = CONSENT.replace("Ask first.", "Ask first, and wait for the answer.");
    await files.write(OWNER, { chat: CHAT, path: "@shipped/.rules/consent.md", level: "chat", text: mine });
    await files.write(OWNER, { chat: null, path: "@shipped/.agents/gm.md", level: "global", text: GM_MINE });
    await update({ ".rules/consent.md": CONSENT.replace("Ask first.", "Ask first, in plain words."), ".agents/gm.md": GM_NEW });
    // His own level and the chat's are read for the chat, and every chat's with none named; another chat's own files are not this chat's.
    expect([...(await waiting(CHAT)).keys()]).toEqual(["@global/.agents/gm.md", "rules/consent.md"]);
    expect([...(await waiting()).keys()]).toEqual(["@global/.agents/gm.md", "rules/consent.md"]);
    expect([...(await waiting("chat-none")).keys()]).toEqual(["@global/.agents/gm.md"]);
    const row = (await waiting()).get("rules/consent.md");
    expect(row).toMatchObject({ chat: CHAT, chats: [CHAT], level: "chat", merge: { clean: false, conflicts: 1, same: false } });
    expect(row?.folder).toContain("the-drowned-bell");

    const own = join(chatFolder, "rules", "consent.md");
    const unsettled = await files.updateApply(OWNER, { chat: CHAT, path: "rules/consent.md", how: "merge", expect: row?.hash });
    expect(unsettled).toMatchObject({ did: "none", version: null, hash: row?.hash });
    expect(unsettled.merged?.conflicts).toEqual([{ line: 5, part: "body", mine: ["Ask first, and wait for the answer."], theirs: ["Ask first, in plain words."] }]);
    expect(unsettled.merged?.text.split("\n").slice(4, 9)).toEqual([`${MERGE_MARKS.open} yours`, "Ask first, and wait for the answer.", MERGE_MARKS.middle, "Ask first, in plain words.", `${MERGE_MARKS.close} the update`]);
    expect(await readFile(own, "utf8")).toBe(mine);
    const settled = CONSENT.replace("Ask first.", "Ask first, in plain words, and wait for the answer.");
    expect(await files.updateApply(OWNER, { chat: CHAT, path: "rules/consent.md", how: "text", text: settled, expect: row?.hash })).toMatchObject({ did: "written" });
    expect(await readFile(own, "utf8")).toBe(settled);
    expect((await waiting()).has("rules/consent.md")).toBe(false);

    // Kept as it is: it stands, it is listed as settled, and it waits again only once a later update changes the shipped file.
    expect(await files.updateApply(OWNER, { chat: null, path: "@global/.agents/gm.md", how: "keep" })).toMatchObject({ did: "kept", version: null });
    expect(await readFile(join(app.paths.files, ".agents", "gm.md"), "utf8")).toBe(GM_MINE);
    let all = await files.updatesWaiting(OWNER, { chat: null });
    expect(all.waiting).toBe(0);
    expect(all.files.map((f) => [f.path, f.settled !== null])).toEqual([["@global/.agents/gm.md", true]]);
    await update({ ".rules/quiet.md": QUIET.replace("No lamps on the quay.", "No lamps on the mole.") });
    expect((await files.updatesWaiting(OWNER, { chat: null })).waiting).toBe(0);
    await update({ ".agents/gm.md": GM_NEW.replace("Say what was rolled.", "Say what was rolled, and for whom.") });
    all = await files.updatesWaiting(OWNER, { chat: null });
    expect(all).toMatchObject({ waiting: 1, files: [{ path: "@global/.agents/gm.md", settled: null, updates: 2, merge: { clean: true } }] });

    // The shipped file taken in its place: his file is gone, the shipped one is what his agents are given, and his text is kept as a version.
    const shipped = await files.updateApply(OWNER, { chat: null, path: "@global/.agents/gm.md", how: "shipped", expect: all.files[0]?.hash });
    expect(shipped).toMatchObject({ did: "shipped", hash: null, file: null });
    expect(existsSync(join(app.paths.files, ".agents", "gm.md"))).toBe(false);
    expect((await files.inForce(OWNER, { chat: CHAT, path: "@shipped/.agents/gm.md" })).path).toBe("@shipped/.agents/gm.md");
    expect((await files.versionsOf(OWNER, { chat: null, path: "@global/.agents/gm.md", at: shipped.version ?? -1 })).version?.text).toBe(GM_MINE);
    expect(await files.updatesWaiting(OWNER, { chat: null })).toMatchObject({ waiting: 0, files: [] });
  });

  test("a shipped file an update took away is offered to be taken away too or kept, and both routes answer what they declare", async () => {
    await files.write(OWNER, { chat: null, path: "@shipped/.rules/quiet.md", level: "global", text: `${QUIET}No songs in the yard.\n` });
    await files.write(OWNER, { chat: null, path: "@shipped/ALL-AGENTS.md", level: "global", text: SHIPPED["ALL-AGENTS.md"] ?? "" });
    await files.write(OWNER, { chat: CHAT, path: "@shipped/.rules/consent.md", level: "character", text: CONSENT });
    await update({ ".rules/quiet.md": null, "ALL-AGENTS.md": null, ".rules/consent.md": CONSENT.replace("Ask first.", "Ask first, aloud.") });
    const page = bearer(await makeKey(app, "web"));
    const call = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
      const res = await fetch(`${server.url}${path}`, { method, headers: { ...page, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const answered = { status: res.status, body: (await res.json()) as T };
      if (res.status === 200) expect({ path, problems: answeredProblems(app, method, path, answered.body) }).toEqual({ path, problems: [] });
      return answered;
    };
    const listed = await call<{ waiting: number; files: FileUpdate[] }>("GET", "/api/v1/files-updates");
    expect(listed.body.waiting).toBe(3);
    const rows = new Map(listed.body.files.map((f) => [f.path, f]));
    expect([...rows.values()].map((f) => [f.path, f.level, f.gone, f.untouched, f.merge === null]).sort()).toEqual([
      ["@character/rules/consent.md", "character", false, true, false],
      ["@global/.rules/quiet.md", "global", true, false, true],
      ["@global/ALL-AGENTS.md", "global", true, true, true],
    ]);
    expect(rows.get("@character/rules/consent.md")).toMatchObject({ chat: CHAT, chats: [CHAT], folder: null });
    expect((await call<{ files: FileUpdate[] }>("GET", `/api/v1/files-updates?chat=${CHAT}&path=${encodeURIComponent("@shipped/.rules/consent.md")}&level=character`)).body.files[0]?.merged?.text).toBe(CONSENT.replace("Ask first.", "Ask first, aloud."));
    // Nothing merges into a copy whose shipped file is gone, changed by him or not: it is kept, or taken away on his word for that.
    expect((await call("POST", "/api/v1/files-updates/apply", { path: "@global/.rules/quiet.md", how: "merge" })).status).toBe(409);
    expect((await call("POST", "/api/v1/files-updates/apply", { path: "@global/ALL-AGENTS.md", how: "merge" })).status).toBe(409);
    expect(existsSync(join(app.paths.files, "ALL-AGENTS.md"))).toBe(true);
    expect((await call<{ did: string }>("POST", "/api/v1/files-updates/apply", { path: "@global/.rules/quiet.md", how: "keep" })).body.did).toBe("kept");
    expect((await call<{ did: string; gone: boolean; hash: string | null }>("POST", "/api/v1/files-updates/apply", { path: "@global/ALL-AGENTS.md", how: "shipped" })).body).toMatchObject({ did: "shipped", gone: true, hash: null });
    expect(existsSync(join(app.paths.files, "ALL-AGENTS.md"))).toBe(false);
    const taken = await call<{ did: string; gone: boolean; hash: string | null }>("POST", "/api/v1/files-updates/apply", { chat: CHAT, path: "@character/rules/consent.md", how: "merge", expect: rows.get("@character/rules/consent.md")?.hash });
    expect(taken.body).toMatchObject({ did: "shipped", gone: false, hash: null });
    expect((await call<{ waiting: number }>("GET", "/api/v1/files-updates")).body.waiting).toBe(0);
  });
});

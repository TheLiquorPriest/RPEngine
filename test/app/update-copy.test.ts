// RPE's update of its own installed copy (plan §4.6; READINGS R-12, R-13): a new app file is taken
// only on the extension's word with the hash stated for it, only when every file matches, only when it
// starts, and is swapped in once no turn or job runs, the copy it replaces kept as known-good; a
// swapped-in build that does not come up is put back by the unit's pre-start step.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineLog } from "../../src/app";
import { appCopyPlaces, copyUpdate, installCopy } from "../../src/app/app-copy";
import { sha256, statedHash, STATEMENT_FILE, statementOf, statementText, verifyBuild } from "../../src/app/build-statement";
import { ARRIVED_PATH, serviceRoutes } from "../../src/app/service-routes";
import { type AppFile, Builds, type UpdateSettings } from "../../src/app/update";
import { bearer, makeBed, makeKey, OWNER } from "./helpers";
import { stageIdentity } from "../../scripts/build-identity";
import { readBuild } from "../../src/app/build-identity";
import { decodeBuild, historyPage, sameIdentity, upgradeHistory, type BuildRead, type ChangeEntry, type MatchedBuild } from "../../src/shared/build-identity";

const SETTINGS: UpdateSettings = { restart: true, versionWaitMs: 1000, lookEveryMs: 1, startTries: 2, startWindowMs: 60_000, checkWaitMs: 1000, keepCopies: 1 };

describe("RPE's own copy takes a new build", () => {
  let root: string;
  let data: string;
  let dist: string;

  /** A build in `dist`: its app file and what it reads beside it (its documents inside the web app's folder), with its statement; what the extension states for it. `more`: a folder beside the app a later build ships. */
  async function build(name: string, shipped = "shipped", more?: string): Promise<string> {
    await rm(dist, { recursive: true, force: true });
    for (const folder of ["guidance", "guidance-harness", "ui/_docs/rpe", "ui/_docs/rph"]) await mkdir(join(dist, folder), { recursive: true });
    await writeFile(join(dist, "rpe.js"), `// build ${name}\n`);
    await writeFile(join(dist, "guidance", "a.md"), shipped);
    await writeFile(join(dist, "guidance-harness", "b.md"), "harness");
    await writeFile(join(dist, "ui", "index.html"), `<html>${name}</html>`);
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), `guide of ${name}`);
    await writeFile(join(dist, "ui", "_docs", "rph", "files.md"), `harness files of ${name}`);
    const statement = await statementOf(dist, name);
    if (more !== undefined) {
      // As a later build states a folder of its own: named in its statement, which this build's own list does not hold.
      await mkdir(join(dist, more), { recursive: true });
      await writeFile(join(dist, more, "x.md"), `${more} of ${name}`);
      statement.files[`${more}/x.md`] = sha256(`${more} of ${name}`);
    }
    const text = statementText(statement);
    await writeFile(join(dist, STATEMENT_FILE), text);
    return statedHash(text);
  }

  const current = (): Promise<string> => readFile(join(appCopyPlaces(data).current, "rpe.js"), "utf8");

  function release(id: string, patch: string, previous: ChangeEntry[] = []): MatchedBuild {
    const version = "2.3.4.5." + patch;
    const names = { series: "Beryl", release: "Plain", build: "Elm" };
    const identity = {
      ...names, version, commit: id.padEnd(40, "0"), type: "alpha",
      harness: { ...names, version: "1.2.3.4.00", type: "stable", commit: "b".repeat(40), tag: "v1.2.3.4.00" },
    } satisfies MatchedBuild["identity"];
    const entry: ChangeEntry = { version, type: "alpha", date: "1 Jan 2027", build: "Elm", sections: [{ kind: "added", text: "Entry " + patch }] };
    return { state: "verified", id, identity, engine: [entry, ...previous], harness: [{ ...entry, type: "stable", version: identity.harness.version }] };
  }

  async function restate(id: string) {
    const text = statementText(await statementOf(dist, id));
    await writeFile(join(dist, STATEMENT_FILE), text);
    return statedHash(text);
  }

  test("Runtime matches verified assets before a swap and keeps running history through replacement and rollback", async () => {
    const old = release("abcd0001", "09");
    const next = release("abcd0002", "11", [...release("abcd0003", "10").engine, ...old.engine]);
    const places = appCopyPlaces(data);
    await build(old.id);
    stageIdentity(dist, old);
    const original = await restate(old.id);
    await installCopy(data, join(dist, "rpe.js"), 1);
    const running = decodeBuild(JSON.parse(JSON.stringify(old)), old.id);
    expect(Object.isFrozen(historyPage(running, "engine")?.entry.sections)).toBe(true);

    await build(next.id);
    stageIdentity(dist, next);
    const stated = await restate(next.id);
    const copy = copyUpdate(data, join(dist, "rpe.js"), async () => "unused");
    expect(await copy.fetch(stated)).toEqual({ build: next.id });
    const candidate = await readBuild(places.next, next.id, stated);
    expect(candidate).toEqual(next);
    expect(await readBuild(places.next, old.id, stated)).toEqual({ state: "unverified", id: old.id });
    expect(upgradeHistory(running, candidate)).toEqual({ change: "upgrade", entries: next.engine.slice(0, 2) });
    const cursor = historyPage(candidate, "engine")?.next;
    expect(historyPage(candidate, "engine", cursor ?? "")?.entry).toEqual(next.engine[1]);
    expect(historyPage(candidate, "harness", cursor ?? "")).toBeNull();
    expect(historyPage(running, "engine", cursor ?? "")).toBeNull();
    expect(historyPage(candidate, "engine", "../")).toBeNull();
    await copy.swapIn(old.id, next.id, 1);
    expect(await readBuild(places.current, old.id, original)).toEqual({ state: "unverified", id: old.id });
    expect(await readBuild(places.current, next.id, stated)).toEqual(candidate);
    expect(running).toEqual(old);
    await rename(places.current, places.next);
    await rename(places.knownGood, places.current);
    const restored = await readBuild(places.current, old.id, original);
    expect(restored).toEqual(old);
    expect(upgradeHistory(candidate, restored)).toEqual({ change: "rollback", entries: [] });
    expect(upgradeHistory(running, restored).change).toBe("same");
    const harness = { ...old.identity.harness, commit: "e".repeat(40) };
    const skew = { ...old, identity: { ...old.identity, harness } };
    expect(sameIdentity(running, skew)).toBe(false);
    expect(upgradeHistory(running, skew).change).toBe("unknown");
    expect(upgradeHistory(running, release("abcd0004", "09")).change).toBe("unknown");
  });

  test("Runtime refuses missing proof, malformed history, mismatched identity and a replaced program without executing it", async () => {
    const value = release("abcd0005", "00");
    const id = value.id;
    const legacy = await readBuild(dist, id, await build(id));
    expect(legacy).toEqual({ state: "unknown", id });
    expect(sameIdentity(legacy, value)).toBeNull();
    expect(upgradeHistory(legacy, value)).toEqual({ change: "unknown", entries: [] });
    stageIdentity(dist, value);
    const stated = await restate(id);
    const refused: BuildRead = { state: "unverified", id };
    expect(await readBuild(dist, id, null)).toEqual(refused);
    const app = join(dist, "rpe.js");
    await writeFile(app, "throw new Error();");
    expect(await readBuild(dist, id, stated)).toEqual(refused);
    await rm(app);
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    await writeFile(app, "// build " + id + "\n");
    const page = join(dist, "ui/_runtime/engine.json");
    await writeFile(page, "[]");
    expect(await readBuild(dist, id, stated)).toEqual(refused);
    for (const body of ["[", "[]", JSON.stringify(value.harness), JSON.stringify([...value.engine, ...value.engine])]) {
      await writeFile(page, body);
      expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    }
    await rm(page);
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    stageIdentity(dist, value);
    await writeFile(join(dist, "ui/_runtime/identity.json"), JSON.stringify({ ...value, id: "abcd0006" }));
    expect(await readBuild(dist, id, await restate(id))).toEqual(refused);
    stageIdentity(dist, value);
    await rename(page, join(root, "outside.json"));
    await symlink(join(root, "outside.json"), page);
    expect(await readBuild(dist, id, stated)).toEqual(refused);
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "rpe-update-copy-"));
    data = join(root, "data");
    dist = join(root, "extension", "dist");
    await mkdir(data, { recursive: true });
    await build("old1");
    await installCopy(data, join(dist, "rpe.js"), 1);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** RPE running as its installed copy, with a start test that answers `starts`, and a restart that runs what the app does after it has closed. */
  function running(starts: { why: string | null }, over: { gate?: Promise<void>; checking?: () => void; restart?: boolean; log?: (line: string) => void; sleep?: (ms: number) => Promise<void> } = {}) {
    const state = { busy: 0, closed: false, restarted: Promise.withResolvers<void>(), restarts: 0 };
    const copy = copyUpdate(data, join(dist, "rpe.js"), async () => {
      over.checking?.();
      await over.gate;
      return starts.why;
    });
    const file: AppFile = {
      path: join(appCopyPlaces(data).current, "rpe.js"),
      buildOf: async () => ({ failed: "not asked" }),
      startsOn: async () => null,
      settings: async () => ({ ...SETTINGS, restart: over.restart ?? SETTINGS.restart }),
      service: async () => true,
      restart: (after) => {
        state.restarts++;
        void (after?.() ?? Promise.resolve()).then(() => state.restarted.resolve());
      },
      sleep: over.sleep ?? ((ms) => Bun.sleep(ms)),
      copy,
    };
    const builds = new Builds({ version: "old1", file, log: lineLog(over.log ?? (() => undefined)) });
    // A count read from parts the app has closed fails, as a closed database does.
    builds.counts(() => {
      if (state.closed) throw new RangeError("Cannot use a closed database");
      return state.busy;
    });
    return { builds, state, copy };
  }

  test("the running copy holds the documents of the build it runs, RPE's and RPH's, inside the web app's folder, and the build's statement counts them", async () => {
    const docs = join(appCopyPlaces(data).current, "ui", "_docs");
    const copied = async (): Promise<string[]> => [await readFile(join(docs, "rpe", "guide.md"), "utf8"), await readFile(join(docs, "rph", "files.md"), "utf8")];
    expect(await copied()).toEqual(["guide of old1", "harness files of old1"]);

    // The statement lists the documents, so a changed one is not the build that was stated; and it names nothing beside the app but what every earlier build's copier takes.
    const stated = await build("new2");
    const listed = Object.keys((await statementOf(dist, "new2")).files);
    expect(listed).toEqual(expect.arrayContaining(["ui/_docs/rpe/guide.md", "ui/_docs/rph/files.md"]));
    expect([...new Set(listed.map((path) => path.split("/")[0]))].sort()).toEqual(["guidance", "guidance-harness", "rpe.js", "ui"]);
    expect(await verifyBuild(dist, stated)).toMatchObject({ hash: stated });
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), "changed after the statement");
    expect(await verifyBuild(dist, stated)).toMatchObject({ refused: expect.stringContaining("ui/_docs/rpe/guide.md is not the file the build stated") });
    await writeFile(join(dist, "ui", "_docs", "rpe", "guide.md"), "guide of new2");

    // A build taken in is copied whole: the documents of the build that runs are the new one's.
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    await state.restarted.promise;
    expect(await copied()).toEqual(["guide of new2", "harness files of new2"]);
  });

  test("a later build that ships a folder this build has never heard of is copied as its statement names it, checked, and taken", async () => {
    const stated = await build("new3", "shipped", "atlas");
    expect(await verifyBuild(dist, stated)).toMatchObject({ hash: stated });
    // A file of that folder the statement does not name is not taken.
    await writeFile(join(dist, "atlas", "stray.md"), "not stated");
    expect(await verifyBuild(dist, stated)).toMatchObject({ refused: expect.stringContaining("atlas/stray.md is in the build's folders and not in its statement") });
    await rm(join(dist, "atlas", "stray.md"));
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    await state.restarted.promise;
    expect(await readFile(join(appCopyPlaces(data).current, "atlas", "x.md"), "utf8")).toBe("atlas of new3");
  });

  test("a new app file whose files do not match the hash stated for it is not taken, a word with no stated hash is not taken, and RPE says why and runs on", async () => {
    const stated = await build("new2");
    const { builds, state } = running({ why: null });
    await builds.start();
    expect(await builds.arrived(null)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("no hash");
    expect(await builds.arrived("0".repeat(64))).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("not the same build");
    // A file changed after the build stated it.
    await writeFile(join(dist, "guidance", "a.md"), "changed after the statement");
    expect(await builds.arrived(stated)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("guidance/a.md is not the file the build stated");
    expect(builds.status().words).toContain("not taken");
    expect(state.restarts).toBe(0);
    expect(await current()).toContain("old1");
  });

  test("a new build that does not start is not taken; one that does is swapped in once no turn or job runs, the one it replaces kept as known-good, and Update now restarts at once", async () => {
    const stated = await build("new2");
    const starts: { why: string | null } = { why: "it does not start on this RPE's data (its check exited with 1)" };
    const { builds, state } = running(starts);
    await builds.start();
    expect(await builds.arrived(stated)).toMatchObject({ taken: false });
    expect(builds.status().broken).toContain("does not start");
    expect(await Bun.file(join(appCopyPlaces(data).next, "rpe.js")).exists()).toBe(false);

    starts.why = null;
    state.busy = 1;
    expect(await builds.arrived(stated)).toMatchObject({ taken: true });
    expect(builds.status()).toMatchObject({ disk: "new2", broken: null, restart: "waiting" });
    expect(state.restarts).toBe(0);
    state.busy = 0;
    await state.restarted.promise;
    expect(state.restarts).toBe(1);
    expect(await current()).toContain("new2");
    expect(await readFile(join(appCopyPlaces(data).knownGood, "rpe.js"), "utf8")).toContain("old1");
    expect(JSON.parse(await readFile(appCopyPlaces(data).swapped, "utf8"))).toMatchObject({ from: "old1", to: "new2", starts: 0 });

    // Update now restarts at once, though a turn runs.
    const again = running({ why: null });
    await again.builds.start();
    const next = await build("new3");
    again.state.busy = 3;
    expect(await again.builds.arrived(next, false)).toMatchObject({ taken: true });
    expect(again.state.restarts).toBe(0);
    await again.builds.now();
    await again.state.restarted.promise;
    expect(again.state.restarts).toBe(1);
  });

  test("a restart waiting for a turn lets its wait go once RPE closes under it, and says no restart failed as the parts it counts from close", async () => {
    const lines: string[] = [];
    const sleeping = Promise.withResolvers<void>();
    const woken = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { log: (line) => lines.push(line), sleep: () => (sleeping.resolve(), woken.promise) });
    await builds.start();
    state.busy = 1;
    expect(await builds.arrived(await build("new2"), false)).toMatchObject({ taken: true });
    await sleeping.promise;
    expect(builds.status().restart).toBe("waiting");
    // Update now restarts at once, though the turn runs: the app closes, and what the wait counted from closes with it.
    await builds.now();
    builds.close();
    state.closed = true;
    woken.resolve();
    await state.restarted.promise;
    const turned = Promise.withResolvers<void>();
    setImmediate(turned.resolve);
    await turned.promise;
    expect(state.restarts).toBe(1);
    expect(lines.filter((line) => / error /.test(line))).toEqual([]);
  });

  test("a same-file restart rechecks work admitted during a job count and close releases the wait", async () => {
    const counted = Promise.withResolvers<number>();
    const waiting = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { sleep: () => { waiting.resolve(); return new Promise<void>(() => undefined); } });
    builds.counts(() => counted.promise);
    await builds.restartHere();
    builds.admitted();
    counted.resolve(0);
    await waiting.promise;
    expect(state.restarts).toBe(0);
    builds.close();
    await builds.drained();
    expect(builds.status().restart).toBe("none");
    expect(await builds.busy()).toBeGreaterThan(0);
    expect(state.restarts).toBe(0);
  });

  test("an unreadable count fails the restart and is never mistaken for idle", async () => {
    const error = Promise.withResolvers<string>();
    const { builds, state } = running({ why: null }, { log: (line) => { if (line.includes(" error ")) error.resolve(line); } });
    builds.counts(async () => { throw new Error("broken ledger"); });
    await builds.restartHere();
    expect(await error.promise).toContain("broken ledger");
    expect(state.restarts).toBe(0);
    expect(builds.status().restart).toBe("none");
  });

  test("a genuine failure on a late count remains visible after the restart wait ends", async () => {
    const count = Promise.withResolvers<number>();
    const error = Promise.withResolvers<string>();
    const { builds, state } = running({ why: null }, { log: (line) => { if (line.includes(" error ")) error.resolve(line); } });
    builds.counts(() => count.promise);
    await builds.restartHere();
    builds.close();
    await builds.drained();
    count.reject(new Error("unrelated failure"));
    expect(await error.promise).toContain("unrelated failure");
    expect(state.restarts).toBe(0);
  });

  test("an automatic update cannot restart after close wins a pending count", async () => {
    const count = Promise.withResolvers<number>();
    const counting = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null });
    builds.counts(() => { counting.resolve(); return count.promise; });
    await builds.arrived(await build("new2"));
    await counting.promise;
    builds.close();
    await builds.drained();
    count.resolve(0);
    expect(state.restarts).toBe(0);
    expect(builds.status().restart).toBe("none");
  });

  test("Update now pressed while a new build is being checked is remembered and carried out when it is ready, though update.restart is off; the answer says so, and a press while it restarts changes nothing", async () => {
    const stated = await build("new2");
    const gate = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { gate: gate.promise, checking: checking.resolve, restart: false });
    await builds.start();
    const arriving = builds.arrived(stated);
    await checking.promise;
    const pressed = await builds.now();
    expect(pressed).toMatchObject({ restart: "waiting" });
    expect(pressed.words).toContain("You pressed Update now: RPE will restart on build new2 as soon as it has checked that it starts.");
    expect(state.restarts).toBe(0);
    gate.resolve();
    await arriving;
    await state.restarted.promise;
    expect(state.restarts).toBe(1);
    expect(await current()).toContain("new2");
    await builds.now();
    expect(state.restarts).toBe(1);
  });

  test("the extension's word is answered at once, before the check that the build starts, which runs after it; a word with no hash is refused in the answer", async () => {
    const stated = await build("new2");
    const gate = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    const { builds, state } = running({ why: null }, { gate: gate.promise, checking: checking.resolve });
    await builds.start();
    expect(builds.told(null)).toMatchObject({ taken: false, words: expect.stringContaining("no hash") });
    expect(builds.told(stated)).toMatchObject({ taken: true });
    await checking.promise;
    expect(builds.status().update?.stages.at(-1)).toMatchObject({ stage: "started", state: "going" });
    gate.resolve();
    await state.restarted.promise;
    expect(await current()).toContain("new2");
  });

  test("a swapped-in build that never comes up is replaced by the known-good copy after update.startTries starts, and status says what happened", async () => {
    const stated = await build("new2");
    const { builds, state, copy } = running({ why: null });
    await builds.start();
    await builds.arrived(stated);
    await state.restarted.promise;
    const places = appCopyPlaces(data);
    // The unit's pre-start step, as the service runs it: each start counts while the new build has not come up.
    const preStart = async (): Promise<void> => {
      const run = Bun.spawn([process.execPath, places.beforeStart, data, String(SETTINGS.startTries)], { stdout: "ignore", stderr: "pipe" });
      expect(await run.exited).toBe(0);
    };
    await preStart();
    await preStart();
    expect(await current()).toContain("new2");
    await preStart();
    expect(await current()).toContain("old1");
    expect(await Bun.file(places.swapped).exists()).toBe(false);
    expect(await copy.fellBack()).toContain("did not come up");
    const told = running({ why: null });
    await told.builds.start();
    expect(told.builds.status().words).toContain("put back the known-good copy");
    // A build that comes up lets its mark go, and is never put back.
    await mkdir(places.knownGood, { recursive: true });
    await writeFile(places.swapped, JSON.stringify({ from: "old1", to: "new2", starts: 1 }));
    await copy.cameUp();
    await preStart();
    expect(await Bun.file(places.swapped).exists()).toBe(false);
    expect(await current()).toContain("old1");
  });
});

describe("the extension's word that an app file arrived", () => {
  test("the extension's key calls the route and a word with no stated hash is not taken; a page token cannot call it", async () => {
    const bed = await makeBed();
    try {
      const app = await bed.open({ areas: [{ name: "service", mount: (a) => a.routes.add("service", serviceRoutes(a)) }] });
      const server = await app.start();
      const url = `http://127.0.0.1:${server.port}${ARRIVED_PATH}`;
      const ask = (token: string): Promise<Response> => fetch(url, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: "{}" });
      const extension = await makeKey(app, "extension");
      const word = await ask(extension);
      expect(word.status).toBe(200);
      expect(await word.json()).toMatchObject({ taken: false });
      const page = await app.auth.mintPageToken(OWNER, "extension");
      expect((await ask(page.token)).status).toBeGreaterThanOrEqual(401);
      expect((await ask(page.token)).status).toBeLessThan(500);
    } finally {
      await bed.remove();
    }
  });
});

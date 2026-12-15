// RPE's file port on Pi's environment (`HostDisk`): external disk edits trigger `FilesPort.watch`
// and reach RPH's next turn without restarting, concurrent `port.write` calls to the same file
// both land in order, and link swaps between look and read are refused. Every name and text is
// invented.

import { afterEach, describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, FileChange, FileWatcher } from "rp-harness/contract";
import { type ExecutionEnv, machineEnv } from "rp-harness/helpers";
import { KIT_SEED } from "rp-harness/testing/kit";
import { CHATS_FOLDER } from "../../src/tree";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "../turn/bed";
import { type LaidTree, layTree } from "./fixtures";

const scope = KIT_SEED.scope;
const agentA: AgentRef = { id: "kit-agent-a", definition: "kit-scribe", parent: "kit-lead" };
const agentB: AgentRef = { id: "kit-agent-b", definition: "kit-keeper", parent: "kit-lead" };
const BG_CTX = { abortSignal: undefined, telemetry: undefined as never, value: () => undefined, toString: () => "[Context BACKGROUND]" } as Parameters<FileWatcher["stop"]>[0];

const IGNORES_CASE = await (async () => {
  const dir = await mkdtemp(join(tmpdir(), "rpe-case-"));
  try {
    await writeFile(join(dir, "Case"), "");
    return await stat(join(dir, "case")).then(
      () => true,
      () => false,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
})();

describe("RPE's file port on Pi's environment", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  async function laid(env?: ExecutionEnv): Promise<{ place: string; tree: LaidTree }> {
    const place = await mkdtemp(join(tmpdir(), "rpe-watch-"));
    const tree = await layTree(KIT_SEED, place, env === undefined ? {} : { env });
    cleanups.push(async () => {
      await tree.close();
      await rm(place, { recursive: true, force: true });
    });
    return { place, tree };
  }

  async function bed(options: TurnBedOptions): Promise<TurnBed> {
    const b = await openTurnBed(options);
    cleanups.push(() => b.close());
    return b;
  }

  test("an external disk edit to a user's file triggers FilesPort.watch and updates what RPH reads on the next turn without restarting", async () => {
    const FIRST = "Beacon marker alpha: keep the north lantern trimmed.";
    const SECOND = "Beacon marker beta: keep the south lantern trimmed.";
    const b = await bed({
      answers: [replying("First answer.", "First intent."), replying("Second answer.", "Second intent.")],
    });
    const globalFile = join(b.app.paths.files, "ALL-AGENTS.md");
    const initial = await readFile(globalFile, "utf8").catch(() => "");
    await writeFile(globalFile, `${initial}\n${FIRST}\n`, "utf8");

    const changes: FileChange[] = [];
    const seen = new Set<string>();
    const waiters = new Set<() => void>();
    const watcher = await b.turns.files.watch({ user: USER }, [{ path: "@global/ALL-AGENTS.md" }], (change) => {
      changes.push(change);
      if (change.kind === "paths") for (const p of change.paths) seen.add(p);
      for (const wake of waiters) wake();
    });
    expect("status" in watcher).toBe(false);
    if ("status" in watcher) throw new Error(`watch refused: ${watcher.reason}`);
    cleanups.push(() => watcher.stop(BG_CTX));

    // Turn 1 reads the initial guidance and requests RPH's own watches.
    b.host.send(CHAT, "First turn.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    await settledTurn(b, first.generationId!);
    expect(JSON.stringify(b.model.requests[0]!.messages)).toContain(FIRST);

    // Edit the file directly on disk (outside RPE's FilesPort.write), wait for FilesPort.watch, then play Turn 2 without restarting.
    await writeFile(globalFile, `${initial}\n${SECOND}\n`, "utf8");
    await new Promise<void>((resolve, reject) => {
      if (seen.has("@global/ALL-AGENTS.md")) return resolve();
      const timer = setTimeout(() => {
        waiters.delete(wake);
        reject(new Error(`Timed out waiting for FilesPort.watch on @global/ALL-AGENTS.md; got ${JSON.stringify(changes)}`));
      }, 10_000);
      const wake = () => {
        if (!seen.has("@global/ALL-AGENTS.md")) return;
        clearTimeout(timer);
        waiters.delete(wake);
        resolve();
      };
      waiters.add(wake);
    });
    // Allow any watch RPH kept to settle before starting the next turn.
    await Bun.sleep(600);

    b.host.send(CHAT, "Second turn.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    await settledTurn(b, second.generationId!);

    // Without polling opt-in, RPH reports the fallback and rereads the shared guidance.
    if (watcher.mode === "polling") expect(b.logged.some((line) => line.fields?.cause === "polling" && line.fields.scope === JSON.stringify({ user: USER }))).toBe(true);
    const lastMessage = JSON.stringify(b.model.requests[1]!.messages.at(-1));
    expect(lastMessage).toContain("@global/ALL-AGENTS.md was changed since this session opened");
    expect(lastMessage).toContain(SECOND);
    expect(lastMessage).not.toContain(FIRST);
  }, 30_000);

  test("FilesPort.watch excludes hidden tree folders, OS droppings, and symlinks", async () => {
    const { tree } = await laid();
    const other = await tree.chats.place(scope.user, "kit-chat-2", { character: { id: "kit-wren", name: "Wren Alder" }, chat: { name: "Sea Glass" } });
    const changes: FileChange[] = [];
    const seen = new Set<string>();
    const waiters = new Set<() => void>();
    const watcher = await tree.port.watch(scope, [{ path: "@global/", recursive: true }, { path: "@character/", recursive: true }, { path: "", recursive: true }], (change) => {
      changes.push(change);
      if (change.kind === "paths") for (const p of change.paths) seen.add(p);
      for (const wake of waiters) wake();
    });
    if ("status" in watcher) throw new Error(`watch refused: ${watcher.reason}`);
    cleanups.push(() => watcher.stop(BG_CTX));

    // Hidden chat, defaults, OS dropping, and a sentinel visible file written externally.
    await writeFile(join(tree.files, CHATS_FOLDER, other.character, other.chat, "AGENTS.md"), "Secret sibling.\n");
    await writeFile(join(tree.levelDir("chat"), ".DS_Store"), "finder\n");
    await writeFile(join(tree.levelDir("chat"), "persistent-workspace", "._threads.md"), "appledouble\n");
    await writeFile(join(tree.levelDir("chat"), "persistent-workspace", "beacon.md"), "Lit.\n");

    await new Promise<void>((resolve, reject) => {
      if (seen.has("persistent-workspace/beacon.md")) return resolve();
      const timer = setTimeout(() => {
        waiters.delete(wake);
        reject(new Error(`Timed out waiting for beacon.md; got ${JSON.stringify(changes)}`));
      }, 10_000);
      const wake = () => {
        if (!seen.has("persistent-workspace/beacon.md")) return;
        clearTimeout(timer);
        waiters.delete(wake);
        resolve();
      };
      waiters.add(wake);
    });

    const reported = [...seen];
    expect(reported.some((p) => p.includes(other.chat) || p.includes("defaults") || p.includes(".DS_Store") || p.includes("._threads.md"))).toBe(false);
  }, 30_000);

  test("two concurrent port.write calls to the same file both land cleanly in order", async () => {
    const { tree } = await laid();
    const path = "persistent-workspace/concurrent.md";
    const firstText = "first line\n";
    const secondText = "second line\n";

    const [first, second] = await Promise.all([
      tree.port.write(scope, path, { op: "append", text: firstText }, agentA),
      tree.port.write(scope, path, { op: "append", text: secondText }, agentB),
    ]);
    expect(first.status).toBe("written");
    expect(second.status).toBe("written");
    if (first.status !== "written" || second.status !== "written") throw new Error("Expected both writes to succeed");
    expect(first.before).toBeNull();
    expect(second.before).toBe(first.hash);

    const disk = join(tree.levelDir("chat"), path);
    expect(await readFile(disk, "utf8")).toBe(`${firstText}${secondText}`);

    // Also verify two concurrent edits to an existing file both apply in order.
    const editPath = "persistent-workspace/edits.md";
    await tree.port.write(scope, editPath, { op: "write", text: "alpha\nbeta\n" }, agentA);
    const [e1, e2] = await Promise.all([
      tree.port.write(scope, editPath, { op: "edit", old: "alpha", new: "ALPHA" }, agentA),
      tree.port.write(scope, editPath, { op: "edit", old: "beta", new: "BETA" }, agentB),
    ]);
    expect([e1.status, e2.status]).toEqual(["written", "written"]);
    expect(await readFile(join(tree.levelDir("chat"), editPath), "utf8")).toBe("ALPHA\nBETA\n");
  });

  const twoSpellings = "two concurrent port.write calls under two spellings of one file both land, on a disk that ignores case";
  test.skipIf(!IGNORES_CASE)(IGNORES_CASE ? twoSpellings : `${twoSpellings} (skipped: this disk tells case apart)`, async () => {
    const { tree } = await laid();
    const [first, second] = await Promise.all([
      tree.port.write(scope, "persistent-workspace/Tally.md", { op: "append", text: "one\n" }, agentA),
      tree.port.write(scope, "persistent-workspace/tally.md", { op: "append", text: "two\n" }, agentB),
    ]);
    expect([first.status, second.status]).toEqual(["written", "written"]);
    expect(await readFile(join(tree.levelDir("chat"), "persistent-workspace", "Tally.md"), "utf8")).toBe("one\ntwo\n");
  });

  test("a link swapped in between look and read is refused or skipped for read, readBytes, and grep", async () => {
    let swap: (() => Promise<void>) | undefined;
    const machine = machineEnv();
    const racing: ExecutionEnv = new Proxy(machine, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        if (key !== "openBinaryReader") return value.bind(target);
        return async (path: string, ...rest: unknown[]) => {
          if (swap !== undefined && path.endsWith(join("swap", "note.md"))) {
            const made = swap;
            swap = undefined;
            await made();
          }
          return (value as (...args: unknown[]) => unknown).call(target, path, ...rest);
        };
      },
    });
    const { place, tree } = await laid(racing);
    const elsewhere = join(place, "elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "note.md"), "Secret oil store.\n");
    const global = tree.levelDir("global");
    await mkdir(join(global, "swap"));
    await writeFile(join(global, "swap", "note.md"), "Safe note.\n");

    const swapFolder = async (): Promise<void> => {
      await rename(join(global, "swap"), join(global, "swap-real"));
      await symlink(elsewhere, join(global, "swap"));
    };
    const swapFile = async (): Promise<void> => {
      await rename(join(global, "swap", "note.md"), join(global, "swap", "note-real.md"));
      await symlink(join(elsewhere, "note.md"), join(global, "swap", "note.md"));
    };
    const restore = async (): Promise<void> => {
      if ((await lstat(join(global, "swap")).catch(() => null))?.isSymbolicLink()) {
        await rm(join(global, "swap"));
        await rename(join(global, "swap-real"), join(global, "swap"));
      }
      if ((await lstat(join(global, "swap", "note.md")).catch(() => null))?.isSymbolicLink()) {
        await rm(join(global, "swap", "note.md"));
        await rename(join(global, "swap", "note-real.md"), join(global, "swap", "note.md"));
      }
    };

    for (const made of [swapFolder, swapFile]) {
      swap = made;
      const r = await tree.port.read(scope, "@global/swap/note.md");
      expect(r.status === "read" ? r.text : "").not.toContain("Secret oil store");
      await restore();

      swap = made;
      const b = await tree.port.readBytes(scope, "@global/swap/note.md");
      expect(b.status === "bytes" ? new TextDecoder().decode(b.data) : "").not.toContain("Secret oil store");
      await restore();

      swap = made;
      const g = await tree.port.find(scope, { by: "grep", pattern: "Secret oil store", path: "@global/swap" });
      expect(g.status === "found" ? g.hits : []).toEqual([]);
      await restore();
    }
  });
});

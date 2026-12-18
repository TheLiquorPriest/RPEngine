// §6.1–6.2. Compare held lore and the lead’s choices across turns.

import { describe, expect, test } from "bun:test";
import type { TraceRecord } from "../../src/shared/host-contracts";
import { goneSince, type HeldLore, leadChoices, type SceneKept, sceneOf, sceneRead, standingLetGo } from "../../src/turn/lore-kept";
import { CHAT, USER } from "./bed";

describe("the comparison", () => {
  const held = (id: string, hash: string | null, more: Partial<HeldLore> = {}): HeldLore => ({ id, title: `Entry ${id}`, source: "Keeper's Book", how: "keyword", hash, chars: hash === null ? 0 : 120, file: hash === null ? null : `lore-${id}-${hash}.md`, ...more });
  const window = (seq: number, action: "let_go" | "note" | "restore" | "handoff" | "replaced", ids: string[], parent?: TraceRecord["parent"]): TraceRecord => ({
    seq,
    run: "run-1",
    scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" },
    at: seq,
    agent: { id: parent === undefined ? "author-1" : "gm-1", definition: parent === undefined ? "author" : "gm" },
    ...(parent !== undefined ? { parent } : {}),
    event: { kind: "window", action, items: ids.map((id) => ({ id, tokens: 40 })), sparedTokens: 30, costTokens: 0 },
  });
  const started: TraceRecord = { seq: 1, run: "run-1", scope: { user: USER, chat: CHAT, session: "s1", turn: "t1" }, at: 1, agent: { id: "author-1", definition: "author" }, event: { kind: "run_started", run: "turn", turn: "new", lead: "author" } };

  test("what the lead did is its own last word on each entry: a note lets go, a restore brings back, a handoff keeps only what it names, and another agent's window is not its own", () => {
    const ids = ["e-1", "e-2", "e-3", "e-4"];
    // No record of a run: nothing is known.
    expect(leadChoices([], ids)).toBeNull();
    expect(leadChoices([started], ids)).toEqual(new Map([["e-1", "kept"], ["e-2", "kept"], ["e-3", "kept"], ["e-4", "kept"]]));
    const records = [
      started,
      window(2, "let_go", ["lore:e-1", "briefing:world", "lore:e-9"]),
      window(3, "note", ["lore:e-2"]),
      window(4, "restore", ["lore:e-1"]),
      // A sub-agent's own window is not the lead's.
      window(5, "let_go", ["lore:e-3"], { agent: "author-1", run: "run-1", call: "c1" }),
    ];
    expect(leadChoices(records, ids)).toEqual(new Map([["e-1", "kept"], ["e-2", "let_go"], ["e-3", "kept"], ["e-4", "kept"]]));
    // After a handoff only what it kept stands whole; a later restore brings another back.
    expect(leadChoices([...records, window(6, "handoff", ["lore:e-4", "call:c2"]), window(7, "restore", ["lore:e-3"])], ids)).toEqual(new Map([["e-1", "let_go"], ["e-2", "let_go"], ["e-3", "kept"], ["e-4", "kept"]]));
    // A run of the turn after the first (a continue) begins with a window of its own.
    expect(leadChoices([...records, { ...started, seq: 8, at: 8, run: "run-2" }], ids)?.get("e-2")).toBe("kept");
    // A Settle now run is given no prompt and holds none of the lore: what the run before it did stands through it.
    const settle = [{ ...started, seq: 8, at: 8, run: "run-settle", event: { ...started.event, turn: "continue" as const } }, { ...window(9, "restore", ["lore:e-2"]), run: "run-settle" }];
    expect(leadChoices([...records, ...settle], ids, new Set(["run-settle"]))?.get("e-2")).toBe("let_go");
    expect(leadChoices([...settle], ids, new Set(["run-settle"]))).toBeNull();
  });

  test("a copy replaced in the lead's window is no choice of the lead's: an entry stays as it was", () => {
    const ids = ["e-1", "e-2"];
    expect(leadChoices([started, window(2, "replaced", ["lore:e-1"])], ids)).toEqual(new Map([["e-1", "kept"], ["e-2", "kept"]]));
    expect(leadChoices([started, window(2, "let_go", ["lore:e-2"]), window(3, "replaced", ["lore:e-1", "lore:e-2"])], ids)).toEqual(new Map([["e-1", "kept"], ["e-2", "let_go"]]));
  });

  test("a turn with nothing before it says of no entry how it stands; the next says new, changed, as it was and gone, and carries what is known of each", () => {
    const first = sceneOf("s1", [held("e-1", "aa"), held("e-2", "bb"), held("e-3", null)], null);
    expect(first.entries.map((e) => [e.id, e.here, e.status, e.lead])).toEqual([["e-1", true, null, null], ["e-2", true, null, null], ["e-3", true, null, null]]);

    const did = new Map([["e-1", "let_go"], ["e-2", "kept"], ["e-3", "let_go"]] as const);
    const second = sceneOf("s1", [held("e-1", "aa"), held("e-3", "cc"), held("e-4", "dd")], { kept: first, did });
    expect(second.entries.map((e) => [e.id, e.here, e.status, e.lead])).toEqual([
      ["e-1", true, "same", "let_go"],
      // Its text was not found in the prompt before and is now: that is a change.
      ["e-3", true, "changed", "let_go"],
      ["e-4", true, "new", null],
      ["e-2", false, "gone", "kept"],
    ]);
    // Only an entry that stands as it was, and that the lead let go, starts the next turn let go.
    expect(standingLetGo(second)).toEqual(["lore:e-1"]);

    // The turn after: what left a turn ago stays on the scene's list with nothing said of this turn, and comes back as new, with what was known of it.
    const third = sceneOf("s1", [held("e-1", "aa")], { kept: second, did: null });
    expect(third.entries.map((e) => [e.id, e.here, e.status, e.lead])).toEqual([
      ["e-1", true, "same", "let_go"],
      ["e-3", false, "gone", "let_go"],
      ["e-4", false, "gone", null],
      ["e-2", false, null, "kept"],
    ]);
    const back = sceneOf("s1", [held("e-2", "bb")], { kept: third, did: new Map([["e-1", "kept"]]) });
    expect(back.entries.find((e) => e.id === "e-2")).toMatchObject({ here: true, status: "new", lead: "kept" });
    expect(back.entries.find((e) => e.id === "e-1")).toMatchObject({ here: false, status: "gone", lead: "kept" });

    // A new scene's list starts over: an entry of the scene before is none of this scene's list, though the map still says what left since the turn before.
    const next = sceneOf("s2", [held("e-1", "aa")], { kept: second, did });
    expect(next.entries.map((e) => [e.id, e.here, e.status])).toEqual([["e-1", true, "same"]]);
    expect(goneSince([held("e-1", "aa")], { kept: second, did }).map((e) => [e.id, e.status, e.lead])).toEqual([["e-3", "gone", "let_go"], ["e-4", "gone", null]]);
    // The next turn of the new scene carries nothing of the scene before.
    expect(sceneOf("s2", [held("e-1", "aa")], { kept: next, did: null }).entries.map((e) => e.id)).toEqual(["e-1"]);
    expect(sceneOf("s2", [held("e-1", "aa")], { kept: third, did: null }).entries.map((e) => e.id)).toEqual(["e-1"]);
  });

  test("a kept list reads back as it was written, and one this build cannot read is compared with nothing", () => {
    const scene: SceneKept = sceneOf("s1", [held("e-1", "aa"), held("e-2", null)], null);
    expect(sceneRead(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
    for (const unreadable of [null, "text", [], { session: "s1" }, { session: "s1", entries: [{ id: 3 }] }, { session: "s1", entries: [{ id: "e-1", title: "T", status: "odd", lead: null }] }]) expect(sceneRead(unreadable)).toBeNull();
  });
});

// The Jobs page, one job open: what it changed and its Undo, from an invented reply of the routes
// `GET /api/v1/jobs/:job/changes` and `POST /api/v1/jobs/:job/undo`: which change offers Undo, how a change
// reads, and what a press says it undid and what it left. The names and values are made up.

import { describe, expect, test } from "bun:test";
import type { JobChange, UndoReply } from "../../src/shared/api";
import { h } from "preact";
import { ChangeLine, changeWords, stays, undoable, undoWords } from "../../src/ui/pages/jobs/changes";
import { elements, expand, press, textOf } from "./vnodes";

const change = (id: string, over: Partial<JobChange> = {}): JobChange => ({ id, lane: "story", op: "story.note", value: "Wren keeps the ferry log.", by: "historian", source: "the third message", standing: null, precision: null, cite: null, applied: true, reports: [], tool: null, undoneBy: [], together: [], undone: false, undo: { ops: ["story.unnote"], left: [], leftWords: [] }, ...over });
/** RPE's words for a change whose turn a swipe took out of the chat's story. */
const OFF = "A change to the cast's records stays as it is, because the turn it belongs to is no longer part of this chat's story.";

describe("what a job changed", () => {
  test("a change reads as its operation and, with spoilers open, its value, a missing value as nothing", () => {
    expect(changeWords(change("1"), true)).toBe("story.note: Wren keeps the ferry log.");
    expect(changeWords(change("2", { value: null }), true)).toBe("story.note: nothing");
    expect(changeWords(change("3", { op: "engine.set", value: { field: "mood", to: "calm" } }), true)).toBe('engine.set: {"field":"mood","to":"calm"}');
    expect(changeWords(change("1"), false)).toBe("story.note");
  });

  test("with spoilers shut a change is listed by its number, its kind and the tool that made it, with its Undo; what it set waits for them", () => {
    const pause = change("22429", { lane: "engine", op: "store.marker", value: { kind: "time", control: "pause", to: true, secret: "Wren hid the key" }, by: "player", source: "player", tool: "gm_time", together: ["22430"] });
    const pressed: string[] = [];
    const shut = expand(h(ChangeLine, { change: pause, gateOpen: false, busy: null, onUndo: (id: string) => pressed.push(id) }));
    expect(textOf(shut)).toContain("store.marker");
    expect(textOf(shut)).toContain("Change 22429 · by its call of gm_time");
    expect(textOf(shut)).not.toContain("Wren hid the key");
    press(shut, "Undo this");
    expect(pressed).toEqual(["22429"]);
    expect(textOf(expand(h(ChangeLine, { change: pause, gateOpen: true, busy: null, onUndo: () => undefined })))).toContain("Wren hid the key");
    // Taken back with the rest of its edit: no Undo, and the thread's words.
    const gone = expand(h(ChangeLine, { change: { ...pause, undone: true, undo: { ops: [], left: [], leftWords: [] } }, gateOpen: false, busy: null, onUndo: () => undefined }));
    expect(textOf(gone)).toContain("Undone already: it was taken back with the rest of its edit.");
    expect(elements(gone).some((e) => e.type === "button")).toBe(false);
  });

  test("Undo is offered for a change that applied, that nothing undid and that an Undo would take back, and for no other", () => {
    expect(undoable(change("1"))).toBe(true);
    expect(undoable(change("2", { applied: false }))).toBe(false);
    expect(undoable(change("3", { undoneBy: ["9"] }))).toBe(false);
    expect(stays(change("1"))).toBeNull();
    expect(stays(change("3", { undoneBy: ["9"] }))).toBeNull();
    // Taken back with the rest of its edit by an Undo of another of its changes: no Undo, and nothing said of why it stays.
    expect(undoable(change("4", { together: ["5"], undone: true }))).toBe(false);
    expect(stays(change("4", { together: ["5"], undone: true, undo: { ops: [], left: [], leftWords: [] } }))).toBeNull();
  });

  test("a change whose turn left the chat's story offers no Undo, and says why in RPE's words", () => {
    const gone = change("4", { op: "cast.write", undo: { ops: [], left: [{ code: "not_on_path", values: { change: 4, op: "cast.write" } }], leftWords: [OFF] } });
    expect(undoable(gone)).toBe(false);
    expect(stays(gone)).toBe(OFF);
  });
});

describe("what a press of Undo says it undid", () => {
  const answer = (recorded: string[], leftWords: string[] = []): UndoReply => ({ recorded, left: [], leftWords });

  test("one change: how many changes were recorded to reverse it, and what was left in RPE's words", () => {
    expect(undoWords(answer(["10"]), "one")).toBe("Undone: 1 change was recorded to reverse it.");
    expect(undoWords(answer(["10", "11"], ["The ferry log was changed since."]), "one")).toBe("Undone: 2 changes were recorded to reverse it. The ferry log was changed since.");
  });

  test("all of them: what the job recorded was reversed, or nothing was", () => {
    expect(undoWords(answer(["10", "11", "12"]), "all")).toBe("Undone: 3 changes were recorded to reverse what the job recorded.");
    expect(undoWords(answer([]), "all")).toBe("Nothing was recorded to undo it.");
  });
});

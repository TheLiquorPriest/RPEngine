// The Journal's notes from the chat's own turns (plan §14, PlanChatUI-P1 item 6): for each reply on the chat's path with a turn
// tied to it, what the turn recorded and the player may read (the engine's lines as his character knows them, and each beat the
// story wrote), and what it recorded that took no effect, with why. Newest turns last, as the Journal lists them; a long chat
// gives the newest `most` turns at a time. A read only, from the store's own changes and tree. No part of the state view: the Journal
// reads them on their own route (`GET /api/v1/chats/:chat/state/journal`) when it opens and again as the state it shows changes, so
// no view waits for them.
//
// A turn's notes are worked out from the state at its end, once for as long as that state stands, and stored with the turn's node
// (`store/turn-reads.ts`), under what words them (the wording of the code, `NOTES_WORDING`, and the packs'; the reply; the words). A read
// takes them from memory (by the turn's mark, `turnMark`, and what words them), else from the node's row, before anything is folded, so a
// restart works out only the turns whose node holds no row in these words; what it works out is stored in a write of its own that the
// read does not wait for. Working them out lets RPE's thread go every so often (`inStretches`), so the first read of a long chat holds it
// no longer than that at a time.

import { playerLines } from "../engine/player-events";
import { linesOf, type HistoryTexts } from "../iface/history-lines";
import { hashParts } from "../shared/hash";
import { isRecord } from "../shared/json";
import type { JournalNote } from "../shared/ledger";
import { withLines } from "../shared/lines";
import { JoinedTurnError, letGo, STRETCH_MS, type ChangeRow, type PathEntry, type Store, type UserStore } from "../store";
import { eventOf } from "../store/fold";
import { ENDED_MOST, endedRowless, type KeepTurnReads, storedTurnReads, type TurnReadMade, turnMark } from "../store/turn-reads";

/** Why a change took no effect, in a person's words: the rule's own words where a report brought them, else the report's code worded by `code`. */
function reasonOf(change: ChangeRow, code: (code: string) => string): string {
  const said = change.reports.flatMap((r) => (typeof r.values?.why === "string" ? [r.values.why] : [code(r.code)]));
  return [...new Set(said.filter((words) => words !== ""))].join(" ");
}

/** The beats a turn's story lane wrote: each the text of an item written as a beat. */
function beatsOf(changes: readonly ChangeRow[]): string[] {
  return changes.flatMap((c) => (c.lane === "story" && isRecord(c.value) && c.value.part === "beat" && isRecord(c.value.value) && typeof c.value.value.text === "string" ? [c.value.value.text] : []));
}

/** The words the notes are worded in: the chat's history lines (the engine's lines), a report's code in the page's words, and what names both. */
export interface JournalWords {
  texts: HistoryTexts;
  code: (code: string) => string;
  /** Names these words: notes kept under other words are worked out again. */
  key: string;
}

/**
 * The version of the code that words a turn's notes (this file's, and the engine's player lines, `playerLines`): bumped by whoever
 * changes how a note is worded, so notes stored under an earlier wording are worked out again.
 */
export const NOTES_WORDING = 1;

/** Each store's notes as last worked out or read from their rows, by their key (`noteKey`); the least recently read go first past `KEPT`. */
const keptBy = new WeakMap<Store, Map<string, JournalNote[]>>();
const KEPT = 4096;

function keptOf(store: Store): Map<string, JournalNote[]> {
  let kept = keptBy.get(store);
  if (kept === undefined) {
    kept = new Map();
    keptBy.set(store, kept);
  }
  return kept;
}

/** Holds a turn's notes in memory as the most recently read. */
function hold(kept: Map<string, JournalNote[]>, key: string, notes: JournalNote[]): void {
  kept.delete(key);
  kept.set(key, notes);
  for (const oldest of kept.keys()) {
    if (kept.size <= KEPT) break;
    kept.delete(oldest);
  }
}

/** The wording the notes' keys name beside the words: this code's (`NOTES_WORDING`) and each pack's version. */
function wordingOf(store: Store): string {
  return hashParts("journal-notes", String(NOTES_WORDING), ...store.env.registry.packs.map((p) => `${p.id}@${p.version}`));
}

/**
 * Where a turn's notes are kept: in memory under the turn's mark and what words them (`held`), in the node's row under what words them
 * (`worded`). Null for a turn with none: one joined to another is shown under the one it joined, never read twice.
 */
async function noteAt(s: UserStore, entry: PathEntry, words: JournalWords, wording: string): Promise<{ mark: string; held: string; worded: string } | null> {
  if (entry.turn === null) return null;
  const worded = `${wording}\u001f${entry.message}\u001f${words.key}`;
  try {
    const mark = await turnMark(s, entry.turn);
    return { mark, held: `${mark}\u0000${worded}`, worded };
  } catch (error) {
    if (!(error instanceof JoinedTurnError)) throw error;
    return null;
  }
}

/**
 * One turn's notes: those held in memory, else worked out from the state at its end and held; put in `made` to be stored with its node
 * where worked out, or where `all` asks it (its node holds no row: a turn's end, `storeEndedNotes`).
 */
async function notesOf(store: Store, s: UserStore, entry: PathEntry, words: JournalWords, wording: string, made: Map<string, TurnReadMade>, all: boolean): Promise<JournalNote[]> {
  const at = await noteAt(s, entry, words, wording);
  if (at === null || entry.turn === null) return [];
  const kept = keptOf(store);
  let notes = kept.get(at.held);
  const worked = notes === undefined;
  if (notes === undefined) {
    const view = await s.viewAt(entry.turn);
    const changes = await s.changes(entry.turn);
    const applied = changes.filter((c) => c.applied);
    const events = applied.filter((c) => c.lane === "engine").flatMap((c) => eventOf(c.op, c.value) ?? []);
    const lines = events.length === 0 ? [] : playerLines(store.env.registry, view.world, view.state.world, view.world.pov, events, events.length);
    notes = [];
    for (const text of [...lines, ...beatsOf(applied)]) notes.push({ kind: "note", messageId: entry.message, ref: null, text });
    for (const change of changes) if (!change.applied) notes.push({ kind: "dropped", messageId: entry.message, ref: null, text: reasonOf(change, words.code) });
  }
  hold(kept, at.held, notes);
  const node = (await s.turn(entry.turn))?.node;
  if ((worked || all) && node !== undefined) made.set(entry.turn, { node, mark: at.mark, key: at.worded, value: JSON.stringify(notes) });
  return notes;
}

/**
 * The Journal's notes for the newest `most` turns of the chat's path, oldest first, worded in `words`; those worked out here are given to
 * `keep` to be stored with their turns (none stored without it).
 */
export async function journalNotes(store: Store, user: string, chat: string, most: number, words: JournalWords, keep?: KeepTurnReads): Promise<JournalNote[]> {
  const s = store.user(user);
  if ((await s.chat(chat)) === null) return [];
  const turns = (await s.path(chat)).filter((entry) => !entry.user && entry.turn !== null);
  return (await notesFor(store, user, turns.slice(-Math.max(1, most)), words, keep, false)).flat();
}

/**
 * What a turn's end stores of the Journal's notes (`afterTurns`): those of the chat's newest turns whose node holds none in `words`
 * (`endedRowless`), worked out and given to `keep`, whether or not the Journal is open.
 */
export async function storeEndedNotes(store: Store, user: string, chat: string, words: JournalWords, keep: KeepTurnReads): Promise<void> {
  const s = store.user(user);
  if ((await s.chat(chat)) === null) return;
  const wording = wordingOf(store);
  const turns = (await s.path(chat))
    .filter((entry) => !entry.user && entry.turn !== null)
    .slice(-ENDED_MOST);
  const items: { turn: string; key: string | null }[] = [];
  for (const entry of turns) items.push({ turn: entry.turn ?? "", key: (await noteAt(s, entry, words, wording))?.worded ?? null });
  const rowless = new Set(await endedRowless(store, user, "notes", items));
  if (rowless.size > 0) await notesFor(store, user, turns.filter((entry) => entry.turn !== null && rowless.has(entry.turn)), words, keep, true);
}

/**
 * The notes of `asked` (path entries, oldest first): from memory, else from their nodes' rows, else worked out; what was worked out, or
 * with `all` everything (a turn's end, whose turns' nodes hold no row), given to `keep`.
 */
async function notesFor(store: Store, user: string, asked: readonly PathEntry[], words: JournalWords, keep: KeepTurnReads | undefined, all: boolean): Promise<JournalNote[][]> {
  const s = store.user(user);
  const lines = linesOf(words.texts);
  const kept = keptOf(store);
  const wording = wordingOf(store);
  // The turns whose notes memory does not hold are read from their nodes' rows, before anything is folded: after a restart, every turn's
  // notes stored in these words.
  const missing = new Map<string, { node: string; held: string; worded: string }>();
  for (const entry of asked) {
    const at = await noteAt(s, entry, words, wording);
    const node = entry.turn === null ? undefined : (await s.turn(entry.turn))?.node;
    if (at !== null && entry.turn !== null && node !== undefined && !kept.has(at.held)) missing.set(entry.turn, { node, ...at });
  }
  if (missing.size > 0) {
    const stored = await storedTurnReads(store, user, "notes", [...missing.values()].map((m) => m.node));
    for (const [turn, m] of missing) {
      const row = stored.get(m.node);
      if (row?.key !== m.worded) continue;
      hold(kept, m.held, JSON.parse(row.value) as JournalNote[]);
      missing.delete(turn);
    }
  }
  // Oldest first, so each turn's state folds on from the one before it.
  const made = new Map<string, TurnReadMade>();
  const notes: JournalNote[][] = [];
  let stretchedAt = performance.now();
  for (const entry of asked) {
    if (performance.now() - stretchedAt >= STRETCH_MS) {
      await letGo();
      stretchedAt = performance.now();
    }
    const at = await noteAt(s, entry, words, wording);
    if (at === null || entry.turn === null) {
      notes.push([]);
      continue;
    }
    const hit = kept.get(at.held);
    if (hit !== undefined) {
      hold(kept, at.held, hit);
      const node = (await s.turn(entry.turn))?.node;
      if (all && node !== undefined) made.set(entry.turn, { node, mark: at.mark, key: at.worded, value: JSON.stringify(hit) });
      notes.push(hit);
      continue;
    }
    notes.push(await withLines(lines, () => notesOf(store, s, entry, words, wording, made, all)));
  }
  keep?.(store, user, "notes", made);
  return notes;
}

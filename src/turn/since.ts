// What a comparison of a chat's path found (plan §6.3, §10.10), kept with the chat so it reaches each
// turn it is for, whatever becomes of the intake that found it: turns deleted, another swipe showing,
// a reply or a player's message edited, replies written in the chat without a turn. Each is kept as
// data, filed under the turn at the head of the chat's path when it was found, which is the turn the
// next one follows; its words are the notices part's, given when it is told. A turn is told what was
// filed under the turn it follows, so an intake that ends before the harness takes its request leaves it
// for the next one, and a swipe of a turn that was told it is told it too. What a turn was told is kept
// where it decides something: a continue's, so the turns after the turn it continues are not told it again.

import type { PgDb, PgTx } from "../app";
import type { LvStep } from "../adapter/lumiverse/reads";
import { textHash } from "../adapter/lumiverse/wire";
import type { PathEntry, PathReport, StretchWhy } from "../store";

/** How Lumiverse's text of a message with nothing written in it reads as a hash. */
const NOTHING_WRITTEN = textHash("");

/** A turn a delete took: its id, its message, and that message's number as the chat stood before the deletion (the first 0; null where RPE did not hold it). */
export interface GoneTurn {
  turn: string;
  message: string;
  n: number | null;
}

/** A change that no longer applies after a flip: the change, the turn it came from, its operation, and why, as the store's report codes. */
export interface StoppedChange {
  change: number;
  turn: string;
  op: string;
  codes: string[];
}

/** One thing a comparison found, as data. */
export type FoundItem =
  /** Turns whose messages are gone from the chat, each with its message and number. */
  | { kind: "deleted"; turns: string[]; gone: GoneTurn[] }
  /** Another swipe showing on the newest reply: its turn, none for a swipe made without RPE. */
  | { kind: "swiped"; message: string; to: string | null }
  /**
   * Another swipe showing on an earlier reply: the stretch of the turns applied again on it (its first and last message), and the
   * changes this flip stopped from applying, none a flip before it had stopped.
   */
  | { kind: "flipped"; message: string; to: string | null; stretch: { from: string; to: string } | null; stopped: StoppedChange[] }
  /** A reply edited after its turn was tied; `text`, what a carried turn was played on, where the store keeps it (its old text whole). */
  | { kind: "edited"; message: string; turn: string; text?: string }
  /** A player's message edited since RPE last read it: `had` is the hash it had then. */
  | { kind: "player_edited"; message: string; had: string }
  /** A message of the player's inserted before a played turn (the store's comparison reports it), with the first turn after it. */
  | { kind: "player_inserted"; message: string; before: string }
  /** Replies no turn is tied to, from the first to the last, as one stretch of the chat; `why`, each of them that stands with a reason kept for it (a carried reply stopped, failed, restarted). */
  | { kind: "unplayed"; from: string; to: string; why?: { message: string; why: StretchWhy }[] };

/** A found thing as kept: when it was found. */
export interface KeptItem {
  id: string;
  at: number;
  item: FoundItem;
}

/**
 * What a comparison found, each thing found once. `was` is the path as RPE held it before the comparison, for the numbers of the
 * messages a delete took, the player's own messages (the store compares replies) and the replies no turn is tied to: the store's
 * comparison finds every one of those again, so only those `was` did not hold as they read now, new since or changed since, are found,
 * in stretches broken by a played reply or by one found before. A message with nothing written in it (what Lumiverse keeps of a
 * generation stopped or failed before its first word) is no reply anyone wrote, and is not found; nor is the newest reply as showing
 * such a swipe, which is no other swipe the player turned to. `stoppedBefore`: the changes the chat's last flip had stopped, which this
 * one does not list again.
 */
export function foundItems(report: PathReport, was: readonly PathEntry[], steps: readonly LvStep[], stoppedBefore: ReadonlySet<number> = new Set()): FoundItem[] {
  const items: FoundItem[] = [];
  const number = new Map(was.map((e, i) => [e.message, i]));
  const gone = report.gone.flatMap((g) => (g.turn === null ? [] : [{ turn: g.turn, message: g.message, n: number.get(g.message) ?? null }]));
  if (gone.length > 0) items.push({ kind: "deleted", turns: gone.map((g) => g.turn), gone });
  const swiped = report.swiped;
  if (swiped !== null && !(swiped.to === null && steps.some((s) => s.id === swiped.message && s.shown.hash === NOTHING_WRITTEN))) items.push({ kind: "swiped", message: swiped.message, to: swiped.to });
  const stopped = report.notApplied.filter((n) => !stoppedBefore.has(n.change)).map((n) => ({ change: n.change, turn: n.turn, op: n.op, codes: n.reports.map((r) => r.code) }));
  const stretch = report.rebased === null ? null : { from: report.rebased.from, to: report.rebased.to };
  for (const f of report.flipped) items.push({ kind: "flipped", message: f.message, to: f.to, stretch, stopped });
  for (const e of report.edited) items.push({ kind: "edited", message: e.message, turn: e.turn, ...(e.text !== undefined ? { text: e.text } : {}) });
  const heard = new Map(was.flatMap((e) => (e.user ? [[e.message, e.hash] as const] : [])));
  for (const s of steps) {
    const had = heard.get(s.id);
    if (s.role === "user" && had !== undefined && had !== s.shown.hash) items.push({ kind: "player_edited", message: s.id, had });
  }
  const read = new Map(was.flatMap((e) => (e.user ? [] : [[e.message, e.hash] as const])));
  const at = new Map(steps.map((s, i) => [s.id, i]));
  for (const run of report.unplayed) {
    const from = at.get(run.from);
    const to = at.get(run.to);
    if (from === undefined || to === undefined) continue;
    const reason = new Map((run.why ?? []).map((w) => [w.message, w.why]));
    let stretch: { from: string; to: string; why: { message: string; why: StretchWhy }[] } | null = null;
    const close = (): void => {
      if (stretch !== null) items.push({ kind: "unplayed", from: stretch.from, to: stretch.to, ...(stretch.why.length > 0 ? { why: stretch.why } : {}) });
      stretch = null;
    };
    for (const s of steps.slice(from, to + 1)) {
      if (s.role !== "assistant") continue;
      if (s.shown.hash !== NOTHING_WRITTEN && read.get(s.id) !== s.shown.hash) {
        if (stretch === null) stretch = { from: s.id, to: s.id, why: [] };
        else stretch.to = s.id;
        const why = reason.get(s.id);
        if (why !== undefined) stretch.why.push({ message: s.id, why });
        continue;
      }
      close();
    }
    close();
  }
  // A message of his the store reports inserted before a played turn is a change to his earlier messages (plan §10.10); an inserted
  // reply is a stretch written without RPE, which `unplayed` tells.
  const role = new Map(steps.map((s) => [s.id, s.role]));
  for (const i of report.inserted ?? []) if (role.get(i.message) === "user") items.push({ kind: "player_inserted", message: i.message, before: i.before });
  return items;
}

export class SinceKept {
  constructor(private readonly db: PgDb) {}

  /** Keeps what a comparison found under `after`, the turn at the head of the chat's path then (null while none is); inside a queued write. */
  async keep(into: PgTx, user: string, chat: string, after: string | null, items: readonly FoundItem[], at: number): Promise<void> {
    for (const item of items) {
      await into.run(
        'INSERT INTO since_found ("user", id, chat, after, at, item) VALUES ($1, $2, $3, $4, $5, $6)',
        [user, crypto.randomUUID(), chat, after, at, JSON.stringify(item)],
      );
    }
  }

  /** What was found while `after` was the turn at the head of the chat's path, oldest first. */
  async found(user: string, chat: string, after: string | null): Promise<KeptItem[]> {
    return (await this.db.all<{ id: string; at: number; item: string }>(
      'SELECT id, at, item FROM since_found WHERE "user" = $1 AND chat = $2 AND after IS NOT DISTINCT FROM $3 ORDER BY at, id',
      [user, chat, after],
    )).map((r) => ({ id: r.id, at: r.at, item: JSON.parse(r.item) as FoundItem }));
  }

  /** The changes the chat's last flip kept here had stopped from applying; none before its first. */
  async stoppedBefore(user: string, chat: string): Promise<Set<number>> {
    const row = await this.db.get<{ item: string }>(
      'SELECT item FROM since_found WHERE "user" = $1 AND chat = $2 AND (item::jsonb)->>\'kind\' = \'flipped\' ORDER BY at DESC, id DESC LIMIT 1',
      [user, chat],
    );
    const item = row === null ? null : (JSON.parse(row.item) as FoundItem);
    return new Set(item?.kind === "flipped" ? (item.stopped ?? []).map((s) => s.change) : []);
  }

  /** The ids of what `turn` was told. */
  async toldTo(user: string, turn: string): Promise<Set<string>> {
    return new Set(
      (await this.db.all<{ item: string }>('SELECT item FROM since_told WHERE "user" = $1 AND turn = $2', [user, turn])).map((r) => r.item),
    );
  }

  /** Keeps that `turn` was told these; inside a queued write. */
  async told(into: PgTx, user: string, turn: string, items: readonly string[]): Promise<void> {
    for (const item of items) {
      await into.run(
        'INSERT INTO since_told ("user", turn, item) VALUES ($1, $2, $3) ON CONFLICT ("user", turn, item) DO NOTHING',
        [user, turn, item],
      );
    }
  }
}

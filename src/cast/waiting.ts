// What waits for a character's own agent (plan §7.3, §7.4): the perceptions it has not taken in (`takenIn`, `memory.ts`), each with the
// turn it is of and the turn it came into the record in, and when it last dreamt (the row each dream keeps, `memories.ts`). Read from
// the record and nothing else, and counted only for turns RPE played: a turn a migration carried owes nothing of the kind (§15.2), as the
// perception counts have it. A perception waits from when it was written, not from the moment it is of: one written late of an earlier
// turn has waited no longer than since it was written. And none waits that a job of the character's own agent already has in hand: a
// job is given every perception the character holds untaken when it starts, and what it writes counts once it has ended. The jobs are
// the host's to say (`JobsOf`); which of them have a character's perceptions in hand is worked out here once (`inHandOf`), so that the
// cast's facts, the Cast page and the press that starts a take-in count it alike. Code decides nothing about what should be done with it.

import type { PgQueryable } from "../app";
import type { JobState } from "../shared/host-contracts";
import { fileName, importedFiles, isFiled } from "./imported";
import type { CastClock } from "./kit";
import { type CastAt } from "./path";
import { untakenPerceptions } from "./memory";
import { perceivedTurn } from "./perceive";
import { type CastItem, type CastRecord, type Character, charactersOf, dreamItemId, nameKey } from "./record";
import { mindSized, type Tokens } from "./zoom";

/**
 * A perception its own agent has not taken in: the turn it is of (`of`), and the turn it came into the record in (`turn`, the turn it
 * is of where the one that wrote it is not on the reading's path) with that turn's place on the path (`index`; after every turn of it,
 * for a turn not on it), from which it waits.
 */
export interface Untaken {
  item: CastItem;
  of: string;
  turn: string;
  index: number;
}

/**
 * A job of a character's own agent that has what it holds untaken in hand at a reading: going on or waiting to, or ended with what it
 * wrote not yet in the reading. When it was started (milliseconds), and the turn that started it (null: none, his own job).
 */
export interface InHand {
  started: number;
  turn: string | null;
}

/** The purpose the session that plays a character is started for to put its record in order (plan 3.2.2 §10.1). */
export const IN_ORDER_PURPOSE = "in-order";

/**
 * A job of the chat, as what waits reads it: its id, whom its agent plays (by name; null: no one), for a group's session the group it
 * plays and the ids of the members it is for (absent where they cannot be known), the purpose its start named (absent: none), its
 * state, when it started and ended (milliseconds, by RPE's clock, as the record's writes are timed), and the turn that started it
 * (null: none).
 */
export interface JobRead {
  id: string;
  plays: string | null;
  group?: string;
  members?: string[];
  for?: string;
  state: JobState;
  started: number;
  ended: number | null;
  turn: string | null;
}

/** The chat's jobs that may have a character's perceptions in hand: those going on or waiting to, and those ended since `since` (milliseconds). The host's to say. */
export type JobsOf = (scope: { user: string; chat: string }, since: number) => Promise<readonly JobRead[]>;

/** The states of a job not yet ended: its agent is at work, or will be. */
const GOING: Readonly<Partial<Record<JobState, true>>> = { queued: true, held: true, running: true, asking: true };

/** Whether a job has not ended: its agent is at work, or will be. */
export function isGoing(job: Pick<JobRead, "state">): boolean {
  return GOING[job.state] === true;
}

/** The character a job's agent plays, by the name its start gave, among the characters of `chats` (null: none of them); preloads the line's characters once. */
export async function playedByIn(db: PgQueryable, user: string, chats: readonly string[]): Promise<(plays: string) => string | null> {
  const all = await charactersOf(db, user, chats);
  const found = new Map<string, string | null>();
  return (plays) => {
    if (!found.has(plays)) {
      const trimmed = plays.trim();
      const byId = all.find((c) => c.id === trimmed);
      if (byId !== undefined) found.set(plays, byId.id);
      else {
        const key = nameKey(plays);
        const named = all.filter((c) => nameKey(c.name) === key).sort((a, b) => chats.indexOf(a.chat) - chats.indexOf(b.chat));
        found.set(plays, named[0]?.id ?? null);
      }
    }
    return found.get(plays) ?? null;
  };
}

/**
 * The jobs of each character's own agent that have its perceptions in hand at the reading `at`: going on or waiting to, or done once the
 * turn read began (`began`, milliseconds; at the chat's head, none: what a job writes counts from the turn after it ended), each started
 * by no turn or by one on the reading's path. `playedBy` is the character a job's agent plays.
 */
export function inHandOf(jobs: readonly JobRead[], at: CastAt, began: number, playedBy: (plays: string) => string | null): (character: Character) => InHand[] {
  return (character) =>
    jobs.flatMap((j) =>
      j.for !== "weigh" && j.for !== "prepare" && isFor(j, character, playedBy) && (isGoing(j) || (j.state === "done" && j.ended !== null && j.ended >= began)) && (j.turn === null || at.order.has(j.turn)) ? [{ started: j.started, turn: j.turn }] : [],
    );
}

/** Whether a job is for a character: its own session's, playing it, or its group's, for the members selected at admission. */
export function isFor(job: JobRead, character: Character, playedBy: (plays: string) => string | null): boolean {
  return job.plays !== null ? playedBy(job.plays) === character.id : (job.members?.includes(character.id) ?? false);
}

/** When the latest job that put each character's record in order and ended done ended (milliseconds; null: none whose record is kept). */
export function lastInOrderOf(jobs: readonly JobRead[], playedBy: (plays: string) => string | null): (character: Character) => number | null {
  const done = jobs.filter((j) => j.for === IN_ORDER_PURPOSE && j.state === "done" && j.ended !== null);
  return (character) => done.reduce<number | null>((last, j) => (isFor(j, character, playedBy) && (last === null || (j.ended as number) > last) ? j.ended : last), null);
}

/** What waits for one character's own agent at a reading. */
export interface Waiting {
  character: Character;
  /** Its perceptions its own agent has not taken in and no job of it has in hand, of turns RPE played, the longest waiting first. */
  untaken: Untaken[];
  /** Its last dream: the turn it was had in and its story time (null in a chat that keeps no clock); null when it never dreamt. */
  dreamt: { turn: string; at: number | null } | null;
}

/**
 * What waits for each of `characters` at the record's reading; `played` holds the turns of the reading's path RPE played, and `inHand`
 * gives the jobs of a character's own agent that have its perceptions in hand there (`inHandOf`).
 */
export function waitingOf(record: CastRecord, characters: readonly Character[], played: ReadonlySet<string>, inHand: (character: Character) => readonly InHand[]): Waiting[] {
  const { at } = record;
  const place = (turn: string): number => at.order.get(turn) ?? at.turns.length;
  return characters.map((character) => {
    const jobs = inHand(character);
    // A job has a perception in hand that was written before it started; one whose writer's moment is not kept, by its turn.
    const held = (u: Untaken): boolean => {
      const when = u.item.rows[0]?.when ?? null;
      return jobs.some((j) => (when !== null ? when <= j.started : j.turn !== null && u.index <= place(j.turn)));
    };
    const untaken = untakenPerceptions(record, character.id)
      .map((item): Untaken => {
        const of = perceivedTurn(item);
        const turn = at.order.has(item.opened) ? item.opened : of;
        return { item, of, turn, index: Math.max(place(of), place(turn)) };
      })
      .filter((u) => (!at.order.has(u.of) || played.has(u.of)) && !held(u))
      .sort((a, b) => a.index - b.index);
    const dream = record.items.get(dreamItemId(character.id));
    const last = dream === undefined || dream.dropped ? undefined : dream.rows.at(-1);
    return { character, untaken, dreamt: last === undefined ? null : { turn: last.turn, at: last.at } };
  });
}

/** The turns RPE played on the reading's path after the one at `index`, the turn read included. */
export function turnsSince(at: CastAt, played: ReadonlySet<string>, index: number): number {
  return at.turns.filter((t, i) => i > index && played.has(t)).length;
}

/** What one reading of the chat's jobs says of each character at a reading: the jobs that have what waits for it in hand (`inHandOf`), and when the latest that put its record in order ended (`lastInOrderOf`). */
export interface JobsAt {
  inHand: (character: Character) => InHand[];
  lastInOrder: (character: Character) => number | null;
}

/** `JobsAt` from `jobs`, the chat's jobs read once (every one ended done included), at the reading `at` of a turn that began at `began` (milliseconds; at the chat's head, none). */
export function jobsAt(jobs: readonly JobRead[], at: CastAt, began: number, playedBy: (plays: string) => string | null): JobsAt {
  return { inHand: inHandOf(jobs, at, began, playedBy), lastInOrder: lastInOrderOf(jobs, playedBy) };
}

/** What a record holds that its own agent is to put in order: what waits to be taken in (`Waiting`), the carried files not filed, and how much is on its mind. */
export interface RecordWaits extends Waiting {
  /** The names of its carried files not yet filed (the `minds` notes among them while filing them would still carry or close anything). */
  files: string[];
  /**
   * What is on its mind: how many things, their size in tokens as the chat counts them (absent where no count is at hand), whether
   * `cast.mindTokens` holds all of it whole, and whether it has grown: past that, and since its record was last put in order (no job
   * that did it ended done, or a thing on its mind was written after the latest such job ended).
   */
  mind: { count: number; tokens?: number; whole: boolean; grown: boolean };
}

/** How what is on a mind is sized: the chat's count of tokens, the size of a mind its own agent is handed whole (`cast.mindTokens`; null: all of it), and the clock its dates are written by. */
export interface MindSize {
  tokens: Tokens;
  mindTokens: number | null;
  clock: CastClock | null;
}

/**
 * What waits on each of `characters`' records at the record's reading, the one count of it the route that starts the jobs, the Cast
 * page, the Assistant's tool and `cast_query` read: what waits to be taken in, as `waitingOf` counts it; the carried files not filed;
 * and what is on its mind, sized by `size` (null: no count at hand, and no mind is counted as grown). A mind is whole where all of it
 * fits `cast.mindTokens`, each thing sized as its own agent is handed it (`mindSized`).
 */
export function recordWaits(record: CastRecord, characters: readonly Character[], played: ReadonlySet<string>, jobs: JobsAt, size: MindSize | null): RecordWaits[] {
  const { lastInOrder } = jobs;
  return waitingOf(record, characters, played, jobs.inHand).map((w) => {
    const files = importedFiles(record, w.character.id).filter((f) => !isFiled(f)).map(fileName);
    const mind = mindSized({ record, clock: size?.clock ?? null }, w.character.id, size?.tokens ?? (() => 0));
    const tokens = mind.reduce((n, m) => n + m.tokens, 0);
    const whole = size === null || size.mindTokens === null || tokens <= size.mindTokens;
    // Grown since its record was last put in order: a write of a thing on its mind made no earlier than that job ended, the write's own
    // time (`when`, its writer's moment) against the job's end, both milliseconds of RPE's clock. A write in the very millisecond the
    // job ended counts as after it: the job's own last write comes a model call before its end.
    const last = whole ? null : lastInOrder(w.character);
    const grown = !whole && (last === null || mind.some((m) => m.item.rows.some((r) => r.when !== null && r.when >= last)));
    return { ...w, files, mind: { count: mind.length, ...(size === null ? {} : { tokens }), whole, grown } };
  });
}

/** Whether anything waits on a record named for its order to be put: a perception not taken in, a carried file not filed, or a mind larger than is handed whole. */
export function anyWaits(w: Pick<RecordWaits, "untaken" | "files" | "mind">): boolean {
  return w.untaken.length > 0 || w.files.length > 0 || !w.mind.whole;
}

/** Whether a record waits to be put in order where nobody named it (the press over all, the page's count): as `anyWaits`, but a large mind only where it has grown since its record was last put in order. */
export function waitsUnasked(w: Pick<RecordWaits, "untaken" | "files" | "mind">): boolean {
  return w.untaken.length > 0 || w.files.length > 0 || w.mind.grown;
}

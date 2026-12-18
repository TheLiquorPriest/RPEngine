// The facts RPE gives RPH (`FactsPort` in `rp-harness/contract`; plan §5.4 "Facts"): one registry each
// area adds its facts to while RPE starts, read as one port once the harness asks for them. A fact is a
// neutral count drawn from RPE's records; the rule that names it says what matters.
//
// The turn lane's own facts, counted along the scope turn's own line (the turns it was made after, and
// itself once its reply is tied), or along the chat's path for a scope with no turn:
//   turns.since.engine.change  turns RPE played on that line since the last one that recorded an engine-lane change (a turn a
//                              migration carried is none since anything, though an engine change it carried ends the count)
//   turn.recorded              what the agents' own calls of this turn have recorded so far in any lane (the story's and the cast's
//                              records among them); a continue's, since it began (the marks its run took, as its take-back uses
//                              them). RPE's own records (the knowledge switch at a turn's start) and the rows a write brings with it
//                              (a holding a perception gives) are no agent's call, and a job's are its own
//   turn.owes.reply            1 while the run owes the player a reply it has not released; 0 for a run that owes none (Settle now). A
//                              release is marked on the run the moment its first text reaches RPE (`turns.ts`), so nothing waits for it
//   turn.owes.record           1 while the run owes the player a reply and has recorded nothing (`turn.recorded` is 0); 0 for a run
//                              that owes no reply
//   turn.last.without.intent   1 when the last reply RPE released on the turn before on that line (a continue's: on its own turn)
//                              began to go out before any intent record of its run had ended, in the order the two reached RPE; else 0
//   turn.without.intent        1 while the run owes the player a reply, its lead has no intent record taken (one whose end reached
//                              RPE), and no rule naming this fact has been said to it in the run; by whether its reply has gone out
//   turns.without.intent       the turns RPE played on that line before this one, newest back, that took no intent record, up to the
//                              newest that took one (a turn a migration carried is passed over)
//   asked.unanswered           the panel's presses of an action this turn was told that no `act` of the action reached the engine for in
//                              it (carried out, or refused with the world's reason), and he did not drop; named by what was pressed
//   previous.run.stopped       the runs of the turn before that this turn stopped at the wait's limit as it began
//   player.asksOutline         1 when turn.askAtOutline is on
//   story.from, story.newest   the chat's story choice (R-176), 1 in the group the chat's settings name
//   threads.quests.split       a story thread and a quest naming it where one side is closed and the other open, at the turn, by
//                              which side is closed (PlanStory-12's link, read off the story record's path)
//   fight.open                 1 while a fight is under way in the chat's world (an encounter begun and not yet ended), else 0
//   scene.aboard               the people of the scene, the player's character among them, who are aboard a vehicle: those at the
//                              player character's place that are in one
// A scope naming a past turn reads every one of them as that turn would have (C-10): its line, its changes, its runs.

import type { AgentRef, FactDef, FactsPort, FactValue, Scope } from "../app/host-contracts";
import { worldAt } from "../cast/secrets";
import { TIMELAPSE_ACTION } from "../engine/turn";
import { own } from "../engine/pack-kit";
import type { ReadContext } from "../engine/registry";
import { isGone, kindIs, placeOfEntity } from "../engine/scope";
import { fightsOf } from "../packs/combat/core/model";
import { pairMarks } from "../quests/thread";
import { byAgent, type ChangeRow, type Store } from "../store";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import { CARRIED_SESSION, type RunRecord } from "./runs";
import { STORY_FROM, STORY_NEWEST, type StoryFrom, type StoryNewest } from "./settings";
import { type ImproviseBoxes, improviseSetRows } from "../shared/improvise";

/** Facts one area counts. */
export interface FactSource {
  /** The area, for the error when two areas declare one name. */
  area: string;
  defs: readonly FactDef[];
  /** The values of these facts (each one of `defs`) for the scope, read for `agent` where the harness names one. */
  read(scope: Scope, names: readonly string[], agent?: AgentRef): Promise<Record<string, FactValue>>;
}

export class FactsRegistry implements FactsPort {
  readonly #sources: FactSource[] = [];
  #fixed = false;

  /** Adds an area's facts. The list is fixed the first time it is read, as the contract asks: the same for the life of the host. */
  add(source: FactSource): void {
    if (this.#fixed) throw new Error(`The ${source.area} area's facts came after the harness read the list: every area adds its facts while RPE starts.`);
    for (const def of source.defs) {
      const owner = this.#sources.find((s) => s.defs.some((d) => d.name === def.name));
      if (owner !== undefined || source.defs.filter((d) => d.name === def.name).length > 1) throw new Error(`The fact ${def.name} is declared by ${owner?.area ?? source.area} already.`);
    }
    this.#sources.push(source);
  }

  defs(): FactDef[] {
    this.#fixed = true;
    return this.#sources.flatMap((s) => s.defs.map((d) => ({ ...d, ...(d.by !== undefined ? { by: [...d.by] } : {}), ...(d.fields !== undefined ? { fields: [...d.fields] } : {}) })));
  }

  async read(scope: Scope, names?: string[], agent?: AgentRef): Promise<Record<string, FactValue>> {
    this.#fixed = true;
    const out: Record<string, FactValue> = {};
    await Promise.all(
      this.#sources.map(async (source) => {
        const asked = source.defs.map((d) => d.name).filter((name) => names === undefined || names.includes(name));
        if (asked.length === 0) return;
        const values = await source.read(scope, asked, agent);
        for (const name of asked) {
          const value = values[name];
          if (value !== undefined) out[name] = value;
        }
      }),
    );
    return out;
  }
}

/** A turn's run as the facts read it: where its own writes begin, its kind, when it was asked for, when its reply went out, its intent record's time and whether its reply went out before it, and its session (none for the record a migration keeps of a carried turn's run). */
export type FactsRun = Pick<RunRecord, "mark" | "kind" | "received" | "released" | "intent" | "withoutIntent" | "session">;

/** What the turn lane's facts read beside the store: a turn's runs, the runs a turn stopped as it began, and the chat's story choice. */
export interface TurnFactsDeps {
  /** A turn's runs, oldest first, the one going on as it stands, whose marks say where a continue's own writes begin. */
  runs(user: string, turn: string): Promise<readonly FactsRun[]> | readonly FactsRun[];
  /** How many runs of the turn before `turn` stopped at the wait's limit as `turn` began. */
  stopped(user: string, turn: string): number;
  /** The chat's story and outline preferences, as its levels set them. */
  story(scope: Scope): Promise<{ from: StoryFrom; newest: StoryNewest; askAtOutline?: boolean }>;
  /** The facts named by the rules said to the turn's lead since `since`: those the trace told of the run going on, and those kept. */
  told(user: string, turn: string, since: number): Promise<ReadonlySet<string>> | ReadonlySet<string>;
  /** The panel's presses of an action kept with `turn` that no `act` of the turn answered, as the requests keep them and as the run going on has acted. */
  unanswered(user: string, turn: string): Promise<readonly { what: string; on: string | null; action: string }[]> | readonly { what: string; on: string | null; action: string }[];
  /** Head lanes holding an open owed item of `turn`'s reply for which no owed piece was begun since its release (`turn.owed.untold`, 4.58 (c)). */
  untoldOwed?(user: string, chat: string, turn: string): Promise<string[]> | string[];
  /** The chat's six `improvise.<kind>` boxes in force (`improvise.set`, task 4.67 (d)). */
  improvise?(scope: Scope): Promise<ImproviseBoxes>;
  /** Lines raised to `co-writer` not yet weighed and lines `co-writer` put to `author` awaiting word (`raised.waiting`, task 4.75 (e)). */
  raisedWaiting?(user: string, chat: string, turn: string): Promise<{ unweighed: { by: string; what: string }[]; yours: { what: string }[] }>;
}

/** 1 while a fight is under way in the world (the combat pack keeps every encounter begun and not ended), else 0. */
export function fightOpen(ctx: ReadContext): 0 | 1 {
  return fightsOf(ctx.state).length > 0 ? 1 : 0;
}

/**
 * How many people of the scene are aboard a vehicle: the people at the player character's place, the player character among them,
 * who are in a vehicle that is still in the world. A person in a vehicle is where the vehicle stands, so the vehicle's own place is
 * the scene's when the player character rides in it.
 */
export function sceneAboard(ctx: ReadContext): number {
  const { state, world, registry } = ctx;
  const place = placeOfEntity(state, world.pov);
  if (place === null) return 0;
  const vehicle = (id: string): boolean => {
    const e = own(state.entities, id);
    return e !== undefined && kindIs(registry, world, e.kind, "vehicle") && !isGone(state, id);
  };
  return Object.entries(state.entities).filter(([id, e]) => !isGone(state, id) && kindIs(registry, world, e.kind, "person") && placeOfEntity(state, id) === place && e.relations.some((r) => r.type === "in" && vehicle(r.to))).length;
}

/**
 * The turn lane's own facts, counted from the store and, for what a turn recorded and owes, from the runs it has. Nothing is waited
 * for: what a run was told is on it the moment it was told.
 */
export function turnFacts(store: Store, deps: TurnFactsDeps): FactSource {
  const { runs } = deps;
  return {
    area: "turn",
    defs: [
      { name: "turns.since.engine.change", counts: "Turns RPE played on this turn's own line, this one once its reply is saved, since the last one that recorded a change in the engine lane; every turn RPE played on it when none has. A turn a migration carried is not counted: the previous build played it." },
      { name: "turn.recorded", counts: "Things the agents' own calls of this turn have recorded so far in any lane: the engine's changes, and the story's and the cast's records; for a continue, since it began. RPE's own records and the rows a write brings with it are none of them; a job's are its own." },
      { name: "turn.owes.reply", counts: "1 while this run owes the player a reply it has not released; 0 once it has, and for a run that owes none (a Settle now run)." },
      { name: "turn.owes.record", counts: "1 while this run owes the player a reply and has recorded nothing in any lane (turn.recorded is 0); 0 once it has, and for a run that owes no reply." },
      { name: "turn.last.without.intent", counts: "1 when the last reply released on the turn before this one on its line (for a continue, on the turn it goes on with) went out with no intent record taken before it; 0 otherwise, and where no reply was released on that turn." },
      {
        name: "turn.without.intent",
        counts: "1 while this run owes the player a reply, its lead has written no intent record the reply contract took (one is taken when its end reaches RPE), and no rule that names this fact has been said to it in this run; 0 once it has, or once one has, and for a run that owes no reply (a Settle now run). By whether its reply has gone out yet.",
        by: ["unreleased", "released"],
      },
      { name: "turns.without.intent", counts: "Turns RPE played on this turn's own line before this one, counting back from the newest, that took no intent record, up to the newest that took one; a turn a migration carried is passed over." },
      {
        name: "asked.unanswered",
        counts: "The player's presses from a panel of one of the world's actions this turn was told, that no `act` of that action has reached the engine for in this turn, carried out or refused with the world's reason; named by what was pressed and on what. asked: each with what was pressed (what), on what (on), the action's id (action), and whether it was a skip of time, which `pass_time` carries out (skip).",
        fields: ["asked", "asked.what", "asked.on", "asked.action", "asked.skip"],
      },
      { name: "previous.run.stopped", counts: "Runs of the turn before that this turn stopped at the wait's limit as it began, their work left as it stood." },
      { name: "player.asksOutline", counts: "1 when turn.askAtOutline is on, otherwise 0." },
      { name: "story.from", counts: "Whose messages are the chat's story: 1 in the group the chat's setting story.from names.", by: [...STORY_FROM] },
      { name: "story.newest", counts: "With the replies as the story, his newest message: 1 in the group the chat's setting story.newest names.", by: [...STORY_NEWEST] },
      { name: "threads.quests.split", counts: "A story thread and a quest naming it where one is closed and the other open, at this turn, by which side is the closed one; named by the quest.", by: ["thread", "quest"] },
      { name: "fight.open", counts: "1 while a fight is under way in this chat's world (an encounter begun and not yet ended), else 0; 0 where the chat plays no world." },
      { name: "scene.aboard", counts: "People of the scene, the player's character among them, who are aboard a vehicle: the people at the player character's place that are in one; 0 where the chat plays no world." },
      { name: "turn.owed.untold", counts: "Lanes holding an open owed item of this turn's reply for which no owed piece was begun since its release; named by lane." },
      {
        name: "improvise.set",
        counts: "The improvise.<kind> boxes that this chat or the user has set away from their shipped values; boxes: each with its kind's flag (detail, things, past, lore, commitments or facts), its kind, and its value (box).",
        fields: ["boxes", "boxes.detail", "boxes.things", "boxes.past", "boxes.lore", "boxes.commitments", "boxes.facts", "boxes.kind", "boxes.box"],
      },
      {
        name: "raised.waiting",
        counts: "Lines raised to the Co-writer in this turn that no piece of the Co-writer's has ended on since (unweighed: by, what) and lines the Co-writer put to the Author in this turn since which the Author has said nothing to it (yours: what).",
        fields: ["unweighed", "unweighed.by", "unweighed.what", "yours", "yours.what"],
      },
    ],
    async read(scope, names, agent) {
      const user = store.user(scope.user);
      // A chat RPE has not met yet has no turns on its path: every count is 0. A turn still open is not yet one of the turns counted,
      // so a swipe counts the line it follows, not the attempt it replaces.
      const known = (await user.chat(scope.chat)) !== null;
      const at = known ? await storyAt(user, scope.chat, scope.turn ?? null) : null;
      const line = at?.turns ?? [];
      const turnRow = scope.turn === undefined ? null : await user.turn(scope.turn);
      const turns = turnRow?.status === "open" ? line.filter((t) => t !== scope.turn) : line;
      const turn = known && scope.turn !== undefined && turnRow?.chat === scope.chat ? scope.turn : null;
      // A turn's runs are those RPE played: the record a migration keeps of a carried turn's run is none of them (plan §15.2).
      const ownRuns = async (t: string): Promise<FactsRun[]> => (await runs(scope.user, t)).filter((r) => r.session !== CARRIED_SESSION);
      const runNow = turn === null ? null : ((await ownRuns(turn)).at(-1) ?? null);
      // Every run owes the player a reply but one that writes nothing into the chat.
      const owes = runNow !== null && runNow.kind !== "settle";
      // Only an agent's own call writes a change with its handle (`byAgent`): RPE's own records, a migration's, a person's, and the rows
      // a write brings with it carry none. What a migration wrote on a carried turn is the previous build's, nothing this turn recorded.
      const mine = turn === null ? [] : (await user.changes(turn)).filter((c) => c.ord > (runNow?.mark ?? -1) && c.job === null && byAgent(c) && c.source !== "import");
      const recorded = (): number => mine.length;
      // An intent record is taken when its end reaches RPE.
      const intended = (r: FactsRun): boolean => r.intent?.to != null;
      const out: Record<string, FactValue> = {};
      if (names.includes("turns.since.engine.change")) {
        // One read along the line, however long: the newest turn on it that recorded an engine-lane change; then the turns after it RPE played.
        const newest = turns.length === 0 ? null : await user.newestWith(turns, "engine");
        out["turns.since.engine.change"] = { count: (await user.playedOf(newest === null ? turns : turns.slice(turns.lastIndexOf(newest) + 1))).size };
      }
      if (names.includes("turn.recorded")) out["turn.recorded"] = { count: recorded() };
      if (names.includes("previous.run.stopped")) out["previous.run.stopped"] = { count: turn === null ? 0 : deps.stopped(scope.user, turn) };
      if (names.includes("story.from") || names.includes("story.newest") || names.includes("player.asksOutline")) {
        const story = await deps.story(scope);
        if (names.includes("player.asksOutline")) out["player.asksOutline"] = { count: story.askAtOutline ? 1 : 0 };
        if (names.includes("story.from")) out["story.from"] = { count: 1, names: [story.from], by: { [story.from]: 1 } };
        if (names.includes("story.newest")) out["story.newest"] = { count: 1, names: [story.newest], by: { [story.newest]: 1 } };
      }
      if (names.includes("turn.owes.record")) out["turn.owes.record"] = { count: owes && recorded() === 0 ? 1 : 0 };
      if (names.includes("turn.owes.reply")) out["turn.owes.reply"] = { count: owes && runNow.released === null ? 1 : 0 };
      if (names.includes("turn.last.without.intent")) {
        // The last of the turn's runs whose reply went out stands for the turn.
        const before = turns.at(-1);
        const last = before === undefined ? undefined : (await ownRuns(before)).findLast((r) => r.released !== null);
        out["turn.last.without.intent"] = { count: last?.withoutIntent === true ? 1 : 0 };
      }
      if (names.includes("turn.without.intent")) {
        // Said once in a run, by whichever rule names it first: a rule at another moment is not said the same thing again.
        const without = owes && turn !== null && !intended(runNow) && !(await deps.told(scope.user, turn, runNow.received)).has("turn.without.intent") ? 1 : 0;
        const released = runNow?.released != null;
        out["turn.without.intent"] = { count: without, by: { unreleased: released ? 0 : without, released: released ? without : 0 } };
      }
      if (names.includes("turns.without.intent")) {
        let count = 0;
        for (const t of turns.toReversed()) {
          if (t === turn) continue;
          const played = await ownRuns(t);
          if (played.length === 0) continue;
          if (played.some(intended)) break;
          count++;
        }
        out["turns.without.intent"] = { count };
      }
      if (names.includes("asked.unanswered")) {
        const asked = turn === null ? [] : await deps.unanswered(scope.user, turn);
        out["asked.unanswered"] = { count: asked.length, names: asked.map((a) => (a.on === null ? a.what : `${a.what}, on ${a.on}`)), fields: { asked: asked.map((a) => ({ what: a.what, on: a.on, action: a.action, ...(a.action === TIMELAPSE_ACTION ? { skip: true } : {}) })) } };
      }
      if (names.includes("threads.quests.split")) {
        const record = at === null ? null : await StoryRecord.read(store, scope.user, at);
        const marks = record === null ? [] : pairMarks(record.of("thread"), record.quests);
        const closed = (side: "thread" | "quest") => marks.filter((m) => m.closed === side);
        out["threads.quests.split"] = { count: marks.length, names: marks.map((m) => m.quest), by: { thread: closed("thread").length, quest: closed("quest").length }, namesBy: { thread: closed("thread").map((m) => m.quest), quest: closed("quest").map((m) => m.quest) } };
      }
      if (names.includes("fight.open") || names.includes("scene.aboard")) {
        // The world as this turn left it, or at the chat's head for a scope with no turn; the world of a job's own run for its agent.
        const world = known ? await worldAt(store, scope.user, turn, agent?.job ?? null, scope.chat) : null;
        if (names.includes("fight.open")) out["fight.open"] = { count: world === null ? 0 : fightOpen(world) };
        if (names.includes("scene.aboard")) out["scene.aboard"] = { count: world === null ? 0 : sceneAboard(world) };
      }
      if (names.includes("turn.owed.untold")) {
        const lanes = turn === null ? [] : ((await deps.untoldOwed?.(scope.user, scope.chat, turn)) ?? []);
        out["turn.owed.untold"] = { count: lanes.length, names: lanes };
      }
      if (names.includes("improvise.set")) {
        const boxes = deps.improvise === undefined ? undefined : await deps.improvise(scope);
        const rows = boxes === undefined ? [] : improviseSetRows(boxes);
        out["improvise.set"] = {
          count: rows.length,
          names: rows.map((r) => `${r.kind}: ${r.box}`),
          fields: { boxes: rows.map((r) => ({ ...r })) },
        };
      }
      if (names.includes("raised.waiting")) {
        const raised = turn === null || deps.raisedWaiting === undefined ? { unweighed: [], yours: [] } : await deps.raisedWaiting(scope.user, scope.chat, turn);
        out["raised.waiting"] = {
          count: raised.unweighed.length + raised.yours.length,
          names: [...raised.unweighed.map((u) => `${u.by}: ${u.what}`), ...raised.yours.map((y) => y.what)],
          fields: {
            unweighed: raised.unweighed.map((u) => ({ by: u.by, what: u.what })),
            yours: raised.yours.map((y) => ({ what: y.what })),
          },
        };
      }
      return out;
    },
  };
}

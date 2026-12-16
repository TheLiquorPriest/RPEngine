// What RPH tells RPE as a turn goes (`TurnEvents` in `rp-harness/contract`). None of it returns a
// decision: RPE records it with the turn and shows it. The intent record is kept on the turn as text and
// never read by code (plan §10.3). A sub-agent's writes the lead drops are taken back from the turn's
// staged changes, from the cast's and the story's rows beside them, and from the notes it wrote. Consents,
// gap checks and rules that fired are each a row of their own table (App. B), a turn's, or a job's the
// user started; suggestions and the attachments an agent was given are kept with the turn (`turn_told`)
// for the Turn page; a suggestion of a file is filed for the Files page too.
//
// Of RPE's own spaces an agent is given by name, each at the turn it runs in (at the chat's head, for an
// agent of no turn) and laid out as the briefing lays it out: the story brief (`story:brief`); the scene
// in full, which is the world state's horizon, with each place's map when `map` is named too
// (`world:scene(full)`, `world:scene(full, map)`); what is due (`world:due`), the world state's due
// section, within the share of its budget the briefing gives it; the world's ruleset (`ruleset`), as
// `world_query` gives it; the turn's reply as saved (`turn:reply(saved)`) and the turn's result (`turn:result`: the beats it opened in
// order and its staged changes in both lanes, plan §10.4 step 5), each laid out by its own part; the next batch of the chat's lore no run
// has indexed (`index:batch`), a job's plan of it in numbered batches (`index:plan`) and one of those batches by its number
// (`index:batch(2)`, plan 3.2 §7.5), each worded by the lore's lines in force; the lore index's bindings as the character the agent plays
// may know them (`index:known-to-self`); then any view the host adds (`views`); then the cast's views of a character (`cast:<name>(…)`,
// §10.5), or of the one the agent plays (`cast:self(…)`), or for an ensemble's agent of its group's members (`cast:members(…)`), with who the open scene has on stage and its place as what is present. A view
// with nothing in it is given all the same, in its own file's words for that: the layout's `none` part (each cast view's for an agent
// that plays nobody and is given `cast:self(…)`), the world state's `horizon_none` and `due_none` lines, the lore's `known_none`,
// `batch_none`, `plan_none` and `batch_number_done`. Only a name none of these spaces gives is left out, and RPH says it could not be
// found. The Agents page reads what each name resolves to through the same resolver (`givenViews`).
//
// A job's every change of state is kept (`jobs.ts`); its end is recorded in the store in the same write,
// so what it recorded takes effect before the next turn to begin, and the sessions of the turn that
// started it are brought up to date, since its writes may have opened or closed a scene (plan §11). A
// job the user started belongs to no turn, so what its agents are told of is kept with none: its trace
// holds it.

import type { Database } from "bun:sqlite";
import { type Fields, type Guidance, loadGuidance, type TemplatePart } from "../app/guidance";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import type { AgentRef, AttachMoment, ConsentGrant, ContextBlock, FilesPort, GapCheck, JobView, JsonObject, Log, RuleFiring, RunScope, Scope, TurnEvents } from "rp-harness/contract";
import { castViews, chatLine, findCharacter, isSinceView, type MemorySearch, type SourceReader, TAKE_IN_PART, TAKE_IN_VIEW, takeInViews, viewNames } from "../cast";
import { castAt } from "../cast/path";
import { castHere, type Group, groupAt, groupsOn, isUserCharacter, type JobMembers, memberNamed, membersInPlay, obsoletePersonal, playsGroup } from "../cast/ensemble";
import { baseOf, castingInForce, CastRecord, charactersOf, type Member } from "../cast/record";
import { canonicalDefinitionName } from "../shared/session-name";
import { untakenPerceptions } from "../cast/memory";
import { groupKey } from "../shared/cast-group";
import { SELF_READ } from "../cast/self-read";
import { formatMoney } from "../shared/world";
import { calendarOf, formatClock } from "../engine/calendar";
import { own } from "../engine/pack-kit";
import { awayTo, isGone } from "../engine/scope";
import { bookFindingsOf } from "../packs/economy/core/journal";
import { mapView, mapWording, noMapWords, rulesetData, rulesetParts, rulesetPlayed } from "../iface";
import { LORE_BATCH, LORE_KNOWN, LORE_PLAN, type LoreIndex, type LoreProposals, loreBatchBlock, loreBatchNumber, loreKnownBlock, loreLines, loreMapFields, loreNumberedBlock, lorePlanBlock } from "../lore";
import type { TurnLoreMap } from "../lore/indexing";
import { clockRecorded, type DueSource, inReality, type Lane, realitiesOf, type RealityListed, type Store, type StoreState, type ViewLine, wordLine } from "../store";
import { sceneDigest, storyBrief } from "../story";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import type { TreeNotes, TreeSuggestions } from "../tree";
import type { Writes } from "./kv";
import { bestUsage, endedError, type Runs } from "./runs";
import { turnSettings } from "./settings";
import { namedIn, namedStretches, SCENE_WINDOW, scenesAcross, stageAt, stageCues } from "./stage";
import { guidanceTexts } from "./texts";
import { castLayouts, DRAWN_MAP, drawnLayer, PARTS, tokenCount } from "./turns";
import { TURN_START_VIEW } from "./turn-start";
import { parseTurnOwedView, parseTurnStagedView } from "./owed-views";
import { parseReplyPartView } from "./part-view";
import { parseCastBeatView } from "./beat-view";
import { TURN_HALTED_ITEM } from "./try-first";
import { type Compiled, compiledPromises, compiledSpot, compiledWorld } from "./world-overview";

export interface EventsDeps {
  db: Database;
  writes: Writes;
  store: Store;
  runs: Runs;
  /** A stopped turn of the scope's chat as the item `turn:halted(<turn>)` lays it out (`try-first.ts`): given to the Assistant trying it first. */
  haltedItem?(scope: Scope, turn: string): Promise<string | null>;
  /** The agents' files, for the parts the cast's views are laid out by. */
  files: FilesPort;
  /** A character's sources read live, shown with its base. */
  sources: SourceReader;
  /** The cast's search of a character's memories by the words of a cue, through the index file. */
  search?: MemorySearch;
  /** The lore index, whose next batch an indexing run is given by name. */
  loreIndex: LoreIndex;
  /** The notes agents wrote, which follow the turn: a dropped sub-agent's are taken back. */
  notes: TreeNotes;
  /** The suggestions agents filed of the tree's files, for the Files page. */
  suggestions: TreeSuggestions;
  /**
   * The tools an agent definition in force at the scope holds by name (its header's `tools:`), as RPH reads the definition
   * (`definitions.list`); none where no definition of that name is in force. A character's own start is cut where its definition holds
   * `self_read`, which opens what it holds back.
   */
  tools(scope: Scope, definition: string): Promise<readonly string[]>;
  /** The lore's proposals, where an agent's suggestion about lore is kept for his approval. */
  proposals: () => Pick<LoreProposals, "suggested">;
  now(): number;
  /** After a job of a turn ended: the sessions of the turn that started it brought up to date. */
  jobEnded(user: string, chat: string, turn: string): Promise<void>;
  /** RPH told a job's change of state: told live to every page that follows his jobs, in every chat. */
  jobTold(job: JobView): void;
  /** The members this scoped job can still read. */
  jobMembers?: JobMembers;
  /** What time brings due, for what is due an agent is given by name (`world:due`). */
  due: DueSource;
  /**
   * A view the host adds by name: its text; null for a name that is none of its own. Asked after the turn's own views, before the cast's; for a job of no chat, alone.
   * Told the moment it is asked for, a standing session's stretch with it (`moment.stretch`: what the stretch goes on from), so that a view can give what is new since.
   */
  views?: (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment) => Promise<string | null>;
  /** The first history message the prompt an agent's work reads kept (`TurnPrompts.keptAt`): where the part of the scene an agent is handed begins (`chat:history[scene-window]`), and so what the scene digest stands for. */
  kept(user: string, chat: string, turn: string | null): string | null;
  /** Notes beats associated with a reply part when `write_reply` attaches a writer's context (`moment.reply`, 4.56). */
  notePartBeats?(user: string, turn: string, part: string, beats: readonly string[] | undefined): void;
  /** Notes that an agent is writing the telling (reply prose) for a turn (`4.59 (e)`). */
  noteTellingWriter?(user: string, turn: string, agent: AgentRef): void;
  /** The standing Author's start view (`turn:start`, patch 4.01 task 4.57), laid out by `guidance/.prompts/start.md`. */
  turnStart?(scope: Scope, agent: AgentRef, moment: AttachMoment, guidance: Guidance, fromDefinition?: boolean): Promise<string | null>;
  /** The post-reply owed view (`turn:owed(<lane>)`, patch 4.01 task 4.58 (b)), laid out by `guidance/.prompts/turn-owed.md`. */
  turnOwed?(scope: Scope, agent: AgentRef, lane: "keeper" | "clerk" | "director", moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  /** What a turn staged before its reply (`turn:staged`, patch 4.01 task 4.58 (b)), laid out by `guidance/.prompts/turn-staged.md`. */
  turnStaged?(scope: Scope, turn: string | undefined, guidance: Guidance): Promise<string | null>;
  /** What the narrator/writer is laid with one part of a reply (`reply:part(<part>)`, patch 4.01 task 4.59 (a)), laid out by `guidance/.prompts/part-given.md`. */
  replyPart?(scope: Scope, agent: AgentRef, part: string | undefined, moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  /** What Story's helper is laid for one told beat (`cast:beat(<beat>)`, patch 4.01 task 4.72 (c)), laid out by `guidance/.prompts/cast-beat.md`. */
  castBeat?(scope: Scope, agent: AgentRef, beat: string | undefined, moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  /** Resolves a beat or table name to its staged spot tree ref (`world:spot(<table or beat>)`, task 4.68 (a)). */
  spotOf?(user: string, turn: string, key: string): Promise<string | null> | string | null;
  /** Called when a background Promise delivery job (`for: "deliver"`) fails, so the ledger records it while the Promise stands (task 4.69 (g)). */
  onDeliveryFailed?(user: string, turn: string, job: JobView): Promise<void> | void;
  /** Compiles `world:promise(<ref>)` for Clerk `for: "deliver"` jobs (`4.70 (a)`). */
  promiseContext?(scope: Scope, ref: string): Promise<string | null>;
  /** Compiles `world:build-further(<ref>)` for Clerk `for: "build-further"` jobs (`4.70 (b)`). */
  buildFurtherContext?(scope: Scope, ref: string): Promise<string | null>;
  /** Reads the user's messages in `chat` (for the Cast page's Prepare the understudy view `cast:prepare`). */
  playerMessages?(scope: Scope): Promise<{ message: number; text: string }[]>;
  /** Renders `cast.objections` setting and any undelivered objections for the Co-writer's next piece (`4.73 (d)`). */
  coWriterObjections?(scope: Scope, preview: boolean): Promise<string | null>;
  /** Cached live `TurnLoreMap` snapshot from intake for the current turn, used to resolve `briefing:lore-map` on standing-lead turns. */
  loreMapSnapshot?(user: string, turn: string): TurnLoreMap | null;
  log: Log;
}

/** The turn's own views an agent can be given by name (plan §5.4, §10.4, Appendix C; plan 3.2 §6.6: the scene digest and the ruleset's index; patch 4.01 §1: `turn:start`), but the scene's. */
const VIEWS = { storyBrief: "story:brief", sceneDigest: "story:scene-digest", due: "world:due", books: "world:books", ruleset: "ruleset", rulesetIndex: "ruleset:index", reply: "turn:reply(saved)", result: "turn:result", mapDrawn: DRAWN_MAP, start: TURN_START_VIEW } as const;

/** The field a view's layout shows its part for nothing by: set only when an agent is given that view by name with nothing in it. */
const NONE = "none";

/** The line of the world state's layout that says a section an agent is given by name has nothing in it. */
const SECTION_NONE = { horizon: "horizon_none", due: "due_none" } as const;

/** A view's layout with nothing in the view: its part for nothing, filled with `fields`. */
function nothing(layout: TemplatePart, fields: Fields = {}): string {
  return layout.render({ ...fields, [NONE]: true }).text.trim();
}

/** The scene's state in full, with each place's map where `map` is named too: `world:scene(full)`, `world:scene(full, map)`. */
const WORLD_SCENE = /^world:scene\(([^)]*)\)$/;

/** The spot view (`world:spot`, `world:spot(<table or beat>)`, or comma-separated list of spots, task 4.68 (a)). */
const WORLD_SPOT = /^world:spot(?:\(([^)]*)\))?$/;

/** The promises view (`world:promises` or `world:promises(<where>)`, task 4.69 (f)). */
const WORLD_PROMISES = /^world:promises(?:\(([^)]*)\))?$/;

/** Single Promise delivery context (`world:promise(<ref>)`, task 4.70 (a)). */
const WORLD_PROMISE_ONE = /^world:promise\(([^)]+)\)$/;

/** Place build-further context (`world:build-further(<ref>)`, task 4.70 (b)). */
const WORLD_BUILD_FURTHER = /^world:build-further\(([^)]+)\)$/;

/** Minimal setting readers for the two off-screen dials shown on the GM's `world:due` view (task 4.68 (g)), avoiding a cross-zone import of `src/company/`. */
const STEP_WORLD_SETTING: Setting = {
  key: "offscreen.world",
  default: "engine",
  takes: { type: "oneOf", values: ["engine", "off"] as const },
  perConnection: false,
  name: "The world's own step",
  about: "",
  effect: "turn",
};
const STEP_REALITIES_SETTING: Setting = {
  key: "offscreen.realities",
  default: "rest",
  takes: { type: "oneOf", values: ["engine", "rest"] as const },
  perConnection: false,
  name: "A reality where no principal stands",
  about: "",
  effect: "turn",
};

/** The reality a person stands in, present and not gone; else the one marked away to; null when none. */
function personRealityId(state: StoreState, realities: readonly RealityListed[], person: string): string | null {
  for (const listed of realities) {
    const there = inReality(state, listed.id);
    if (there === undefined) continue;
    const e = there.world.entities[person];
    if (e !== undefined && awayTo(e) === null && !isGone(there.world, person)) return listed.id;
  }
  const to = awayTo(state.world.entities[person]);
  return to !== null && realities.some((r) => r.id === to) ? to : null;
}

/** The GM's `world:due` view: what falls due plus `world_step` / `world_step_off` and `reality_rests` / `reality_runs` (task 4.68 (g)). */
async function dueView(r: Reading, agent: AgentRef): Promise<string | null> {
  const world = await r.world(r.maps);
  const lines = world?.state.sections.due;
  if (world === null || lines === undefined) return null;
  const { part } = world;
  const said: ViewLine[] = lines.length > 0 ? lines : [{ kind: SECTION_NONE.due, depth: 0, fields: { minutes: world.ahead } }];
  const dueText = said.flatMap((line) => wordLine(part, line) ?? []).join("\n");

  const stepLines: ViewLine[] = [];
  const read = readConfig(await portTexts(r.deps.files, r.scope), r.deps.log, [STEP_WORLD_SETTING, STEP_REALITIES_SETTING]);
  const worldDial = read.value(STEP_WORLD_SETTING) as "engine" | "off";
  const realitiesDial = read.value(STEP_REALITIES_SETTING) as "engine" | "rest";

  const { store } = r.deps;
  const { user, chat } = r.scope;
  const realityLines = await store.afar((): ViewLine[] => {
    const out: ViewLine[] = [];
    const u = store.user(user);
    if (u.chat(chat) === null) return out;
    const turn = r.scope.turn ?? null;
    const state = (turn === null ? u.headFor(chat, agent.job ?? null) : agent.job === undefined ? u.stateAt(turn) : u.stateFor(turn, agent.job)).state;
    const realities = realitiesOf(state, store.env.worlds);
    if (realities.length <= 1) return out;
    const chats = chatLine(u, chat);
    const record = CastRecord.read(store, user, castAt(u, chat, turn), agent.job ?? null);
    const withPrincipal = new Set<string>();
    for (const character of charactersOf(store.db, user, chats)) {
      const casting = castingInForce(record, character);
      if (casting?.as !== "principal") continue;
      const rid = character.person === null ? null : personRealityId(state, realities, character.person);
      withPrincipal.add(rid ?? realities[0]?.id ?? "");
    }
    for (const rel of realities) {
      if (rel.scene || withPrincipal.has(rel.id)) continue;
      const there = inReality(state, rel.id);
      const doc = there === undefined ? undefined : store.env.worlds(there.world.revision);
      const clock =
        there !== undefined && doc !== undefined && clockRecorded(there)
          ? formatClock(calendarOf(store.env.registry.context(doc, there.world).world), there.world.clock)
          : null;
      out.push({
        kind: realitiesDial === "engine" ? "reality_runs" : "reality_rests",
        depth: 0,
        fields: { name: rel.name, reality: rel.id, ...(clock !== null ? { clock } : {}) },
      });
    }
    return out;
  });
  stepLines.push(...realityLines);
  stepLines.push({ kind: worldDial === "engine" ? "world_step" : "world_step_off", depth: 0, fields: {} });
  const stepText = stepLines.flatMap((line) => wordLine(part, line) ?? []).join("\n");

  const fields: Record<string, string> = {};
  if (dueText !== "") fields.due = dueText;
  if (stepText !== "") fields.step = stepText;
  if (Object.keys(fields).length === 0) return "";
  return part.body.render(part.header, fields).trim();
}

/** Whether `ref` names the scene's state, and with its maps; null for any other name. */
function sceneOf(ref: string): { maps: boolean } | null {
  const words = WORLD_SCENE.exec(ref)?.[1]?.split(",").map((word) => word.trim());
  if (words === undefined || !words.includes("full") || words.some((word) => word !== "full" && word !== "map")) return null;
  return { maps: words.includes("map") };
}

/**
 * One section of a compiled world state, laid out by its layout with that section alone in it; with nothing in it, the layout's line that
 * says so. Null where the world state is not compiled, or its layout places no such section.
 */
function sectionOf(world: Compiled | null, section: keyof typeof SECTION_NONE): string | null {
  const lines = world?.state.sections[section];
  if (world === null || lines === undefined) return null;
  const { part } = world;
  const said: ViewLine[] = lines.length > 0 ? lines : [{ kind: SECTION_NONE[section], depth: 0, fields: section === "due" ? { minutes: world.ahead } : {} }];
  const text = said.flatMap((line) => wordLine(part, line) ?? []).join("\n");
  return text === "" ? "" : part.body.render(part.header, { [section]: text }).trim();
}

/** The world's document and state at the scope's turn or the chat's head (a chat the store does not hold, as an untouched one); null where there is no such turn or world. */
function worldAt(deps: EventsDeps, scope: Scope): { doc: NonNullable<ReturnType<Store["env"]["worlds"]>>; state: ReturnType<ReturnType<Store["user"]>["headState"]>["state"] } | null {
  const store = deps.store.user(scope.user);
  const turn = scope.turn === undefined ? null : store.turn(scope.turn);
  if (scope.turn !== undefined && turn?.chat !== scope.chat) return null;
  const state = turn === null ? store.headState(scope.chat).state : store.stateAt(turn.id).state;
  const doc = deps.store.env.worlds(state.world.revision);
  return doc === undefined ? null : { doc, state };
}

/** The world's ruleset as data, with the world's own actions: what the view `ruleset` has always given. */
function rulesetOf(deps: EventsDeps, scope: Scope): JsonObject | null {
  const at = worldAt(deps, scope);
  return at === null ? null : rulesetData(at.doc);
}

/** The world's ruleset whole (`ruleset`), with the world's own actions; null where there is no such turn or world. */
function rulesetView(deps: EventsDeps, scope: Scope): string | null {
  const ruleset = rulesetOf(deps, scope);
  return ruleset === null ? null : JSON.stringify({ ruleset });
}

/**
 * The world's ruleset by its parts (`ruleset:index`, plan 3.2 §6.6): each part of the ruleset as the chat plays it, which is what
 * `ruleset_read` reads a part of and `world_query` gives whole at `ruleset`, with how many entries it holds and its size in tokens
 * at the chat's characters to a token, laid out by the part `ruleset-index`. Null where there is no such turn or world, or the
 * layout is off.
 */
async function rulesetIndexView(r: Reading): Promise<string | null> {
  const layout = await r.guidance().part(PARTS.rulesetIndex);
  const at = layout?.format === "template" ? await r.deps.store.afar(() => worldAt(r.deps, r.scope)) : null;
  if (layout?.format !== "template" || at === null) return null;
  const ruleset = rulesetPlayed(r.deps.store.env.registry, at.doc, at.state.world);
  const settings = await turnSettings(r.deps.files, r.scope, r.deps.log);
  const count = tokenCount(settings.charsPerToken);
  const parts = rulesetParts(ruleset, count);
  if (parts.length === 0) return nothing(layout);
  return layout.render({ parts, tokens: count(JSON.stringify({ ruleset })) }).text.trim();
}

/**
 * The scene digest (`story:scene-digest`, plan 3.2 §6.6): the scene before, by the summary the record holds, and this scene's beats
 * for the messages before the part of it an agent is handed (`chat:history[scene-window]`, from the first message its prompt's window
 * kept); laid out by the part `scene-digest`, with nothing in it, its part for nothing. Null where the layout is off.
 */
async function sceneDigestView(r: Reading): Promise<string | null> {
  const layout = await r.guidance().part(PARTS.sceneDigest);

  if (layout?.format !== "template") return null;
  const { user, chat } = r.scope;
  const turn = r.scope.turn ?? null;
  const kept = r.deps.kept(user, chat, turn);
  const { text } = await r.deps.store.afar(() => {
    const shownFrom = namedStretches(r.deps.store, user, chat, turn, kept)[SCENE_WINDOW]?.from ?? null;
    return sceneDigest({ store: r.deps.store, user, chat, turn, layout, shownFrom });
  });
  return text !== "" ? text : nothing(layout);
}


/**
 * The drawn layer of the map the player's character stands on (`map:drawn`), at the scope's turn or the chat's head: what the Author's
 * opening block gives once a session (plan §10.2). Where the chat has no world, or no map is drawn where he stands, the map layout's
 * words for that; null only where the layout has none.
 */
async function drawnMap(deps: EventsDeps, scope: Scope): Promise<string | null> {
  const settings = await turnSettings(deps.files, scope, deps.log);
  const wording = await mapWording(guidanceTexts(deps.files, scope, deps.log));
  const map = mapView(wording, settings.map);
  return (await deps.store.afar(() => drawnLayer(deps.store, scope, map)))?.text ?? noMapWords(wording) ?? null;
}

/** A turn's reply as saved, by its latest run that wrote into the chat; null before it has gone out. */
function savedReply(deps: EventsDeps, user: string, turn: string): string | null {
  const run = deps.runs.ofTurn(user, turn).findLast((r) => r.kind !== "settle");
  return run === undefined || run.released === null ? null : (run.saved ?? run.base + run.reply);
}

/** What one call for an agent's views reads once, whichever views it names. */
interface Reading {
  startFromDefinition?: boolean;
  deps: EventsDeps;
  scope: Scope;
  guidance(): Guidance;
  /** The world state, compiled once for each of with and without maps. */
  world(maps: boolean): Promise<Compiled | null>;
  /** Whether a name in the call asks for the scene with its maps: what is due is read from that same compilation. */
  maps: boolean;
}

/** The Cast page press views: `cast:prepare` (understudy preparation) and `cast:known` / `cast:known(<names>)` (keeper knowledge review). */
const CAST_PREPARE_VIEW = "cast:prepare";
const CAST_KNOWN_VIEW = /^cast:known(?:\(([^)]*)\))?$/;

/** Renders `cast:prepare`: who the user's character is (base/persona) + the player's own messages newest-first as lines by name. */
async function castPrepareView(deps: EventsDeps, scope: Scope, agent: AgentRef): Promise<string> {
  const lines = await deps.store.afar(() => {
    const u = deps.store.user(scope.user);
    const chats = u.chat(scope.chat) !== null ? chatLine(u, scope.chat) : [scope.chat];
    const chars = charactersOf(deps.store.db, scope.user, chats);
    const userChar =
      (agent.plays !== undefined ? findCharacter(deps.store.db, scope.user, chats, agent.plays) : null) ??
      chars.find((c) => isUserCharacter(deps.store, scope.user, scope.chat, c)) ??
      null;
    const out: string[] = [];
    if (userChar !== null) {
      out.push(`# ${userChar.name} [${userChar.id}]`);
      const base = baseOf(deps.store.db, scope.user, userChar.id, scope.chat);
      for (const [part, ver] of base) {
        if (ver.text.trim() !== "") out.push(`## ${part}\n${ver.text.trim()}`);
      }
    }
    return out;
  });
  const messages = (await deps.playerMessages?.(scope).catch(() => [])) ?? [];
  if (messages.length > 0) {
    lines.push("## Player messages (newest first)");
    for (const m of [...messages].reverse()) {
      const firstLine = m.text.replace(/\s+/g, " ").trim();
      const snippet = firstLine.length > 180 ? `${firstLine.slice(0, 179)}…` : firstLine;
      lines.push(`- message ${m.message}: ${snippet} (\`chat_read\` at ${m.message})`);
    }
  }
  return lines.join("\n\n");
}

/** Renders `cast:known` or `cast:known(<names>)`: one person at a time, each recorded knowledge statement by id. */
function castKnownView(deps: EventsDeps, scope: Scope, rawNames: string | undefined): string {
  const u = deps.store.user(scope.user);
  if (u.chat(scope.chat) === null) return "";
  const chats = chatLine(u, scope.chat);
  const record = CastRecord.read(deps.store, scope.user, castAt(u, scope.chat, scope.turn ?? null));
  const requested = (rawNames ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const targets =
    requested.length === 0
      ? charactersOf(deps.store.db, scope.user, chats)
      : requested
          .map((name) => findCharacter(deps.store.db, scope.user, chats, name))
          .filter((c): c is NonNullable<typeof c> => c !== null);
  const seen = new Set<string>();
  const sections: string[] = [];
  for (const c of targets) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const known = record.of(c.id, "knowledge");
    const items = known.map((k) => `- [${k.id}] ${typeof k.fields.text === "string" ? k.fields.text : JSON.stringify(k.fields)}`);
    sections.push(`## ${c.name} [${c.id}]\n${items.length > 0 ? items.join("\n") : "- (no recorded knowledge)"}`);
  }
  return sections.join("\n\n");
}

/** The text of the turn's own view that `ref` names, null when nothing lays it out; undefined for a name that is none of the turn's own. */
async function turnView(r: Reading, ref: string, agent: AgentRef, moment: AttachMoment): Promise<string | null | undefined> {
  if (ref === CAST_PREPARE_VIEW) return await castPrepareView(r.deps, r.scope, agent);
  const knownMatch = CAST_KNOWN_VIEW.exec(ref);
  if (knownMatch !== null) return await r.deps.store.afar(() => castKnownView(r.deps, r.scope, knownMatch[1]));
  switch (ref) {
    case VIEWS.start:
      return (await r.deps.turnStart?.(r.scope, agent, moment, r.guidance(), r.startFromDefinition)) ?? null;
    case VIEWS.storyBrief: {
      const layout = await r.guidance().part(PARTS.storyBrief);
      if (layout?.format !== "template") return null;
      const { text } = await r.deps.store.afar(() => {
        const onStage = stageAt(r.deps.store, r.scope.user, r.scope.chat, r.scope.turn ?? null)?.who;
        return storyBrief({ store: r.deps.store, user: r.scope.user, chat: r.scope.chat, turn: r.scope.turn ?? null, ...(onStage !== undefined ? { stage: onStage } : {}), layout });
      });
      return text !== "" ? text : nothing(layout);
    }
    case VIEWS.sceneDigest:
      return await sceneDigestView(r);
    case VIEWS.due:
      return await dueView(r, agent);
    case VIEWS.books: {
      return await r.deps.store.afar(() => {
        const at = worldAt(r.deps, r.scope);
        if (at === null) return null;
        const ctx = r.deps.store.env.registry.context(at.doc, at.state.world);
        const findings = bookFindingsOf(ctx);
        if (findings.wrongAccountCharges.length === 0 && findings.outsidePayers.length === 0) return "";
        const nameOf = (id: string): string => own(at.state.world.entities, id)?.name ?? id;
        const money = (cents: number): string => formatMoney(Math.abs(cents), at.doc.currency);
        const lines: string[] = [];
        for (const c of findings.wrongAccountCharges) {
          lines.push(`- [${c.id}] ${nameOf(c.payer)} paid ${money(c.cents)} (${c.memo || "charge"}) from ${nameOf(c.account)} (${c.owner ? `${nameOf(c.owner)}'s` : "another's"} account) — check with money_move`);
        }
        for (const o of findings.outsidePayers) {
          lines.push(`- ${nameOf(o.party)} paid ${money(o.cents)} (${o.memo || "payment"}) from outside accounts (no accounts kept yet — use fill_in_detail)`);
        }
        return lines.join("\n");
      });
    }
    case VIEWS.ruleset:
      return await r.deps.store.afar(() => rulesetView(r.deps, r.scope));
    case VIEWS.rulesetIndex:
      return await rulesetIndexView(r);
    case VIEWS.reply: {
      // An agent of no turn has no turn's reply to be given.
      const { turn } = r.scope;
      const layout = turn === undefined ? undefined : await r.guidance().part(PARTS.turnReply);
      if (turn === undefined || layout?.format !== "template") return null;
      const reply = savedReply(r.deps, r.scope.user, turn);
      return reply === null ? nothing(layout) : layout.render({ reply }).text.trim();
    }
    case VIEWS.result:
      return await turnResult(r);
    case VIEWS.mapDrawn:
      return await drawnMap(r.deps, r.scope);
  }
  const owedLane = parseTurnOwedView(ref);
  if (owedLane !== null) return (await r.deps.turnOwed?.(r.scope, agent, owedLane, moment, r.guidance())) ?? null;
  const staged = parseTurnStagedView(ref);
  if (staged !== null) return (await r.deps.turnStaged?.(r.scope, staged.turn ?? r.scope.turn, r.guidance())) ?? null;
  const replyPart = parseReplyPartView(ref);
  if (replyPart !== null) return (await r.deps.replyPart?.(r.scope, agent, replyPart.part, moment, r.guidance())) ?? null;
  const castBeat = parseCastBeatView(ref);
  if (castBeat !== null) return (await r.deps.castBeat?.(r.scope, agent, castBeat.beat, moment, r.guidance())) ?? null;
  const halted = TURN_HALTED_ITEM.exec(ref)?.[1];
  if (halted !== undefined) return (await r.deps.haltedItem?.(r.scope, halted)) ?? null;
  const spotMatch = WORLD_SPOT.exec(ref);
  if (spotMatch !== null) {
    const targets =
      spotMatch[1] === undefined
        ? []
        : spotMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== "");
    if (spotMatch[1] !== undefined && targets.length === 0) return null;
    const block = await compiledSpot(r.deps, r.scope, r.guidance(), targets, {
      head: true,
      ...(r.deps.spotOf !== undefined ? { spotOf: r.deps.spotOf } : {}),
    });
    return block === null ? null : block.text;
  }
  const promisesMatch = WORLD_PROMISES.exec(ref);
  if (promisesMatch !== null) {
    const where =
      promisesMatch[1] === undefined
        ? []
        : promisesMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== "");
    return await compiledPromises(r.deps, r.scope, r.guidance(), where, {
      head: true,
      ...(r.deps.spotOf !== undefined ? { spotOf: r.deps.spotOf } : {}),
    });
  }
  const promiseOneMatch = WORLD_PROMISE_ONE.exec(ref);
  if (promiseOneMatch?.[1] !== undefined) {
    return (await r.deps.promiseContext?.(r.scope, promiseOneMatch[1].trim())) ?? null;
  }
  const buildFurtherMatch = WORLD_BUILD_FURTHER.exec(ref);
  if (buildFurtherMatch?.[1] !== undefined) {
    return (await r.deps.buildFurtherContext?.(r.scope, buildFurtherMatch[1].trim())) ?? null;
  }
  const scene = sceneOf(ref);
  return scene === null ? undefined : sectionOf(await r.world(scene.maps), "horizon");
}

/**
 * The turn's result (plan §10.4 step 5): the beats it opened in the story record, in order, and its staged changes in both lanes, each
 * lane's in the order recorded, a change that was not applied marked so; laid out by the part `turn-result`, with nothing yet, its part
 * for nothing. Null for an agent of no turn, or where the part is off.
 */
async function turnResult(r: Reading): Promise<string | null> {
  const { turn, user, chat } = r.scope;
  const layout = turn === undefined ? undefined : await r.guidance().part(PARTS.turnResult);
  if (turn === undefined || layout?.format !== "template") return null;
  const { store } = r.deps;
  return await store.afar(() => {
    const record = StoryRecord.read(store, user, storyAt(store.user(user), chat, turn));
    const beats = record.of("beat").flatMap((beat) => (beat.opened === turn && typeof beat.fields.text === "string" ? [{ text: beat.fields.text }] : []));
    const changes = store.user(user).changes(turn);
    const lane = (of: Lane) => changes.filter((c) => c.lane === of).map((c) => ({ op: c.op, value: JSON.stringify(c.value), ...(c.applied ? {} : { refused: true }) }));
    const [engine, story] = [lane("engine"), lane("story")];
    if (beats.length === 0 && engine.length === 0 && story.length === 0) return nothing(layout);
    return layout.render({ beats, engine, story }).text.trim();
  });
}

/**
 * The lore a character's agent may know as its own (`index:known-to-self`). The lore gives nothing at all for an agent that plays no
 * person of the chat's world, to whom nothing is bound either: that agent is told so in the lore's own line for none. An ensemble's agent
 * is given each member's under the member's name, in its definition's wording, and never what its `plays` would name as a character.
 */
async function knownView(deps: EventsDeps, scope: Scope, agent: AgentRef, guidance: Guidance): Promise<string> {
  if (playsGroup(agent)) {
    const group = await deps.store.afar(() => groupOf(deps, scope, agent));
    const allowed = !group ? [] : agent.job === undefined ? group.members : await jobMembers(deps, scope, group, agent.job);
    const members = allowed.map((m) => ({ id: m.character.id, name: m.character.name }));
    return await loreKnownBlock(deps.loreIndex, scope, agent, loadGuidance(deps.files, scope).as(agent.definition), members);
  }
  if (await deps.store.afar(() => obsoletePersonal(deps.store, scope, agent))) return "";
  const text = await loreKnownBlock(deps.loreIndex, scope, agent, guidance);
  if (text !== "" || (agent.plays !== undefined && (await deps.loreIndex.knownTo(scope, agent.plays)) !== null)) return text;
  return (await loreLines(guidance))?.line("known_none") ?? "";
}

/** `cast:<name>(base, mind, …)`: views of a character by its name; `cast:self(…)`: of the character the agent plays; `cast:members(…)`: of the members of the group an ensemble's agent plays. */
const CAST_NAMED = /^cast:([^()]+)\((.*)\)$/;
/** The name `cast:` takes for the character the agent plays. */
const SELF = "self";
/** The name `cast:` takes, for an ensemble's agent, for the members of its group (plan 3.2.2 §2.1.6), laid out by `CAST_MEMBERS`. */
const MEMBERS = "members";
/** The part that lays out `cast:members(…)`. */
const CAST_MEMBERS = "cast-members";
/** The sizes of a character's own start where its agent holds no `self_read` to open what a start holds back: none, so every view is whole, as before there were sizes. */
const WHOLE_START = { newlyPerceivedTokens: null, mindTokens: null, importedTokens: null, foldTokens: null } as const;

/**
 * Whether two words for a character (an id, as RPH's `AgentRef.plays` gives it for a standing session, or a name, as an agent wrote it)
 * name the same character of the chat's line: by the cast's own lookup where it holds either, and by name where it holds neither.
 */
function sameCharacter(deps: EventsDeps, scope: Scope, a: string, b: string): boolean {
  if (a.trim() === b.trim() || a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  if (scope.chat === undefined) return false;
  const chats = chatLine(deps.store.user(scope.user), scope.chat);
  const one = findCharacter(deps.store.db, scope.user, chats, a);
  return one !== null && one.id === findCharacter(deps.store.db, scope.user, chats, b)?.id;
}

/** The group whose key or name `plays` is, at the scope's reading (a job's own writes read at once); null where no casting there names it. */
function groupNamed(deps: EventsDeps, scope: Scope, plays: string, job?: string): Group | null {
  return scope.chat === undefined ? null : groupAt(deps.store, scope.user, scope.chat, scope.turn ?? null, plays, job ?? null);
}

/** The group an ensemble's agent plays; null for any other agent. */
function groupOf(deps: EventsDeps, scope: Scope, agent: AgentRef): Group | null {
  return playsGroup(agent) && agent.plays !== undefined ? groupNamed(deps, scope, agent.plays, agent.job) : null;
}

/**
 * Whether a name is its own to hold for whom an agent plays (plan §7, §9.4): a character's own views of the cast (`cast:self(…)`, or
 * `cast:` by its own name or id) and the lore bound as known to it; an ensemble's, its members' views (`cast:members(…)`, or `cast:` by a
 * member's name or id) and the lore known to them, and never what its `plays` would name as a character. What an agent that plays someone
 * names in a call of its own is handed on only where this holds (RPH's `AttachMoment.handedBy`): the scene as the world state has it, the
 * story record, the ruleset, the chat's lore to index and another character's record are the omniscient side's, which a character's
 * agent is given by the Author or not at all. RPH tells whom the caller of a delegate plays and not its definition: words that name a
 * character and a group alike hold only what both would hold. Those on stage (`cast:stage(…)`, the cast area's) are never a character's
 * own, whatever a character is named.
 */
export function ownTo(deps: EventsDeps, scope: Scope, holder: { plays: string; definition?: string; job?: string }, ref: string): boolean {
  if (obsoletePersonal(deps.store, scope, holder)) return false;
  if (ref === LORE_KNOWN) return true;
  const named = CAST_NAMED.exec(ref)?.[1]?.trim();
  if (named === undefined || named === "stage" || named === "beat") return false;
  const asCharacter = (): boolean => named === SELF || sameCharacter(deps, scope, named, holder.plays);
  const group = holder.definition === undefined || playsGroup({ definition: holder.definition }) ? groupNamed(deps, scope, holder.plays, holder.job) : null;
  const asGroup = group !== null && (named === MEMBERS || memberNamed(group, named) !== null);
  if (holder.definition !== undefined) return playsGroup({ definition: holder.definition }) ? asGroup : asCharacter();
  if (group === null) return asCharacter();
  const character = scope.chat !== undefined && findCharacter(deps.store.db, scope.user, chatLine(deps.store.user(scope.user), scope.chat), holder.plays) !== null;
  return character ? asGroup && asCharacter() : asGroup;
}

/**
 * The characters whose perceptions not yet taken in the names give by a view of their own, each as written (`self` for the one the agent
 * plays): what reached them since their session last worked (`perceived-since`), or what waits as work (`take-in`). Their outline then
 * lists none of what they perceived, which that view gives.
 */
function perceivedApartOf(refs: readonly string[]): string[] {
  return refs.flatMap((ref) => {
    const said = CAST_NAMED.exec(ref);
    const named = said?.[1]?.trim();
    return named !== undefined && said?.[2] !== undefined && viewNames(said[2]).some((name) => PERCEPTIONS_APART.includes(name)) ? [named] : [];
  });
}

/** The cast view that gives what reached a character since its session last worked. */
const PERCEIVED_SINCE = "perceived-since";

/** The views that give a character's perceptions not yet taken in, beside which its outline lists none of them (plan 3.2 §6.2). */
const PERCEPTIONS_APART: readonly string[] = [PERCEIVED_SINCE, TAKE_IN_VIEW];

/**
 * Whether the view `ref` names gives what is new since the stretch a session goes on from: the company's views of what changed
 * (`SINCE_VIEWS`), and a cast view whose list holds `perceived-since`, alone or among others. What such a view gives is added to what the
 * session was handed under its name before and never takes its place (`ContextBlock.adds`); every other view says how things stand, and
 * its newer copy stands for the one before.
 */
export function givesWhatIsNew(ref: string): boolean {
  if (isSinceView(ref)) return true;
  const list = CAST_NAMED.exec(ref)?.[2];
  return list !== undefined && viewNames(list).includes(PERCEIVED_SINCE);
}

/** A view as a block RPH hands an agent: marked as adding where it gives what is new since. */
function blockOf(name: string, text: string): ContextBlock {
  return { name, text, ...(givesWhatIsNew(name) ? { adds: true as const } : {}) };
}

/**
 * The cast's views that `ref` names of a character (by its name or id, or `self` for the one `agent` plays), each laid out by its part in
 * force for the chat, one after another; with nothing in any of them (the cast holds no record of the character yet), each one's part
 * for nothing, as for an agent of nobody given `cast:self(…)`. Null when the ref is not the cast's, or no part lays out a view it names.
 * A name among them that is not the cast's is left out.
 * Given to the agent that plays the character, they are its own start (plan 3.2 §6.4): laid out from what the character may know, with
 * the scenes its outline lays what it perceived out by read here, from the story record, and sized by the chat's settings where its
 * definition holds `self_read`, the call each line of what a start holds back names. A definition without it (one of the user's from
 * before there was one) is given every view whole, as before: nothing is held back that its agent could not open.
 * A standing session's stretch (`moment.stretch`) is given what reached the character since the stretch its work goes on from
 * (`perceived-since`, from its `since` and `sinceAt`); its first, and a run that is no stretch, everything not yet taken in. Where the
 * same call gives that view of the character, or what waits as work (`apart`, as `perceivedApartOf` finds them), its outline lists none of it again.
 */
async function castNamed(deps: EventsDeps, scope: Scope, agent: AgentRef, ref: string, moment: AttachMoment, apart: readonly string[] = []): Promise<string | null> {
  const said = CAST_NAMED.exec(ref);
  const named = said?.[1]?.trim();
  if (said?.[2] === undefined || named === undefined || named === "" || named === "beat") return null;
  const names = viewNames(said[2]);
  if (await deps.store.afar(() => obsoletePersonal(deps.store, scope, agent))) return null;
  const ensemble = playsGroup(agent);
  if (ensemble && named === MEMBERS) return await membersView(deps, scope, agent, names, moment, apart);
  // An ensemble's agent plays no one character: `self` names nobody for it, and the characters whose views are its own are its members.
  const character = named === SELF ? (ensemble ? undefined : agent.plays) : named;
  const group = ensemble ? await deps.store.afar(() => groupOf(deps, scope, agent)) : null;
  const plays = ensemble ? (group === null || character === undefined ? undefined : memberNamed(group, character)?.character.id) : agent.plays;
  if (ensemble && agent.job !== undefined) {
    if (!group || !plays || !(await jobMembers(deps, scope, group, agent.job)).some((m) => m.character.id === plays)) return null;
  }
  const itsOwn = agent.plays !== undefined && (await deps.store.afar(() => ownTo(deps, scope, { plays: agent.plays!, definition: agent.definition, ...(agent.job !== undefined ? { job: agent.job } : {}) }, ref)));
  const perceivedApart = names.includes("outline") && character !== undefined && apart.some((who) => {
    const of = who === SELF ? (ensemble ? undefined : agent.plays) : who === MEMBERS && ensemble ? plays : who;
    return of !== undefined && sameCharacter(deps, scope, of, character);
  });
  return await castText(deps, scope, agent, ensemble && plays !== undefined ? plays : character, names, moment, { itsOwn, plays, perceivedApart });
}

/**
 * The views `names` names of one character (undefined: nobody), laid out one after another by the parts in force, each in its agent's
 * definition's wording where they are its own (`itsOwn`), else the general one; with nothing in any of them, each one's part for nothing.
 * `plays` is the character the agent plays in them, by id or name (for an ensemble's agent, the member they are of): where that is the
 * character the views are of, they are its own start (`castViews`' `own`).
 */
async function castText(deps: EventsDeps, scope: Scope, agent: AgentRef, character: string | undefined, names: readonly string[], moment: AttachMoment, of: { itsOwn: boolean; plays: string | undefined; perceivedApart: boolean; name?: string }): Promise<string | null> {
  // A character's own views are laid out as its agent's definition words them (`.prompts/<definition>/cast-base.md`, …); anyone else's in the general wording.
  const guidance = of.itsOwn ? loadGuidance(deps.files, scope).as(agent.definition) : loadGuidance(deps.files, scope);
  const [layouts, settings, plan] = await Promise.all([castLayouts(guidance, names), turnSettings(deps.files, scope, deps.log), names.includes(TAKE_IN_VIEW) ? guidance.part(TAKE_IN_PART) : undefined]);
  // What is laid out for nothing, each name by its own part: what waits as work by the take-in's.
  const none = (fields: Fields): string | null => {
    const words = names.flatMap((name) => {
      const layout = name === TAKE_IN_VIEW ? (plan?.format === "template" ? plan : undefined) : layouts[name as keyof typeof layouts];
      return layout === undefined ? [] : [nothing(layout, fields)];
    });
    return words.length === 0 ? null : words.filter((w) => w !== "").join("\n\n");
  };
  if (character === undefined) return none({});
  const turn = scope.turn ?? null;
  const { stage, cues } = await deps.store.afar(() => {
    const st = stageAt(deps.store, scope.user, scope.chat, turn);
    return {
      stage: st,
      cues: [...new Set([...(st === null ? [] : stageCues(st)), ...namedIn(deps.store, scope.user, scope.chat, turn, [moment.task, moment.message ?? ""])])],
    };
  });
  const read = { store: deps.store, user: scope.user, chat: scope.chat, turn, job: agent.job ?? null, character, tokens: tokenCount(settings.charsPerToken), settings: settings.cast };
  const { stretch } = moment;
  const views = await castViews(names, {
    ...read,
    present: stage?.who ?? [],
    // What comes to mind is cued by who and what is really there (R-144): the stage's place and things, and what the moment the lead handed the agent names.
    cues,
    sources: deps.sources,
    ...(deps.search !== undefined ? { search: deps.search } : {}),
    layouts,
    // Given to the agent that plays the character, the views are its own start: made from what the character may know, and sized by the chat's settings where it can open what they hold back.
    ...(of.plays !== undefined ? { own: { plays: of.plays, ...((await deps.tools(scope, agent.definition)).includes(SELF_READ.name) ? { ...settings.castStart, foldTokens: settings.worldState.foldTokens } : WHOLE_START) } } : {}),
    scenes: (turns) => deps.store.afar(() => scenesAcross(deps.store, scope.user, scope.chat, turn, turns)),
    ...(stretch?.since !== undefined ? { since: stretch.since } : {}),
    ...(stretch?.sinceAt !== undefined ? { sinceAt: stretch.sinceAt } : {}),
    ...(of.perceivedApart ? { perceivedApart: true } : {}),
  });
  // What waits to be taken in, as work, and the views that take an argument (`src/cast/take-in.ts`): each in its place among the names.
  const waiting = await deps.store.afar(() => takeInViews(names, read, { ...(plan?.format === "template" ? { plan } : {}), ...(layouts["unprocessed-perceptions"] !== undefined ? { perceptions: layouts["unprocessed-perceptions"] } : {}), ...(layouts.imported !== undefined ? { imported: layouts.imported } : {}) }));
  const texts = new Map<string, string>([...views, ...waiting].map((view) => [view.name, view.text]));
  const text = names
    .map((name) => texts.get(name) ?? "")
    .filter((text) => text.trim() !== "")
    .join("\n\n");
  return text !== "" ? text : none({ name: of.name ?? character });
}

/** The members of `group` the job `id` of its session is for (`groupJobMembers`); none where they cannot be known, which the log says. */
async function jobMembers(deps: EventsDeps, scope: Scope, group: Group, id: string): Promise<Member[]> {
  const members = await deps.jobMembers?.(scope, id, group) ?? [];
  if (members.length === 0) deps.log.warn("A job of a group's session names none of the group's members, so its views show no member.", { job: id, group: group.key });
  return members;
}

/**
 * `cast:members(<views>)` for an ensemble's agent (plan 3.2.2 §2.1.6), laid out by `cast-members`: each member it plays now (on stage, or
 * named in the moment it was handed; for a job, those selected at admission and still in the group) under the member's name, with the views asked, each made
 * from what that member alone may know and sized as a character's own start, worded as its definition words its own views; what the
 * member perceived since and who is with them read from the stretch's `since` and `sinceAt`, as a character's are (where the same call
 * gives that, their outline lists none of it).
 * Every other member in a line, where the views asked are those of what reached them or waits as work (`perceived-since`, `take-in`),
 * so that a definition that lists each view as an item of its own names them once: their name, their casting's line, and how many of
 * their perceptions wait. Null where the part is off.
 */
async function membersView(deps: EventsDeps, scope: Scope, agent: AgentRef, names: readonly string[], moment: AttachMoment, apart: readonly string[]): Promise<string | null> {
  const layout = await loadGuidance(deps.files, scope).as(agent.definition).part(CAST_MEMBERS);
  if (layout?.format !== "template") return null;
  const here = agent.plays === undefined ? null : await deps.store.afar(() => castHere(deps.store, scope.user, scope.chat, scope.turn ?? null, agent.job ?? null));
  const group = here === null || agent.plays === undefined ? undefined : groupsOn(here.record, here.characters).get(groupKey(agent.plays));
  if (here === null || group === undefined) return nothing(layout);
  const stage = await deps.store.afar(() => stageAt(deps.store, scope.user, scope.chat, scope.turn ?? null));
  // A job of the group's session is for its admitted members alone; a stretch of a turn plays those on stage and
  // those its moment names.
  const playing = agent.job === undefined ? membersInPlay(group, stage?.who ?? [], [moment.task, moment.message ?? ""]) : await jobMembers(deps, scope, group, agent.job);
  const perceivedApart = names.includes("outline") && apart.includes(MEMBERS);
  const shown: JsonObject[] = [];
  for (const m of playing) {
    const views = await castText(deps, scope, agent, m.character.id, names, moment, { itsOwn: true, plays: m.character.id, perceivedApart, name: m.character.name });
    shown.push({ name: m.character.name, ...(views !== null && views !== "" ? { views } : {}) });
  }
  const others = agent.job !== undefined || !names.some((name) => PERCEPTIONS_APART.includes(name)) ? [] : group.members.filter((m) => !playing.includes(m)).map((m): JsonObject => {
    const waiting = untakenPerceptions(here.record, m.character.id).length;
    return { name: m.character.name, ...(m.line !== null ? { line: m.line } : {}), ...(waiting > 0 ? { waiting, one: waiting === 1 } : {}) };
  });
  return layout.render({ group: group.name, ...(shown.length > 0 ? { members: { items: shown } } : {}), ...(others.length > 0 ? { others: { items: others } } : {}) }).text.trim();
}

/** The lore map view name requested by `co-writer` (`for: lore`) when standing leads omit legacy briefing blocks. */
const BRIEFING_LORE_MAP = "briefing:lore-map";

/**
 * Resolves `briefing:lore-map` on demand from the turn's cached `TurnLoreMap` snapshot (when present)
 * or from a live read of `loreIndex`, falling back to `LORE-INDEX.md` / indexed entries when no
 * prompt-activated entries exist.
 */
async function briefingLoreMapView(deps: EventsDeps, scope: Scope, guidance: Guidance): Promise<string> {
  const mapPart = await guidance.part(PARTS.loreMap);
  const linesPart = await loreLines(guidance);
  const cached = scope.turn !== undefined ? (deps.loreMapSnapshot?.(scope.user, scope.turn) ?? null) : null;
  const settings = await turnSettings(deps.files, scope, deps.log);
  const tokens = tokenCount(settings.charsPerToken);
  const map: TurnLoreMap | null =
    cached ??
    (scope.turn !== undefined
      ? await deps.loreIndex.loreMap({
          user: scope.user,
          chat: scope.chat,
          turn: scope.turn,
          messages: [],
          texts: async () => new Map(),
          tokens,
        })
      : null);
  if (map !== null && mapPart?.format === "template") {
    const rendered = mapPart.render({ ...loreMapFields(map, linesPart) }).text.trim();
    if (rendered !== "") return rendered;
  }
  const indexFile = await deps.files.read(scope, "LORE-INDEX.md").catch(() => undefined);
  if (indexFile?.status === "read" && indexFile.text.trim() !== "") return indexFile.text.trim();
  const entries = await deps.loreIndex.entries({ user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) }).catch(() => []);
  if (entries.length > 0 && mapPart?.format === "template") {
    const catalogMap = {
      inPrompt: [],
      changed: [],
      world: entries.map((e) => ({
        id: e.id,
        title: e.title,
        ...(e.kind !== null ? { kind: e.kind } : {}),
        ...(e.line !== null ? { line: e.line } : {}),
        ...(e.indexed ? {} : e.stale ? { stale: true as const } : { keys: e.keys }),
        tokens: tokens(e.text),
      })),
      bound: [],
      leftOut: 0,
      notIndexed: entries.filter((e) => !e.indexed).length,
    };
    const rendered = mapPart.render({ ...loreMapFields(catalogMap, linesPart) }).text.trim();
    if (rendered !== "") return rendered;
  }
  return "";
}

/**
 * The lore's views by name, worded by its lines in force: the next batch (`index:batch`), a job's plan (`index:plan`) and a batch of it
 * by number (`index:batch(2)`), each held for the job `holder` runs in, none for a preview; what the agent's character may know of
 * the lore (`index:known-to-self`); and the chat's live lore map (`briefing:lore-map`). Undefined for any other name.
 */
async function loreView(deps: EventsDeps, scope: Scope, agent: AgentRef, ref: string, holder: AgentRef | undefined, guidance: () => Guidance): Promise<string | null | undefined> {
  if (ref === BRIEFING_LORE_MAP) return await briefingLoreMapView(deps, scope, guidance());
  if (ref === LORE_BATCH) return await loreBatchBlock(deps.loreIndex, scope, guidance(), holder);
  if (ref === LORE_PLAN) return await lorePlanBlock(deps.loreIndex, scope, guidance(), tokenCount((await turnSettings(deps.files, scope, deps.log)).charsPerToken), holder);
  const n = loreBatchNumber(ref);
  if (n !== undefined) return await loreNumberedBlock(deps.loreIndex, scope, guidance(), n, holder);
  if (ref === LORE_KNOWN) return await knownView(deps, scope, agent, guidance());
  return undefined;
}

/**
 * What RPE gives by each name an agent is given, at the scope, from its own spaces in the order the header says: the text, or null for a
 * name none of them gives. A name whose view cannot be read is logged and given null.
 */
export async function givenViews(deps: EventsDeps, scope: Scope, agent: AgentRef, refs: readonly string[], moment: AttachMoment, startFromDefinition = false): Promise<{ ref: string; text: string | null }[]> {
  let guidance: Guidance | undefined;
  const inForce = (): Guidance => (guidance ??= loadGuidance(deps.files, scope));
  const compiled = new Map<boolean, Promise<Compiled | null>>();
  const reading: Reading = {
    startFromDefinition,
    deps,
    scope,
    guidance: inForce,
    world: (maps) => {
      const world = compiled.get(maps) ?? compiledWorld(deps, scope, inForce(), maps, { head: true });
      compiled.set(maps, world);
      return world;
    },
    maps: refs.some((ref) => sceneOf(ref)?.maps === true),
  };
  const out: { ref: string; text: string | null }[] = [];
  const apart = perceivedApartOf(refs);
  for (const ref of refs) {
    try {
      // A preview hands nothing over, so the batch or plan it measures is held for nobody (plan 3.2 §6.3).
      const holder = moment.preview === true ? undefined : agent;
      const mine = (await loreView(deps, scope, agent, ref, holder, inForce)) ?? (await turnView(reading, ref, agent, moment));
      out.push({ ref, text: mine !== undefined ? mine : ((await deps.views?.(scope, agent, ref, moment)) ?? (await castNamed(deps, scope, agent, ref, moment, apart))) });
    } catch (error) {
      deps.log.warn("What an agent was to be given by name could not be read.", { agent: agent.id, ref, error: error instanceof Error ? error.message : String(error) });
      out.push({ ref, text: null });
    }
  }
  return out;
}

/** One thing told, kept with its turn. */
export interface Told {
  kind: string;
  body: unknown;
  at: number;
}

/** What else RPH told of a turn (`turn_told`): suggestions, attachments asked for, drops, the release and the end. */
export function toldOf(db: Database, user: string, turn: string): Told[] {
  if (db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'turn_told'").get()?.n !== 1) return [];
  return db
    .query<{ kind: string; body: string; at: number }, [string, string]>("SELECT kind, body, at FROM turn_told WHERE user = ? AND turn = ? ORDER BY id")
    .all(user, turn)
    .map((r) => ({ kind: r.kind, body: JSON.parse(r.body) as unknown, at: r.at }));
}

/** The tables of App. B that each hold one kind of told item, by the kind RPE tells it as. */
const TOLD_TABLES = { consent: "consent", "gap-check": "gap_check", rule: "rule_firing" } as const;

/** One consent, gap check or rule fired as kept: whole as RPH gave it, with the turn it was told in, or the job of the user's it belongs to. */
export interface ToldRow<T> {
  body: T;
  turn: string | null;
  job: string | null;
  at: number;
}

/** A turn's, or a user's job's, consents, gap checks or rules fired, in the order they were told. */
export function toldRows<K extends keyof typeof TOLD_TABLES>(db: Database, user: string, kind: K, of: { turn: string } | { job: string }): ToldRow<K extends "consent" ? ConsentGrant : K extends "gap-check" ? GapCheck : RuleFiring>[] {
  const [column, id] = "turn" in of ? ["turn", of.turn] : ["job", of.job];
  return db
    .query<{ body: string; turn: string | null; job: string | null; at: number }, [string, string]>(`SELECT body, turn, job, at FROM ${TOLD_TABLES[kind]} WHERE user = ? AND ${column} = ? ORDER BY seq`)
    .all(user, id)
    .map((r) => ({ body: JSON.parse(r.body), turn: r.turn, job: r.job, at: r.at }));
}

export function turnEvents(deps: EventsDeps): TurnEvents {
  const turnOf = (scope: Scope): string => {
    if (scope.turn === undefined) throw new Error("RPH told RPE of a turn's work with no turn named.");
    return scope.turn;
  };
  /** Keeps what RPH told of a turn, with it; the row's id, or null for a scope of no turn (a job of no chat among them), which has nowhere to keep it. */
  const tell = async (scope: RunScope, kind: string, body: unknown): Promise<number | null> => {
    if (scope.turn === undefined) return null;
    const { turn } = scope;
    return await deps.writes.run((db) => Number(db.run("INSERT INTO turn_told (user, turn, kind, body, at) VALUES (?, ?, ?, ?, ?)", [scope.user, turn, kind, JSON.stringify(body), deps.now()]).lastInsertRowid), "keeping what RPH told of a turn");
  };
  /**
   * A consent, a gap check or a rule fired, a row of its own table (App. B): with its turn, or, told of a call in a job the user started
   * (no turn, the agent's `job` set), with that job (R-27). One told with neither, or in a job of no chat, has nowhere to be kept; its
   * trace holds it.
   */
  const keep = async (scope: RunScope, kind: keyof typeof TOLD_TABLES, agent: AgentRef, name: string, body: ConsentGrant | GapCheck | RuleFiring): Promise<void> => {
    const turn = scope.turn ?? null;
    const job = agent.job ?? null;
    const { chat } = scope;
    if (chat === undefined || (turn === null && job === null)) return;
    const named = kind === "rule" ? "rule" : "id, topic";
    const values = kind === "rule" ? [name] : [(body as ConsentGrant | GapCheck).id, name];
    await deps.writes.run(
      (db) =>
        db.run(`INSERT INTO ${TOLD_TABLES[kind]} (user, chat, turn, job, ${named}, body, at) VALUES (?, ?, ?, ?, ${values.map(() => "?").join(", ")}, ?, ?)`, [scope.user, chat, turn, job, ...values, JSON.stringify(body), deps.now()]),
      "keeping what RPH told of a turn",
    );
  };
  return {
    async intent(scope, text) {
      const turn = turnOf(scope);
      const turns = deps.store.user(scope.user);
      // A continue's intent record is its run's (R-192 (e)), kept with the run whenever it comes; its held turn's own row too while that
      // turn has joined none, so a held turn tied as a turn of its own shows it. One that comes after the join is never written over
      // the extended turn's.
      const continued = deps.runs.byHeld(scope.user, turn);
      await deps.writes.run((db) => {
        if (continued !== null) deps.runs.keepIntent(db, continued, text);
        if (continued === null || turns.turn(turn)?.joined === null) turns.updateTurn(turn, { intent: text });
      }, "keeping the intent record");
    },
    async attachments(at, agent, refs, moment) {
      // A preview started nobody: what it would hand over is measured and nothing of it is kept as given. A start's purpose is kept with it, in the moment.
      if (moment.preview !== true) await tell(at, "attachments", { agent, refs, moment });
      if (moment.preview !== true && at.turn !== undefined && moment.reply !== undefined) {
        deps.noteTellingWriter?.(at.user, at.turn, agent);
        deps.notePartBeats?.(at.user, at.turn, moment.reply.part, moment.reply.beats);
      }
      // RPE's own views are a chat's: a job of no chat is given only what a host's view gives by name (Build's, for its model jobs).
      if (at.chat === undefined) {
        const given: ContextBlock[] = [];
        for (const { ref, own } of refs) {
          if (own) continue;
          try {
            const text = (await deps.views?.(at, agent, ref, moment)) ?? null;
            if (text !== null) given.push(blockOf(ref, text));
          } catch (error) {
            deps.log.warn("What a job of no chat was to be given by name could not be read.", { agent: agent.id, ref, error: error instanceof Error ? error.message : String(error) });
          }
        }
        return given;
      }
      // A view RPE gives is given even with nothing in it, in its file's words for that. Every name none of RPE's spaces gives is left
      // out, and RPH says so. What cannot be read leaves out its name alone. A name the call of an agent that plays a character added
      // is given only where it is that character's own to hold (`ownTo`): the rest is left out as a name nothing gives.
      const { handedBy } = moment;
      const asked =
        handedBy === undefined
          ? refs.flatMap(({ ref, own }) => (own ? [] : [ref]))
          : await deps.store.afar(() => refs.flatMap(({ ref, own, from }) => (own || (from === "delegate" && !ownTo(deps, at, { plays: handedBy }, ref)) ? [] : [ref])));
      const start = refs.filter(item => item.ref === TURN_START_VIEW);
      const fromDefinition = !moment.preview && start.length === 1 && start[0]?.from === "definition" && !start[0].own;
      const given = await givenViews(deps, at, agent, asked, moment, fromDefinition);
      const blocks = given.flatMap(({ ref, text }) => (text === null ? [] : [blockOf(ref, text)]));
      if (canonicalDefinitionName(agent.definition) === "co-writer" && deps.coWriterObjections !== undefined) {
        const objText = await deps.coWriterObjections(at, moment.preview === true).catch(() => null);
        if (objText !== null && objText.trim() !== "") {
          blocks.push({ name: "cast:objections", text: objText.trim(), adds: true });
        }
      }
      return blocks;
    },
    consent: (scope, grant) => keep(scope, "consent", grant.by, grant.topic, grant),
    gapCheck: (scope, check) => keep(scope, "gap-check", check.by, check.topic, check),
    async dropStaged(scope, agent) {
      // A job of no chat stages nothing in the store: there is nothing of it to take back.
      if (scope.chat === undefined) return;
      const turn = turnOf(scope);
      await deps.writes.run(() => {
        deps.store.user(scope.user).dropStaged(turn, agent.id);
      }, "dropping a sub-agent's staged changes");
      // The notes queue writes of their own, so they are taken back after the block above, never inside it.
      await deps.notes.drop(scope.user, scope.chat, turn, agent.id);
      await tell(scope, "dropped", { agent });
    },
    ruleFired: (scope, firing) => keep(scope, "rule", firing.agent, firing.rule, firing),
    async suggestion(scope, agent, suggestion) {
      await tell(scope, "suggestion", { agent, suggestion });
      // A file's is kept by the tree, under its own id, unless the chat's open ones are at their most; one of lore by the lore, as a
      // proposal for his approval, under its own.
      const filed = await deps.suggestions.file(scope, agent, suggestion);
      if (filed !== null) return filed.kept ? { kept: true, id: String(filed.id) } : filed;
      const proposal = await deps.proposals().suggested(scope, agent, suggestion);
      return proposal === null ? { kept: false, openMost: 0 } : { kept: true, id: `lore-${proposal.id}` };
    },
    // The run was marked released the moment its reply reached RPE's sink, which the harness finishes before it tells this.
    async released(scope, release) {
      await tell(scope, "released", release);
    },
    async picture(scope, picture) {
      await tell(scope, "picture", picture);
    },
    async ended(scope, outcome) {
      const turn = turnOf(scope);
      const run = deps.runs.running(scope.user, turn);
      if (run !== undefined) {
        run.status = outcome.status;
        run.ended = deps.now();
        run.usage = bestUsage(run.usage, outcome.usage);
        run.error = endedError(outcome, run.error);
      }
      await tell(scope, "ended", outcome);
    },
    // RPH keeps the job's record itself, through the store port's typed part (`kv.ts`): the one row of `job`. What is done here is the
    // store's record of its end, which places what it recorded, and the word to every page that follows his jobs.
    async job(scope, job) {
      const ended = job.ended !== undefined;
      if (ended) {
        try {
          await deps.writes.run(() => deps.store.user(scope.user).endJob(job.id), "recording a job's end");
        } catch (error) {
          deps.log.error("A job's end could not be recorded, so what it changed does not take effect.", { job: job.id, error: error instanceof Error ? error.message : String(error) });
          return;
        }
        // Told once, as it ends: a job that failed or hit a limit at warn, any other that did not end done at info; one that ended done, in no line above debug.
        const hit = job.limit;
        if (job.state !== "done" || hit !== undefined) {
          const why =
            job.state === "failed"
              ? "its agent could not go on; the harness's line with this job's id, just before this one, says why"
              : hit !== undefined
                ? hit.floor !== undefined
                  ? `too little was left under its limit ${hit.limit} per ${hit.per} for an answer: ${hit.max - hit.value} of ${hit.max}, under limits.minAnswerTokens (${hit.floor}), so its next call was not made`
                  : `it reached the limit ${hit.limit} per ${hit.per}: ${hit.value} against ${hit.max}`
                : job.state === "cancelled"
                  ? "it was cancelled"
                  : job.state === "off-path"
                    ? "its turn left the chat's path"
                    : job.state === "interrupted"
                      ? "RPE stopped while it ran"
                      : `it ended as ${job.state}`;
          const fields = { job: job.id, chat: scope.chat ?? null, turn: scope.turn ?? null, kind: job.check !== undefined ? "tag-check" : "job", agent: job.agent, state: job.state };
          if (job.state === "failed" || hit !== undefined) deps.log.warn(`A job ended ${hit !== undefined ? "at a limit" : job.state}: ${why}`, fields);
          else deps.log.info(`A job ended ${job.state}: ${why}`, fields);
        }
        // Owed work / delivery failure notice (`owed_failed` from `notices.md`, 4.58 (a), 4.69 (g)): keep what it recorded in force, leave the Promise/rest owed, and surface the notice.
        if (job.state === "failed" && (job.owed === true || job.for === "owed" || job.for === "deliver") && scope.chat !== undefined && scope.turn !== undefined) {
          const noticesPart = await loadGuidance(deps.files, { user: scope.user, chat: scope.chat, session: scope.session }).part(PARTS.notices).catch(() => undefined);
          const whyText = job.report?.trim() || "failed";
          const line = noticesPart?.format === "lines" ? noticesPart.line("owed_failed", { lane: job.key ?? job.agent, turn: scope.turn, why: whyText }) : undefined;
          await tell(scope, "owed_failed", { job: job.id, lane: job.key ?? job.agent, turn: scope.turn, why: whyText, ...(line !== undefined ? { text: line } : {}) });
          if (job.for === "deliver") {
            await deps.onDeliveryFailed?.(scope.user, scope.turn, job);
          }
        }
      }
      deps.jobTold(job);
      // What the lore handed the job that it never wrote is given back once it ended.
      if (ended) deps.loreIndex.release(job.id);
      if (!ended || scope.turn === undefined) return;
      await deps.jobEnded(scope.user, scope.chat, scope.turn).catch((error: unknown) => deps.log.error("The sessions of a job's scene could not be brought up to date.", { turn: scope.turn ?? null, error: error instanceof Error ? error.message : String(error) }));
    },
  };
}

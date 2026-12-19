// PLAN §3. Views requested by a company member, and the records shown on the Turn page.
import type { PgDb, PgQueryable } from "../app";
import { type Fields, type Guidance, loadGuidance, type TemplatePart } from "../app/guidance";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import type { FilesPort, JsonObject, Log } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, ConsentGrant, GapCheck, JobView, RuleFiring, RunScope, Scope } from "../app/host-contracts";
import { castViews, chatLine, findCharacter, type MemorySearch, type SourceReader, TAKE_IN_PART, TAKE_IN_VIEW, takeInViews, viewNames } from "../cast";
import { castAt } from "../cast/path";
import { castHere, type Group, groupAt, groupsOn, isUserCharacter, type JobMembers, memberNamed, membersInPlay, obsoletePersonal, playsGroup } from "../cast/ensemble";
import { baseOf, castingInForce, CastRecord, charactersOf, type Member } from "../cast/record";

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
import { type Runs } from "./runs";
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
  db: PgDb;
  writes: Writes;
  store: Store;
  runs: Runs;
  haltedItem?(scope: Scope, turn: string): Promise<string | null>;
  files: FilesPort;
  sources: SourceReader;
  search?: MemorySearch;
  loreIndex: LoreIndex;
  notes: TreeNotes;
  suggestions: TreeSuggestions;
  tools(scope: Scope, definition: string): Promise<readonly string[]>;
  proposals: () => Pick<LoreProposals, "suggested">;
  now(): number;
  jobEnded(user: string, chat: string, turn: string): Promise<void>;
  jobTold(job: JobView): void;
  jobMembers?: JobMembers;
  due: DueSource;
  views?: (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment) => Promise<string | null>;
  kept(user: string, chat: string, turn: string | null): Promise<string | null> | string | null;
  notePartBeats?(user: string, turn: string, part: string, beats: readonly string[] | undefined): void;
  noteTellingWriter?(user: string, turn: string, agent: AgentRef): void;
  turnStart?(scope: Scope, agent: AgentRef, moment: AttachMoment, guidance: Guidance, fromDefinition?: boolean): Promise<string | null>;
  turnOwed?(scope: Scope, agent: AgentRef, lane: "keeper" | "clerk" | "director", moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  turnStaged?(scope: Scope, turn: string | undefined, guidance: Guidance): Promise<string | null>;
  replyPart?(scope: Scope, agent: AgentRef, part: string | undefined, moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  castBeat?(scope: Scope, agent: AgentRef, beat: string | undefined, moment: AttachMoment, guidance: Guidance): Promise<string | null>;
  spotOf?(user: string, turn: string, key: string): Promise<string | null> | string | null;
  onDeliveryFailed?(user: string, turn: string, job: JobView): Promise<void> | void;
  promiseContext?(scope: Scope, ref: string): Promise<string | null>;
  buildFurtherContext?(scope: Scope, ref: string): Promise<string | null>;
  playerMessages?(scope: Scope): Promise<{ message: number; text: string }[]>;
  coWriterObjections?(scope: Scope, preview: boolean): Promise<string | null>;
  loreMapSnapshot?(user: string, turn: string): TurnLoreMap | null;
  log: Log;
}
const VIEWS = { storyBrief: "story:brief", sceneDigest: "story:scene-digest", due: "world:due", books: "world:books", ruleset: "ruleset", rulesetIndex: "ruleset:index", reply: "turn:reply(saved)", result: "turn:result", mapDrawn: DRAWN_MAP, start: TURN_START_VIEW } as const;
const NONE = "none";
const SECTION_NONE = { horizon: "horizon_none", due: "due_none" } as const;
function nothing(layout: TemplatePart, fields: Fields = {}): string {
  return layout.render({ ...fields, [NONE]: true }).text.trim();
}
const WORLD_SCENE = /^world:scene\(([^)]*)\)$/;
const WORLD_SPOT = /^world:spot(?:\(([^)]*)\))?$/;
const WORLD_PROMISES = /^world:promises(?:\(([^)]*)\))?$/;
const WORLD_PROMISE_ONE = /^world:promise\(([^)]+)\)$/;
const WORLD_BUILD_FURTHER = /^world:build-further\(([^)]+)\)$/;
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
  const realityLines: ViewLine[] = [];
  const u = store.user(user);
  if ((await u.chat(chat)) !== null) {
    const turn = r.scope.turn ?? null;
    const state = (turn === null ? await u.headFor(chat, agent.job ?? null) : agent.job === undefined ? await u.stateAt(turn) : await u.stateFor(turn, agent.job)).state;
    const realities = realitiesOf(state, store.env.worlds);
    if (realities.length > 1) {
      const chats = await chatLine(u, chat);
      const record = await CastRecord.read(store, user, await castAt(u, chat, turn), agent.job ?? null);
      const withPrincipal = new Set<string>();
      for (const character of await charactersOf(store.db, user, chats)) {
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
        realityLines.push({
          kind: realitiesDial === "engine" ? "reality_runs" : "reality_rests",
          depth: 0,
          fields: { name: rel.name, reality: rel.id, ...(clock !== null ? { clock } : {}) },
        });
      }
    }
  }
  stepLines.push(...realityLines);
  stepLines.push({ kind: worldDial === "engine" ? "world_step" : "world_step_off", depth: 0, fields: {} });
  const stepText = stepLines.flatMap((line) => wordLine(part, line) ?? []).join("\n");
  const fields: Record<string, string> = {};
  if (dueText !== "") fields.due = dueText;
  if (stepText !== "") fields.step = stepText;
  if (Object.keys(fields).length === 0) return "";
  return part.body.render(part.header, fields).trim();
}
function sceneOf(ref: string): { maps: boolean } | null {
  const words = WORLD_SCENE.exec(ref)?.[1]?.split(",").map((word) => word.trim());
  if (words === undefined || !words.includes("full") || words.some((word) => word !== "full" && word !== "map")) return null;
  return { maps: words.includes("map") };
}
function sectionOf(world: Compiled | null, section: keyof typeof SECTION_NONE): string | null {
  const lines = world?.state.sections[section];
  if (world === null || lines === undefined) return null;
  const { part } = world;
  const said: ViewLine[] = lines.length > 0 ? lines : [{ kind: SECTION_NONE[section], depth: 0, fields: section === "due" ? { minutes: world.ahead } : {} }];
  const text = said.flatMap((line) => wordLine(part, line) ?? []).join("\n");
  return text === "" ? "" : part.body.render(part.header, { [section]: text }).trim();
}
async function worldAt(deps: EventsDeps, scope: Scope): Promise<{ doc: NonNullable<ReturnType<Store["env"]["worlds"]>>; state: Awaited<ReturnType<ReturnType<Store["user"]>["headState"]>>["state"] } | null> {
  const store = deps.store.user(scope.user);
  const turn = scope.turn === undefined ? null : await store.turn(scope.turn);
  if (scope.turn !== undefined && turn?.chat !== scope.chat) return null;
  const state = turn === null ? (await store.projectedHead(scope.chat)).state : (await store.stateAt(turn.id)).state;
  const doc = deps.store.env.worlds(state.world.revision);
  return doc === undefined ? null : { doc, state };
}
async function rulesetOf(deps: EventsDeps, scope: Scope): Promise<JsonObject | null> {
  const at = await worldAt(deps, scope);
  return at === null ? null : rulesetData(at.doc);
}
async function rulesetView(deps: EventsDeps, scope: Scope): Promise<string | null> {
  const ruleset = await rulesetOf(deps, scope);
  return ruleset === null ? null : JSON.stringify({ ruleset });
}
async function rulesetIndexView(r: Reading): Promise<string | null> {
  const layout = await r.guidance().part(PARTS.rulesetIndex);
  const at = layout?.format === "template" ? await worldAt(r.deps, r.scope) : null;
  if (layout?.format !== "template" || at === null) return null;
  const ruleset = rulesetPlayed(r.deps.store.env.registry, at.doc, at.state.world);
  const settings = await turnSettings(r.deps.files, r.scope, r.deps.log);
  const count = tokenCount(settings.charsPerToken);
  const parts = rulesetParts(ruleset, count);
  if (parts.length === 0) return nothing(layout);
  return layout.render({ parts, tokens: count(JSON.stringify({ ruleset })) }).text.trim();
}
async function sceneDigestView(r: Reading): Promise<string | null> {
  const layout = await r.guidance().part(PARTS.sceneDigest);
  if (layout?.format !== "template") return null;
  const { user, chat } = r.scope;
  const turn = r.scope.turn ?? null;
  const kept = await r.deps.kept(user, chat, turn);
  const shownFrom = (await namedStretches(r.deps.store, user, chat, turn, kept))[SCENE_WINDOW]?.from ?? null;
  const { text } = await sceneDigest({ store: r.deps.store, user, chat, turn, layout, shownFrom });
  return text !== "" ? text : nothing(layout);
}
async function drawnMap(deps: EventsDeps, scope: Scope): Promise<string | null> {
  const settings = await turnSettings(deps.files, scope, deps.log);
  const wording = await mapWording(guidanceTexts(deps.files, scope, deps.log));
  const map = mapView(wording, settings.map);
  return (await drawnLayer(deps.store, scope, map))?.text ?? noMapWords(wording) ?? null;
}
async function savedReply(deps: EventsDeps, user: string, turn: string): Promise<string | null> {
  const run = (await deps.runs.ofTurn(user, turn)).findLast((r) => r.kind !== "settle");
  return run === undefined || run.released === null ? null : (run.saved ?? run.base + run.reply);
}
interface Reading {
  startFromDefinition?: boolean;
  deps: EventsDeps;
  scope: Scope;
  guidance(): Guidance;
  world(maps: boolean): Promise<Compiled | null>;
  maps: boolean;
}
const CAST_PREPARE_VIEW = "cast:prepare";
const CAST_KNOWN_VIEW = /^cast:known(?:\(([^)]*)\))?$/;
async function castPrepareView(deps: EventsDeps, scope: Scope, agent: AgentRef): Promise<string> {
  const u = deps.store.user(scope.user);
  const chats = (await u.chat(scope.chat)) !== null ? await chatLine(u, scope.chat) : [scope.chat];
  const chars = await charactersOf(deps.store.db, scope.user, chats);
  let userChar: Awaited<ReturnType<typeof findCharacter>> = agent.plays !== undefined ? await findCharacter(deps.store.db, scope.user, chats, agent.plays) : null;
  if (userChar === null) {
    for (const c of chars) {
      if (await isUserCharacter(deps.store, scope.user, scope.chat, c)) {
        userChar = c;
        break;
      }
    }
  }
  const lines: string[] = [];
  if (userChar !== null) {
    lines.push(`# ${userChar.name} [${userChar.id}]`);
    const base = await baseOf(deps.store.db, scope.user, userChar.id, scope.chat);
    for (const [part, ver] of base) {
      if (ver.text.trim() !== "") lines.push(`## ${part}\n${ver.text.trim()}`);
    }
  }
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
async function castKnownView(deps: EventsDeps, scope: Scope, rawNames: string | undefined): Promise<string> {
  const u = deps.store.user(scope.user);
  if ((await u.chat(scope.chat)) === null) return "";
  const chats = await chatLine(u, scope.chat);
  const record = await CastRecord.read(deps.store, scope.user, await castAt(u, scope.chat, scope.turn ?? null));
  const requested = (rawNames ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const targets =
    requested.length === 0
      ? await charactersOf(deps.store.db, scope.user, chats)
      : (await Promise.all(requested.map((name) => findCharacter(deps.store.db, scope.user, chats, name)))).filter(
          (c): c is NonNullable<typeof c> => c !== null,
        );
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
async function turnView(r: Reading, ref: string, agent: AgentRef, moment: AttachMoment): Promise<string | null | undefined> {
  if (ref === CAST_PREPARE_VIEW) return await castPrepareView(r.deps, r.scope, agent);
  const knownMatch = CAST_KNOWN_VIEW.exec(ref);
  if (knownMatch !== null) return await castKnownView(r.deps, r.scope, knownMatch[1]);
  switch (ref) {
    case VIEWS.start:
      return (await r.deps.turnStart?.(r.scope, agent, moment, r.guidance(), r.startFromDefinition)) ?? null;
    case VIEWS.storyBrief: {
      const layout = await r.guidance().part(PARTS.storyBrief);
      if (layout?.format !== "template") return null;
      const onStage = (await stageAt(r.deps.store, r.scope.user, r.scope.chat, r.scope.turn ?? null))?.who;
      const { text } = await storyBrief({ store: r.deps.store, user: r.scope.user, chat: r.scope.chat, turn: r.scope.turn ?? null, ...(onStage !== undefined ? { stage: onStage } : {}), layout });
      return text !== "" ? text : nothing(layout);
    }
    case VIEWS.sceneDigest:
      return await sceneDigestView(r);
    case VIEWS.due:
      return await dueView(r, agent);
    case VIEWS.books: {
      const at = await worldAt(r.deps, r.scope);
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
    }
    case VIEWS.ruleset:
      return await rulesetView(r.deps, r.scope);
    case VIEWS.rulesetIndex:
      return await rulesetIndexView(r);
    case VIEWS.reply: {
      const { turn } = r.scope;
      const layout = turn === undefined ? undefined : await r.guidance().part(PARTS.turnReply);
      if (turn === undefined || layout?.format !== "template") return null;
      const reply = await savedReply(r.deps, r.scope.user, turn);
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
async function turnResult(r: Reading): Promise<string | null> {
  const { turn, user, chat } = r.scope;
  const layout = turn === undefined ? undefined : await r.guidance().part(PARTS.turnResult);
  if (turn === undefined || layout?.format !== "template") return null;
  const { store } = r.deps;
  const record = await StoryRecord.read(store, user, await storyAt(store.user(user), chat, turn));
  const beats = record.of("beat").flatMap((beat) => (beat.opened === turn && typeof beat.fields.text === "string" ? [{ text: beat.fields.text }] : []));
  const changes = await store.user(user).changes(turn);
  const lane = (of: Lane) => changes.filter((c) => c.lane === of).map((c) => ({ op: c.op, value: JSON.stringify(c.value), ...(c.applied ? {} : { refused: true }) }));
  const [engine, story] = [lane("engine"), lane("story")];
  if (beats.length === 0 && engine.length === 0 && story.length === 0) return nothing(layout);
  return layout.render({ beats, engine, story }).text.trim();
}
async function knownView(deps: EventsDeps, scope: Scope, agent: AgentRef, guidance: Guidance): Promise<string> {
  if (playsGroup(agent)) {
    const group = await groupOf(deps, scope, agent);
    const allowed = !group ? [] : agent.job === undefined ? group.members : await jobMembers(deps, scope, group, agent.job);
    const members = allowed.map((m) => ({ id: m.character.id, name: m.character.name }));
    return await loreKnownBlock(deps.loreIndex, scope, agent, loadGuidance(deps.files, scope).as(agent.definition), members);
  }
  if (await obsoletePersonal(deps.store, scope, agent)) return "";
  const text = await loreKnownBlock(deps.loreIndex, scope, agent, guidance);
  if (text !== "" || (agent.plays !== undefined && (await deps.loreIndex.knownTo(scope, agent.plays)) !== null)) return text;
  return (await loreLines(guidance))?.line("known_none") ?? "";
}
const CAST_NAMED = /^cast:([^()]+)\((.*)\)$/;
const SELF = "self";
const MEMBERS = "members";
const CAST_MEMBERS = "cast-members";
const WHOLE_START = { newlyPerceivedTokens: null, mindTokens: null, importedTokens: null, foldTokens: null } as const;
async function sameCharacter(deps: EventsDeps, scope: Scope, a: string, b: string): Promise<boolean> {
  if (a.trim() === b.trim() || a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  if (scope.chat === undefined) return false;
  const chats = await chatLine(deps.store.user(scope.user), scope.chat);
  const one = await findCharacter(deps.store.db, scope.user, chats, a);
  return one !== null && one.id === (await findCharacter(deps.store.db, scope.user, chats, b))?.id;
}
async function groupNamed(deps: EventsDeps, scope: Scope, plays: string, job?: string): Promise<Group | null> {
  return scope.chat === undefined ? null : await groupAt(deps.store, scope.user, scope.chat, scope.turn ?? null, plays, job ?? null);
}
async function groupOf(deps: EventsDeps, scope: Scope, agent: AgentRef): Promise<Group | null> {
  return playsGroup(agent) && agent.plays !== undefined ? await groupNamed(deps, scope, agent.plays, agent.job) : null;
}
export async function ownTo(deps: EventsDeps, scope: Scope, holder: { plays: string; definition?: string; job?: string }, ref: string): Promise<boolean> {
  if (await obsoletePersonal(deps.store, scope, holder)) return false;
  if (ref === LORE_KNOWN) return true;
  const named = CAST_NAMED.exec(ref)?.[1]?.trim();
  if (named === undefined || named === "stage" || named === "beat") return false;
  const asCharacter = async (): Promise<boolean> => named === SELF || (await sameCharacter(deps, scope, named, holder.plays));
  const group = holder.definition === undefined || playsGroup({ definition: holder.definition }) ? await groupNamed(deps, scope, holder.plays, holder.job) : null;
  const asGroup = group !== null && (named === MEMBERS || memberNamed(group, named) !== null);
  if (holder.definition !== undefined) return playsGroup({ definition: holder.definition }) ? asGroup : await asCharacter();
  if (group === null) return await asCharacter();
  const character = scope.chat !== undefined && (await findCharacter(deps.store.db, scope.user, await chatLine(deps.store.user(scope.user), scope.chat), holder.plays)) !== null;
  return character ? asGroup && (await asCharacter()) : asGroup;
}
function perceivedApartOf(refs: readonly string[]): string[] {
  return refs.flatMap((ref) => {
    const said = CAST_NAMED.exec(ref);
    const named = said?.[1]?.trim();
    return named !== undefined && said?.[2] !== undefined && viewNames(said[2]).some((name) => PERCEPTIONS_APART.includes(name)) ? [named] : [];
  });
}
const PERCEIVED_SINCE = "perceived-since";
const PERCEPTIONS_APART: readonly string[] = [PERCEIVED_SINCE, TAKE_IN_VIEW];
async function castNamed(deps: EventsDeps, scope: Scope, agent: AgentRef, ref: string, moment: AttachMoment, apart: readonly string[] = []): Promise<string | null> {
  const said = CAST_NAMED.exec(ref);
  const named = said?.[1]?.trim();
  if (said?.[2] === undefined || named === undefined || named === "" || named === "beat") return null;
  const names = viewNames(said[2]);
  if (await obsoletePersonal(deps.store, scope, agent)) return null;
  const ensemble = playsGroup(agent);
  if (ensemble && named === MEMBERS) return await membersView(deps, scope, agent, names, moment, apart);
  const character = named === SELF ? (ensemble ? undefined : agent.plays) : named;
  const group = ensemble ? await groupOf(deps, scope, agent) : null;
  const plays = ensemble ? (group === null || character === undefined ? undefined : memberNamed(group, character)?.character.id) : agent.plays;
  if (ensemble && agent.job !== undefined) {
    if (!group || !plays || !(await jobMembers(deps, scope, group, agent.job)).some((m) => m.character.id === plays)) return null;
  }
  const itsOwn = agent.plays !== undefined && (await ownTo(deps, scope, { plays: agent.plays, definition: agent.definition, ...(agent.job !== undefined ? { job: agent.job } : {}) }, ref));
  const allowed = agent.plays !== undefined && !itsOwn ? names.filter((name) => name !== "stakes") : names;
  if (allowed.length === 0) return null;
  let perceivedApart = false;
  if (names.includes("outline") && character !== undefined) {
    for (const who of apart) {
      const of = who === SELF ? (ensemble ? undefined : agent.plays) : who === MEMBERS && ensemble ? plays : who;
      if (of !== undefined && (await sameCharacter(deps, scope, of, character))) {
        perceivedApart = true;
        break;
      }
    }
  }
  return await castText(deps, scope, agent, ensemble && plays !== undefined ? plays : character, allowed, moment, { itsOwn, plays, perceivedApart });
}
async function castText(deps: EventsDeps, scope: Scope, agent: AgentRef, character: string | undefined, names: readonly string[], moment: AttachMoment, of: { itsOwn: boolean; plays: string | undefined; perceivedApart: boolean; name?: string }): Promise<string | null> {
  const guidance = of.itsOwn ? loadGuidance(deps.files, scope).as(agent.definition) : loadGuidance(deps.files, scope);
  const [layouts, settings, plan] = await Promise.all([castLayouts(guidance, names), turnSettings(deps.files, scope, deps.log), names.includes(TAKE_IN_VIEW) ? guidance.part(TAKE_IN_PART) : undefined]);
  const none = (fields: Fields): string | null => {
    const words = names.flatMap((name) => {
      const layout = name === TAKE_IN_VIEW ? (plan?.format === "template" ? plan : undefined) : layouts[name as keyof typeof layouts];
      // Empty stakes are a resolved view with zero tokens, including the character's heading.
      return layout === undefined ? [] : [name === "stakes" ? "" : nothing(layout, fields)];
    });
    return words.length === 0 ? null : words.filter((w) => w !== "").join("\n\n");
  };
  if (character === undefined) return none({});
  const turn = scope.turn ?? null;
  const stage = await stageAt(deps.store, scope.user, scope.chat, turn);
  const cues = names.includes("what-comes-to-mind") ? [...new Set([...(stage === null ? [] : stageCues(stage)), ...(await namedIn(deps.store, scope.user, scope.chat, turn, [moment.task, moment.message ?? ""]))])] : [];
  const read = { store: deps.store, user: scope.user, chat: scope.chat, turn, job: agent.job ?? null, character, tokens: tokenCount(settings.charsPerToken), settings: settings.cast };
  const { stretch } = moment;
  const views = await castViews(names, {
    ...read,
    present: stage?.who ?? [],
    cues,
    sources: deps.sources,
    ...(deps.search !== undefined ? { search: deps.search } : {}),
    layouts,
    ...(of.plays !== undefined ? { own: { plays: of.plays, ...((await deps.tools(scope, agent.definition)).includes(SELF_READ.name) ? { ...settings.castStart, foldTokens: settings.worldState.foldTokens } : WHOLE_START) } } : {}),
    scenes: (turns) => scenesAcross(deps.store, scope.user, scope.chat, turn, turns),
    ...(stretch?.since !== undefined ? { since: stretch.since } : {}),
    ...(stretch?.sinceAt !== undefined ? { sinceAt: stretch.sinceAt } : {}),
    ...(of.perceivedApart ? { perceivedApart: true } : {}),
  });
  const waiting = await takeInViews(names, read, { ...(plan?.format === "template" ? { plan } : {}), ...(layouts["unprocessed-perceptions"] !== undefined ? { perceptions: layouts["unprocessed-perceptions"] } : {}), ...(layouts.imported !== undefined ? { imported: layouts.imported } : {}) });
  const texts = new Map<string, string>([...views, ...waiting].map((view) => [view.name, view.text]));
  const text = names
    .map((name) => texts.get(name) ?? "")
    .filter((text) => text.trim() !== "")
    .join("\n\n");
  return text !== "" ? text : none({ name: of.name ?? character });
}
async function jobMembers(deps: EventsDeps, scope: Scope, group: Group, id: string): Promise<Member[]> {
  const members = await deps.jobMembers?.(scope, id, group) ?? [];
  if (members.length === 0) deps.log.warn("A job of a group's session names none of the group's members, so its views show no member.", { job: id, group: group.key });
  return members;
}
async function membersView(deps: EventsDeps, scope: Scope, agent: AgentRef, names: readonly string[], moment: AttachMoment, apart: readonly string[]): Promise<string | null> {
  const stakesOnly = names.length === 1 && names[0] === "stakes";
  const layout = await loadGuidance(deps.files, scope).as(agent.definition).part(CAST_MEMBERS);
  if (layout?.format !== "template") return null;
  const here = agent.plays === undefined ? null : await castHere(deps.store, scope.user, scope.chat, scope.turn ?? null, agent.job ?? null);
  const group = here === null || agent.plays === undefined ? undefined : groupsOn(here.record, here.characters).get(groupKey(agent.plays));
  if (here === null || group === undefined) return stakesOnly ? "" : nothing(layout);
  const stage = await stageAt(deps.store, scope.user, scope.chat, scope.turn ?? null);
  const playing = agent.job === undefined ? membersInPlay(group, stage?.who ?? [], [moment.task, moment.message ?? ""]) : await jobMembers(deps, scope, group, agent.job);
  const perceivedApart = names.includes("outline") && apart.includes(MEMBERS);
  const shown: JsonObject[] = [];
  for (const m of playing) {
    const views = await castText(deps, scope, agent, m.character.id, names, moment, { itsOwn: true, plays: m.character.id, perceivedApart, name: m.character.name });
    if (stakesOnly && !views) continue;
    shown.push({ name: m.character.name, ...(views !== null && views !== "" ? { views } : {}) });
  }
  if (stakesOnly && shown.length === 0) return "";
  const others = agent.job !== undefined || !names.some((name) => PERCEPTIONS_APART.includes(name)) ? [] : group.members.filter((m) => !playing.includes(m)).map((m): JsonObject => {
    const waiting = untakenPerceptions(here.record, m.character.id).length;
    return { name: m.character.name, ...(m.line !== null ? { line: m.line } : {}), ...(waiting > 0 ? { waiting, one: waiting === 1 } : {}) };
  });
  return layout.render({ group: group.name, ...(shown.length > 0 ? { members: { items: shown } } : {}), ...(others.length > 0 ? { others: { items: others } } : {}) }).text.trim();
}
const BRIEFING_LORE_MAP = "briefing:lore-map";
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
async function loreView(deps: EventsDeps, scope: Scope, agent: AgentRef, ref: string, holder: AgentRef | undefined, guidance: () => Guidance): Promise<string | null | undefined> {
  if (ref === BRIEFING_LORE_MAP) return await briefingLoreMapView(deps, scope, guidance());
  if (ref === LORE_BATCH) return await loreBatchBlock(deps.loreIndex, scope, guidance(), holder);
  if (ref === LORE_PLAN) return await lorePlanBlock(deps.loreIndex, scope, guidance(), tokenCount((await turnSettings(deps.files, scope, deps.log)).charsPerToken), holder);
  const n = loreBatchNumber(ref);
  if (n !== undefined) return await loreNumberedBlock(deps.loreIndex, scope, guidance(), n, holder);
  if (ref === LORE_KNOWN) return await knownView(deps, scope, agent, guidance());
  return undefined;
}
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
export interface Told {
  kind: string;
  body: unknown;
  at: number;
}
export async function toldOf(db: PgDb | PgQueryable, user: string, turn: string): Promise<Told[]> {
  return (await db.all<{ kind: string; body: string; at: number }>(
    'SELECT kind, body, at FROM turn_told WHERE "user" = $1 AND turn = $2 ORDER BY id',
    [user, turn],
  )).map((r) => ({ kind: r.kind, body: JSON.parse(r.body) as unknown, at: r.at }));
}
const TOLD_TABLES = { consent: "consent", "gap-check": "gap_check", rule: "rule_firing" } as const;
export interface ToldRow<T> {
  body: T;
  turn: string | null;
  job: string | null;
  at: number;
}
export async function toldRows<K extends keyof typeof TOLD_TABLES>(db: PgDb | PgQueryable, user: string, kind: K, of: { turn: string } | { job: string }): Promise<ToldRow<K extends "consent" ? ConsentGrant : K extends "gap-check" ? GapCheck : RuleFiring>[]> {
  const [column, id] = "turn" in of ? ["turn", of.turn] : ["job", of.job];
  return (await db.all<{ body: string; turn: string | null; job: string | null; at: number }>(
    `SELECT body, turn, job, at FROM ${TOLD_TABLES[kind]} WHERE "user" = $1 AND ${column} = $2 ORDER BY seq`,
    [user, id],
  )).map((r) => ({ body: JSON.parse(r.body), turn: r.turn, job: r.job, at: r.at }));
}

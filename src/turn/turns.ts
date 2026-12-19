// PLAN §3. Turn dependencies, named views and landing of revision swipes.


import { type Fields, type Guidance, type LinesPart, loadGuidance, type TemplatePart } from "../app/guidance";
import type { Clock, FilesPort, JsonObject, Log } from "rp-harness/contracts";
import type { AgentRef, LimitHit, ReplyError, ResumableTurn, RunScope, Scope, TraceRecord } from "../app/host-contracts";
type Harness = import("./lane").PlacingHarness;
type DefinitionsApi = import("./lane").PlacingHarness["definitions"];

import type { LumiverseReads } from "../adapter/lumiverse/reads";

import type { LvMessage } from "../adapter/lumiverse/rows";
import { LumiverseError } from "../adapter/lumiverse/session";

import { textHash } from "../adapter/lumiverse/wire";
import { type LiveHub } from "../app";
import { CAST_VIEWS, type CastViewName, chatLine, findCharacter, type MemorySearch, type SourceReader, TAKE_IN_VIEW } from "../cast";

import { placeOfEntity } from "../engine/scope";

import { type Lore, type LoreIndex, type LoreProjection, type SecretSettingsFor } from "../lore";
import { placeLinesAt } from "../places";
import { tidyHolds } from "../play/path-events";

import { type DueSource, type MapText, type PathReport, type Store, type StoreState, type WorldStateInput } from "../store";

import type { HistoryHide } from "../story/hide";

import { type ChatFolders, type Pruned, type TreeChats, type TreeFiles, type TreeNotes } from "../tree";

import type { Writes } from "./kv";
import type { TurnPrompts } from "./prompt";
import type { TurnMarks } from "./marks";
import type { Requests } from "./requests";

import type { TurnLedgerStore } from "./ledger";
import { type Refused, REVISE_LINES, type RevisionViewDeps } from "./revise";
import { endRevision, keepRevision, type RevisionReport, type RevisionRow, revisionOf, revisionsToFinish } from "./revisions";
import { Story } from "./rooms/story";
import { companyId, openCompany, COMPANY } from "./rooms/company";
import { turnSettings } from "./settings";
import { type Run, type Runs } from "./runs";
import type { HaltedRow, HaltedTurns, ResumeSeam } from "./resume";
import { type WholeFileGate } from "./whole-files";

import type { Approvals } from "./approvals";
import type { FactsRegistry } from "./facts";

import { type ReviseReply, type TurnSettings } from "./settings";

import { type SinceKept } from "./since";

import type { NextMessageGate } from "./next-message";
import { TurnStartStore } from "./turn-start";

import { Intake } from "./rooms/lifecycle";
export { EMPTY_REPLY_KIND, TURN_HALTED_KIND, type GoOnAnswer, type GoOnAs } from "./rooms/lifecycle";
export const PARTS = {
  progress: "progress",
  notices: "notices",
  errors: "reply-errors",
  turnFacts: "turn-facts",
  loreMap: "lore-map",
  worldState: "world-state",
  worldPromises: "world-promises",
  storySoFar: "story-so-far",
  storyBrief: "story-brief",
  briefing: "briefing",
  turnErrors: "turn-errors",
  turnReply: "turn-reply",
  turnResult: "turn-result",
  sceneDigest: "scene-digest",
  rulesetIndex: "ruleset-index",
} as const;
export const BLOCKS = { turnFacts: "turn-facts", loreMap: "lore-map", worldState: "world-state", storySoFar: "story-so-far", storyBrief: "story-brief", onStage: "on-stage", notGiven: "not-given", promptCut: "prompt-cut" } as const;
export const ON_STAGE_VIEWS = "on_stage_views";
export const FEEDBACK_TOLD = "feedback";
export const FEEDBACK_CORRECTED = "feedback-corrected";
export const FEEDBACK_CONFIRMED = "feedback-confirmed";
export function tokenCount(charsPerToken: number): (text: string) => number {
  return (text) => Math.ceil(text.length / charsPerToken);
}
export const DRAWN_MAP = "map:drawn";
export async function drawnLayer(store: Store, scope: Scope, map: MapText): Promise<{ grid: string; drawn: string; text: string } | null> {
  const user = store.user(scope.user);
  if ((await user.chat(scope.chat)) === null) return null;
  const turn = scope.turn === undefined ? null : await user.turn(scope.turn);
  const { state } = turn === null || turn.chat !== scope.chat ? await user.headState(scope.chat) : await user.stateAt(turn.id);
  const doc = store.env.worlds(state.world.revision);
  const place = doc === undefined ? null : placeOfEntity(state.world, doc.pov);
  return place === null ? null : map.text({ state, env: store.env, place, layer: "drawn" });
}
export async function worldStateBeside(store: Store, user: string, chat: string, turn: string, settings: Pick<TurnSettings, "places" | "map" | "taps">, given?: StoreState, times?: Map<string, string | null>, missedCache?: Map<string, Set<number>>): Promise<Required<Pick<WorldStateInput, "placeLines" | "holds">>> {
  const [placeLines, holds] = await Promise.all([
    placeLinesAt(store.user(user), store.env, chat, turn, settings.places, settings.map, given, times),
    tidyHolds(store, user, turn, settings.taps.tidy, given, missedCache),
  ]);
  return { placeLines, holds };
}
export async function castLayouts(guidance: Pick<Guidance, "part">, names: readonly string[]): Promise<Partial<Record<CastViewName, TemplatePart>>> {
  const layouts: Partial<Record<CastViewName, TemplatePart>> = {};
  for (const view of Object.keys(CAST_VIEWS) as CastViewName[]) {
    const asks = (name: string): boolean => name === view || name.startsWith(`${view}:`) || name.startsWith(`${view}[`) || (name === TAKE_IN_VIEW && view === "unprocessed-perceptions");
    if (!names.some(asks)) continue;
    const part = await guidance.part(CAST_VIEWS[view]);
    if (part?.format === "template") layouts[view] = part;
  }
  return layouts;
}
export const NO_SESSION = "none";
const THINKERS: Readonly<Record<string, true>> = { author: true, gm: true, narrator: true, character: true };
export function agentNaming(agent: AgentRef, character: (id: string) => string | null): JsonObject {
  const played = agent.plays === undefined ? null : character(agent.plays);
  const kind = agent.definition === "character" && played === null ? "other" : Object.hasOwn(THINKERS, agent.definition) ? agent.definition : "other";
  return { is: { [kind]: true }, name: played ?? agent.definition };
}
export function characterName(store: Store, user: string, chat: string): (id: string) => Promise<string | null> {
  return async (id) => (await findCharacter(store.db, user, await chatLine(store.user(user), chat), id))?.name ?? null;
}
export function thinkingHeadings(progress: Pick<LinesPart, "line"> | undefined, character: (agent: AgentRef, id: string) => string | null) {
  let headed: { lane: string | undefined } | null = null;
  return (agent: AgentRef): readonly string[] => {
    const lane = agent.agentLane;
    const rows: string[] = [];
    if (headed === null || headed.lane !== lane) {
      const known = lane !== undefined && ["gm", "story", "record", "reply", "cast", "world"].includes(lane);
      const fields = lane === undefined ? { is: { other: true } } : { is: { [known ? lane : "other"]: true }, lane };
      const band = progress?.line("lane", fields);
      if (band) rows.push(band);
      headed = { lane };
    }
    const name = progress?.line("thinking", agentNaming(agent, (id) => character(agent, id)));
    if (name) rows.push(name);
    return rows;
  };
}
export async function turnErrorWords(files: FilesPort, at: { user: string; chat: string }, name: string, fields: Fields = {}): Promise<string> {
  try {
    return lines(await loadGuidance(files, { user: at.user, chat: at.chat, session: NO_SESSION }).part(PARTS.turnErrors))?.line(name, fields) ?? name;
  } catch {
    return name;
  }
}
export function limitFields(hit: LimitHit): Fields {
  return { limit: hit.limit, is: { [hit.limit]: true }, per: hit.per, max: hit.max, value: hit.value, ...(hit.floor !== undefined ? { floor: hit.floor, left: hit.max - hit.value } : {}) };
}
export function replyErrorWords(e: ReplyError, errors: LinesPart | undefined, after = false, resumable = false): string {
  const said = e.broke;
  const refused = said?.failure === "refused";
  const broke =
    said !== undefined && (said.tries > 1 || refused)
      ? { ...(said.tries > 1 ? { tries: said.tries } : {}), is: { [said.failure === "too-long" ? "tooLong" : said.failure]: true }, ...(said.category !== undefined ? { category: said.category } : {}), ...(said.connection !== undefined ? { connection: said.connection } : {}) }
      : {};
  const resume = e.resume === undefined ? {} : { is: { [e.resume.refused]: true }, ...("call" in e.resume ? { call: e.resume.call } : {}), ...("connection" in e.resume ? { connection: e.resume.connection } : {}) };
  const fields = { ...(e.detail !== undefined ? { detail: e.detail } : {}), ...(e.limit !== undefined ? limitFields(e.limit) : {}), ...broke, ...resume, ...(resumable ? { resumable: true } : {}) };
  const code = e.code === "limit" && e.limit?.floor !== undefined ? "limit-floor" : e.code;
  return errors?.line(after ? `${code}-after` : code, fields) ?? "";
}
export async function leadConnection(definitions: Pick<DefinitionsApi, "list">, scope: Scope, lead: string | null): Promise<string | null> {
  if (lead === null) return null;
  return (await definitions.list(scope)).find((d) => d.name === lead)?.runsOn.connection?.id ?? null;
}
export interface TurnLaneDeps {
  mounted(): { turns: import("./lane").Turns; host: import("./rph/service").RphService };
  store: Store;
  writes: Writes;
  files: TreeFiles;
  chats: TreeChats;
  kept(scope: RunScope): Promise<TraceRecord[]>;
  place(user: string, chat: string): Promise<ChatFolders>;
  prompts: TurnPrompts;
  lore: Lore;
  loreIndex: LoreIndex;
  runs: Runs;
  requests: Requests;
  marks: TurnMarks;
  ledger?: Pick<TurnLedgerStore, "beginTurn" | "updateMessage" | "turnLeft" | "settled" | "owedOnPath">;
  nextMessage?: NextMessageGate;
  starts?: TurnStartStore;
  secretSettings: SecretSettingsFor;
  since: SinceKept;
  approvals: Approvals;
  notes: TreeNotes;
  projection: Pick<LoreProjection, "refresh">;
  forgetChat(user: string, chat: string): Promise<void>;
  pruneTurns(user: string, chat: string, spare: ReadonlySet<string>): Promise<Pruned>;
  due: DueSource;
  migrated: MigratedSource;
  sources: SourceReader;
  facts: Pick<FactsRegistry, "read">;
  search?: MemorySearch;
  live: LiveHub;
  reads(): LumiverseReads | null;
  stopGeneration(generation: string): Promise<boolean>;
  removeEmptyReply(user: string, chat: string, message: string, swipe: number | null): Promise<boolean | null>;
  hide: Pick<HistoryHide, "rpeHidden" | "heard" | "afterTurn">;
  tidy(user: string): void;
  resumes: ResumeSeam;
  halted: HaltedTurns;
  startGeneration(user: string, chat: string, how: { type: "normal" | "regenerate" | "continue"; message: string | null; connection: string | null }): Promise<string>;
  addSwipe(user: string, chat: string, message: string, text: string): Promise<LvMessage>;
  tryFirst?(halted: HaltedRow, resumable: ResumableTurn): void;
  wholeFiles?: WholeFileGate;
  harness(): Harness;
  owner(): string | null;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  log: Log;
}
export interface MigratedSource {
  part: string;
  notice: string;
  fields(user: string, chat: string): Promise<Fields | null> | Fields | null;
}
function lines(part: TemplatePart | LinesPart | undefined): LinesPart | undefined {
  return part?.format === "lines" ? part : undefined;
}
function words(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export type Settling = { turn: string; run: string } | { refused: string };
export type Revising = { revision: string; run: string } | Refused;
type Landing = { from: "apply" | "finish" } | { from: "end"; told: string[]; text: string; how: ReviseReply } | { from: "end"; told: string[]; failed: string };

export class TurnLane extends Intake {
  async settle(user:string, chat:string):Promise<Settling> {
    if (this.d.runs.ofChat(user,chat).length) return {refused:await turnErrorWords(this.d.files,{user,chat},"settle_running")};
    const turn = (await this.d.store.user(user).line(chat)).at(-1)?.turn;
    if (!turn) return {refused:await turnErrorWords(this.d.files,{user,chat},"settle_nothing")};
    const begun = await this.#beginWork(user,chat,turn);
    return "refused" in begun ? begun : {turn,run:begun.run};
  }
  async revise(user:string, chat:string, ask:{turn:string;asked:string}):Promise<Revising> {
    return this.#beginWork(user,chat,ask.turn,ask.asked);
  }
  async #beginWork(user:string, chat:string, source:string, asked?:string):Promise<Revising> {
    const q = this.queue(user,chat), {turns,host} = this.d.mounted();
    const refused = async (code:string) => ({refused:await turnErrorWords(this.d.files,{user,chat},code,{turn:source})});
    try {
      await q.turn;
      const u = this.d.store.user(user);
      if (this.isStopping || this.d.runs.ofChat(user,chat).length) return refused(REVISE_LINES.running);
      if ((await u.turn(source))?.chat !== chat) return refused(REVISE_LINES.noTurn);
      if (!(await u.line(chat)).some(row => row.turn === source)) return refused(REVISE_LINES.offPath);
      const old = await this.d.runs.record(user,source);
      if (!old) return refused(REVISE_LINES.noTurn);
      const session = companyId({user,chat}), settings = await turnSettings(this.d.files,{user,chat,session},this.d.log);
      const lead = COMPANY.find(id=>id===settings.lead);
      if (!lead) return refused("no_definition");
      const revision = crypto.randomUUID(), id = crypto.randomUUID(), now = this.d.clock.now();
      const over = Promise.withResolvers<void>(), stop = new AbortController();
      const owed = await turns.ledger.owedOnPath(user,chat);
      const kept = await this.d.prompts.carried(user,source);
      if (asked !== undefined && !kept?.prompt) return refused(REVISE_LINES.noPrompt);
      const run = await this.d.writes.run(async (db) => {
        if (this.isStopping || this.d.runs.ofChat(user,chat).length) throw new Error("turn_busy");
        const turn = asked === undefined ? source : (await u.reviseTurn(source)).id;
        if (asked !== undefined) {
          await db.run(
            'INSERT INTO turn_prompt ("user",turn,chat,preset,layout,lore,cut,received,summarized,speaker,persona,prompt) ' +
            'SELECT "user",$1,chat,preset,layout,lore,cut,$2,summarized,speaker,persona,prompt FROM turn_prompt WHERE "user"=$3 AND turn=$4',
            [turn,now,user,source],
          );
          await keepRevision(db,user,{id:revision,chat,turn,revises:source,asked,created:now});
          await turns.ledger.beginTurn(db,{user,chat,turn,session,message:{kind:"revise",id:null,text:asked,received:now,
            speaker:null,whole:false,target:old.target,swipe:null,workflow:null,feedback:null}});
        }
        const run: Run = {...old,user,id,turn,session,lead,traceRun:id,kind:asked===undefined?"settle":"revise",
          received:now,started:now,status:"running",generation:null,firstWord:null,ended:null,released:null,
          finished:null,reply:"",base:"",saved:null,held:null,settled:null,mark:null,usage:null,thinking:[],
          progress:[],error:null,stoppedBy:null,stop,over:over.promise,firstCall:null,leadCall:{failed:null,open:null}};
        await this.d.runs.put(db,run);
        this.d.runs.hold(run);
        return run;
      },"beginning a turn from the page");
      this.track((async () => {
        const signal = AbortSignal.any([stop.signal,turns.app.builds.stopping]);
        try {
          const company = await openCompany(host,{user,chat});
          try {
            const prompt = JSON.stringify({kind:run.kind,asked,owed,prompt:asked === undefined ? undefined : kept?.prompt});
            const story = new Story(turns,host,company,run,signal,prompt,async (text,end) => {
              if (asked === undefined) throw new Error("settlement");
              run.reply += text;
              run.released ??= this.d.clock.now();
              if (end) run.finished = this.d.clock.now();
            });
            await story.start(lead);
            run.status = run.finished ? "released" : "no-reply";
            if (asked === undefined) run.settled = this.d.clock.now();
          } finally { await company.close(); }
        } catch(error) {
          run.status = signal.aborted ? "stopped" : "failed";
          run.error = {code:"failed",detail:words(error)};
        } finally {
          run.ended = this.d.clock.now();
          try { await this.d.writes.run(db => this.d.runs.put(db,run),"finishing a turn from the page"); }
          finally { over.resolve(); }
        }
        if (asked !== undefined) try {
          await this.#landRevision(user,chat,revision,run.finished
          ? {from:"end",text:run.reply,told:[],how:settings.reviseReply}
          : {from:"end",failed:run.error?.detail ?? run.status,told:[]});
        } catch (error) {
          await this.#keepRevision(user,revision,"failed",{error:words(error)});
        }
      })());
      return {revision,run:id};
    } finally { q.done(); }
  }
  async reviseApply(user: string, chat: string, revision: string): Promise<RevisionRow | Refused> {
    if (this.isStopping) return { refused: await turnErrorWords(this.d.files, { user, chat }, "rpe_stopping") };
    const row = await revisionOf(this.d.store.db, user, revision);
    if (row === null || row.chat !== chat) return { refused: await turnErrorWords(this.d.files, { user, chat }, REVISE_LINES.none, { revision }) };
    if (this.d.runs.ofChat(user, chat).length > 0) return { refused: await turnErrorWords(this.d.files, { user, chat }, REVISE_LINES.running) };
    return await this.#landRevision(user, chat, revision, { from: "apply" });
  }
  async reviseDiscard(user: string, chat: string, revision: string): Promise<RevisionRow | Refused> {
    const words = async (line: string, fields: Fields = {}): Promise<Refused> => ({ refused: await turnErrorWords(this.d.files, { user, chat }, line, { revision, ...fields }) });
    if (this.isStopping) return await words("rpe_stopping");
    const intake = this.queue(user, chat);
    try {
      await intake.turn;
      if (this.isStopping) return await words("rpe_stopping");
      const row = await revisionOf(this.d.store.db, user, revision);
      if (row === null || row.chat !== chat) return await words(REVISE_LINES.none);
      let swipe = row.report?.swipe ?? null;
      const tried = swipe === null && row.status !== "discarded" ? (row.report?.tried ?? null) : null;
      if (tried !== null) {
        const look = await this.#triedSwipe(chat, tried);
        if (this.isStopping) return await words("rpe_stopping");
        if (look === null) return await words("no_lumiverse");
        if ("many" in look) {
          const why = await words(REVISE_LINES.many, { message: tried.message, count: look.many });
          await this.#keepRevision(user, revision, "paste", { error: why.refused });
          return why;
        }
        if ("found" in look) {
          swipe = look.found;
          await this.#keepRevision(user, revision, row.status, { swipe, tried: null }, look.text);
        }
      }
      if (row.status === "applied" || swipe !== null) return await words(REVISE_LINES.undo, swipe !== null ? { message: swipe.message } : {});
      if (row.status === "discarded") return row;
      const ended = await this.d.writes.run((db) => endRevision(db, user, revision, { status: "discarded" }, this.d.clock.now()), "discarding a revision");
      const going = this.d.runs.running(user, row.turn);
      if (going !== undefined) going.stop.abort(new Error(await turnErrorWords(this.d.files, { user, chat }, "player_stopped")));
      else await this.#dropAttempt(user, chat, row.turn);
      return ended ?? row;
    } finally {
      intake.done();
    }
  }
  async #triedSwipe(chat: string, tried: NonNullable<RevisionReport["tried"]>): Promise<{ found: NonNullable<RevisionReport["swipe"]>; text: string } | { many: number } | { none: true } | null> {
    const reads = this.d.reads();
    if (reads === null) return null;
    const now = (await reads.messagesById(chat, [tried.message]))[0];
    const left = new Map<string, number>();
    for (const h of tried.hashes ?? []) left.set(h, (left.get(h) ?? 0) + 1);
    const ours = (now?.saves ?? []).flatMap((s, index) => {
      if (tried.hashes === undefined) return index >= tried.count ? [{ index, s }] : [];
      const h = textHash(s.text);
      const kept = left.get(h) ?? 0;
      if (kept === 0) return [{ index, s }];
      left.set(h, kept - 1);
      return [];
    });
    const one = ours[0];
    if (one === undefined) return { none: true };
    if (ours.length > 1) return { many: ours.length };
    return { found: { message: tried.message, index: one.index, date: one.s.date, hash: textHash(one.s.text) }, text: one.s.text };
  }
  async finishRevisions(ready: (user: string, chat: string) => Promise<void>): Promise<void> {
    const user = this.d.owner();
    if (user === null) return;
    for (const row of await revisionsToFinish(this.d.store.db, user)) {
      if (this.isStopping) return;
      try {
        await ready(user, row.chat);
        await this.#landRevision(user, row.chat, row.id, { from: "finish" });
      } catch (error) {
        this.d.log.error("A revision whose swipe was added could not be finished; its apply finishes it.", { revision: row.id, chat: row.chat, error: words(error) });
      }
    }
  }
  revisionViewDeps(): RevisionViewDeps {
    return {
      store: this.d.store,
      parts: (scope) => loadGuidance(this.d.files, scope),
      reply: async (user, turn) => {
        const run = await this.d.runs.reply(user, turn);
        return run === null ? null : (run.saved ?? run.base + run.reply);
      },
      stretches: (user, chat, turn) =>
        this.d.store.db.all<{ key: string }>(
          'SELECT key FROM turn_ledger_piece JOIN turn_ledger USING ("user", turn) WHERE "user" = $1 AND chat = $2 AND turn = $3',
          [user, chat, turn],
        ),
    };
  }
  #keepRevision(user: string, id: string, status: RevisionRow["status"], patch: Partial<RevisionReport>, text?: string): Promise<RevisionRow | null> {
    return this.d.writes.run(async (db) => {
      const held = (await revisionOf(db, user, id))?.report ?? null;
      const report: RevisionReport = { notApplied: [], rebased: null, told: [], swipe: null, error: null, ...held, ...patch };
      return await endRevision(db, user, id, { status, ...(text !== undefined ? { text } : {}), report }, this.d.clock.now());
    }, "keeping where a revision stands");
  }
  async #landRevision(user: string, chat: string, id: string, landing: Landing): Promise<RevisionRow | Refused> {
    const store = this.d.store.user(user);
    const refused = async (name: string, fields: Fields = {}): Promise<Refused> => ({ refused: await turnErrorWords(this.d.files, { user, chat }, name, { revision: id, ...fields }) });
    if (this.isStopping) return await refused("rpe_stopping");
    const intake = this.queue(user, chat);
    try {
      await intake.turn;
      if (this.isStopping) return await refused("rpe_stopping");
      if (landing.from === "finish" && this.d.runs.ofChat(user, chat).length > 0) return await refused(REVISE_LINES.running);
      const row = await revisionOf(this.d.store.db, user, id);
      if (row === null) return await refused(REVISE_LINES.none);
      if (row.status === "discarded") {
        await this.#dropAttempt(user, chat, row.turn);
        return await refused(REVISE_LINES.discarded);
      }
      if (row.status === "applied") return await refused(REVISE_LINES.applied);
      let swipe = row.report?.swipe ?? null;
      const told = "told" in landing ? landing.told : (row.report?.told ?? []);
      let refusal: string | null = null;
      let mayAdd = true;
      const tried = swipe === null ? (row.report?.tried ?? null) : null;
      if (tried !== null) {
        const look = await this.#triedSwipe(chat, tried);
        if (this.isStopping) return await refused("rpe_stopping");
        if (look === null) return await refused("no_lumiverse");
        if ("found" in look) {
          swipe = look.found;
          await this.#keepRevision(user, id, row.status, { swipe, tried: null }, look.text);
        } else if ("many" in look) {
          mayAdd = false;
          refusal = (await refused(REVISE_LINES.many, { message: tried.message, count: look.many })).refused;
        }
      }
      if (swipe === null && mayAdd) {
        if (landing.from === "finish") return (tried !== null ? await this.#keepRevision(user, id, row.status, { tried: null }) : null) ?? row;
        if (landing.from === "end" ? row.status !== "running" : row.status === "running") return await refused(REVISE_LINES.goingOn);
        if ("failed" in landing) return (await this.#keepRevision(user, id, "failed", { told, error: landing.failed })) ?? row;
      }
      const text = "text" in landing ? landing.text : row.text;
      if (swipe === null && text === null) return await refused(REVISE_LINES.noText);
      const message = (await store.turn(row.revises))?.message ?? null;
      if (swipe === null && mayAdd && text !== null && message !== null && ("how" in landing ? landing.how : "swipe") === "swipe") {
        const reads = this.d.reads();
        if (reads === null) return await refused("no_lumiverse");
        const before = (await reads.messagesById(chat, [message]))[0]?.saves ?? [];
        await this.#keepRevision(user, id, row.status, { tried: { message, count: before.length, at: this.d.clock.now(), hashes: before.map((s) => textHash(s.text)) } }, text);
        let added: LvMessage | null = null;
        try {
          added = await this.d.addSwipe(user, chat, message, text);
        } catch (error) {
          refusal = words(error);
          if (error instanceof LumiverseError && error.status !== null && error.status >= 400 && error.status < 500) await this.#keepRevision(user, id, row.status, { tried: null });
        }
        if (added !== null) {
          const stored = added.saves[added.swipe] ?? { text, date: added.shown.date };
          swipe = { message, index: added.swipe, date: stored.date, hash: textHash(stored.text) };
          await this.#keepRevision(user, id, row.status, { swipe, tried: null }, stored.text);
        }
      }
      if (swipe !== null) {
        const at = swipe;
        await this.d.writes.run(() => store.tieTurn(row.turn, { message: at.message, hash: at.hash, date: at.date, status: "done" }), "tying a revision's attempt to its swipe");
        const report = await this.#revisionCompared(user, chat, row);
        return (await this.#keepRevision(user, id, "applied", { notApplied: report?.notApplied ?? [], rebased: report?.rebased ?? null, told, error: null })) ?? row;
      }
      if (message !== null && text !== null) await this.d.writes.run(() => store.tieTurn(row.turn, { message, hash: textHash(text), date: null, status: "done" }), "tying a revision's attempt to its text");
      await this.#revisionCompared(user, chat, row);
      return (await this.#keepRevision(user, id, "paste", { told, error: refusal }, text ?? undefined)) ?? row;
    } finally {
      intake.done();
      this.stateChanged(chat);
      this.project(user, chat);
    }
  }
  async #revisionCompared(user: string, chat: string, row: RevisionRow): Promise<PathReport | null> {
    const reads = this.d.reads();
    const steps = reads === null ? null : await reads.path(chat);
    if (steps === null) return null;
    const store = this.d.store.user(user);
    const report = await this.compare(user, chat, steps, null, null, await store.heardCount(chat));
    const flipped = report.swiped?.from === row.revises || report.flipped.some((f) => f.from === row.revises);
    const onPath = new Set((await store.line(chat)).map((l) => l.turn));
    if (!flipped && onPath.has(row.turn) && !onPath.has(row.revises)) await this.cancel(user, chat, row.revises);
    return report;
  }
  async #dropAttempt(user: string, chat: string, turn: string): Promise<void> {
    const store = this.d.store.user(user);
    if ((await store.turn(turn))?.status !== "open") return;
    await this.d.writes.run(() => store.dropTurn(turn), "dropping a revision's attempt");
    await this.d.ledger?.turnLeft(user, chat, turn);
  }
}

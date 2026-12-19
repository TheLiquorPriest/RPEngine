// PLAN §§1–3. Serialize admission, bind saved swipes and drain or recover work.
import { checkpoints } from "./session-state";
import { branchCompany } from "./company";
import { playStory } from "./turn-engine";

import { loadGuidance } from "../../app/guidance";

import type { ResumableTurn, ResumeOptions } from "../../app/host-contracts";

import { type ChatChange, type ChatChanges, type ShownSwipe } from "../../adapter/lumiverse/events";
import type { Feedback } from "../../adapter/lumiverse/feedback";
import type { TaggedTurn, TurnPlayer } from "../../adapter/lumiverse/provider";
import type { LvStep } from "../../adapter/lumiverse/reads";

import type { LvMessage } from "../../adapter/lumiverse/rows";

import type { ReplyStream } from "../../adapter/lumiverse/stream";
import { type TagLore, textHash } from "../../adapter/lumiverse/wire";
import { liveKind, shape } from "../../app";

import { isRecord } from "../../shared/json";

import { type PathReport, type ShownMessage } from "../../store";

import { storyRecordParts } from "../../story";

import { type StorySoFar, storySoFar } from "../../story/sofar";

import { firstHeld, withRpeMarks } from "../../story/window";

import { type RunRecord } from "../runs";
import type { HaltedRow } from "../resume";

import { turnSettings } from "../settings";

import { foundItems } from "../since";

import { type StopTurnOptions } from "../waits";
import { NO_SESSION, PARTS, type TurnLaneDeps, FEEDBACK_TOLD, FEEDBACK_CORRECTED, FEEDBACK_CONFIRMED, turnErrorWords, tokenCount } from "../turns";
export const EMPTY_REPLY_KIND = liveKind("empty_reply", {
  data: shape.object({ turn: shape.text(), message: shape.text(), off: shape.yesNo() }),
  does: "A turn ended before a word of its reply went out, and the empty reply Lumiverse kept for it stays in the chat, by its turn and message; `off` says the setting lumiverse.reply.removeEmpty is off (false: it is on, and taking the reply away failed). The page says what to do with it.",
});
export const TURN_HALTED_KIND = liveKind("turn_halted", {
  data: shape.union(
    shape.object({ turn: shape.text(), message: shape.nullable(shape.text()), cause: shape.oneOf("failed", "stopped", "limit", "restart") }),
    shape.object({ turn: shape.text(), gone: shape.literal(true) }),
  ),
  does: "A turn of the chat stopped before it finished and its work can be gone on with, by its turn, the message its reply went to (null where Lumiverse kept none) and why it stopped; or such a turn was gone on with to its end or let go (`gone`). The line under its reply, the HUD and the drawer offer Resume while it stands.",
});
export type GoOnAs = "continue" | "regenerate" | "new";
export type GoOnAnswer =
  | { started: { generation: string; as: GoOnAs; shown: "keep" | "drop" } }
  | { refused: "none" | "left" | "running" | "asked" }
  | { refused: "point"; call: number }
  | { refused: "not-started"; words: string };
interface GoOnAsk {
  lead: string;
  turn: string;
  run: string;
  session: string;
  options: ResumeOptions;
  say?: string;
  as: GoOnAs;
  message: string | null;
  base: string;
  started: Promise<string | null>;
}
function keptFirst(cut: TaggedTurn["cut"], steps: readonly LvStep[]): { id: string } | null {
  if (cut.trimmed === null) return cut.keep;
  const after = steps[steps.findIndex((s) => s.id === cut.trimmed?.to.id) + 1];
  return after === undefined ? cut.keep : { id: after.id };
}
function words(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function writtenOf(run: RunRecord, saved: LvMessage): LvMessage["saves"][number] | null {
  if (run.target === saved.id && run.swipe !== null) return saved.saves[run.swipe] ?? null;
  if (saved.saves.length === 1 && (run.target === null || run.kind === "continue")) return saved.saves[0] ?? null;
  return run.kind === "continue" && run.target === null && run.swipe !== null ? (saved.saves[run.swipe] ?? null) : null;
}
function shownText(m: LvMessage): string {
  const save = m.saves[m.swipe]?.text;
  return save !== undefined && textHash(save) === m.shown.hash ? save : m.text;
}
function joinOf(saved: string, base: string, reply: string): string | null {
  if (saved.length < base.length + reply.length || !saved.startsWith(base) || !saved.endsWith(reply)) return null;
  const join = saved.slice(base.length, saved.length - reply.length);
  return join.trim() === "" ? join : null;
}
async function unlessAborted(ready: Promise<unknown>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const aborted = Promise.withResolvers<false>();
  const onAbort = (): void => aborted.resolve(false);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([ready.then(() => true), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
type Ended = Extract<ChatChange, { kind: "generation-ended" }>;
export class Intake implements TurnPlayer, ChatChanges {
  protected readonly d: TurnLaneDeps;
  readonly #early = new Map<string, Ended>();
  readonly #taking = new Set<string>();
  readonly #stoppedAt = new Map<string, number>();
  readonly #intakes = new Map<string, Promise<void>>();
  readonly #recording = new Set<Promise<unknown>>();
  readonly #deletedTold = new Map<string, Set<string>>();
  readonly #generating = new Map<string, Set<string>>();
  readonly #lateLore = new Map<string, { generation: string; lore: TagLore[] }>();
  readonly #asks = new Map<string, GoOnAsk>();
  readonly #stop = new AbortController();
  protected get isStopping(): boolean {
    return this.#stop.signal.aborted;
  }
  constructor(deps: TurnLaneDeps) {
    this.d = deps;
  }
  stopping(): void {
    this.#stop.abort();
  }
  async wound(): Promise<void> {
    for (;;) {
      await Promise.allSettled([...this.#intakes.values()]);
      await this.d.runs.settled();
      await this.settled();
      await Promise.allSettled([...this.#callbacks]);
      if (this.pending === 0 && this.d.runs.going === 0) return;
    }
  }
  get generating(): boolean {
    for (const generations of this.#generating.values()) if (generations.size) return true;
    return false;
  }
  get pending(): number {
    return this.#intakes.size + this.#recording.size + this.#callbacks.size;
  }
  readonly #callbacks = new Set<Promise<unknown>>();
  protected track(work: Promise<unknown>): void {
    this.#callbacks.add(work);
    const end = (): void => { this.#callbacks.delete(work); };
    void work.then(end, end);
  }
  async play(tagged: TaggedTurn, out: ReplyStream, signal: AbortSignal): Promise<void> {
    const { user, chat, generation } = tagged.tag;
    const reads = this.d.reads();
    if (!reads || user !== this.d.owner()) throw new Error("story_scope_changed");
    const key = user + "\0" + chat;
    const prior = this.#intakes.get(key);
    const ready = Promise.withResolvers<void>();
    this.#intakes.set(key, ready.promise);
    this.#taking.add(generation);
    try {
      await prior;
      await this.settled();
      const { resuming } = await this.#askFor(user, chat, generation, signal);
      if (resuming) this.#asks.delete(user + "\0" + chat);
      const store = this.d.store.user(user);
      // A missing end notification can be recovered only from a matching
      // saved reply. Never adopt an unrelated message from the same chat.
      if (!resuming && (await store.chat(chat))) {
        const lost = (await this.d.runs.unsettled(user, chat)).filter((r) => r.generation && r.finished && r.reply);
        if (lost.length) {
          const path = await reads.path(chat);
          for (const r of lost) {
            const hash = textHash(r.base + r.reply);
            const matching = (path ?? []).filter(m => m.role === "assistant" &&
              (r.target ? m.id === r.target : m.shown.hash === hash));
            const ties = r.target ? undefined : await store.tiedTo(chat, matching.map(m => m.id));
            const candidates = matching.filter(m => !ties?.get(m.id)?.some(t => t.status === "done" || t.status === "cut"));
            if (candidates.length !== 1) continue;
            const [saved] = await reads.messagesById(chat, [candidates[0]!.id]);
            if (saved && joinOf(shownText(saved), r.base, r.reply) !== null)
              await this.#ended(user, { kind: "generation-ended", chat, generation: r.generation!, message: saved.id });
          }
        }
      }
      // Generation may have overtaken the insert notification. Compare the same
      // path we admit, after placement and the preceding run, excluding the draft.
      const path = async () => {
        const heard = await store.heardCount(chat), steps = await reads.path(chat);
        const { kind, target } = tagged.tag;
        if (steps && !resuming) await this.compare(user, chat, steps, kind === "new" ? target.message : null,
          kind === "swipe" || kind === "regenerate" ? target.message : null, heard);
        return steps;
      };
      await playStory({ ...this.d.mounted(), now: () => this.d.clock.now(), admitted: ready.resolve, reads, path, tagged, out, signal, stopping: this.#stop.signal,
        resume: resuming ?? undefined });
      const early = this.#early.get(generation);
      if (early) await this.#ended(user, early);
    } finally {
      this.#taking.delete(generation);
      this.#early.delete(generation);
      if (this.#intakes.get(key) === ready.promise) this.#intakes.delete(key);
      ready.resolve();
    }
  }
  changed(change: ChatChange): void {
    if (this.isStopping) return;
    const user = this.d.owner();
    if (user === null) return;
    let work: Promise<unknown> | null = null;
    if (change.kind === "generation-started") this.#generatingIn(user, change.chat).add(change.generation);
    else if (change.kind === "generation-ended") {
      this.#generatingIn(user, change.chat).delete(change.generation);
      work = this.#ended(user, change);
    } else if (change.kind === "message-deleted") work = this.#deleted(user, change.chat, change.message).then(() => this.#atRest(user, change.chat));
    else if (change.kind === "message-edited") work = this.#edited(user, change.chat, change.message, change.hidden, change.shown);
    else if (change.kind === "message-swiped" && change.updated === true) work = this.#edited(user, change.chat, change.message, null, change.shown);
    else if (change.kind === "message-swiped" && change.staged !== true) work = this.#atRest(user, change.chat);
    else if (change.kind === "message-inserted") work = this.#atRest(user, change.chat);
    else if (change.kind === "chat-forked") work = this.#forked(user, change.chat, change.from, change.ids);
    else if (change.kind === "lore-activated") work = this.#loreHeard(user, change.chat, change.lore);
    else if (change.kind === "feedback-told") work = this.#feedbackTold(user, change.generation, change.feedback);
    else if (change.kind === "chat-deleted") work = this.#chatDeleted(user, change.chat);
    if (change.kind === "message-edited" || change.kind === "message-deleted" || change.kind === "chat-forked" || change.kind === "chat-deleted") {
      const kept = this.d.hide.heard(user, change).catch((error: unknown) => this.d.log.error("A change Lumiverse told of a message RPE hid could not be kept; the chat's next hide reads it again.", { chat: change.chat, change: change.kind, error: words(error) }));
      this.#recording.add(kept);
      void kept.finally(() => this.#recording.delete(kept));
    }
    if ((change.kind === "message-deleted" || change.kind === "message-edited" || change.kind === "message-swiped" && change.updated) &&
        !this.#generatingIn(user, change.chat).size) {
      const { turns } = this.d.mounted();
      work = Promise.all([work, turns.env.store.set({user}, "correct/" + change.chat, change.message)]);
    }
    if (change.kind === "message-swiped" && !change.staged && !change.updated && !this.#generatingIn(user,change.chat).size) {
      work = Promise.all([work, this.d.mounted().turns.env.store.set({user},"fork/" + change.chat,true)]);
    }
    if (work === null) return;
    const done = work.catch((error: unknown) => this.d.log.error("A change Lumiverse told of could not be recorded; the chat's next turn finds it again.", { chat: change.chat, change: change.kind, error: words(error) }));
    this.#recording.add(done);
    void done.finally(() => this.#recording.delete(done));
    if (change.kind === "message-deleted" || change.kind === "message-edited" || change.kind === "message-swiped" || change.kind === "message-inserted" || change.kind === "chat-forked")
      void done.then(() => {
        if (this.isStopping) return;
        this.stateChanged(change.chat);
        this.project(user, change.chat);
      });
  }
  async #chatDeleted(user: string, chat: string): Promise<void> {
    const jobs = await this.d.harness().jobs.list({ user, chat, states: ["queued", "held", "running", "asking"] });
    const going = new Set([...this.d.runs.ofChat(user, chat).map((r) => r.session), ...jobs.jobs.map((j) => j.scope.session)]);
    await this.d.chats.deleted(user, chat, this.d.clock.now(), going);
    await this.d.forgetChat(user, chat);
  }
  async #feedbackTold(user: string, generation: string, said: { position: "system" | "user"; text: string } | null): Promise<void> {
    const run = await this.d.runs.byGeneration(user, generation);
    if (run === null || (run.kind !== "swipe" && run.kind !== "regenerate")) return;
    const was = await this.#feedbackOf(user, run.turn);
    const now: Feedback = said === null ? { found: "none" } : { found: "separated", position: said.position, text: said.text };
    if (was === null && now.found === "none") return;
    const at = this.d.clock.now();
    if (was !== null && JSON.stringify(was) === JSON.stringify(now)) {
      await this.d.writes.run((db) => db.run('INSERT INTO turn_told ("user", turn, kind, body, at) VALUES ($1, $2, $3, $4, $5)', [user, run.turn, FEEDBACK_CONFIRMED, JSON.stringify(now), at]), "keeping the breakdown's word on a regeneration's feedback");
      return;
    }
    await this.d.writes.run(async (db) => {
      await db.run('INSERT INTO turn_told ("user", turn, kind, body, at) VALUES ($1, $2, $3, $4, $5)', [user, run.turn, FEEDBACK_TOLD, JSON.stringify(now), at]);
      await db.run('INSERT INTO turn_told ("user", turn, kind, body, at) VALUES ($1, $2, $3, $4, $5)', [user, run.turn, FEEDBACK_CORRECTED, JSON.stringify({ was, now }), at]);
    }, "keeping the breakdown's word on a regeneration's feedback");
  }
  protected project(user: string, chat: string): void {
    if (this.isStopping) return;
    this.track(this.d.projection.refresh(user, chat).catch((error: unknown) => this.d.log.error("The chat's projection book could not be brought up to date.", { chat, error: words(error) })));
  }
  reopened(): void {
    if (this.isStopping) return;
    this.#generating.clear();
    const user = this.d.owner();
    if (user !== null) void this.d.runs.chats(user).then((chats) => {
      for (const { chat } of chats) this.project(user, chat);
    }).catch((error: unknown) => this.d.log.error("The chat projection list could not be read on reopen.", { error: words(error) }));
  }
  #generatingIn(user: string, chat: string): Set<string> {
    const key = `${user}\u0000${chat}`;
    let going = this.#generating.get(key);
    if (going === undefined) {
      going = new Set();
      this.#generating.set(key, going);
    }
    return going;
  }
  #edited(user: string, chat: string, message: string, hidden: boolean | null, shown: ShownSwipe): Promise<void> {
    const store = this.d.store.user(user);
    const his = this.#generatingIn(user, chat).size === 0;
    return this.d.writes.run(async () => {
      if (hidden !== null) await store.markHidden(chat, message, hidden);
      if (his) await store.heardEdit(chat, message, shown.date, shown.hash);
    }, "keeping a mark or an edit Lumiverse told of");
  }
  async #forked(user: string, chat: string, from: string, ids: Record<string, string>): Promise<void> {
    const store = this.d.store.user(user);
    await this.d.writes.run(async () => {
      if ((await store.chat(chat)) === null && (await store.chat(from)) !== null) await store.branchChat({ id: chat, from, map: ids });
    }, "making a chat forked from another");
    const { host, turns } = this.d.mounted();
    await branchCompany(host, turns.app, { user, chat }, from);
    await turns.env.store.set({user}, "fork/" + chat, true);
  }
  async #loreHeard(user: string, chat: string, lore: readonly TagLore[]): Promise<void> {
    await this.d.writes.run(async (db) => {
      const taking = this.#lateLore.get(`${user}\u0000${chat}`);
      if (taking !== undefined) {
        taking.lore.push(...lore);
        return;
      }
      const going = this.d.runs.ofChat(user, chat).sort((a, b) => b.received - a.received)[0];
      if (going !== undefined) await this.d.prompts.addLore(db, user, going.turn, lore);
    }, "joining lore heard late to its turn's record");
  }
  async settled(): Promise<void> {
    while (this.#recording.size > 0) await Promise.allSettled([...this.#recording]);
  }
  intakesGoing(): number {
    return this.#taking.size;
  }
  async busy(user: string, chat: string): Promise<boolean> {
    const key = `${user}\u0000${chat}`;
    if (this.d.runs.ofChat(user, chat).length > 0 || this.#intakes.has(key)) return true;
    for (const generation of this.#generating.get(key) ?? []) {
      if ((await this.d.runs.byGeneration(user, generation)) === null) return true;
    }
    return false;
  }
  stoppedAt(user: string, turn: string): number {
    return this.#stoppedAt.get(`${user}\n${turn}`) ?? 0;
  }
  async windowOf(user: string, chat: string): Promise<{ edge: string | null; hiddenReadable: boolean; hidden?: string[]; hiddenByRpe?: string[] }> {
    const { hiddenReadable } = await turnSettings(this.d.files, { user, chat, session: NO_SESSION }, this.d.log);
    const cut = await this.d.prompts.latestCut(user, chat);
    const keep = isRecord(cut) && isRecord(cut.keep) && typeof cut.keep.id === "string" ? cut.keep.id : null;
    const read = (await this.d.reads()?.path(chat)) ?? null;
    if (read === null) return { edge: keep, hiddenReadable };
    const steps = withRpeMarks(read, await this.d.hide.rpeHidden(user, chat));
    const hidden = steps.flatMap((s) => (s.hidden === true ? [s.id] : []));
    const hiddenByRpe = steps.flatMap((s) => (s.hidden === "rpe" ? [s.id] : []));
    const first = isRecord(cut) && isRecord(cut.trimmed) ? (keptFirst(cut as unknown as TaggedTurn["cut"], read)?.id ?? null) : keep;
    const kept = first === null ? 0 : steps.findIndex((s) => s.id === first);
    const at = kept < 0 ? kept : firstHeld(steps, kept, hiddenReadable);
    return { edge: at === kept ? first : (steps[at]?.id ?? null), hiddenReadable, hidden, hiddenByRpe };
  }
  async soFarAt(user: string, chat: string): Promise<StorySoFar> {
    const scope = { user, chat, session: NO_SESSION };
    const [settings, part, { edge }] = await Promise.all([turnSettings(this.d.files, scope, this.d.log), loadGuidance(this.d.files, scope).part(PARTS.storySoFar), this.windowOf(user, chat)]);
    const reads = this.d.reads();
    const steps = edge === null || reads === null ? null : await reads.path(chat);
    const kept = steps === null ? -1 : steps.findIndex((s) => s.id === edge);
    if (part?.format !== "template" || kept <= 0) return { text: "", tokens: 0, budget: settings.storySoFar.tokens, leftOut: [] };
    return storySoFar({ record: await storyRecordParts({ store: this.d.store, user, chat, turn: null }), keptFrom: kept, settings: settings.storySoFar, tokens: tokenCount(settings.charsPerToken), layout: part });
  }
  async stopAdapter(user: string, turn: string, traceRun: string) {
    const run = this.d.runs.running(user, turn);
    if (!run || run.traceRun !== traceRun || run.finished !== null || run.generation === null) return false;
    return this.d.stopGeneration(run.generation);
  }
  async stop(user: string, turn: string, options?: StopTurnOptions): Promise<boolean> {
    const run = this.d.runs.running(user, turn);
    if (!run || (options?.only === "owed" && run.finished === null)) return false;
    if (run.generation && run.finished === null) await this.d.stopGeneration(run.generation);
    run.stop.abort();
    await run.over;
    return true;
  }
  async emptyReplyLeft(user: string, turn: string): Promise<string | null> {
    const row = await this.d.store.user(user).turn(turn);
    const run = await this.d.runs.reply(user, turn);
    const reads = this.d.reads();
    if (row?.status !== "dropped" || run === null || run.reply !== "" || run.target === null || run.kind === "continue" || run.kind === "impersonate" || reads === null) return null;
    const saved = (await reads.messagesById(run.chat, [run.target]).catch(() => []))[0];
    return saved !== undefined && saved.role !== "user" && writtenOf(run, saved)?.text === "" ? saved.id : null;
  }
  protected queue(user: string, chat: string): { waiting: boolean; turn: Promise<void>; done: () => void; current(): boolean } {
    const key = `${user}\u0000${chat}`;
    const before = this.#intakes.get(key);
    const mine = Promise.withResolvers<void>();
    const tail = (before ?? Promise.resolve()).then(() => mine.promise);
    this.#intakes.set(key, tail);
    void tail.then(() => {
      if (this.#intakes.get(key) === tail) this.#intakes.delete(key);
    });
    return { current: () => this.#intakes.get(key) === tail, waiting: before !== undefined, turn: before ?? Promise.resolve(), done: () => mine.resolve() };
  }
  protected async compare(user: string, chat: string, steps: readonly LvStep[], writing: string | null, replaced: string | null, heardUpTo: number, keep: string | null = null): Promise<PathReport> {
    const store = this.d.store.user(user);
    const was = await store.path(chat);
    const before = replaced === null ? undefined : was.find((e) => e.message === replaced);
    const shown: ShownMessage[] = steps
      .filter((s) => s.id !== writing)
      .map((s) => (s.id === replaced && before !== undefined ? { id: s.id, user: false, hash: before.hash, date: before.date, hidden: s.hidden } : { id: s.id, user: s.role !== "assistant", hash: s.shown.hash, date: s.shown.date, hidden: s.hidden }));
    const prior = new Map(was.map(e => [e.message, e]));
    const changed = shown.filter(s => !s.user && (prior.get(s.id)?.hash !== s.hash || prior.get(s.id)?.date !== s.date));
    const turns = await store.tiedTo(chat, changed.map(s => s.id));
    const ties = changed.filter(s => turns.get(s.id)?.some(t =>
      (t.status === "done" || t.status === "cut") && t.date === s.date && t.hash !== s.hash));
    const read = ties.length === 0 ? [] : ((await this.d.reads()?.messagesById(chat, ties.map((s) => s.id))) ?? []);
    const swipes = new Map(read.map((m) => [m.id, m.saves.map((save) => ({ hash: textHash(save.text), date: save.date }))]));
    const report = await this.d.writes.run(async (db) => {
      const compared = await store.sync(chat, shown, heardUpTo, (message) => swipes.get(message) ?? null);
      const path = await store.path(chat);
      const head = path.findLast((e) => e.turn !== null)?.turn ?? null;
      const found = foundItems(compared, was, steps, await this.d.since.stoppedBefore(user, chat));
      await this.d.since.keep(db, user, chat, head, found, this.d.store.now());
      const marking: { message: string; kind: "edited-message" | "inserted-message" }[] = [
        ...found.flatMap((f) => (f.kind === "player_edited" ? [{ message: f.message, kind: "edited-message" as const }] : [])),
        ...found.flatMap((f) => (f.kind === "player_inserted" ? [{ message: f.message, kind: "inserted-message" as const }] : [])),
      ];
      for (const m of marking) {
        const at = path.findIndex((e) => e.message === m.message);
        if (at >= 0) await this.d.marks.set(db, user, path.slice(at + 1).flatMap((e) => (e.turn === null ? [] : [e.turn])), m.kind, this.d.clock.now(), m.message);
      }
      for (const e of compared.edited) await this.d.marks.set(db, user, [e.turn], "edited-reply", this.d.clock.now(), e.message);
      return compared;
    }, "comparing the chat's path with its turns");
    for (const f of [...report.flipped, ...(report.swiped ? [report.swiped] : [])])
      if (f.from && f.from !== keep) await this.cancel(user, chat, f.from);
    return report;
  }
  async #feedbackOf(user: string, turn: string): Promise<Feedback | null> {
    const row = await this.d.store.db.get<{ body: string }>(
      'SELECT body FROM turn_told WHERE "user" = $1 AND turn = $2 AND kind = $3 ORDER BY id DESC LIMIT 1',
      [user, turn, FEEDBACK_TOLD],
    );
    return row === null ? null : (JSON.parse(row.body) as Feedback);
  }
  async #askFor(user: string, chat: string, generation: string, signal: AbortSignal): Promise<{ press: GoOnAsk | undefined; resuming: GoOnAsk | null }> {
    const press = this.#asks.get(`${user}\u0000${chat}`);
    if (press === undefined || !(await unlessAborted(press.started, signal))) return { press, resuming: null };
    return { press, resuming: (await press.started) === generation ? press : null };
  }
  async letGo(user: string, chat: string, turn: string): Promise<boolean> {
    if (this.isStopping) return false;
    const row = await this.d.halted.of(user, turn);
    if (row === null || row.chat !== chat) return false;
    if (this.d.runs.running(user, turn)) return false;
    await this.d.writes.run(async (db) => {
      const store = this.d.store.user(user);
      if ((await store.turn(turn))?.status === "open") await store.dropTurn(turn);
      await this.d.halted.drop(db, user, turn);
    }, "letting go of a halted turn");
    const run = await this.d.runs.record(user, turn);
    if (run && run.id === row.run && run.target && run.reply === "" && run.kind !== "continue" &&
        (await this.d.store.user(user).turn(turn))?.status === "dropped") {
      if (await this.d.removeEmptyReply(user, chat, run.target, run.swipe)) await this.#atRest(user, chat);
    }
    TURN_HALTED_KIND.publish(this.d.live, chat, { turn, gone: true });
    return true;
  }
  async halted(user: string, chat: string, turn?: string): Promise<{ row: HaltedRow; resumable: ResumableTurn }[]> {
    const rows = turn === undefined ? await this.d.halted.ofChat(user, chat) : [await this.d.halted.of(user, turn)].filter((r): r is HaltedRow => r !== null && r.chat === chat);
    const out: { row: HaltedRow; resumable: ResumableTurn }[] = [];
    for (const row of rows) {
      if (this.d.runs.running(user, row.turn) !== undefined) continue;
      const { turns } = this.d.mounted();
      const rec = await this.d.runs.record(user, row.turn);
      if (!rec || rec.id !== row.run || rec.chat !== chat || rec.session !== row.session) continue;
      const scope = { user, chat, session: row.session, turn: row.turn };
      const infoRows = await turns.app.db.all<{ key: string; value: string }>(
        'SELECT key, value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'lead\'',
        [user, row.turn],
      );
      const info = Object.fromEntries(infoRows.map((m) => [m.key, m.value]));
      const definition = info.actor ?? rec.lead ?? (await turnSettings(turns.files,scope,turns.app.log)).lead;
      const start = info.start && JSON.parse(info.start);
      const data = await turns.harness.visit(scope,c => checkpoints(c,definition,turns.app.config.live.boardReadRows,start?.after,start?.conversationId));
      const settings = !data?.model && await turns.harness.definitions.get(scope,definition);
      const fallback = settings ? settings.runsOn : undefined;
      out.push({ row, resumable: {
        scope, cause:row.cause, at:row.at, calls:rec.usage?.calls ?? 0,
        usage:rec.usage ?? { calls:0,input:0,cacheRead:0,cacheWrite:0,output:0 },
        ms:rec.ended !== null && rec.started !== null ? Math.max(0,rec.ended-rec.started) : 0,
        shown:rec.saved ?? rec.reply,
        lead:{ definition, connection:data?.model?.provider ?? fallback?.connection?.id ?? "",
          model:data?.model?.modelId ?? fallback?.model ?? "" },
        points:data?.points ?? [], whole:data?.whole ?? false, parked:data?.parked ?? false,
      } });
    }
    return out;
  }
  async goOn(user: string, chat: string, turn: string, options: Omit<ResumeOptions, "shown"> & { say?: string }): Promise<GoOnAnswer> {
    const key = `${user}\u0000${chat}`;
    if (this.#asks.has(key)) return { refused: "asked" };
    const stopping = async (): Promise<GoOnAnswer> => ({ refused: "not-started", words: await turnErrorWords(this.d.files, { user, chat }, "rpe_stopping") });
    if (this.isStopping) return await stopping();
    if (this.d.runs.ofChat(user, chat).length > 0 || this.#intakes.has(key)) return { refused: "running" };
    const [kept] = await this.halted(user, chat, turn);
    if (this.isStopping) return await stopping();
    if (kept === undefined) return { refused: (await this.d.store.user(user).turn(turn))?.chat === chat ? "none" : "left" };
    const { row, resumable } = kept;
    if (options.from !== undefined && !resumable.points.some((p) => p.call === options.from)) return { refused: "point", call: options.from };
    const { say: rawSay, ...resumeOptions } = options;
    const say = typeof rawSay === "string" && rawSay.trim() !== "" ? rawSay.trim() : undefined;
    const run = await this.d.runs.record(user, turn);
    const reads = this.d.reads();
    const tied = await this.d.store.user(user).turn(turn);
    const messageId = row.message ?? tied?.message ?? null;
    const message = messageId === null || reads === null ? undefined : (await reads.messagesById(chat, [messageId]).catch(() => []))[0];
    const text = message === undefined ? null : shownText(message);
    const keep = resumable.shown !== "" && message !== undefined && text !== null && tied?.hash !== null && tied?.hash === textHash(text);
    const as: GoOnAs = keep ? "continue" : message !== undefined ? "regenerate" : "new";
    const shown = keep ? "keep" : "drop";
    if (this.isStopping) return await stopping();
    const started = this.d.startGeneration(user, chat, { type: as === "new" ? "normal" : as, message: message?.id ?? null, connection: run?.lvConnection ?? null });
    const ask: GoOnAsk = { lead:resumable.lead.definition, turn, run: row.run, session: row.session, options: { ...resumeOptions, shown }, ...(say !== undefined ? { say: say } : {}), as, message: message?.id ?? null, base: keep && text !== null ? text : "", started: started.then((id) => id, () => null) };
    this.#asks.set(key, ask);
    try {
      return { started: { generation: await started, as, shown } };
    } catch (error) {
      if (this.#asks.get(key) === ask) this.#asks.delete(key);
      return { refused: "not-started", words: words(error) };
    }
  }
  protected stateChanged(chat: string): void {
    this.d.live.publish(chat, { kind: "state", data: {} });
  }
  async #atRest(user: string, chat: string, ending: string | null = null): Promise<void> {
    const reads = this.d.reads();
    const store = this.d.store.user(user);
    const going = (): boolean => this.#generatingIn(user, chat).size > 0 || this.d.runs.ofChat(user, chat).some((r) => r.turn !== ending);
    if (this.isStopping || reads === null || going()) return;
    const intake = this.queue(user, chat);
    try {
      if (intake.waiting) return;
      if ((await store.chat(chat)) === null || going()) return;
      const steps = await reads.path(chat);
      if (steps === null || going()) return;
      await this.compare(user, chat, steps, null, null, await store.heardCount(chat));
      await this.d.notes.follow(user, chat, { turns: (await store.line(chat)).map((l) => l.turn), branchOf: (await store.chat(chat))?.sourceChat ?? null });
    } finally {
      intake.done();
    }
  }
  async #deleted(user: string, chat: string, message: string): Promise<void> {
    const store = this.d.store.user(user);
    const forgotten = this.d.writes.run(() => store.heardDeleted(chat, message), "forgetting what was heard of a deleted message");
    const tied = (await store.chat(chat)) === null ? [] : await store.swipes(chat, message);
    const running = this.d.runs.ofChat(user, chat).filter((r) => r.target === message);
    const turns = new Set([...tied.map((t) => t.id), ...running.map((r) => r.turn)]);
    const chatKey = `${user}\u0000${chat}`;
    const told = this.#deletedTold.get(chatKey) ?? new Set<string>();
    for (const turn of turns) told.add(turn);
    this.#deletedTold.set(chatKey, told);
    await Promise.all([forgotten, ...[...turns].map((turn) => this.cancel(user, chat, turn))]);
    const halted = await this.d.halted.byMessage(user, chat, message);
    if (halted !== null) await this.letGo(user, chat, halted.turn);
  }
  protected async cancel(user: string, chat: string, turn: string) {
    if ((await this.d.store.user(user).turn(turn))?.chat !== chat) return;
    this.d.runs.running(user, turn)?.stop.abort();
    await this.d.ledger?.turnLeft(user, chat, turn);
  }
  get activity() { return Number(this.generating) + this.pending; }
  async prepared() { await this.wound(); }
  async preload() {
    const { runs, writes, clock, halted } = this.d;
    for (const run of await runs.leftGoing()) await writes.run(async (db) => {
      const { user, turn, chat, session, id, target } = run;
      await runs.put(db, { ...run, status: "stopped", ended: clock.now() });
      if (run.generation && run.finished === null)
        await halted.put(db, { user, turn, chat, session, run: id, message: target, cause: "restart", at: clock.now() });
    }, "recovering an interrupted turn");
  }
  async sessionsAfter(user: string, chat: string, turn: string) {
    const row = await this.d.store.user(user).turn(turn);
    if (row?.chat === chat) this.stateChanged(chat);
  }
  async settledTurn(user: string, chat: string, turn: string) {
    await this.d.starts?.delete(user, turn);
    await this.d.ledger?.settled();
    await this.sessionsAfter(user, chat, turn);
  }
  async #ended(user: string, change: Ended): Promise<void> {
    const run: RunRecord | null = await this.d.runs.byGeneration(user, change.generation);
    if (run === null) {
      if (this.#taking.has(change.generation)) this.#early.set(change.generation, change);
      return;
    }
    if (run.settled !== null) return;
    const store = this.d.store.user(user);
    const live = this.d.runs.running(user, run.turn);
    const held = live !== undefined && live.id === run.id ? live : undefined;
    const settle = (also: Partial<RunRecord> = {}): RunRecord => {
      const at = { ...also, settled: this.d.clock.now() };
      return held !== undefined ? Object.assign(held, at) : { ...run, ...at };
    };
    const turn = await store.turn(run.turn);
    if (turn === null || turn.status === "dropped") {
      const record = settle();
      await this.d.writes.run((db) => this.d.runs.put(db, record), "recording a generation's end");
      return;
    }
    const cut = change.stopped === true || run.finished === null;
    const message = run.kind === "impersonate" ? null : (change.message ?? (cut ? run.target : null));
    const reads = this.d.reads();
    const saved = message === null || reads === null ? undefined : (await reads.messagesById(change.chat, [message]))[0];
    const written = saved === undefined ? undefined : writtenOf(run, saved);
    if (written === null) return;
    if (this.isStopping) return;
    if ((await this.d.halted.of(user, run.turn)) && (!written || written.text === run.base)) return;
    if (!saved || !written || (cut && written.text === run.base)) {
      await this.d.writes.run(async (db) => {
        if (this.isStopping) return;
        await this.d.runs.put(db, settle());
        if ((await store.turn(run.turn))?.status === "open") await store.dropTurn(run.turn);
      }, "dropping an attempt that saved nothing");
      this.stateChanged(run.chat);
      return;
    }
    const joined = (run.kind === "resume" || run.kind === "continue") && run.base !== "" ? joinOf(written.text, run.base, run.reply) : null;
    const record = settle(joined !== null ? { saved: null, base: run.base + joined } : { saved: written.text === run.base + run.reply ? null : written.text });
    await this.d.writes.run(async (db) => {
      if (run.kind === "continue" && joined !== null) {
        const previous = (await store.path(run.chat)).findLast((e) => e.message === saved.id && e.hash === textHash(run.base))?.turn;
        if (previous && previous !== run.turn && (await store.turn(run.turn))?.status === "open") {
          record.held = run.turn;
          await store.joinTurn(run.turn, previous);
          await this.d.runs.join(db, record, previous);
        }
      }
      await store.tieTurn(record.turn, { message: saved.id, hash: textHash(written.text), date: written.date, status: cut ? "cut" : "done" });
      await this.d.runs.put(db, record);
      if (!cut) await this.d.halted.drop(db, user, run.turn);
      if (record.saved !== null) await this.d.marks.set(db, user, [run.turn], "saved-otherwise", this.d.clock.now());
    }, "tying a turn to its saved message");
    this.stateChanged(run.chat);
    if (!cut && run.kind === "resume") TURN_HALTED_KIND.publish(this.d.live, run.chat, { turn: run.turn, gone: true });
    if (!this.isStopping) {
      const { buildFurther } = this.d.mounted().turns;
      if (!cut) {
        const hide = async () => {
          await held?.over;
          if (this.isStopping) return;
          this.d.tidy(user);
          await this.d.hide.afterTurn(user, run.chat, run.turn);
        };
        this.track(hide());
      }
      await buildFurther.releaseHeld(user, run.chat, run.turn);
      if (!cut && !this.isStopping) await buildFurther.maybeAutoBuildFurther(user, run.chat, run.turn);
    }
  }
}

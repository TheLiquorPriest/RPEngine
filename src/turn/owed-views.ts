// The post-reply owed views (`turn:owed(<lane>)` and `turn:staged`, patch 4.01 task 4.58 (b);
// `4.01-means.md` section 5.11, `4.01-workflows.md` sections 8 and 11):
//   - `turn:owed(<lane>)`, laid out by `guidance/.prompts/turn-owed.md`: every reply that lane has
//     not yet recorded on the chat's current path, oldest first, with its reply as it went out
//     (marking edits), its outline and tables by name with token counts, people asked alone, told
//     beats' parts in `turn.toldWindow`, people present and silent, commitments (story threads with
//     `by`), what each writer said with each part, what the turn staged (for the Clerk), Promises
//     made in the turn (hook-ready for 4.69), and what an interrupted earlier owed piece already
//     recorded (`begun`).
//   - `turn:staged`, laid out by `guidance/.prompts/turn-staged.md`: what a turn staged before its
//     reply, as a structured list (clock moves, rolls, spots, moves, where people ended, items
//     changing hands, payments, improvised records, and other engine changes).
//
// Nothing here authors prose for a model: every sentence comes from `guidance/.prompts/turn-owed.md`
// and `guidance/.prompts/turn-staged.md`.

import type { JsonObject, Log } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, Scope } from "../app/host-contracts";
type WindowsApi = import("./lane").PlacingHarness["windows"];
type SharedWindowView = NonNullable<Awaited<ReturnType<import("./lane").PlacingHarness["windows"]["read"]>>>;
import { type Fields, type Guidance, loadGuidance } from "../app/guidance";
import { calendarOf, formatClock } from "../engine/calendar";
import { isRecord } from "../shared/json";
import { type ChangeRow, JoinedTurnError, type Store, StoreInputError, type StoreState } from "../store";
import { stageAt } from "./stage";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import type { TreeFiles } from "../tree";
import { normalizeOwedLane, normalizePersonKey, postingEvidence, type TurnLedger, type TurnLedgerStore } from "./ledger";
import type { Runs } from "./runs";
import { turnSettings } from "./settings";

/** The host view name for a turn's staged writes (`turn:staged`). */
export const TURN_STAGED_VIEW = "turn:staged";

/** Matches `turn:owed(<lane>)`. */
const TURN_OWED_RE = /^turn:owed\(([^)]+)\)$/;

/** Matches `turn:staged(<turn>)`. */
const TURN_STAGED_ARG_RE = /^turn:staged\(([^)]+)\)$/;

/** Parses `turn:owed(<lane>)`, returning the canonical head lane (`keeper`, `clerk`, `director`) or null. */
export function parseTurnOwedView(ref: string): "keeper" | "clerk" | "director" | null {
  const match = TURN_OWED_RE.exec(ref.trim());
  if (match === null) return null;
  return normalizeOwedLane(match[1] ?? "");
}

/** Parses `turn:staged` or `turn:staged(<turn>)`; returns `{ turn }` (undefined means scope turn) or null. */
export function parseTurnStagedView(ref: string): { turn?: string } | null {
  const trimmed = ref.trim();
  if (trimmed === TURN_STAGED_VIEW) return {};
  const match = TURN_STAGED_ARG_RE.exec(trimmed);
  if (match === null) return null;
  const arg = (match[1] ?? "").trim();
  return arg === "" ? {} : { turn: arg };
}

export interface OwedViewDeps {
  store: Store;
  runs: Runs;
  files: TreeFiles;
  ledger: TurnLedgerStore;
  windows(): Pick<WindowsApi, "read">;
  log: Log;
}

/** Estimates tokens of a shared window's current parts + conversation lines at `charsPerToken`. */
function windowTokens(view: SharedWindowView, charsPerToken: number): number {
  let chars = 0;
  for (const part of view.parts) chars += (part.versions.at(-1)?.text.length ?? 0) + part.name.length;
  for (const line of view.conversation) chars += line.text.length + line.from.length;
  return Math.max(1, Math.ceil(chars / Math.max(1, charsPerToken)));
}

/** Formats a world clock value in minutes using the chat's world calendar, falling back to `t=<minutes>`. */
async function formatStoryTime(store: Store, user: string, chat: string, minutes: number | null): Promise<string | undefined> {
  if (minutes === null) return undefined;
  const rev = (await store.user(user).chat(chat))?.revision ?? null;
  const doc = rev === null ? undefined : store.env.worlds(rev);
  if (doc === undefined) return `${minutes} min`;
  try {
    return formatClock(calendarOf(doc), minutes);
  } catch {
    return `${minutes} min`;
  }
}

/** Compact printable representation of a change value for `turn-staged.md`'s `other` row. */
function compactValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 157)}...` : value;
  const raw = JSON.stringify(value);
  return raw.length > 160 ? `${raw.slice(0, 157)}...` : raw;
}

/** Resolves an entity or place id to its display name in the world if known. */
function displayName(store: Store, state: StoreState | null, id: string): string {
  const clean = id.replace(/^(?:entity|place):/, "");
  if (state !== null) {
    const entity = state.world.entities[clean];
    if (entity !== undefined && typeof entity.name === "string" && entity.name !== "") return entity.name;
    const doc = store.env.worlds(state.world.revision);
    const place = doc?.places[clean];
    if (place !== undefined && typeof place.name === "string" && place.name !== "") return place.name;
  }
  return clean;
}

/** Renders `turn:staged` for one turn using `guidance/.prompts/turn-staged.md`. */
export async function renderTurnStaged(
  deps: OwedViewDeps,
  scope: Scope,
  turnId: string | undefined,
  guidanceInput?: Guidance,
  ledgerInput?: TurnLedger,
): Promise<string | null> {
  const guidance = guidanceInput ?? loadGuidance(deps.files, scope);
  const part = await guidance.part("turn-staged");
  if (part?.format !== "template") return null;
  if (turnId === undefined) return part.render({ none: true }).text.trim();

  const u = deps.store.user(scope.user);
  const turnRow = await u.turn(turnId);
  if (turnRow === null || turnRow.chat !== scope.chat) return part.render({ none: true }).text.trim();

  const ledger = ledgerInput ?? (await deps.ledger.read(scope.user, scope.chat, turnId));
  const releasedAt = ledger.releasedAt;
  const watermark = await deps.ledger.releaseWatermark(scope.user, turnId);

  // Pre-reply staged changes: changes belonging to the turn itself (not post-reply owed jobs).
  const staged: ChangeRow[] = (await u.changes(turnId)).filter((c) => {
    if (!c.applied || c.job !== null || c.lane !== "engine") return false;
    // A later write can share the release millisecond. Older turns have only the time.
    return watermark !== null ? c.ord <= watermark.ord : releasedAt === null || c.created <= releasedAt;
  });

  const clockMoves: JsonObject[] = [];
  const rolls: JsonObject[] = [];
  const spots: JsonObject[] = [];
  const moves: JsonObject[] = [];
  const ended: JsonObject[] = [];
  const hands: JsonObject[] = [];
  const paid: JsonObject[] = [];
  const improvised: JsonObject[] = [];
  const other: JsonObject[] = [];

  const movedPeople = new Set<string>();
  const spotIdsSeen = new Set<string>();

  let startClock: number | null = null;
  let endClock: number | null = null;
  let endState: StoreState | null = null;
  let startEntities: Record<string, { place?: unknown; name?: string }> = {};
  let endEntities: Record<string, { place?: unknown; name?: string }> = {};
  try {
    const startState = (await u.startOf(turnId)).state;
    const endFolded = (await u.stateAt(turnId)).state;
    endState = endFolded;
    startClock = startState.world.clock;
    endClock = endFolded.world.clock;
    startEntities = startState.world.entities as unknown as Record<string, { place?: unknown; name?: string }>;
    endEntities = endFolded.world.entities as unknown as Record<string, { place?: unknown; name?: string }>;
  } catch (error) {
    if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
    // State may not fold if revision is missing; continue from raw changes.
  }
  const nameOf = (id: string): string => displayName(deps.store, endState, id);

  const isClockOp = (op: string): boolean => op === "clock" || op === "time" || op === "timelapse" || op === "pass_time";
  const lastClockIdx = staged.findLastIndex((c) => isClockOp(c.op));
  let curClock: number | null = startClock;
  const currentPlace = new Map<string, string>();

  for (let i = 0; i < staged.length; i += 1) {
    const c = staged[i]!;
    const val = isRecord(c.value) ? c.value : null;
    const by = c.by ?? undefined;

    if (c.source === "improvised") {
      const id = (val !== null ? (typeof val.id === "string" ? val.id : typeof val.entity === "string" ? val.entity : typeof val.about === "string" ? val.about : undefined) : undefined) ?? `change:${c.id}`;
      const name = (val !== null && typeof val.name === "string" ? val.name : undefined) ?? nameOf(id);
      improvised.push({ name, id, ...(by !== undefined ? { by } : {}) });
    }

    if (isClockOp(c.op)) {
      const prevClock = curClock;
      let nextClock: number | null = null;
      if (val !== null) {
        if (typeof val.minutes === "number" && Number.isFinite(val.minutes) && prevClock !== null) nextClock = prevClock + val.minutes;
        else if (typeof val.hours === "number" && Number.isFinite(val.hours) && prevClock !== null) nextClock = prevClock + Math.round(val.hours * 60);
        else if (typeof val.days === "number" && Number.isFinite(val.days) && prevClock !== null) nextClock = prevClock + Math.round(val.days * 1440);
        else if (typeof val.delta === "number" && Number.isFinite(val.delta) && prevClock !== null) nextClock = prevClock + val.delta;
        else if (typeof val.clock === "number" && Number.isFinite(val.clock)) nextClock = val.clock;
        else if (typeof val.to === "number" && Number.isFinite(val.to)) nextClock = val.to;
        else if (typeof val.at === "number" && Number.isFinite(val.at)) nextClock = val.at;
      }
      if (nextClock === null && i === lastClockIdx) nextClock = endClock;
      const fromText = (await formatStoryTime(deps.store, scope.user, scope.chat, prevClock)) ?? "before";
      const toText = (await formatStoryTime(deps.store, scope.user, scope.chat, nextClock)) ?? (val !== null && typeof val.time === "string" ? val.time : "after");
      if (nextClock !== null) curClock = nextClock;
      clockMoves.push({ from: fromText, to: toText, ...(by !== undefined ? { by } : {}) });
      continue;
    }

    if (c.op === "roll" || c.op === "check" || (c.op === "act" && val !== null && (val.roll !== undefined || val.result !== undefined))) {
      const what = val !== null && typeof val.action === "string" ? val.action : val !== null && typeof val.what === "string" ? val.what : c.op;
      const result = val !== null && val.result !== undefined ? compactValue(val.result) : compactValue(c.value);
      rolls.push({ what, result, ...(by !== undefined ? { by } : {}) });
      continue;
    }

    if (c.op === "move" && val !== null && typeof val.entity === "string" && typeof val.to === "string") {
      const prevPlace = currentPlace.get(val.entity) ?? startEntities[val.entity]?.place;
      const from = typeof prevPlace === "string" ? nameOf(prevPlace) : "unknown";
      const to = nameOf(val.to);
      currentPlace.set(val.entity, val.to);
      movedPeople.add(val.entity);
      moves.push({ who: nameOf(val.entity), from, to });
      continue;
    }

    if (c.op === "item" && val !== null && isRecord(val.change)) {
      const ch = val.change;
      if ((ch.do === "hand" || ch.do === "move") && typeof ch.item === "string") {
        const what = nameOf(ch.item);
        const from = typeof ch.from === "string" ? nameOf(ch.from) : "before";
        const to = typeof ch.to === "string" ? nameOf(ch.to) : isRecord(ch.to) && typeof ch.to.holder === "string" ? nameOf(ch.to.holder) : compactValue(ch.to);
        hands.push({ what, from, to, ...(typeof ch.how === "string" ? { how: ch.how } : {}) });
        continue;
      }
    }

    const posting = postingEvidence(c);
    if (posting !== undefined) {
      // A balanced posting can have several debits and credits. Preserve every line
      // and the durable id even when there is no matching journal annotation.
      other.push({ op: c.op, value: JSON.stringify({ change: c.id, ...posting }), ...(by !== undefined ? { by } : {}) });
      continue;
    }
    if (c.op === "post" || c.op === "pay" || c.op === "adjust") {
      const payer = val !== null && typeof val.payer === "string" ? nameOf(val.payer) : val !== null && typeof val.from === "string" ? nameOf(val.from) : "unknown";
      const payee = val !== null && typeof val.payee === "string" ? nameOf(val.payee) : val !== null && typeof val.to === "string" ? nameOf(val.to) : "unknown";
      const amount = val !== null && (typeof val.amount === "string" || typeof val.amount === "number") ? String(val.amount) : val !== null && typeof val.cents === "number" ? String(val.cents) : compactValue(c.value);
      const account = val !== null && typeof val.account === "string" ? val.account : "ledger";
      const what = val !== null && typeof val.what === "string" ? val.what : val !== null && typeof val.memo === "string" ? val.memo : undefined;
      paid.push({ payer, payee, amount, account, ...(what !== undefined ? { what } : {}) });
      continue;
    }

    if (c.op === "spawn" && val !== null) {
      const id = typeof val.id === "string" ? val.id : `change:${c.id}`;
      const name = typeof val.name === "string" ? val.name : id;
      if (val.kind === "place") {
        spotIdsSeen.add(id);
        spots.push({ name, id, made: true, ...(by !== undefined ? { by } : {}) });
        continue;
      }
    }

    if (c.op === "add" && val !== null && typeof val.path === "string" && val.path.startsWith("/places/")) {
      const id = val.path.slice("/places/".length).split("/")[0] ?? val.path;
      const pv = isRecord(val.value) ? val.value : null;
      const name = typeof pv?.name === "string" ? pv.name : nameOf(id);
      spotIdsSeen.add(id);
      spots.push({ name, id, made: true, ...(by !== undefined ? { by } : {}) });
      continue;
    }

    const about = val !== null && typeof val.entity === "string" ? nameOf(val.entity) : val !== null && typeof val.about === "string" ? nameOf(val.about) : undefined;
    other.push({ op: c.op, ...(about !== undefined ? { about } : {}), value: compactValue(c.value), ...(by !== undefined ? { by } : {}) });
  }

  // If the clock moved without an explicit `clock` op (e.g. via an `act` or `effect` op), still show the clock move.
  if (clockMoves.length === 0 && startClock !== null && endClock !== null && startClock !== endClock) {
    clockMoves.push({
      from: (await formatStoryTime(deps.store, scope.user, scope.chat, startClock)) ?? String(startClock),
      to: (await formatStoryTime(deps.store, scope.user, scope.chat, endClock)) ?? String(endClock),
    });
  }

  // Include spots recorded on the ledger (4.65 / 4.68 seams) that weren't already listed from spawn/add ops.
  for (const s of ledger.spots) {
    if (spotIdsSeen.has(s.spot)) continue;
    spotIdsSeen.add(s.spot);
    const matchingPromise = ledger.promises.find((p) => p.ref === `place:${s.spot}` || p.ref === s.spot);
    spots.push({
      name: nameOf(s.spot),
      id: s.spot,
      made: false,
      ...(s.beat !== null ? { for: s.beat } : {}),
      ...(matchingPromise !== undefined && matchingPromise.owed.length > 0 ? { promised: matchingPromise.owed.join(", ") } : {}),
    });
  }

  // Where people who moved ended up.
  for (const id of movedPeople) {
    const endPlace = endEntities[id]?.place;
    if (typeof endPlace === "string" && endPlace !== "") {
      ended.push({ who: nameOf(id), where: nameOf(endPlace) });
    }
  }

  const clockNow = await formatStoryTime(deps.store, scope.user, scope.chat, endClock);
  const clockField = clockMoves.length > 0 ? { moves: clockMoves, now: clockNow ?? "" } : undefined;
  const hasAnything =
    clockField !== undefined ||
    rolls.length > 0 ||
    spots.length > 0 ||
    moves.length > 0 ||
    ended.length > 0 ||
    hands.length > 0 ||
    paid.length > 0 ||
    other.length > 0 ||
    improvised.length > 0;

  if (!hasAnything) return part.render({ none: true }).text.trim();

  const fields: Fields = {
    ...(clockField !== undefined ? { clock: clockField } : {}),
    ...(rolls.length > 0 ? { rolls } : {}),
    ...(spots.length > 0 ? { spots } : {}),
    ...(moves.length > 0 ? { moves } : {}),
    ...(ended.length > 0 ? { ended } : {}),
    ...(hands.length > 0 ? { hands } : {}),
    ...(paid.length > 0 ? { paid } : {}),
    ...(other.length > 0 ? { other } : {}),
    ...(improvised.length > 0 ? { improvised } : {}),
  };
  return part.render(fields).text.trim();
}

/** Renders `turn:owed(<lane>)` using `guidance/.prompts/turn-owed.md`. */
export async function renderTurnOwed(
  deps: OwedViewDeps,
  scope: Scope,
  agent: AgentRef,
  lane: "keeper" | "clerk" | "director",
  moment: AttachMoment,
  guidanceInput?: Guidance,
): Promise<string | null> {
  const guidance = (guidanceInput ?? loadGuidance(deps.files, scope)).as(agent.definition);
  const part = await guidance.part("turn-owed");
  if (part?.format !== "template") return null;

  await deps.ledger.settled();
  const settings = await turnSettings(deps.files, scope, deps.log);
  const owedTurns = await deps.ledger.owedTurnsForLane(scope.user, scope.chat, lane, scope.turn);

  // Register the exact list of turns handed to this owed piece so its clean end closes them all (4.56 (c), 4.58 (a)).
  if (moment.preview !== true && owedTurns.length > 0) {
    await deps.ledger.recordOwedStart(scope.user, {
      agent: agent.id,
      ...(agent.job !== undefined ? { job: agent.job } : {}),
      turns: owedTurns.map((t) => t.turn),
    });
  }

  if (owedTurns.length === 0) return part.render({ none: true }).text.trim();

  const u = deps.store.user(scope.user);
  const path = (await u.chat(scope.chat)) === null ? [] : await u.path(scope.chat);
  const indexByTurn = new Map<string, number>();
  for (let i = 0; i < path.length; i++) {
    const t = path[i]?.turn;
    if (t !== null && t !== undefined) indexByTurn.set(t, i);
  }
  const windowsApi = deps.windows();

  const turnsData: JsonObject[] = [];
  for (const { turn } of owedTurns) {
    const ledger = await deps.ledger.read(scope.user, scope.chat, turn);
    const turnRow = await u.turn(turn);
    const turnRuns = await deps.runs.ofTurn(scope.user, turn);
    const replyRun = turnRuns.findLast((r) => r.kind !== "settle");
    const releasedText = replyRun === undefined ? "" : replyRun.base + replyRun.reply;
    const replyText = replyRun === undefined ? "" : (replyRun.saved ?? releasedText);
    const edited = replyRun !== undefined && replyRun.saved !== null && replyRun.saved !== releasedText;
    const msgIndex = indexByTurn.get(turn);
    const messageLabel = msgIndex !== undefined ? String(msgIndex) : (turnRow?.message ?? ledger.message.id ?? turn);
    const storyTime = await formatStoryTime(deps.store, scope.user, scope.chat, turnRow?.storyTime ?? null);

    const turnSession = turnRuns.at(-1)?.session ?? scope.session;
    const turnScope: Scope & { turn: string } = { user: scope.user, chat: scope.chat, session: turnSession, turn };

    // Outline window + token count.
    let outlineField: JsonObject | undefined;
    if (ledger.outline.present) {
      const outlineView = await windowsApi.read(turnScope, ledger.outline.window).catch(() => undefined);
      outlineField = {
        outline: ledger.outline.window,
        ...(outlineView !== undefined ? { tokens: windowTokens(outlineView, settings.charsPerToken) } : {}),
      };
    }

    // Table windows (`play/*`) by name, beats, people, tokens: discovered from ledger spots/speech/pieces and turn windows folder.
    const tableNames = new Set<string>();
    for (const s of ledger.spots) {
      if (s.kind === "table") tableNames.add(s.key);
    }
    for (const s of ledger.said) {
      if (s.window && s.to.startsWith("play/")) tableNames.add(s.to);
    }
    for (const p of ledger.pieces) {
      if (p.window !== null && p.window.startsWith("play/")) tableNames.add(p.window);
    }
    try {
      const places = await deps.files.places(turnScope);
      if (places.turn !== undefined) {
        const prefix = `${places.turn}windows/play/`;
        const found = await deps.files.find(turnScope, { by: "list", path: prefix, depth: 3, limit: 64 }).catch(() => null);
        if (found?.status === "found") {
          for (const hit of found.hits) {
            if (!hit.path.startsWith(prefix) || !hit.path.endsWith("/record.jsonl")) continue;
            const rel = hit.path.slice(prefix.length, -"/record.jsonl".length);
            if (rel !== "") tableNames.add(`play/${rel}`);
          }
        }
      }
    } catch {
      // Optional folder scan; ledger references still apply.
    }
    const tables: JsonObject[] = [];
    const tablePeople = new Set<string>();
    for (const winName of [...tableNames].sort()) {
      const view = await windowsApi.read(turnScope, winName).catch(() => undefined);
      const shortName = winName.startsWith("play/") ? winName.slice("play/".length) : winName;
      const spotBeats = ledger.spots.filter((s) => s.kind === "table" && s.key === winName && s.beat !== null).map((s) => s.beat!);
      const peopleSet = new Set<string>();
      if (view !== undefined) {
        for (const who of [view.members.owner, ...view.members.writers, ...view.members.readers]) {
          const pk = normalizePersonKey(who);
          if (pk !== null) {
            peopleSet.add(pk);
            tablePeople.add(pk);
          }
        }
      }
      for (const beatName of spotBeats) {
        const beat = ledger.outline.beats.find((b) => b.part === beatName);
        if (beat !== undefined) {
          for (const p of beat.people) {
            const pk = normalizePersonKey(p);
            if (pk !== null) {
              peopleSet.add(pk);
              tablePeople.add(pk);
            }
          }
        }
      }
      const peopleList = [...peopleSet].sort();
      tables.push({
        name: shortName,
        window: winName,
        ...(spotBeats.length > 0 ? { beats: spotBeats.join(", ") } : {}),
        ...(peopleList.length > 0 ? { people: peopleList.join(", ") } : {}),
        ...(view !== undefined ? { tokens: windowTokens(view, settings.charsPerToken) } : {}),
      });
    }

    // Asked alone: outline beats marked `asked`, plus direct speech to a person not at a table.
    const asked: JsonObject[] = [];
    const askedPeople = new Set<string>();
    for (const beat of ledger.outline.beats) {
      if (beat.mode !== "asked") continue;
      for (const raw of beat.people) {
        const pk = normalizePersonKey(raw);
        if (pk === null) continue;
        askedPeople.add(pk);
        asked.push({ who: pk, beat: beat.part });
      }
    }
    for (const s of ledger.said) {
      if (s.window) continue;
      const pk = normalizePersonKey(s.to);
      if (pk !== null && !askedPeople.has(pk) && !tablePeople.has(pk)) {
        askedPeople.add(pk);
        asked.push({ who: pk });
      }
    }

    // Keeper-specific: told beats (`turn.toldWindow`), silent people on stage, and commitments (`threads` with `by`).
    let toldField: JsonObject | undefined;
    let silentText: string | undefined;
    let commitmentsField: JsonObject | undefined;
    const toldPeople = new Set<string>();
    if (lane === "keeper") {
      const toldWin = settings.toldWindow;
      const toldView = await windowsApi.read(turnScope, toldWin).catch(() => undefined);
      const toldParts = new Set<string>((toldView?.parts ?? []).map((p) => p.name));
      const toldBeats: JsonObject[] = [];
      const seenTold = new Set<string>();
      for (const beat of ledger.outline.beats) {
        if (beat.mode !== "told") continue;
        seenTold.add(beat.part);
        const people = beat.people.map((p) => normalizePersonKey(p)).filter((p): p is string => p !== null);
        for (const p of people) toldPeople.add(p);
        toldBeats.push({
          beat: beat.part,
          window: toldWin,
          settled: toldParts.has(beat.part),
          ...(people.length > 0 ? { people: people.join(", ") } : {}),
        });
      }
      for (const partName of toldParts) {
        if (seenTold.has(partName)) continue;
        toldBeats.push({ beat: partName, window: toldWin, settled: true });
      }
      if (toldBeats.length > 0) toldField = { window: toldWin, beats: toldBeats };

      // Present and silent + commitments (`threads` with `by`).
      try {
        const onStage = (await stageAt(deps.store, scope.user, scope.chat, turn))?.who ?? [];
        const record = (await u.chat(scope.chat)) !== null ? await StoryRecord.read(deps.store, scope.user, await storyAt(u, scope.chat, turn)) : null;
        const keeperState = { onStage, record };
        const silent: string[] = [];
        for (const id of keeperState.onStage) {
          const pk = normalizePersonKey(id, "character");
          if (pk === null) continue;
          if (!tablePeople.has(pk) && !askedPeople.has(pk) && !toldPeople.has(pk)) silent.push(pk);
        }
        if (silent.length > 0) silentText = silent.join(", ");

        if (keeperState.record !== null) {
          const items: JsonObject[] = [];
          for (const th of keeperState.record.of("thread")) {
            if (th.dropped) continue;
            const by = th.fields.by;
            if (typeof by !== "string" || by.trim() === "") continue;
            const what =
              (typeof th.fields.title === "string" && th.fields.title !== "" ? th.fields.title : null) ??
              (typeof th.fields.name === "string" && th.fields.name !== "" ? th.fields.name : null) ??
              (typeof th.fields.text === "string" && th.fields.text !== "" ? th.fields.text : null) ??
              (typeof th.fields.state === "string" && th.fields.state !== "" ? th.fields.state : null) ??
              th.id;
            const outcome =
              typeof th.fields.end === "string"
                ? th.fields.end
                : typeof th.fields.outcome === "string"
                  ? th.fields.outcome
                  : typeof th.fields.commitment === "string"
                    ? th.fields.commitment
                    : typeof th.fields.status === "string"
                      ? th.fields.status
                      : typeof th.fields.stands === "string" && th.fields.stands !== ""
                        ? "stands"
                        : "open";
            const toldAtTable = th.fields.told === true || th.fields.told_at_table === true || th.fields.toldAtTable === true;
            items.push({
              who: by.trim(),
              what,
              ...(outcome === "stands" ? { stands: true } : outcome === "put_back" ? { put_back: true } : outcome === "let_go" ? { let_go: true } : { open: true }),
              ...(toldAtTable ? { told_at_table: true } : {}),
            });
          }
          if (items.length > 0) commitmentsField = { items };
        }
      } catch (error) {
        if (!(error instanceof StoreInputError || error instanceof JoinedTurnError)) throw error;
        // Stage/story record unreadable for turns with missing revision or no cast record.
      }
    }

    // What its writer said with each part.
    const writerParts: JsonObject[] = ledger.parts
      .filter((p) => p.writerWords !== null && p.writerWords.trim() !== "")
      .map((p) => ({
        part: p.part,
        ...(p.by !== null ? { by: p.by.plays ?? p.by.key ?? p.by.definition } : {}),
        said: p.writerWords!.trim(),
      }));
    const writerSaidField = writerParts.length > 0 ? { parts: writerParts } : undefined;

    // Clerk-specific: staged writes (`turn:staged`) and Promises made in this turn.
    let stagedText: string | undefined;
    let promisesText: string | undefined;
    if (lane === "clerk") {
      const renderedStaged = await renderTurnStaged(deps, turnScope, turn, guidance, ledger);
      if (renderedStaged !== null && renderedStaged.trim() !== "") stagedText = renderedStaged;
      if (ledger.promises.length > 0) {
        promisesText = ledger.promises
          .map((p) => {
            const detail = [
              p.settled !== null ? `settled: ${p.settled}` : null,
              p.owed.length > 0 ? `owed: ${p.owed.join(", ")}` : null,
              p.delivered ? "delivered" : "outstanding",
            ]
              .filter((x): x is string => x !== null)
              .join("; ");
            return `- ${p.name} [${p.ref}]${detail !== "" ? `: ${detail}` : ""}`;
          })
          .join("\n");
      }
    }

    // Unfinished earlier work by this lane on this turn (`begun`).
    const begun = await deps.ledger.begunSummaryFor(scope.user, turn, lane);

    turnsData.push({
      turn,
      message: messageLabel,
      ...(storyTime !== undefined ? { story_time: storyTime } : {}),
      reply: replyText,
      ...(edited ? { edited: true } : {}),
      ...(outlineField !== undefined ? { outline: outlineField } : {}),
      ...(tables.length > 0 ? { tables } : {}),
      ...(asked.length > 0 ? { asked } : {}),
      ...(toldField !== undefined ? { told: toldField } : {}),
      ...(silentText !== undefined ? { silent: silentText } : {}),
      ...(commitmentsField !== undefined ? { commitments: commitmentsField } : {}),
      ...(writerSaidField !== undefined ? { writer_said: writerSaidField } : {}),
      ...(stagedText !== undefined ? { staged: stagedText } : {}),
      ...(promisesText !== undefined ? { promises: promisesText } : {}),
      ...(begun !== null ? { begun } : {}),
    });
  }

  return part.render({
    count: turnsData.length,
    ...(turnsData.length === 1 ? { one: true } : {}),
    turns: turnsData,
  }).text.trim();
}

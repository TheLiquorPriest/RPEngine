// The character's own memory actions (plan §7.4): `recall`, `remember`, `reflect`, `dream`. Each acts
// for the character the calling agent plays (`AgentRef.plays`), on the call's turn, so a swipe takes
// back what it did. Every word of a memory is the character's agent's; code keeps the rows and does
// the arithmetic (`memory.ts`): recalling strengthens what it brings back, dreaming settles what is
// still short term into long term and raises or lowers the weights the character names, and each dream
// is kept as a row of the character's own, so when it last dreamt is read from the record. When the
// memory work runs, and what the character makes of anything, is guidance. The user's setting for
// the story lane is held by the harness's gate before a call of a tool that writes runs; `recall` is
// a read, and the strengthening it records is a change of that lane, made unless the setting is Never.
//
// Each call is read in whatever shape its arguments were sent. What it does not read, or a value it
// cannot read (a weight off the scale, an id that is none of the character's), is left out: the rest
// is written, and the answer names what was left out. A call one of whose memories cannot be read at
// all is answered whole, and nothing is written.

import type { JsonObject } from "rp-harness/contracts";
import type { ReadContext } from "../engine/registry";
import { NUMBER, type Reply, TEXT, TEXTS, YES_NO } from "../iface/kit";
import { improviseBoxFlags } from "../iface/improvise";
import { textOf } from "../iface/texts";
import { PROVENANCE_PROPERTIES, type Provenance, type Stamp } from "../iface/source";
import { isRecord } from "../shared/json";
import { sessionDisplayName } from "../shared/session-name";
import { type CastCall, type CastClock, type CastSettings, type CastToolSpec, datedAt, findCastOverwrites, readingOrOffThread, reportCastOverwrites } from "./kit";
import { dimmedOf, memoriesNow, type MemoryNow, strongestFirst, touches, weightOf } from "./memory";
import { type CastItem, type CastWrite, dreamItemId, writeCast } from "./record";
import { MINDS_FILE } from "./carried";
import { carriedLines, mindsCarry, recordCarried } from "./carry";
import { fileName, fileNamed, importedFiles, isFiled } from "./imported";
import { CHARACTER_STAMP, PROVENANCE_READS, readOwnSource, sourceLines, sourceShown, stampOn } from "./source";
import { playsGroup } from "./ensemble";
import { minds } from "./knowledge";
import { storyTimeBefore } from "./refs";
import { listOf, nearOwn, notAnItem, ownIds, readFields, rejectPerceiveRight, type Self, selfOr, strangers, topLeft } from "./self";
import { CAST_LANE, ignoredOf, type ItemRead, type Kind, leftOut, needed, type Reads, refused } from "./update";

/** A memory as the character's own answers show it: in full, or as its gist alone, marked faint, once it has faded. */
export function memoryView(m: MemoryNow, clock: CastClock | null): JsonObject {
  const { text, gist, recalled: _recalled, settled: _settled, top: _top, dimmed: _dimmed, ...rest } = m.item.fields;
  return {
    id: m.item.id,
    tier: m.tier,
    ...(m.faint ? { gist: gist ?? null, faint: true } : { text: text ?? null, gist: gist ?? null }),
    ...rest,
    ...datedAt(clock, m.item.at),
  };
}

/** The fields of a memory the character writes, each read as its kind. */
function memoryKinds(s: CastSettings): Readonly<Record<string, Kind>> {
  return { text: "text", gist: "text", weight: { min: 1, max: s.weightMax }, tone: "text", who: "texts", about: "texts" };
}

const MEMORY_FIELDS = ["text", "gist", "weight", "tone", "who", "about"];

/** `who`: for an ensemble's agent, the member a call acts for (`selfOr`); a character's names it alone, or leaves it out. */
const RECALL_READS: Reads = { reads: ["cue", "skip", "top", "who"], needs: ["cue"], newNeeds: [] };
const MEMORY_READS: Reads = { reads: ["id", ...MEMORY_FIELDS, "from", "top", "taken", "when", ...PROVENANCE_READS], needs: [], newNeeds: ["text", "gist"] };
const REFLECT_READS: Reads = { reads: ["from", ...MEMORY_FIELDS, "growth", "top", ...PROVENANCE_READS], needs: ["from", "text", "gist"], newNeeds: [] };
const DREAM_READS: Reads = { reads: ["keep", "fade", "connect", "who", ...PROVENANCE_READS], needs: [], newNeeds: [] };
const CONNECTION_READS: Reads = { reads: ["memories", ...MEMORY_FIELDS, ...PROVENANCE_READS], needs: ["memories", "text", "gist"], newNeeds: [] };

/** Each memory named, as it stands after the call; one the call wrote (`named`: by id, its write) with the source its write was recorded with. */
async function after(call: CastCall, reply: Reply, self: Self, named: ReadonlyMap<string, { stamp?: Stamp } | undefined>): Promise<JsonObject[] | null> {
  const reading = await readingOrOffThread(call, reply);
  if (reading === null) return null;
  const now = new Map(memoriesNow(reading.record, self.character.id, self.now, call.settings).map((m) => [m.item.id, m]));
  return [...named].flatMap(([id, write]) => {
    const m = now.get(id);
    return m === undefined ? [] : [{ ...memoryView(m, reading.clock), ...(write !== undefined ? { source: sourceShown(write) } : {}) }];
  });
}

/** The earliest story time a character's perceptions of these ids are of; none where none keeps one. */
function earliestOf(self: Self, ids: readonly string[]): number | undefined {
  const times = ids.flatMap((id) => {
    const at = self.reading.record.items.get(id)?.at;
    return typeof at === "number" ? [at] : [];
  });
  return times.length === 0 ? undefined : Math.min(...times);
}

/**
 * The weakest memories at top of mind that leave it to make room for `putting` (memories already
 * there or not) and `fresh` more yet to be made, as many as pass the setting's limit. They stay
 * memories: only no longer put at top.
 */
function leavingTop(self: Self, s: CastSettings, putting: ReadonlySet<string>, fresh: number): MemoryNow[] {
  if (putting.size + fresh === 0) return [];
  const staying = memoriesNow(self.reading.record, self.character.id, self.now, s).filter((m) => m.tier === "top" && !putting.has(m.item.id));
  return staying.sort((a, b) => strongestFirst(b, a)).slice(0, Math.max(0, staying.length + putting.size + fresh - s.topOfMind));
}

/** The writes that take those who leave top of mind off it. */
function offTop(self: Self, leaving: readonly MemoryNow[], prov?: Provenance): CastWrite[] {
  return leaving.map((m) => ({ character: self.character.id, part: "memory", item: m.item.id, value: { top: false }, ...stampOn(prov) }));
}

/** Says who left top of mind to make room, weakest first. */
function saidLeft(reply: Reply, s: CastSettings, leaving: readonly MemoryNow[]): void {
  if (leaving.length > 0) reply.line("top_left", { limit: s.topOfMind, count: leaving.length, ids: leaving.map((m) => m.item.id).join(", ") });
}

// ---------------------------------------------------------------- recall

async function recall(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const it: ItemRead = { n: 1, op: "recall", fatal: [], unread: [], ignored: ignoredOf(args, RECALL_READS.reads) };
  const value: JsonObject = {};
  readFields(call, it, args, { cue: "text", skip: "whole", top: "flag" }, value);
  if (value.cue === undefined) needed(it, ["cue"]);
  if (it.fatal.length > 0) return refused(reply, [it], () => RECALL_READS);
  const cue = value.cue as string;
  const self = await selfOr(call, reply, args.who);
  if (self === null) return reply;
  leftOut(reply, it, RECALL_READS.reads);
  const from = typeof value.skip === "number" ? value.skip : 0;
  // The index file narrows which memories are read to those that hold a word of the cue; the one rule of matching settles which touch it.
  const found = call.deps.search === undefined ? null : await call.deps.search.candidates(call.scope.user, self.reading.record, self.character.id, [cue]);
  const touched = memoriesNow(self.reading.record, self.character.id, self.now, call.settings)
    .filter((m) => (found === null || found.has(m.item.id)) && touches(m.item, [cue]))
    .sort(strongestFirst);
  const back = touched.slice(from, from + call.settings.recallItems);
  if (back.length === 0) return reply.line("no_memories", { cue });
  // Recalling strengthens each memory it brings back: one more recall, as of now, and it comes back in full. With `top`, what comes back is put at top of mind.
  // That is a change of the story lane like any other, on the turn's review card; where the player's setting for the lane is Never it is not made, and the answer says so. Nothing is ever asked per recall.
  const kept = call.deps.approvals === undefined || (await call.deps.approvals.permission(call.scope, CAST_LANE)) !== "never";
  const putting = value.top === true && kept ? new Set(back.map((m) => m.item.id)) : new Set<string>();
  const leaving = leavingTop(self, call.settings, putting, 0);
  if (kept) {
    await call.deps.writes.run(
      () =>
        writeCast(call.deps.store, self.writer, [
          ...back.map((m) => ({
            character: self.character.id,
            part: "memory" as const,
            item: m.item.id,
            value: { recalls: (typeof m.item.fields.recalls === "number" ? m.item.fields.recalls : 0) + 1, ...(self.now !== null ? { recalled: self.now } : {}), ...(dimmedOf(m.item) < 1 ? { dimmed: 1 } : {}), ...(putting.has(m.item.id) ? { top: true } : {}) },
            stamp: CHARACTER_STAMP,
          })),
          ...offTop(self, leaving).map((w) => ({ ...w, stamp: CHARACTER_STAMP })),
        ]),
      call.tool,
    );
    saidLeft(reply, call.settings, leaving);
  } else reply.line("recall_not_kept", { lane: CAST_LANE, top: value.top === true });
  const shown = await after(call, reply, self, new Map(back.map((m) => [m.item.id, undefined])));
  if (shown === null) return reply;
  reply.data({ cue, memories: shown });
  const rest = touched.length - from - back.length;
  if (rest > 0) reply.line("more_memories", { count: rest, cue, skip: from + back.length });
  return reply;
}

const TEXT_OR_TEXTS: JsonObject = { anyOf: [TEXTS, TEXT] };

const MEMORY_FIELD_PROPERTIES: Record<string, JsonObject> = {
  text: TEXT,
  gist: TEXT,
  weight: NUMBER,
  tone: TEXT,
  who: TEXT_OR_TEXTS,
  about: TEXT_OR_TEXTS,
};

const MEMORY_ITEM_PROPERTIES: Record<string, JsonObject> = {
  id: TEXT,
  ...MEMORY_FIELD_PROPERTIES,
  from: TEXT_OR_TEXTS,
  top: YES_NO,
  taken: TEXT_OR_TEXTS,
  when: TEXT,
  ...PROVENANCE_PROPERTIES,
};

const CONNECTION_PROPERTIES: Record<string, JsonObject> = {
  memories: TEXT_OR_TEXTS,
  ...MEMORY_FIELD_PROPERTIES,
  ...PROVENANCE_PROPERTIES,
};

export const RECALL: CastToolSpec = {
  name: "recall",
  family: "cast",
  tier: "read",
  // `recall` strengthens recalled memories in the store, so it is never marked `replay: "safe"`.
  properties: { cue: TEXT, skip: { type: "integer", minimum: 0 }, top: YES_NO, who: TEXT },
  required: ["cue"],
  example: { cue: "the reeve" },
  run: recall,
};

// ---------------------------------------------------------------- remember

/** What `remember` reads at the top of a call, besides an ensemble's `who`: the memories, and the carried files the call marks filed. */
const REMEMBER_TOP = ["memories", "filed"];

async function remember(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  const list = args.memories === undefined || args.memories === null ? [] : args.memories;
  // The carried files the call names as filed, at its top: a text or a list of texts. A call may do nothing but that.
  const naming = listOf(args.filed).filter((said) => !(typeof said === "string" && said.trim() === ""));
  if (!Array.isArray(list) || (list.length === 0 && naming.length === 0)) return reply.line("no_memories_sent", {}).fail();
  const self = await selfOr(call, reply, args.who);
  if (self === null) return reply;
  const items: ItemRead[] = [];
  const writes: CastWrite[] = [];
  // The carried files that wait to be filed, and those this call files, in the order it names them.
  const waiting = importedFiles(self.reading.record, self.character.id).filter((f) => !isFiled(f));
  const filing: CastItem[] = [];
  // The story time a `when` gives, read against the world the call reads; none where the chat plays no world the store can read.
  let world: ReadContext | null | undefined;
  const whenWorld = async (): Promise<ReadContext | null> => (world ??= await minds(call));
  const whenOf = async (said: string): Promise<number | null> => {
    const ctx = await whenWorld();
    return ctx === null ? null : storyTimeBefore(ctx, said);
  };
  /** Which memory of the call each write of a memory is, by the write's place among the writes: a receipt names each id by it. */
  const numbered = new Map<number, number>();
  for (const [i, raw] of list.entries()) {
    const n = i + 1;
    if (!isRecord(raw)) {
      items.push(notAnItem(n, "memory", "memory", raw));
      continue;
    }
    const given = raw as JsonObject;
    const it: ItemRead = { n, op: "memory", fatal: [], unread: [], ignored: ignoredOf(given, MEMORY_READS.reads) };
    items.push(it);
    const value: JsonObject = {};
    readFields(call, it, given, { id: "name", ...memoryKinds(call.settings), from: "texts", top: "flag", taken: "texts", when: "text" }, value);
    readOwnSource(call, it, given);
    const { id, taken, when, ...fields } = value;
    if (id !== undefined && strangers(self, "memory", [id]).length > 0) {
      it.fatal.push({ line: "unknown_id", fields: { n, op: "memory", who: self.character.name, part: "memory", id: JSON.stringify(id), near: nearOwn(self, "memory", String(id)) } });
      continue;
    }
    // A memory is of the moment it comes from: the earliest of the perceptions it names; the moment it is written where it names none.
    let moment: number | undefined;
    if (fields.from !== undefined) {
      const from = ownIds(self, it, "perception", "from", fields.from, false);
      if (from.length > 0) {
        fields.from = from;
        moment = earliestOf(self, from);
      } else delete fields.from;
    }
    // A memory that names no perception, of something before now: of the story time its `when` gives, the words kept beside it; one
    // written again with its id and a `when` moves there (`itemOf`). One that names perceptions, in this call or when it was written, is
    // of theirs, and its `when` is not taken, which is said. Words the calendar does not read leave it where it is (a new one of now),
    // and are said.
    const named = id === undefined ? undefined : self.reading.record.items.get(id as string);
    const perceived = fields.from !== undefined || (Array.isArray(named?.fields.from) && named.fields.from.length > 0);
    if (typeof when === "string") {
      if (perceived) it.unread.push({ line: "own_when_from", fields: { n, when, who: self.character.name }, kept: true });
      else {
        const at = await whenOf(when);
        if (at === null) it.unread.push({ line: "own_when_unread", fields: { n, when, who: self.character.name, ...(named !== undefined ? { stands: true } : {}) }, kept: true });
        else {
          moment = at;
          fields.when = when;
        }
      }
    }
    // A memory that said when it happened, given the perceptions it comes from, is of their moment from now on: its `when` comes off.
    const unsaid = named !== undefined && typeof named.fields.when === "string" && fields.from !== undefined && moment !== undefined;
    // Nothing to remember: the perceptions are only marked taken in, and are not given again; or a memory's `when` that could not be
    // read leaves it as it is.
    const only = Object.keys(fields).length === 0 && (taken !== undefined || (id !== undefined && typeof when === "string"));
    if (only) {
      // Nothing of a memory is written.
    } else if (id === undefined) needed(it, ["text", "gist"].filter((f) => fields[f] === undefined));
    else if (Object.keys(fields).length === 0) it.fatal.push({ line: "needs_one", fields: { n, op: "memory", fields: MEMORY_READS.reads.filter((f) => f !== "id" && !(PROVENANCE_READS as readonly string[]).includes(f)) } });
    if (it.fatal.length === 0) {
      if (!only) numbered.set(writes.length, n);
      if (!only) writes.push({ character: self.character.id, part: "memory", item: (id as string | undefined) ?? null, value: fields, ...((id === undefined || fields.when !== undefined || unsaid) && moment !== undefined ? { at: moment } : {}), ...(unsaid ? { unset: ["when"] } : {}), ...stampOn(it.prov) });
      for (const p of taken === undefined ? [] : ownIds(self, it, "perception", "taken", taken, false)) writes.push({ character: self.character.id, part: "perception", item: p, value: { taken: true }, ...stampOn(it.prov) });
    }
  }
  if (items.some((it) => it.fatal.length > 0)) return refused(reply, items, () => MEMORY_READS);
  // Then each carried file the top of the call names that waits to be filed is marked filed, once however often it is named, as the
  // character's own bookkeeping (no source of the call's is read for it); one that is none of theirs, or filed already, is said.
  const noFile: string[] = [];
  for (const said of naming) {
    const text = typeof said === "string" || typeof said === "number" ? String(said).trim() : null;
    const file = text === null ? undefined : fileNamed(waiting, text);
    if (file === undefined) noFile.push(text ?? JSON.stringify(said));
    else if (!filing.includes(file)) {
      filing.push(file);
      writes.push({ character: self.character.id, part: "mind", item: file.id, value: { filed: true }, stamp: CHARACTER_STAMP });
    }
  }
  const putting = writes.filter((w) => w.value.top === true);
  const leaving = leavingTop(self, call.settings, new Set(putting.flatMap((w) => (w.item === null ? [] : [w.item]))), putting.filter((w) => w.item === null).length);
  // Marking the older minds pack's notes filed carries the rest of that pack, in the same write: its holdings as rows, its open plans closed.
  const carry = filing.some((f) => f.fields.file === MINDS_FILE) ? mindsCarry(await whenWorld(), self.reading.record, self.character) : null;
  const memOverwrites = findCastOverwrites(
    call.deps.store,
    self.writer.user,
    call.scope.chat,
    self.writer.turn,
    writes.map((w, i) => ({ n: i + 1, op: "memory", name: self.character.name, character: w.character, part: w.part, item: w.item, value: w.value })),
  );
  const rows = await call.deps.writes.run(async () => {
    const made = await writeCast(call.deps.store, self.writer, [...writes, ...offTop(self, leaving, items.find((it) => it.prov !== undefined)?.prov), ...(carry?.writes ?? [])]);
    if (carry !== null) await recordCarried(call.deps.store, self.writer, carry.events);
    return made;
  }, call.tool);
  await reportCastOverwrites(call, reply, await memOverwrites);
  // What still waits to be filed once this call's filing is written.
  const left = waiting.filter((f) => !filing.includes(f)).map(fileName);
  // `filed` inside a memory is not read there, and marks nothing: said plainly once for the call, with what still waits, and not named
  // again among the keys a memory's own line says it was written without.
  const inside = items.filter((it) => it.ignored.includes("filed"));
  for (const it of inside) it.ignored = it.ignored.filter((k) => k !== "filed");
  if (inside.length > 0) reply.report("filed_inside", left.length > 0 ? { files: textOf(left) } : {});
  for (const it of items) leftOut(reply, it, MEMORY_READS.reads);
  for (const name of noFile) reply.report("own_no_file", { name, files: textOf(waiting.map(fileName)) });
  sourceLines(reply, items, call.agent.definition, { boxes: call.deps.improvise?.boxes, kindOf: () => "past" });
  saidLeft(reply, call.settings, leaving);
  if (filing.length > 0) {
    reply.line("own_filed", { who: self.character.name, files: textOf(filing.map(fileName)), count: filing.length, ...(filing.length === 1 ? { one: true } : {}), ...(left.length > 0 ? { left: textOf(left) } : {}) });
  }
  if (carry !== null) carriedLines(reply, self.character.name, carry);
  topLeft(call, reply, args, REMEMBER_TOP);
  const written = rows.slice(0, writes.length);
  if (call.deps.improvise !== undefined) {
    const flags = improviseBoxFlags(call.deps.improvise.boxes, "past");
    const byKey = call.agent.plays !== undefined ? `character:${call.agent.plays}` : call.agent.definition;
    for (const [writeIdx, n] of numbered) {
      const it = items.find((x) => x.n === n);
      const row = written[writeIdx];
      const w = writes[writeIdx];
      if (it?.prov?.source?.from !== "improvised" || row?.change === undefined || w === undefined) continue;
      const what = typeof w.value.text === "string" && w.value.text.trim() !== "" ? w.value.text.trim() : typeof w.value.gist === "string" ? w.value.gist.trim() : row.item;
      await call.deps.improvise.record({
        user: call.scope.user,
        chat: call.scope.chat,
        turn: call.scope.turn ?? "",
        id: row.change,
        changeIds: [row.change],
        op: "memory",
        lane: CAST_LANE,
        kind: "past",
        box: flags.box,
        what,
        who: self.character.name || sessionDisplayName({ key: byKey, definition: call.agent.definition, plays: call.agent.plays ?? null }),
        byKey,
        near: null,
        target: { kind: "cast", character: self.character.id, part: "memory", item: row.item },
      });
    }
  }
  const shown = await after(call, reply, self, new Map(written.map((r, i) => [r.item, writes[i]])));
  if (shown === null) return reply;
  return reply.data({ memories: shown }).receipt({ memories: written.flatMap((r, i) => (numbered.has(i) ? [{ n: numbered.get(i) ?? 0, id: r.item }] : [])) });
}

export const REMEMBER: CastToolSpec = {
  name: "remember",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: { who: TEXT, memories: { type: "array", items: { type: "object", properties: MEMORY_ITEM_PROPERTIES } }, filed: TEXT_OR_TEXTS },
  required: [],
  example: { memories: [{ text: "She went pale at the letter, and I poured her cider as if I had not seen.", gist: "Pretended not to see her go pale.", weight: 2, tone: "ashamed", who: ["Wren"], about: ["the letter"], from: ["p-4"] }] },
  run: remember,
};

// ---------------------------------------------------------------- reflect

async function reflect(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  const it: ItemRead = { n: 1, op: "reflect", fatal: [], unread: [], ignored: ignoredOf(args, REFLECT_READS.reads) };
  const value: JsonObject = {};
  // An ensemble's `who` is the member who comes to see it (`selfOr`), and the people it is about are in `about`; a character's `who` is those people.
  const group = playsGroup(call.agent);
  const all = memoryKinds(call.settings);
  const { who: _people, ...apart } = all;
  readFields(call, it, args, { from: "texts", ...(group ? apart : all), growth: "text", top: "flag" }, value);
  readOwnSource(call, it, args);
  needed(it, REFLECT_READS.needs.filter((f) => value[f] === undefined));
  if (it.fatal.length > 0) return refused(reply, [it], () => REFLECT_READS);
  const self = await selfOr(call, reply, group ? args.who : undefined);
  if (self === null) return reply;
  const { from: named, growth, top, ...fields } = value;
  const from = ownIds(self, it, "memory", "from", named, true);
  if (it.fatal.length > 0) return refused(reply, [it], () => REFLECT_READS);
  const leaving = leavingTop(self, call.settings, new Set(), top === true ? 1 : 0);
  const written = await call.deps.writes.run(async () => {
    const [realization] = await writeCast(call.deps.store, self.writer, [
      { character: self.character.id, part: "memory", item: null, value: { ...fields, memories: from, kind: "realization", ...(top === true ? { top: true } : {}) }, ...stampOn(it.prov) },
      ...offTop(self, leaving, it.prov),
    ]);
    const id = realization?.item ?? "";
    // A change the realization proposes is growth the Author has yet to accept (`cast_update`'s growth `accept`).
    const proposed = typeof growth === "string" ? await writeCast(call.deps.store, self.writer, [{ character: self.character.id, part: "growth", item: null, value: { text: growth, cause: id, proposed: true }, ...stampOn(it.prov) }]) : [];
    return { id, growth: proposed[0]?.item ?? null };
  }, call.tool);
  saidLeft(reply, call.settings, leaving);
  leftOut(reply, it, REFLECT_READS.reads);
  sourceLines(reply, [it], call.agent.definition);
  const shown = await after(call, reply, self, new Map([[written.id, stampOn(it.prov)]]));
  if (shown === null) return reply;
  const proposed: JsonObject = written.growth !== null ? { proposed_growth: written.growth } : {};
  return reply.data({ realization: shown[0] ?? null, ...proposed }).receipt({}, { realization: written.id, ...proposed });
}

export const REFLECT: CastToolSpec = {
  name: "reflect",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: { from: TEXT_OR_TEXTS, ...MEMORY_FIELD_PROPERTIES, growth: TEXT, top: YES_NO, ...PROVENANCE_PROPERTIES },
  required: ["from", "text", "gist"],
  example: { from: ["mem-12", "mem-19"], text: "Every time the reeve's seal comes through my door, someone gets hurt.", gist: "The reeve's letters bring harm.", weight: 3, who: ["the reeve"], growth: "No longer carries letters without reading the seal." },
  run: reflect,
};

// ---------------------------------------------------------------- dream

async function dream(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  const it: ItemRead = { n: 1, op: "dream", fatal: [], unread: [], ignored: ignoredOf(args, DREAM_READS.reads) };
  const value: JsonObject = {};
  readFields(call, it, args, { keep: "texts", fade: "texts" }, value);
  readOwnSource(call, it, args);
  const items: ItemRead[] = [it];
  const connections: { it: ItemRead; fields: JsonObject }[] = [];
  const connect = listOf(args.connect);
  for (const [i, raw] of connect.entries()) {
    if (!isRecord(raw)) {
      items.push(notAnItem(i + 1, "connection", "connect", raw));
      continue;
    }
    const given = raw as JsonObject;
    const c: ItemRead = { n: i + 1, op: "connection", fatal: [], unread: [], ignored: ignoredOf(given, CONNECTION_READS.reads) };
    const fields: JsonObject = {};
    readFields(call, c, given, { memories: "texts", ...memoryKinds(call.settings) }, fields);
    readOwnSource(call, c, given);
    needed(c, CONNECTION_READS.needs.filter((f) => fields[f] === undefined));
    items.push(c);
    connections.push({ it: c, fields });
  }
  const readsOf = (op: string): Reads => (op === "dream" ? DREAM_READS : CONNECTION_READS);
  if (items.some((x) => x.fatal.length > 0)) return refused(reply, items, readsOf);
  const self = await selfOr(call, reply, args.who);
  if (self === null) return reply;
  const keep = new Set(ownIds(self, it, "memory", "keep", value.keep, false));
  const fade = new Set(ownIds(self, it, "memory", "fade", value.fade, false));
  for (const c of connections) c.fields.memories = ownIds(self, c.it, "memory", "memories", c.fields.memories, true);
  if (items.some((x) => x.fatal.length > 0)) return refused(reply, items, readsOf);

  const memories = memoriesNow(self.reading.record, self.character.id, self.now, call.settings);
  const byId = new Map(memories.map((m) => [m.item.id, m]));
  const writes: CastWrite[] = [];
  const faded: string[] = [];
  const kept: string[] = [];
  // Targeted fade: when explicit `fade` ids are passed alone (without `keep` or `connect`),
  // only dim those named memories without running a full-sleep settle / weak-memory sweep.
  const targetedFade = fade.size > 0 && keep.size === 0 && connections.length === 0;
  for (const m of memories) {
    const change: JsonObject = {};
    // What came to be since the last dream settles with this one: what is still short term becomes long term.
    const stretch = !targetedFade && m.item.fields.settled === undefined;
    if (stretch) change.settled = self.now ?? true;
    // A weak memory of that stretch lets go at once, as does each one named: part of its strength goes now, its words stay, and time goes on fading it.
    if ((fade.has(m.item.id) || (stretch && m.strength < call.settings.weakBelow)) && call.settings.dreamFade < 1) {
      change.dimmed = dimmedOf(m.item) * call.settings.dreamFade;
      faded.push(m.item.id);
    }
    const weight = Math.min(call.settings.weightMax, weightOf(m.item, call.settings) + call.settings.dreamKeep);
    if (keep.has(m.item.id) && weight > weightOf(m.item, call.settings)) {
      change.weight = weight;
      kept.push(m.item.id);
    }
    if (Object.keys(change).length > 0) writes.push({ character: self.character.id, part: "memory", item: m.item.id, value: change, ...stampOn(it.prov) });
  }
  const dreamWrites = writes.length;
  for (const c of connections) writes.push({ character: self.character.id, part: "memory", item: null, value: { ...c.fields, kind: "connection" }, ...stampOn(c.it.prov) });
  // The dream itself is kept as a row of the character's, at the story time of the turn, whatever it moved: when the character last dreamt is read from it.
  // A targeted fade-only retraction is not a sleep consolidation pass, so it does not reset the character's last-dreamt clock.
  const mark: CastWrite = { character: self.character.id, part: "dream", item: dreamItemId(self.character.id), value: { moved: dreamWrites, connections: connections.length }, stamp: CHARACTER_STAMP };
  const batch = targetedFade ? writes : [...writes, mark];
  const dreamOverwrites = findCastOverwrites(
    call.deps.store,
    self.writer.user,
    call.scope.chat,
    self.writer.turn,
    writes.map((w, i) => ({ n: i + 1, op: "dream", name: self.character.name, character: w.character, part: w.part, item: w.item, value: w.value })),
  );
  const rows = batch.length === 0 ? [] : (await call.deps.writes.run(() => writeCast(call.deps.store, self.writer, batch), call.tool)).slice(0, writes.length);
  await reportCastOverwrites(call, reply, await dreamOverwrites);
  for (const x of items) leftOut(reply, x, readsOf(x.op ?? "").reads);
  // The dream names where it comes from only when it wrote something of its own: what it settled, dimmed or raised.
  sourceLines(reply, dreamWrites > 0 ? items : items.filter((x) => x !== it), call.agent.definition);
  const made = rows.filter((r) => !byId.has(r.item)).map((r) => r.item);
  const shown = await after(call, reply, self, new Map([...rows.filter((r) => byId.has(r.item)), ...rows.filter((r) => !byId.has(r.item))].map((r) => [r.item, writes[rows.indexOf(r)]])));
  if (shown === null) return reply;
  const settled = writes.filter((w) => w.value.settled !== undefined).map((w) => w.item);
  // A receipt keeps the ids the dream made longest, then those it raised and dimmed, then all it settled.
  return reply.data({ settled, kept, faded, connections: made, memories: shown }).receipt({ connections: made, kept, faded, settled });
}

export const DREAM: CastToolSpec = {
  name: "dream",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: { keep: TEXT_OR_TEXTS, fade: TEXT_OR_TEXTS, who: TEXT, ...PROVENANCE_PROPERTIES, connect: { type: "array", items: { type: "object", properties: CONNECTION_PROPERTIES, required: ["memories", "text", "gist"] } } },
  required: [],
  example: { keep: ["mem-12"], fade: ["mem-14"], connect: [{ memories: ["mem-3", "mem-12"], text: "The cellar again. It was the cellar when I was a boy, too.", gist: "The cellar keeps coming back." }] },
  run: dream,
};

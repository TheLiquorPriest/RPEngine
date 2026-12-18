// The character's own writes besides its memory (plan §7.1): `mind_set`, what is on its mind now
// (attention, feeling, beliefs, wants, plans, what it hides), and `relate`, how it feels about each
// person, in its voice, with the few dimensions when useful. Each acts for the character the calling
// agent plays, on the call's turn, so a swipe takes back what it wrote (`self.ts`). Every word is the
// character's agent's: code keeps the rows, by kind and by person, and judges none of them. Which
// agent holds these tools, and when it uses them, is its definition's and the guidance's.
//
// Each call is read in whatever shape its arguments were sent. What an entry does not read, or a value
// it cannot read (a dimension off its scale, a perception that is none of the character's), is left
// out: the rest is written, and the answer names what was left out. A call one of whose entries
// cannot be read at all (an id that is none of theirs, a new entry with no kind or no text, a
// relationship toward no one) is answered whole, and nothing is written.

import type { JsonObject } from "rp-harness/contracts";
import type { ReadContext } from "../engine/registry";
import { NUMBER, oneOf, type Reply, TEXT, TEXTS, YES_NO } from "../iface/kit";
import { classifyCastOp, improviseBoxFlags } from "../iface/improvise";
import { PROVENANCE_PROPERTIES } from "../iface/source";
import { isRecord } from "../shared/json";
import { sessionDisplayName } from "../shared/session-name";
import { type CastCall, type CastReading, type CastToolSpec, findCastOverwrites, itemView, nearOf, readingOrOffThread, reportCastOverwrites } from "./kit";
import { type CastRow, type CastWrite, type CastWriter, MIND_KINDS, RELATIONSHIP_DIMENSIONS, relationshipItemId, writeCast } from "./record";
import { PROVENANCE_READS, readOwnSource, sourceLines, sourceShown, stampOn } from "./source";
import { towardOf } from "./refs";
import { worldAt } from "./secrets";
import { listOf, nearOwn, notAnItem, ownIds, readFields, rejectPerceiveRight, selfOr, topLeft } from "./self";
import { CAST_LANE, ignoredOf, type ItemRead, type Kind, leftOut, needed, outsideDimensions, type Reads, refused } from "./update";
import { mindSized } from "./zoom";

/** What one entry of the mind reads, each as its kind. */
const ENTRY: Readonly<Record<string, Kind>> = { id: "name", kind: MIND_KINDS, text: "text", about: "texts", from: "texts", because: "text", drop: "flag", why: "text" };
const ENTRY_READS: Reads = { reads: [...Object.keys(ENTRY), ...PROVENANCE_READS], needs: [], newNeeds: ["kind", "text"] };

/** Where a feeling, a plan or a stand toward someone can come from: the character's own perceptions and memories, a realization among them. */
const FROM_PARTS = ["perception", "memory"] as const;

/** What one relationship reads, each as its kind. */
const RELATIONSHIP: Readonly<Record<string, Kind>> = { with: "name", text: "text", ...Object.fromEntries(RELATIONSHIP_DIMENSIONS.map((d) => [d, "dimension"])), from: "texts", drop: "flag", why: "text" };
const RELATIONSHIP_READS: Reads = { reads: [...Object.keys(RELATIONSHIP), ...PROVENANCE_READS], needs: ["with"], newNeeds: [] };

/**
 * Writes what a call read, and answers with each item it wrote as it now stands, with the source it was recorded with, and with what was
 * left out. Its receipt (plan §5.2) is each entry's number in the call and the id it was written under: every entry of a call that is
 * written at all makes one write, so the writes stand in the entries' order. `then` adds what the answer ends with, from the record as
 * the call left it.
 */
async function writeOwn(call: CastCall, reply: Reply, writer: CastWriter, items: readonly ItemRead[], writes: readonly CastWrite[], reads: Reads, key: string, then?: (after: CastReading) => void): Promise<Reply> {
  if (items.some((it) => it.fatal.length > 0)) return refused(reply, items, () => reads);
  const castOverwrites = findCastOverwrites(
    call.deps.store,
    writer.user,
    call.scope.chat,
    writer.turn,
    writes.map((w, i) => ({
      ...(items[i]?.n !== undefined ? { n: items[i]!.n } : { n: i + 1 }),
      ...(items[i]?.op !== undefined ? { op: items[i]!.op } : { op: call.tool }),
      character: w.character,
      part: w.part,
      item: w.item,
      value: w.value,
    })),
  );
  const rows: CastRow[] = await call.deps.writes.run(() => writeCast(call.deps.store, writer, writes), call.tool);
  for (const it of items) leftOut(reply, it, reads.reads);
  const kindOf = (it: ItemRead) => {
    const idx = items.indexOf(it);
    const w = idx >= 0 ? writes[idx] : undefined;
    return classifyCastOp(it.op ?? "", w?.value ?? {});
  };
  sourceLines(reply, items, call.agent.definition, { boxes: call.deps.improvise?.boxes, kindOf });
  if (call.deps.improvise !== undefined) {
    const byKey = call.agent.plays !== undefined ? `character:${call.agent.plays}` : call.agent.definition;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const row = rows[i];
      const w = writes[i];
      if (it?.prov?.source?.from !== "improvised" || row?.change === undefined || w === undefined) continue;
      const impKind = classifyCastOp(it.op ?? "", w.value);
      const flags = improviseBoxFlags(call.deps.improvise.boxes, impKind);
      const what = typeof w.value.text === "string" && w.value.text.trim() !== "" ? w.value.text.trim() : row.item;
      await call.deps.improvise.record({
        user: call.scope.user,
        chat: call.scope.chat,
        turn: call.scope.turn ?? "",
        id: row.change,
        changeIds: [row.change],
        op: it.op ?? w.part,
        lane: CAST_LANE,
        kind: impKind,
        box: flags.box,
        what,
        who: sessionDisplayName({ key: byKey, definition: call.agent.definition, plays: call.agent.plays ?? null }),
        byKey,
        near: null,
        target: { kind: "cast", character: w.character, part: w.part, item: row.item },
      });
    }
  }
  await reportCastOverwrites(call, reply, await castOverwrites);
  const after = await readingOrOffThread(call, reply);
  if (after === null) return reply;
  const sources = new Map(rows.map((r, i) => [r.item, sourceShown(writes[i])]));
  const shown: JsonObject[] = [];
  for (const id of new Set(rows.map((r) => r.item))) {
    const item = after.record.items.get(id);
    if (item !== undefined) shown.push({ ...(await itemView(after, item)), source: sources.get(id) ?? null });
  }
  reply.data({ [key]: shown }).receipt({ [key]: rows.map((r, i) => ({ n: items[i]?.n ?? i + 1, id: r.item })) });
  then?.(after);
  return reply;
}

// ---------------------------------------------------------------- mind_set

async function mindSet(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  const list = listOf(args.entries);
  if (list.length === 0) return reply.line("no_entries_sent", {}).fail();
  const self = await selfOr(call, reply, args.who);
  if (self === null) return reply;
  const items: ItemRead[] = [];
  const writes: CastWrite[] = [];
  for (const [i, raw] of list.entries()) {
    const n = i + 1;
    if (!isRecord(raw)) {
      items.push(notAnItem(n, "mind", "entries", raw));
      continue;
    }
    const given = raw as JsonObject;
    const it: ItemRead = { n, op: "mind", fatal: [], unread: [], ignored: ignoredOf(given, ENTRY_READS.reads) };
    items.push(it);
    const value: JsonObject = {};
    readFields(call, it, given, ENTRY, value);
    readOwnSource(call, it, given);
    const { id, ...fields } = value;
    // An entry to change is one of the character's own on this path, of a kind the mind holds; a file carried from the earlier build is none of them.
    const item = id === undefined ? undefined : self.reading.record.items.get(id as string);
    if (id !== undefined && (item === undefined || item.part !== "mind" || item.character !== self.character.id || !(MIND_KINDS as readonly unknown[]).includes(item.fields.kind))) {
      it.fatal.push({ line: "unknown_id", fields: { n, op: "mind", who: self.character.name, part: "mind", id: JSON.stringify(id), near: nearOwn(self, "mind", String(id)) } });
      continue;
    }
    if (fields.from !== undefined) {
      const from = ownIds(self, it, FROM_PARTS, "from", fields.from, false);
      if (from.length > 0) fields.from = from;
      else delete fields.from;
    }
    if (id === undefined) needed(it, ENTRY_READS.newNeeds.filter((f) => fields[f] === undefined));
    else if (!Object.keys(fields).some((k) => k !== "why")) it.fatal.push({ line: "needs_one", fields: { n, op: "mind", fields: Object.keys(ENTRY).filter((f) => f !== "id" && f !== "why") } });
    if (it.fatal.length === 0) writes.push({ character: self.character.id, part: "mind", item: (id as string | undefined) ?? null, value: fields, ...stampOn(it.prov) });
  }
  // How much the mind holds now, all of it sized as its view and self_read size it, and what this call did to it.
  const added = writes.filter((w) => w.item === null).length;
  const dropped = writes.filter((w) => w.item !== null && w.value.drop === true).length;
  const changed = writes.length - added - dropped;
  const done = await writeOwn(call, reply, self.writer, items, writes, ENTRY_READS, "entries", (after) => {
    const mind = mindSized(after, self.character.id, call.deps.tokens ?? (() => 0));
    reply.line("mind_holds", {
      who: self.character.name,
      count: mind.length,
      ...(mind.length === 1 ? { one: true } : {}),
      tokens: mind.reduce((sum, m) => sum + m.tokens, 0),
      ...(added > 0 ? { added } : {}),
      ...(changed > 0 ? { changed } : {}),
      ...(dropped > 0 ? { dropped } : {}),
    });
  });
  topLeft(call, reply, args, ["entries"]);
  return done;
}

const TEXT_OR_TEXTS: JsonObject = { anyOf: [TEXTS, TEXT] };

const ENTRY_PROPERTIES: Record<string, JsonObject> = {
  id: TEXT,
  kind: oneOf(MIND_KINDS),
  text: TEXT,
  about: TEXT_OR_TEXTS,
  from: TEXT_OR_TEXTS,
  because: TEXT,
  drop: YES_NO,
  why: TEXT,
  ...PROVENANCE_PROPERTIES,
};

const RELATIONSHIP_PROPERTIES: Record<string, JsonObject> = {
  with: TEXT,
  text: TEXT,
  ...Object.fromEntries(RELATIONSHIP_DIMENSIONS.map((d) => [d, NUMBER])),
  from: TEXT_OR_TEXTS,
  drop: YES_NO,
  why: TEXT,
  ...PROVENANCE_PROPERTIES,
};

export const MIND_SET: CastToolSpec = {
  name: "mind_set",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: { who: TEXT, entries: { type: "array", minItems: 1, items: { type: "object", properties: ENTRY_PROPERTIES } } },
  required: ["entries"],
  example: {
    entries: [
      { kind: "feeling", text: "Cornered, and angry at being cornered.", about: ["the reeve"] },
      { kind: "plan", text: "Read the next sealed letter before I pass it on.", from: ["mem-4"] },
    ],
  },
  run: mindSet,
};

// ---------------------------------------------------------------- relate

async function relate(args: JsonObject, call: CastCall): Promise<Reply> {
  const reply = call.reply();
  const denied = rejectPerceiveRight(call, reply);
  if (denied !== null) return denied;
  const list = listOf(args.relationships);
  if (list.length === 0) return reply.line("no_relationships_sent", {}).fail();
  const self = await selfOr(call, reply, args.who);
  if (self === null) return reply;
  const items: ItemRead[] = [];
  const writes: CastWrite[] = [];
  let ctx: ReadContext | null | undefined;
  for (const [i, raw] of list.entries()) {
    const n = i + 1;
    if (!isRecord(raw)) {
      items.push(notAnItem(n, "relationship", "relationships", raw));
      continue;
    }
    const given = raw as JsonObject;
    const it: ItemRead = { n, op: "relationship", fatal: [], unread: [], ignored: ignoredOf(given, RELATIONSHIP_READS.reads) };
    items.push(it);
    const value: JsonObject = {};
    readFields(call, it, given, RELATIONSHIP, value);
    outsideDimensions(it, given, nearOf(call));
    readOwnSource(call, it, given);
    if (typeof value.with !== "string") {
      needed(it, ["with"]);
      continue;
    }
    if (value.from !== undefined) {
      const from = ownIds(self, it, FROM_PARTS, "from", value.from, false);
      if (from.length > 0) value.from = from;
      else delete value.from;
    }
    if (!Object.keys(value).some((k) => k !== "with" && k !== "why")) {
      it.fatal.push({ line: "needs_one", fields: { n, op: "relationship", fields: Object.keys(RELATIONSHIP).filter((f) => f !== "with" && f !== "why") } });
      continue;
    }
    // Toward a person by reference (a character of the chat, or the world's person), the name as written beside it: a rename follows, and the id joins the same relationship.
    const toward = await towardOf(call.deps.store.db, call.scope.user, self.reading.chats, ctx ??= await worldAt(call.deps.store, call.scope.user, call.scope.turn ?? null, call.agent.job ?? null, call.scope.chat), value.with);
    writes.push({ character: self.character.id, part: "relationship", item: relationshipItemId(self.character.id, toward.ref), value: { ...value, with: toward.name, toward: toward.ref }, ...stampOn(it.prov) });
  }
  const done = await writeOwn(call, reply, self.writer, items, writes, RELATIONSHIP_READS, "relationships");
  topLeft(call, reply, args, ["relationships"]);
  return done;
}

export const RELATE: CastToolSpec = {
  name: "relate",
  family: "cast",
  tier: "write",
  lane: CAST_LANE,
  right: "records.cast",
  properties: { who: TEXT, relationships: { type: "array", minItems: 1, items: { type: "object", properties: RELATIONSHIP_PROPERTIES, required: ["with"] } } },
  required: ["relationships"],
  example: { relationships: [{ with: "Wren", text: "She lied to me about the causeway, and I still want her safe.", trust: -10, warmth: 30 }] },
  run: relate,
};

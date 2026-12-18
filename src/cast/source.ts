// Where the cast's writes come from (plan §6.6, `4.01.md` §7, task 4.66): every item the cast's
// tools write (an operation of `cast_update`, a perception, a memory, an entry of the mind, a
// relationship) can carry a source, a precision and a standing, read as the engine's operations
// read them (`iface/source.ts`). An improvised write emits the `improvised` answer line with who
// made it; legacy `invented` reads as `improvised`. What cannot be read of them is left out and
// said, never refused.

import type { JsonObject } from "rp-harness/contracts";
import { improviseBoxFlags } from "../iface/improvise";
import type { Reply } from "../iface/kit";
import { emitImprovisedLine, type Provenance, provenanceLeniently, type Stamp, stampOf } from "../iface/source";
import { textOf } from "../iface/texts";
import type { ImproviseBoxes, ImproviseKind } from "../shared/improvise";
import type { CastCall } from "./kit";
import type { ItemRead } from "./update";

/** The arguments every item that is written reads for where it comes from. */
export const PROVENANCE_READS = ["source", "precision", "standing"] as const;

/** What an item reads, said to the agent: its provenance aside, which every item that is written reads and each argument's file says. */
export const shownReads = (reads: readonly string[]): string[] => reads.filter((f) => !(PROVENANCE_READS as readonly string[]).includes(f));

/** What a secret's own fact (the lore marks it) is recorded with: it comes from the lore, whoever tells it. */
export const LORE_STAMP: Stamp = { source: "lore", precision: null, standing: null, cite: null };

/** What a character's own bookkeeping is recorded with (what recalling a memory strengthens): the character's. */
export const CHARACTER_STAMP: Stamp = { source: "character", precision: null, standing: null, cite: null };

/** Reads the provenance an item carries onto the item (`prov`); an argument that cannot be read is left out and said on it. */
export function readSource(call: CastCall, it: ItemRead, given: JsonObject): void {
  const { prov, left } = provenanceLeniently(given, call.agent);
  for (const u of left) it.unread.push({ line: "unreadable_op", fields: { n: it.n, op: it.op ?? "", field: u.field, value: JSON.stringify(u.value), choices: textOf(u.choices) } });
  it.prov = prov;
}

/**
 * Reads the provenance of an item a character's own agent writes of its own mind (a memory, a realization, a dream, an entry of the
 * mind, a relationship, a perception taken in): it is the character's own by what it is, so one that names no source is recorded as
 * the character's. A source it names stands; an argument that cannot be read is left out and said on it.
 */
export function readOwnSource(call: CastCall, it: ItemRead, given: JsonObject): void {
  readSource(call, it, given);
  const prov = it.prov;
  if (prov === undefined || prov.source !== null) return;
  it.prov = { ...prov, source: { from: "character" } };
}

/** The source an item's write was recorded with, as an answer shows it beside the item: its kind, or null for none. */
export const sourceShown = (write: { stamp?: Stamp } | undefined): string | null => write?.stamp?.source ?? null;

/** What a write carries to the store: its item's provenance as a change keeps it; none where the writer's own stands. */
export const stampOn = (prov: Provenance | undefined): { stamp?: Stamp } => (prov === undefined ? {} : { stamp: stampOf(prov) });

/** The lines the provenance of each item written carries into the answer: emits `improvised` when recorded as improvised (with `raised`/`asked` flags when set by `boxes`). */
export function sourceLines(
  reply: Reply,
  items: readonly ItemRead[],
  by?: string,
  opts?: { boxes?: ImproviseBoxes; kindOf?: (item: ItemRead) => ImproviseKind | null },
): void {
  for (const it of items) {
    if (it.prov === undefined || it.fatal.length > 0) continue;
    const kind = opts?.kindOf?.(it) ?? null;
    const flags = improviseBoxFlags(opts?.boxes, kind);
    emitImprovisedLine(reply, it.n, it.op ?? "", it.prov, by, { raised: flags.raised, asked: flags.asked });
  }
}

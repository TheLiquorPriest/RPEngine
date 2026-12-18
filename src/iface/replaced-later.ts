// Writes overwriting a value set by a later turn (`4.01-means.md` §5.6, task 4.72 (d)):
// when work tagged to an earlier turn `T_old` writes a world record, story record, or cast record
// whose touched field/entity/record was last modified by a later turn `T_later > T_old` on the
// active chat path, the write is NOT held or refused. Instead, every such overwrite emits the
// `replaced_later` line from the area's answers file and is recorded on the writer turn's ledger
// (`TurnLedgerStore.recordOverwrittenLater`) so the Turn page shows "Written over a later turn".

import type { JsonValue } from "rp-harness/contracts";
import { calendarOf, formatClock } from "../engine/calendar";
import { own } from "../engine/pack-kit";
import { playedWorld } from "../engine/places-in-play";
import { placeOfEntity } from "../engine/scope";
import { isRecord } from "../shared/json";
import type { LedgerEvent } from "../shared/ledger";
import { inReality } from "../store/realities";
import type { FoldEnv } from "../store/fold";
import type { UserStore } from "../store/store";
import { FIRST_REALITY, STORE_OPS, type StoreState } from "../store/types";
import type { Reply } from "./kit";
import type { Draft } from "./writing";

/** Active-path ordering for checking whether another turn stands after `writerTurn`. */
export interface LaterPathContext {
  writerTurn: string;
  writerOrder: number;
  laterTurns: ReadonlySet<string>;
}

/** One detected overwrite of a value last set by a later turn on the active chat path. */
export interface OverwriteHit {
  n?: number;
  op?: string;
  turn: string;
  what: string;
  was: string;
}

/**
 * Returns the active-path context for `writerTurn` in `chat` when at least one later turn stands
 * after `writerTurn` on the chat's active path; null when `writerTurn` is null, at head, or off path.
 */
export async function laterPathContext(userStore: UserStore, chat: string, writerTurn: string | null): Promise<LaterPathContext | null> {
  if (writerTurn === null || writerTurn === "") return null;
  if ((await userStore.chat(chat)) === null) return null;
  const resolved = (await userStore.turn(writerTurn)) !== null ? ((await userStore.joinedTo(writerTurn)) ?? writerTurn) : writerTurn;
  const pathTurns = (await userStore.path(chat)).flatMap((entry) => (entry.turn === null ? [] : [entry.turn]));
  const idx = pathTurns.indexOf(resolved);
  if (idx < 0 || idx >= pathTurns.length - 1) return null;
  const turnRow = await userStore.turn(resolved);
  const writerOrder = turnRow !== null ? turnRow.depth + 1 : idx + 1;
  return {
    writerTurn: resolved,
    writerOrder,
    laterTurns: new Set(pathTurns.slice(idx + 1)),
  };
}

/** Whether a turn mark `(turn, n)` belongs to a turn strictly later than `ctx.writerTurn` on the active path. */
export function isLaterTurn(mark: { turn: string; n: number }, ctx: LaterPathContext): boolean {
  if (mark.turn === ctx.writerTurn) return false;
  if (ctx.laterTurns.has(mark.turn)) return true;
  return mark.n > ctx.writerOrder && mark.turn !== "";
}

/** Formats a replaced value concisely for `replaced_later` (`{{was}}`). */
export function formatWasValue(value: unknown): string {
  if (value === undefined || value === null) return "none";
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length <= 120 ? trimmed : `${trimmed.slice(0, 119).trimEnd()}…`;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) {
      const joined = value.map((v) => String(v)).join(", ");
      return joined.length <= 120 ? joined : `${joined.slice(0, 119).trimEnd()}…`;
    }
  }
  const json = JSON.stringify(value);
  return json.length <= 120 ? json : `${json.slice(0, 119).trimEnd()}…`;
}

/** Deduplicates hits by `(n, turn, what)` preserving first-seen order. */
export function dedupeOverwrites(hits: readonly OverwriteHit[]): OverwriteHit[] {
  const seen = new Set<string>();
  const out: OverwriteHit[] = [];
  for (const h of hits) {
    const key = `${h.n ?? ""}\0${h.turn}\0${h.what}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
  }
  return out;
}

/** Emits `replaced_later` lines on `reply` and records each overwrite on the turn's ledger when wired. */
export async function reportOverwrites(
  reply: Reply,
  hits: readonly OverwriteHit[],
  ledger: {
    user: string;
    writerTurn: string;
    who: string;
    record?: (user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }) => Promise<void> | void;
  },
): Promise<void> {
  const unique = dedupeOverwrites(hits);
  for (const h of unique) {
    reply.line("replaced_later", {
      ...(h.n !== undefined ? { n: h.n } : {}),
      ...(h.op !== undefined ? { op: h.op } : {}),
      turn: h.turn,
      what: h.what,
      was: h.was,
    });
    if (ledger.record !== undefined) {
      await ledger.record(ledger.user, ledger.writerTurn, {
        who: ledger.who,
        turn: h.turn,
        what: `${h.what} (was: ${h.was})`,
        was: h.was,
      });
    }
  }
}

/** Looks up the human-readable prior value of a touched `(ref, part)` on `headState`. */
function worldWasValue(headState: StoreState, env: FoldEnv, ref: string, part: string): { what: string; was: string } {
  const doc = env.worlds(headState.world.revision);
  const places = doc !== undefined ? playedWorld(doc, headState.world).places : {};
  const nameOf = (id: string): string => own(headState.world.entities, id)?.name ?? own(places, id)?.name ?? id;

  if (ref === "world" && part === "time") {
    const cal = doc !== undefined ? calendarOf(doc) : null;
    const formatted = cal !== null ? formatClock(cal, headState.world.clock) : String(headState.world.clock);
    return { what: "world clock", was: formatted };
  }
  if (ref.startsWith("entity:")) {
    const id = ref.slice("entity:".length);
    const entity = own(headState.world.entities, id);
    const label = entity?.name ?? id;
    if (entity === undefined) return { what: `${label}'s ${part}`, was: "none" };
    if (Object.hasOwn(entity.fields, part)) return { what: `${label}'s ${part}`, was: formatWasValue(entity.fields[part]) };
    if (part === "name") return { what: `${label}'s name`, was: entity.name };
    if (part === "life") return { what: `${label}'s life`, was: formatWasValue(entity.life) };
    if (part === "at" || part === "location" || part === "place") {
      const placeId = placeOfEntity(headState.world, id);
      return { what: `${label}'s location`, was: placeId !== null ? nameOf(placeId) : "nowhere" };
    }
    if (part === "posted") {
      const bal = headState.world.accounts[id];
      return { what: `${label}'s balance`, was: bal !== undefined ? String(bal) : "0" };
    }
    const rels = entity.relations.filter((r) => r.type === part);
    if (rels.length > 0) {
      return { what: `${label}'s ${part}`, was: rels.map((r) => nameOf(r.to)).join(", ") };
    }
    return { what: `${label}'s ${part}`, was: formatWasValue(entity.fields[part]) };
  }
  if (ref.startsWith("place:")) {
    const id = ref.slice("place:".length);
    const place = own(places, id);
    const label = place?.name ?? id;
    if (place === undefined) return { what: `${label}'s ${part}`, was: "none" };
    if (part === "name") return { what: `${label}'s name`, was: place.name };
    if (Object.hasOwn(place.fields, part)) return { what: `${label}'s ${part}`, was: formatWasValue(place.fields[part]) };
    return { what: `${label}'s ${part}`, was: part };
  }
  if (ref.startsWith("track:")) {
    const id = ref.slice("track:".length);
    const track = own(headState.world.tracks, id);
    const def = doc !== undefined ? own(doc.tracks, id) : undefined;
    return { what: `${def?.label ?? id}'s stage`, was: formatWasValue(track?.stage) };
  }
  return { what: `${ref} (${part})`, was: "none" };
}

/** Inspects a drafted engine write against `headWhole` to find every touched field/entity/place/fact last set by a later turn. */
export function findWorldOverwrites(env: FoldEnv, headWhole: StoreState, draft: Draft, ctx: LaterPathContext): OverwriteHit[] {
  const hits: OverwriteHit[] = [];
  for (const rec of draft.recorded) {
    for (const inputIdx of rec.inputs) {
      const input = draft.inputs[inputIdx];
      if (input === undefined) continue;
      const headState = inReality(headWhole, input.reality ?? draft.base.reality ?? FIRST_REALITY) ?? headWhole;
      const area = env.areas?.of(input.op) ?? null;

      if (input.op === STORE_OPS.fact && isRecord(input.value)) {
        const about = String(input.value.about ?? "");
        const key = String(input.value.key ?? "");
        const standing = (headState.facts[about] ?? []).filter((f) => f.key === key && f.replacedBy === undefined);
        for (const f of standing) {
          if (isLaterTurn({ turn: f.turn, n: f.n }, ctx)) {
            hits.push({ n: rec.n, op: rec.op, turn: f.turn, what: `${about} ${key}`, was: formatWasValue(f.value) });
          }
        }
        continue;
      }

      if (area !== null) {
        const touched = area.def.touches?.(input.value as JsonValue) ?? [];
        for (const { ref, part } of touched) {
          const mark = headWhole.marks[ref]?.[part] ?? headState.marks[ref]?.[part];
          if (mark !== undefined && isLaterTurn(mark, ctx)) {
            const { what, was } = worldWasValue(headState, env, ref, part);
            hits.push({ n: rec.n, op: rec.op, turn: mark.turn, what, was });
          }
        }
        continue;
      }

      if (isRecord(input.value) && typeof input.value.type === "string") {
        const ev = input.value as unknown as LedgerEvent;
        if (ev.type === "clock") {
          const mark = headState.marks.world?.time;
          if (mark !== undefined && isLaterTurn(mark, ctx)) {
            const { what, was } = worldWasValue(headState, env, "world", "time");
            hits.push({ n: rec.n, op: rec.op, turn: mark.turn, what, was });
          }
          continue;
        }
        const touches = env.registry.get(ev.type)?.touches?.(ev) ?? [];
        for (const t of touches) {
          const ref = `entity:${t.entity}`;
          const part = "field" in t ? t.field : "rel" in t ? t.rel : t.aspect;
          const mark = headState.marks[ref]?.[part];
          if (mark !== undefined && isLaterTurn(mark, ctx)) {
            const { what, was } = worldWasValue(headState, env, ref, part);
            hits.push({ n: rec.n, op: rec.op, turn: mark.turn, what, was });
          }
        }
      }
    }
  }
  return dedupeOverwrites(hits);
}

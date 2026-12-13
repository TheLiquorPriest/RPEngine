// RPH's lore port (`rp-harness/contract` `LorePort`) over RPE's lore: what RPH's `lore_read` and
// `lore_search` read, and what activated for a turn. A reader that plays no character (the lead, the
// GM) reads every entry, each marked with who may know it. A reader that plays a character reads as
// that character: only what that character may know, so that giving a character's agent the lore
// tools in its definition file shows it no more than its character would have. An ensemble's reader
// plays a group, never a character (plan 3.2.2 §2.1.6): it reads as all its members together, finding
// what at least one of them may know, each entry read marked with the members who may.
//
// With the index, every entry read carries the notes the story has written on it (its overlays on the
// path the read is at, each with the turn it was written on), as the lore map and a character's known lore do.

import type { AgentRef, LoreEntry, LoreHit, LorePort, Scope } from "rp-harness/contract";
import { leavesOutSecrets } from "../engine/feed";
import type { NarratorView } from "../shared/narrator-view";
import type { LoreIndex } from "./indexing";
import type { Lore } from "./lore";

/** The members of the group a reader plays, by the cast's id and name, in the cast's order (none where no casting names it); null for a reader that plays no group. */
export type GroupMembers = (scope: Scope, reader: AgentRef) => readonly { id: string; name: string }[] | null | Promise<readonly { id: string; name: string }[] | null>;

/** The chat's narrator secret view (`secrets.narrator.knowledge`, `secrets.narrator.secrets`) when `reader` is writing the telling; null otherwise. */
export type NarratorViewFor = (scope: Scope, reader: AgentRef) => Promise<NarratorView | null>;

export function lorePort(
  lore: Lore,
  index?: Pick<LoreIndex, "read" | "readAs"> & Partial<Pick<LoreIndex, "readAsNarrator">>,
  members?: GroupMembers,
  narratorView?: NarratorViewFor,
): LorePort {
  const reader = index ?? lore;
  const readNarrator = (scope: Scope, ids: readonly string[], view: NarratorView, plays?: string): Promise<LoreEntry[]> =>
    reader.readAsNarrator !== undefined ? reader.readAsNarrator(scope, ids, view, plays) : lore.readAsNarrator(scope, ids, view, plays);
  return {
    async read(scope, ids, who) {
      const view = narratorView === undefined ? null : await narratorView(scope, who);
      const group = (await members?.(scope, who)) ?? null;
      if (view !== null && leavesOutSecrets(view)) {
        if (group !== null) return readByAny(group, ids, await Promise.all(group.map((m) => readNarrator(scope, ids, view, m.id))));
        return readNarrator(scope, ids, view, who.plays);
      }
      if (group !== null) return readByAny(group, ids, await Promise.all(group.map((m) => reader.readAs(scope, m.id, ids))));
      return who.plays === undefined ? reader.read(scope, ids) : reader.readAs(scope, who.plays, ids);
    },
    async search(scope, query, who) {
      const view = narratorView === undefined ? null : await narratorView(scope, who);
      const group = (await members?.(scope, who)) ?? null;
      if (view !== null && leavesOutSecrets(view)) {
        if (group !== null) return foundByAny(await Promise.all(group.map((m) => lore.searchAsNarrator(scope, query, view, m.id))), query.limit);
        return lore.searchAsNarrator(scope, query, view, who.plays);
      }
      if (group !== null) return foundByAny(await Promise.all(group.map((m) => lore.searchAs(scope, m.id, query))), query.limit);
      return who.plays === undefined ? lore.search(scope, query) : lore.searchAs(scope, who.plays, query);
    },
    activated: (scope) => lore.activated(scope),
  };
}

/**
 * The entries asked for, in the order asked, as the members together may read them: each that at least one may, marked with those who
 * may (`knowing`). Where members read one entry differently (a secret in it held by some), it is given once for each reading, each
 * marked with the members who read it so.
 */
function readByAny(group: readonly { name: string }[], ids: readonly string[], reads: readonly LoreEntry[][]): LoreEntry[] {
  const out: LoreEntry[] = [];
  for (const id of ids) {
    const byText = new Map<string, { entry: LoreEntry; names: string[] }>();
    for (const [i, member] of group.entries()) {
      const entry = reads[i]?.find((e) => e.id === id);
      if (entry === undefined) continue;
      const same = byText.get(entry.text);
      if (same === undefined) byText.set(entry.text, { entry, names: [member.name] });
      else same.names.push(member.name);
    }
    for (const { entry, names } of byText.values()) out.push({ ...entry, knowing: { by: "characters", names } });
  }
  return out;
}

/** What the members' searches found together, best first: each one's first hit, then each one's second, an entry once, at most `limit` where one is set. */
function foundByAny(found: readonly LoreHit[][], limit: number | undefined): LoreHit[] {
  const out: LoreHit[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...found.map((hits) => hits.length));
  for (let rank = 0; rank < longest; rank++) {
    for (const hits of found) {
      const hit = hits[rank];
      if (hit === undefined || seen.has(hit.id)) continue;
      seen.add(hit.id);
      out.push(hit);
    }
  }
  return limit === undefined ? out : out.slice(0, limit);
}

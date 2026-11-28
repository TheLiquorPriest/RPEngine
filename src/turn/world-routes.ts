// The World page's reads of the world state (plan §6.9, §14): its Overview, the compiled world state at a turn or at the chat's head
// as data, each section's lines with their kind and fields and never the layout's words (the page draws them), compiled as the Author's
// briefing is (`world-overview.ts`) within the tokens the page asks for (`pages.worldOverviewTokens`, the Author's own at the chat's
// `worldState.tokens`); and its Between, the changes along the chat's path from one turn to another (or to the head, his edits since
// the newest turn among them), grouped by the level each is about. All are read from the store and the chat's files alone; nothing
// is written. They hold everything, secrets included, so they answer the owner's World page alone, behind its gate, as the tree does.

import type { Scope } from "rp-harness/contract";
import { type Infer, route, RouteError, shape } from "../app";
import { portTexts, readConfig } from "../app/config-read";
import { loadGuidance } from "../app/guidance";
import { PAGE_SETTINGS } from "../app/page-settings";
import { isRecord } from "../shared/json";
import { PAGE_SETTING_DEFS } from "../shared/page-settings";
import { type ChangeRow, JoinedTurnError, STORE_OPS, type Store, timeDue, type TreeView, type UserStore } from "../store";
import { aboutOf, eventOf } from "../store/fold";
import type { Turns } from "./lane";
import { NO_SESSION } from "./turns";
import { compiledWorld } from "./world-overview";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

/** The tokens the Overview is compiled within when the page names none (`pages.worldOverviewTokens`), as the levels set it. */
const OVERVIEW_TOKENS = PAGE_SETTINGS.find((s) => s.key === PAGE_SETTING_DEFS.worldOverviewTokens.key);

const stateLine = shape.named(
  "WorldStateLine",
  "One line of a section of the world state, as data: its kind (the line of the world state's layout that words it: `level_person`, `due`, `quest`, `changed_his`…), how many levels in from its section's point it stands, and the values the layout words it with.",
  shape.object({ kind: T, depth: N, fields: shape.record(shape.json()) }),
);

/** A section's lines, where the chat's layout places the section. */
const lines = opt(shape.list(stateLine));

const sections = shape.named(
  "WorldStateSections",
  "The world state's sections, each as lines in the order the Author is given them; a section the chat's layout does not place is left out.",
  shape.object({ horizon: lines, above: lines, around: lines, outline: lines, passed: lines, due: lines, open: lines, changed: lines, unsettled: lines }),
);

const overviewReply = shape.named(
  "WorldOverviewReply",
  "The world state of a chat as data, compiled as the Author's briefing is: the turn it is read at (at the head, the newest on the chat's path; null where the chat has none) and that turn's number; whether it is the head, and then how many edits of his stand since that turn; its sections; the tokens everything but the horizon took and the tokens it was given; and why there is nothing, where there is not (no turn yet, or the world state's layout switched off for the chat).",
  shape.object({
    turn: nullable(shape.turnId()),
    n: N,
    head: shape.yesNo(),
    sinceEdits: N,
    sections,
    tokens: N,
    budget: N,
    missing: nullable(shape.oneOf("no_turn", "no_layout")),
  }),
);

const betweenChange = shape.named(
  "BetweenChange",
  "One change along the path between two turns: its id, the turn it is of, or that it stands just before (empty for one placed after the newest turn, at the head), and that turn's number; whether it was placed before that turn (a job's, or his own edit) rather than the turn's own; whether it is his own edit; its lane, operation and words, who made it, its value, whether it applies at the later of the two, and the parts of its level it wrote (what the value's history is asked by).",
  shape.object({
    id: T,
    turn: T,
    n: N,
    placed: shape.yesNo(),
    his: shape.yesNo(),
    lane: shape.oneOf("story", "engine"),
    op: T,
    words: T,
    by: nullable(T),
    value: shape.json(),
    applied: shape.yesNo(),
    parts: shape.list(T),
  }),
);

const betweenReply = shape.named(
  "WorldBetweenReply",
  "The changes along the chat's path after the earlier of two turns, through the later (or through the head, his edits since the newest turn with them), grouped by the level each is about, in the order each level was first written; within a level, in the order they were made. A change about no level stands under `world`.",
  shape.object({
    from: shape.object({ turn: shape.turnId(), n: N }),
    to: shape.object({ turn: nullable(shape.turnId()), n: N, head: shape.yesNo() }),
    rows: shape.list(shape.object({ ref: T, name: T, changes: shape.list(betweenChange) })),
  }),
);

/** His own edit: a change of his chat made by no job (as the world state's `changed_his` tells it). */
const his = (c: ChangeRow): boolean => c.chat !== null && c.job === null;

/** The parts of `ref` a change wrote, by the names a value's history is asked by: a field, a relation, an aspect, an area's part, a fact's or a world value's key. */
function partsOf(env: Store["env"], c: ChangeRow, ref: string): string[] {
  const v = isRecord(c.value) ? c.value : {};
  try {
    const area = env.areas?.of(c.op);
    if (area) return [...new Set((area.def.touches?.(c.value) ?? []).filter((p) => p.ref === ref).map((p) => p.part))];
    if (c.op === STORE_OPS.fact || c.op === STORE_OPS.value) return typeof v.key === "string" ? [v.key] : [];
    const ev = eventOf(c.op, c.value);
    const touches = ev === null ? [] : (env.registry.get(ev.type)?.touches?.(ev) ?? []);
    return [...new Set(touches.filter((t) => `entity:${t.entity}` === ref).map((t) => ("field" in t ? t.field : "rel" in t ? t.rel : t.aspect)))];
  } catch {
    return [];
  }
}

export function worldRoutes(turns: Turns) {
  const due = timeDue(turns.store);
  const compile = { store: turns.store, files: turns.files, due, log: turns.env.log };
  /** The chat's store: a turn asked for is one of the chat's; a joined one is answered as a fact. */
  const held = (user: string, chat: string, ...asked: (string | undefined)[]): UserStore => {
    const s = turns.store.user(user);
    for (const turn of asked) {
      if (turn === undefined) continue;
      const row = s.turn(turn);
      if (row === null || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
      if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
    }
    return s;
  };
  const numberOf = (s: UserStore, turn: string): number => (s.turn(turn)?.depth ?? -1) + 1;

  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/state/overview",
      access: "page",
      group: "state",
      does: "The world state of a chat as data, for the World page's Overview: every section the chat's layout places (the horizon, what is above it and around it, the outline, what fell due, what is due ahead, open business, what changed and what is unsettled), each line with its kind and the values its layout words it with, compiled as the Author's briefing is, with each place's own lines and the holds the tidy-up finds. At a turn, as that turn's briefing was given it; with none named, at the chat's head, his edits since the newest turn and the jobs ended since in it, as the next turn will start from it. Everything but the horizon is cut to the tokens asked for. It holds everything, secrets included.",
      query: {
        turn: opt(shape.turnId(), "A turn's id: the world state as that turn's briefing had it; left out, at the chat's head."),
        tokens: opt(shape.whole({ least: 0 }), "Tokens everything but the horizon may take; `pages.worldOverviewTokens` when left out (the chat's `worldState.tokens` is what the Author is given)."),
      },
      reply: overviewReply,
      joined: true,
      handle: async ({ user, params, query }) => {
        const s = held(user, params.chat, query.turn);
        const scope: Scope = { user, chat: params.chat, session: NO_SESSION, ...(query.turn !== undefined ? { turn: query.turn } : {}) };
        const tokens = query.tokens ?? (OVERVIEW_TOKENS === undefined ? PAGE_SETTING_DEFS.worldOverviewTokens.default : (readConfig(await portTexts(turns.files, scope), turns.env.log, [OVERVIEW_TOKENS]).value(OVERVIEW_TOKENS) as number));
        const world = await compiledWorld(compile, scope, loadGuidance(turns.files, scope), true, { asBriefing: true, head: true, tokens });
        const head = query.turn === undefined;
        if (world === null) {
          const turn = query.turn ?? s.path(params.chat).findLast((e) => e.turn !== null)?.turn ?? null;
          return { turn, n: turn === null ? 0 : numberOf(s, turn), head, sinceEdits: 0, sections: {}, tokens: 0, budget: tokens, missing: turn === null ? ("no_turn" as const) : ("no_layout" as const) };
        }
        const sinceEdits = world.head?.placed.filter((p) => his(p.change)).length ?? 0;
        return { turn: world.turn, n: numberOf(s, world.turn), head, sinceEdits, sections: world.state.sections, tokens: world.state.tokens, budget: world.budget, missing: null };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/state/between",
      access: "page",
      group: "state",
      does: "What changed along the chat's path between two turns, for the World page's Between: every change after the earlier of them, through the later (with no `to`, through the chat's head, his edits since the newest turn and the jobs ended since among them), the turns' own and what was placed before each, grouped by the level of the world each is about, with whether it applies at the later and the parts it wrote. It holds everything, secrets included.",
      query: {
        from: shape.field(shape.turnId(), "One turn on the chat's path."),
        to: opt(shape.turnId(), "The other turn on the chat's path; the chat's head when left out."),
      },
      reply: betweenReply,
      joined: true,
      handle: ({ user, params, query }) => {
        const s = held(user, params.chat, query.from, query.to);
        const path = s.path(params.chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));
        const at = (turn: string): number => {
          const i = path.indexOf(turn);
          if (i < 0) throw new RouteError(404, `Turn ${turn} is not on the path chat ${params.chat} shows now.`);
          return i;
        };
        const a = at(query.from);
        const b = query.to === undefined ? path.length - 1 : at(query.to);
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const along = path.slice(lo + 1, hi + 1);
        const head = query.to === undefined ? s.afterHead(params.chat) : null;
        const end = path[hi] as string;
        const folded = head?.state ?? s.stateAt(end);
        const view: TreeView = head?.view ?? s.viewAt(end);
        const missed = new Set(folded.notApplied.map((x) => x.change));
        const own = s.ownChanges(along);
        const placed = s.placedAlong(along);
        // Turn by turn: what was placed before it, then its own; then, at the head, what stands after the newest.
        const listed: { change: ChangeRow; turn: string; n: number; placed: boolean }[] = [];
        for (const turn of along) {
          const n = numberOf(s, turn);
          for (const change of placed.get(turn) ?? []) listed.push({ change, turn, n, placed: true });
          for (const change of own.get(turn) ?? []) listed.push({ change, turn, n, placed: false });
        }
        for (const p of head?.placed ?? []) listed.push({ change: p.change, turn: "", n: path.length + 1, placed: true });
        const env = turns.store.env;
        const rows = new Map<string, { ref: string; name: string; changes: Infer<typeof betweenChange>[] }>();
        for (const { change: c, turn, n, placed: before } of listed) {
          const refs = [...new Set(aboutOf(env, c.op, c.value).map((r) => view.resolve(r) ?? r))];
          for (const ref of refs.length === 0 ? ["world"] : refs) {
            let row = rows.get(ref);
            if (row === undefined) rows.set(ref, (row = { ref, name: view.nameOf(ref) ?? ref, changes: [] }));
            row.changes.push({ id: String(c.id), turn, n, placed: before, his: his(c), lane: c.lane, op: c.op, words: c.op, by: c.by, value: c.value, applied: c.applied && !missed.has(c.id), parts: partsOf(env, c, ref) });
          }
        }
        const endTurn = head === null ? end : (path[path.length - 1] ?? null);
        return {
          from: { turn: path[lo] as string, n: numberOf(s, path[lo] as string) },
          to: { turn: endTurn, n: endTurn === null ? 0 : numberOf(s, endTurn), head: head !== null },
          rows: [...rows.values()],
        };
      },
    }),
  ] as const;
}

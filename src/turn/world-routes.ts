// The World page's reads of the world state (plan §6.9, §6.8, §14): its Overview, the compiled world state at a turn or at the chat's
// head as data, each section's lines with their kind and fields and never the layout's words (the page draws them), compiled as the
// Author's briefing is (`world-overview.ts`) within the tokens the page asks for (`pages.worldOverviewTokens`, the Author's own at the
// chat's `worldState.tokens`); its Between, the changes along the chat's path from one turn to another (or to the head, his edits since
// the newest turn among them), grouped by the level each is about; its Browse, a page of the people, places, things, groups, records
// or quests of the tree at a turn or at the head, filtered as the page asks; and its search, the one `world_search` runs. All are read
// from the store and the chat's files alone; nothing is written. They hold everything, secrets included, so they answer the owner's
// World page alone, behind its gate, as the tree does.

import type { Scope } from "../app/host-contracts";
import { type Infer, jobRow, route, RouteError, shape } from "../app";
import { portTexts, readConfig } from "../app/config-read";
import { loadGuidance } from "../app/guidance";
import { PAGE_SETTINGS } from "../app/page-settings";
import { shownChange } from "../shared/cast-projection";
import { isRecord } from "../shared/json";
import { PAGE_SETTING_DEFS } from "../shared/page-settings";
import { formatMoney } from "../shared/world";
import { own } from "../engine/pack-kit";
import { bookFindingsOf } from "../packs/economy/core/journal";
import { ledgerHolders } from "../packs/economy/core/model";
import { isParty } from "../packs/economy/core/pay";
import { Lines } from "../iface";
import { worldSearchFound } from "../iface/fixed";
import { SEARCH_KINDS } from "../iface/kit";
import { type QuestListed, Reading } from "../iface/reading";
import { indexedSearch } from "../iface/search";
import { textOf } from "../iface/texts";
import { livePromiseOf, promiseOf } from "../places";
import { BUILD_FURTHER_MODES, type ChangeRow, JoinedTurnError, scenePlaceOf, STORE_OPS, type Store, timeDue, type TreeView, type UserStore } from "../store";
import { aboutOf, eventOf } from "../store/fold";
import { readingOf, thingOf } from "../store/search";
import { jobRowOf } from "./jobs";
import type { Turns } from "./lane";
import type { Expected } from "./own-jobs";
import { turnSettings } from "./settings";
import { NO_SESSION } from "./turns";
import { compiledWorld } from "./world-overview";
import { awayTo } from "../engine/scope";
import { realitiesShown, stateIn } from "../play/realities";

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

const searchReply = shape.named(
  "WorldSearchReply",
  "What the words found in the chat's world, best first, as `world_search` finds it: each thing's ref, what sort it is (person, thing, place, group or quest), its name, its kind's label, where it is (its ref and name; null where it is nowhere), and what the words matched; then how many more were found than are given.",
  shape.object({
    words: T,
    hits: shape.list(
      shape.object({
        ref: T,
        kind: shape.oneOf(...SEARCH_KINDS),
        name: T,
        what: T,
        where: nullable(T),
        whereName: nullable(T),
        matched: T,
        promised: opt(shape.yesNo()),
        settled: opt(shape.list(T)),
        owed: opt(shape.list(T)),
      }),
    ),
    more: N,
  }),
);

/** The sorts Browse lists, by the name of each tab, and what the tree holds them as. */
const KINDS = { people: "person", places: "place", things: "thing", groups: "group", records: "record", quests: "quest" } as const;
type KindTab = keyof typeof KINDS;

const kindRow = shape.named(
  "WorldKindRow",
  "One row of Browse: its ref and id, its name, its kind's label (a quest's kind; null for a place), the level it sits in (ref and name; null for a quest), the nearest place above it (ref and name; null where none is), its tier (people, things, groups and records), whether it is gone, and for a quest whether it is open and the stage a world's quest stands on (null for a quest the story opened, and for anything else).",
  shape.object({
    ref: T,
    id: T,
    name: T,
    what: nullable(T),
    where: nullable(T),
    whereName: nullable(T),
    place: nullable(T),
    placeName: nullable(T),
    tier: nullable(T),
    gone: shape.yesNo(),
    away: opt(T, "Where it is gone to another reality the chat holds: that reality's name. Left out where it is not away."),
    open: nullable(shape.yesNo()),
    stage: nullable(T),
    promised: opt(shape.yesNo()),
    settled: opt(shape.list(T)),
    owed: opt(shape.list(T)),
  }),
);

const kindsReply = shape.named(
  "WorldKindsReply",
  "A page of Browse: the sort asked for, its rows in the tree's order (the world down; quests in the world's order, then the story's) after the filters, how many rows the filters leave in all, and where the next page starts (null at the end).",
  // A page (`shape.page`) with the sort and the count beside its items.
  { ...shape.object({ kind: shape.oneOf(...(Object.keys(KINDS) as KindTab[])), items: shape.list(kindRow), total: N, next: nullable(T) }), page: true as const },
);

const bookFindingCharge = shape.object({
  id: T,
  account: T,
  accountName: T,
  owner: nullable(T),
  ownerName: nullable(T),
  payer: T,
  payerName: T,
  at: N,
  amount: T,
  memo: T,
});

const bookFindingOutside = shape.object({
  party: T,
  partyName: T,
  at: N,
  amount: T,
  memo: T,
});

const checkBooksAsk = shape.object({
  who: opt(shape.list(shape.text({ blank: false })), "Parties to check, by name or id. Leave out with `all: true` to check every party with accounts."),
  all: opt(shape.yesNo(), "`true`: check every party with accounts."),
});

const checkBooksReply = shape.named(
  "CheckBooksReply",
  "The Clerk job started from the World page's Check the books (`for: \"books\"`, tied to no turn), the parties checked, and the current book findings (charges drawn on another party's account and parties who paid with no accounts).",
  shape.object({
    job: jobRow,
    parties: shape.list(T),
    findings: shape.object({
      wrongAccountCharges: shape.list(bookFindingCharge),
      outsidePayers: shape.list(bookFindingOutside),
    }),
  }),
);

const worldPromiseItem = shape.named(
  "WorldPromiseShown",
  "One outstanding Promise on the World page ('Promised, and not yet built'): what it is, what is settled and owed, which turn made it, when it was promised, who stands in or on it now, and any begun/confirm/failure status.",
  shape.object({
    ref: T,
    id: T,
    name: T,
    what: T,
    settled: shape.list(T),
    owed: shape.list(T),
    turn: T,
    n: N,
    at: N,
    stands: shape.list(T),
    begun: shape.yesNo(),
    waitingConfirm: shape.yesNo(),
    error: opt(T),
  }),
);

const worldPromisesReply = shape.named(
  "WorldPromisesReply",
  "The chat's outstanding Promises, oldest first, for the World page's 'Promised, and not yet built' list.",
  shape.object({ promises: shape.list(worldPromiseItem) }),
);

const deliverPromisesAsk = shape.object({
  name: opt(shape.text({ blank: false }), "The promised thing, by name, id, or tree ref. Leave out with `all: true`."),
  all: opt(shape.yesNo(), "`true`: deliver every outstanding Promise, oldest first."),
});

const deliverPromisesReply = shape.named(
  "DeliverPromisesReply",
  "The Clerk `for: \"deliver\"` job(s) started for one or all outstanding Promises on the World page.",
  shape.object({
    jobs: shape.list(jobRow),
    promises: shape.list(shape.object({ ref: T, id: T, name: T })),
  }),
);

const buildFurtherPlace = shape.named(
  "BuildFurtherPlaceShown",
  "One place that could be built further on the World page ('Could be built further'), with its parent and whether a build-further job is ready, held for an active turn, or running.",
  shape.object({
    ref: T,
    id: T,
    name: T,
    parent: nullable(T),
    parentName: nullable(T),
    status: shape.oneOf("ready", "held", "running"),
    heldForTurn: nullable(T),
    job: nullable(T),
  }),
);

const buildFurtherListReply = shape.named(
  "BuildFurtherListReply",
  "The chat's places that could be built further and its active `worldState.buildFurther` setting.",
  shape.object({
    mode: shape.oneOf(...BUILD_FURTHER_MODES),
    places: shape.list(buildFurtherPlace),
  }),
);

const buildFurtherAsk = shape.object({
  place: shape.field(shape.text({ blank: false }), "The place to build further, by name, id, or tree ref."),
});

const startBuildFurtherReply = shape.named(
  "StartBuildFurtherReply",
  "Result of pressing Build further on the World page: either the Clerk `for: \"build-further\"` job started, or `held: true` while a turn is currently at play in that place.",
  shape.object({
    held: shape.yesNo(),
    heldForTurn: nullable(T),
    job: nullable(jobRow),
    place: shape.object({ ref: T, id: T, name: T }),
  }),
);

const leaveBuildFurtherReply = shape.named(
  "LeaveBuildFurtherReply",
  "Result of pressing Leave it on a place in 'Could be built further': the place is dismissed from the list.",
  shape.object({
    left: shape.yesNo(),
    place: shape.object({ ref: T, id: T, name: T }),
  }),
);

const COMPANY_JOBS_PART = "company-jobs";
const BOOKS_PURPOSE = "books";

/** Who the page's search reads the world as: no agent, no job, so the head (or the turn) as it stands. */
const PAGE_READER = { id: "world-page", definition: "world-page" } as const;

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

/**
 * What the World page's routes read of the changes along a chat's path, as functions, for the parts of RPE that read them as the page does
 * (the Assistant's tools): each does what its route did, and the routes call them.
 */
export function worldOps(turns: Turns) {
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

  return {
    held,
    numberOf,
    /** What changed along the chat's path between two turns (with no `to`, through the chat's head), grouped by the level of the world each is about. */
    between(user: string, chat: string, ask: { from: string; to?: string | undefined }): Infer<typeof betweenReply> {
      const s = held(user, chat, ask.from, ask.to);
      const head = ask.to === undefined ? s.projectedAfterHead(chat) : null;
      const displayed = head && s.projections.isCurrent(chat) ? s.projections.displayedFrom(chat, ask.from) : undefined;
      const path = displayed?.map(row => row.turn) ?? s.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));
      const at = (turn: string): number => {
        const i = path.indexOf(turn);
        if (i < 0) throw new RouteError(404, `Turn ${turn} is not on the path chat ${chat} shows now.`);
        return i;
      };
      const a = at(ask.from);
      const b = ask.to === undefined ? path.length - 1 : at(ask.to);
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      const along = path.slice(lo + 1, hi + 1);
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
      for (const p of head?.placed ?? []) listed.push({ change: p.change, turn: "", n: (displayed?.at(-1)?.n ?? path.length) + 1, placed: true });
      const env = turns.store.env;
      const rows = new Map<string, { ref: string; name: string; changes: Infer<typeof betweenChange>[] }>();
      for (const { change, turn, n, placed: before } of listed) {
        if (change.op === "cast.observe") continue;
        const c = shownChange(change);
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
    /**
     * Starts a Clerk job (`for: "books"`, tied to no turn, user's own) for the World page's Check the books and Assistant `books_check` (4.74).
     * Proposes corrections without posting anything.
     */
    async checkBooks(user: string, chat: string, ask: Infer<typeof checkBooksAsk> = {}): Promise<Infer<typeof checkBooksReply>> {
      const s = turns.store.user(user);
      if (s.chat(chat) === null) throw new RouteError(404, `Chat ${chat} is not on RPE.`);
      const scope: Scope = { user, chat, session: NO_SESSION };
      const folded = await turns.store.afar(() => s.projectedHead(chat));
      const doc = turns.store.env.worlds(folded.state.world.revision);
      const ctx = doc ? turns.store.env.registry.context(doc, folded.state.world) : null;

      const requested = (ask.who ?? []).map((w) => w.trim()).filter((w) => w !== "");
      const partyIds: string[] = [];
      const specificNames: string[] = [];
      if (ctx !== null) {
        if (requested.length > 0 && ask.all !== true) {
          for (const raw of requested) {
            const lower = raw.toLowerCase();
            const byId = own(ctx.state.entities, raw);
            const matched = byId && isParty(ctx, raw)
              ? ([raw, byId] as const)
              : Object.entries(ctx.state.entities).find(([id, e]) => isParty(ctx, id) && e.name.trim().toLowerCase() === lower);
            if (!matched) throw new RouteError(400, `No party named ${raw} is in chat ${chat}.`);
            if (!partyIds.includes(matched[0])) {
              partyIds.push(matched[0]);
              specificNames.push(matched[1].name);
            }
          }
        } else {
          const allHolders = new Set<string>(ledgerHolders(ctx));
          const current = bookFindingsOf(ctx);
          for (const o of current.outsidePayers) allHolders.add(o.party);
          for (const id of [...allHolders].sort()) partyIds.push(id);
        }
      }

      const guidance = loadGuidance(turns.files, scope);
      const part = await guidance.part(COMPANY_JOBS_PART);
      const brief = part?.format === "lines" ? part.line(BOOKS_PURPOSE, specificNames.length > 0 ? { names: textOf(specificNames) } : {}) : undefined;
      if (brief === undefined || brief.trim() === "") {
        throw new RouteError(409, `No job was started: the part ${COMPANY_JOBS_PART} is switched off or has no line ${BOOKS_PURPOSE}, which briefs the job.`);
      }

      const defs = await turns.harness.definitions.list(scope);
      const activeNames = new Set(defs.filter((d) => !d.off).map((d) => d.name));
      const definition = activeNames.has("clerk") ? "clerk" : activeNames.has("gm-assistant") ? "gm-assistant" : activeNames.has("gm") ? "gm" : "clerk";

      let expected: Expected | undefined;
      let started;
      try {
        started = await turns.harness.jobs.start(
          scope,
          { agent: definition, brief, for: BOOKS_PURPOSE },
          () => {
            expected = turns.ownJobs.expect({ user, chat, agent: definition });
          },
        );
      } finally {
        if (expected !== undefined) turns.ownJobs.forget(expected);
      }
      if ("refused" in started) {
        const why = started.refused === "off" ? `The definition ${definition} is switched off.` : started.refused === "agent" ? `There is no definition ${definition}.` : `The job was refused (${started.refused}).`;
        throw new RouteError(409, `No job was started: ${why}`);
      }

      const nameOf = (id: string): string => (ctx ? (own(ctx.state.entities, id)?.name ?? id) : id);
      const money = (cents: number): string => (doc ? formatMoney(Math.abs(cents), doc.currency) : String(Math.abs(cents)));
      const rawFindings = ctx ? bookFindingsOf(ctx) : { wrongAccountCharges: [], outsidePayers: [] };
      const partySet = new Set(partyIds);
      const filterParty = requested.length > 0 && ask.all !== true;

      const wrongAccountCharges = rawFindings.wrongAccountCharges
        .filter((c) => !filterParty || partySet.has(c.payer) || (c.owner !== null && partySet.has(c.owner)))
        .map((c) => ({
          id: c.id,
          account: c.account,
          accountName: nameOf(c.account),
          owner: c.owner,
          ownerName: c.owner === null ? null : nameOf(c.owner),
          payer: c.payer,
          payerName: nameOf(c.payer),
          at: c.at,
          amount: money(c.cents),
          memo: c.memo,
        }));
      const outsidePayers = rawFindings.outsidePayers
        .filter((o) => !filterParty || partySet.has(o.party))
        .map((o) => ({
          party: o.party,
          partyName: nameOf(o.party),
          at: o.at,
          amount: money(o.cents),
          memo: o.memo,
        }));

      const shared = readConfig(await portTexts(turns.files, scope), turns.env.log, PAGE_SETTINGS);
      return {
        job: jobRowOf(started, shared),
        parties: partyIds,
        findings: { wrongAccountCharges, outsidePayers },
      };
    },
    /** Lists the chat's outstanding Promises, oldest first, for the World page's "Promised, and not yet built" (4.70). */
    listPromises(user: string, chat: string): Infer<typeof worldPromisesReply> {
      return { promises: turns.buildFurther.listPromises(user, chat) };
    },
    /** Starts Clerk `for: "deliver"` job(s) for one named Promise or all outstanding Promises oldest first (4.70). */
    async deliverPromises(user: string, chat: string, ask: Infer<typeof deliverPromisesAsk>): Promise<Infer<typeof deliverPromisesReply>> {
      const scope: Scope = { user, chat, session: NO_SESSION };
      await turns.store.afar(() => {
        const u = turns.store.user(user);
        if (u.chat(chat) !== null) u.headState(chat);
      });
      const started = await turns.buildFurther.deliverPromises(user, chat, {
        ...(ask.name !== undefined ? { name: ask.name } : {}),
        ...(ask.all !== undefined ? { all: ask.all } : {}),
        pressed: true,
      });
      const shared = readConfig(await portTexts(turns.files, scope), turns.env.log, PAGE_SETTINGS);
      return {
        jobs: started.jobs.map((j) => jobRowOf(j, shared)),
        promises: started.promises,
      };
    },
    /** Lists places that "Could be built further" and the chat's active `worldState.buildFurther` mode (4.70). */
    async buildFurtherCandidates(user: string, chat: string): Promise<Infer<typeof buildFurtherListReply>> {
      return await turns.buildFurther.candidates(user, chat);
    },
    /** Starts a Clerk `for: "build-further"` job for `place`, or holds it while an active turn plays in that place (4.70). */
    async startBuildFurther(user: string, chat: string, ask: Infer<typeof buildFurtherAsk>): Promise<Infer<typeof startBuildFurtherReply>> {
      const scope: Scope = { user, chat, session: NO_SESSION };
      await turns.store.afar(() => {
        const u = turns.store.user(user);
        if (u.chat(chat) !== null) u.headState(chat);
      });
      const res = await turns.buildFurther.startBuildFurther(user, chat, { place: ask.place, pressed: true });
      const shared = res.job === null ? null : readConfig(await portTexts(turns.files, scope), turns.env.log, PAGE_SETTINGS);
      return {
        held: res.held,
        heldForTurn: res.heldForTurn,
        job: res.job === null || shared === null ? null : jobRowOf(res.job, shared),
        place: res.place,
      };
    },
    /** Marks a place as dismissed ("Leave it") so it leaves "Could be built further" (4.70). */
    async leaveBuildFurther(user: string, chat: string, ask: Infer<typeof buildFurtherAsk>): Promise<Infer<typeof leaveBuildFurtherReply>> {
      await turns.store.afar(() => {
        const u = turns.store.user(user);
        if (u.chat(chat) !== null) u.headState(chat);
      });
      return await turns.buildFurther.leavePlace(user, chat, ask.place);
    },
  };
}

/** What the World page's routes read of the changes along a chat's path (`worldOps`). */
export type WorldOps = ReturnType<typeof worldOps>;

export function worldRoutes(turns: Turns) {
  const due = timeDue(turns.store);
  const compile = { store: turns.store, files: turns.files, due, log: turns.env.log };
  const ops = worldOps(turns);
  const { held, numberOf } = ops;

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
      handle: ({ user, params, query }) => turns.store.afar(() => ops.between(user, params.chat, query)),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/world/search",
      access: "page",
      group: "state",
      does: "Find things in the chat's world by words, for the World page's Browse: the same search `world_search` runs (people, things, places and groups by their names, other names, kind, description, facts and the agents' lines on them, from the chat's state index; quests by their names, objectives and stages), best first, at the chat's head or at a turn. It holds everything, secrets included.",
      query: {
        words: shape.field(shape.text({ blank: false }), "The words to find."),
        kind: opt(shape.oneOf(...SEARCH_KINDS), "Only things of this sort; every sort when left out."),
        limit: opt(shape.whole({ least: 1 }), "The most hits to give; the chat's `engine.searchHits` when left out."),
        turn: opt(shape.turnId(), "A turn's id: the world as it stood at that turn; left out, at the chat's head."),
      },
      reply: searchReply,
      joined: true,
      handle: async ({ user, params, query }) => {
        const s = held(user, params.chat, query.turn);
        const words = query.words.trim();
        const scope: Scope = { user, chat: params.chat, session: NO_SESSION, ...(query.turn !== undefined ? { turn: query.turn } : {}) };
        const settings = (await turnSettings(turns.files, scope, turns.env.log)).engine;
        const env = turns.store.envOf(user);
        const call = {
          scope,
          agent: PAGE_READER,
          lines: Lines.none(),
          deps: { store: s, env, search: indexedSearch(turns.stateIndex, { user, chat: params.chat }), offThread: <T>(read: () => T) => turns.store.afar(read) },
          settings,
        };
        const reading = await turns.store.afar(() => Reading.of(call));
        // A chat the store does not hold has nothing to find, as an untouched chat has.
        if (!(reading instanceof Reading)) return { words, hits: [], more: 0 };
        const most = query.limit ?? settings.searchHits;
        const { found, total } = await worldSearchFound(call, reading, words, query.kind, most);
        const things = readingOf(reading.state, env);
        const view = reading.view();
        const hits = found.slice(0, most).map((h) => {
          const mark = livePromiseOf(reading.state, reading.ctx, h.ref);
          return {
            ref: h.ref,
            kind: (things === null ? null : thingOf(things, h.ref)?.kind) ?? ("quest" as const),
            name: h.name,
            what: h.what,
            where: h.where ?? null,
            whereName: h.where === undefined ? null : view.nameOf(h.where),
            matched: h.matched,
            ...(mark !== null ? { promised: true, settled: mark.settled, owed: mark.owed } : {}),
          };
        });
        return { words, hits, more: Math.max(0, total - most) };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/world/kinds/:kind",
      access: "page",
      group: "state",
      does: "A page of one sort of the chat's world, for the World page's Browse: its people, places, things, groups, records (whatever is none of those) or quests, from the tree at the chat's head or at a turn, in the scene's reality or one the page looks into, in the tree's order, each with where it sits, the place above it, its tier and whether it is gone (and to which reality, for one away). Filtered to what is within a level (`at`), held straight by someone or something (`held`), at the scene's place (`here`), of a tier (`tier`), and by whether it is gone. It holds everything, secrets included.",
      query: {
        turn: opt(shape.turnId(), "A turn's id: the world as it stood at that turn; left out, at the chat's head."),
        at: opt(T, "Only what is within this level, at any depth (by its ref or id); for quests, those that name it among their people, places or things."),
        held: opt(T, "Only what this one holds straight, the level just above it (by its ref or id)."),
        here: opt(shape.yesNo(), "`true`: only what is within the scene's place; nothing where no place is the scene's."),
        tier: opt(T, "Only those of this tier, by its id."),
        gone: opt(shape.oneOf("no", "only", "also"), "Whether what is gone is listed: `no` (when left out), `only`, or `also`."),
        reality: opt(T, "A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's."),
      },
      reply: kindsReply,
      paged: {},
      joined: true,
      handle: async ({ user, params, query }) => {
        // The turn asked for is answered first (a joined one as the fact), then the sort.
        const s = held(user, params.chat, query.turn);
        const tab = params.kind;
        if (!Object.hasOwn(KINDS, tab)) throw new RouteError(404, `Browse lists ${Object.keys(KINDS).join(", ")}; there is no ${tab}.`);
        const sort = KINDS[tab as KindTab];
        const { looked, view, world, realities } = await turns.store.afar(() => {
          const folded = query.turn === undefined ? s.projectedHead(params.chat) : s.stateAt(query.turn);
          const inReal = stateIn(folded.state, params.chat, query.reality, turns.store.env.worlds);
          const v = s.viewIn(inReal);
          // Where one away went, by the name of the reality, as the pages offer them.
          const rels = new Map(realitiesShown(folded.state, turns.store.env.worlds).map((r) => [r.id, r.name]));
          return { looked: inReal, view: v, world: inReal.world, realities: rels };
        });
        const level = (at: string): string => {
          const ref = view.resolve(at);
          if (ref === null) throw new RouteError(404, `Nothing in the world of chat ${params.chat} is called ${at}.`);
          return ref;
        };
        const at = query.at === undefined ? null : level(query.at);
        const holder = query.held === undefined ? null : level(query.held);
        const here = query.here === true ? scenePlaceOf(view) : null;
        const gone = query.gone ?? "no";
        /** The levels above `ref`, nearest first. */
        const above = (ref: string): string[] => {
          const out: string[] = [];
          for (let up = view.parentOf(ref); up !== null; up = view.parentOf(up)) out.push(up);
          return out;
        };
        let indexed: { total: number; more: boolean } | undefined;
        let rows: Infer<typeof kindRow>[];
        if (sort === "quest") {
          // The quests as a reading of the turn (or the head) lists them, the world's then the story's.
          const scope: Scope = { user, chat: params.chat, session: NO_SESSION, ...(query.turn !== undefined ? { turn: query.turn } : {}) };
          const engineSettings = (await turnSettings(turns.files, scope, turns.env.log)).engine;
          const listed = await turns.store.afar(() => {
            const reading = Reading.of({ scope, agent: PAGE_READER, lines: Lines.none(), deps: { store: s, env: turns.store.envOf(user) }, settings: engineSettings });
            return reading instanceof Reading ? reading.quests() : [];
          });
          const names = (q: QuestListed, ref: string): boolean => q.names.some((n) => n === ref || n === ref.replace(/^(place|entity):/, ""));
          rows = listed
            .filter((q) => (at === null || names(q, at)) && holder === null && (query.here !== true || (here !== null && names(q, here))) && query.tier === undefined && gone !== "only")
            .map((q) => ({ ref: q.ref, id: q.id, name: q.name, what: q.kind, where: null, whereName: null, place: null, placeName: null, tier: null, gone: false, open: q.open, stage: q.stage }));
        } else {
          const browse = query.turn === undefined && s.projections.isCurrent(params.chat)
            ? s.projections.levels(params.chat, sort, {
                reality: query.reality ?? null, at, holder, here: query.here ? here : undefined,
                gone, tier: query.tier, limit: query.limit, after: query.after,
              }) : undefined;
          indexed = browse;
          rows = (browse?.items ?? view.levelsOf(sort).filter((l) => {
              if (gone === "no" ? l.gone : gone === "only" ? !l.gone : false) return false;
              if (holder !== null && l.parent !== holder) return false;
              const chain = at !== null || query.here === true ? above(l.ref) : [];
              if (at !== null && !chain.includes(at)) return false;
              if (query.here === true && (here === null || !chain.includes(here))) return false;
              return query.tier === undefined || world.entities[l.id]?.tier === query.tier;
            }))
            .map((l, i) => {
              const details = browse?.items[i]?.browse;
              const place = details ? details.place : above(l.ref).find((r) => r.startsWith("place:")) ?? null;
              const entity = !details && l.ref.startsWith("entity:") ? world.entities[l.id] : undefined;
              const away = details ? details.away : awayTo(entity);
              const mark = promiseOf(looked, l.ref);
              return {
                ref: l.ref,
                id: l.id,
                name: l.name ?? l.id,
                what: l.what,
                where: l.parent,
                whereName: details ? details.whereName : l.parent === null ? null : view.nameOf(l.parent),
                place,
                placeName: details ? details.placeName : place === null ? null : view.nameOf(place),
                tier: details ? details.tier : entity?.tier ?? null,
                gone: l.gone,
                ...(away === null ? {} : { away: realities.get(away) ?? away }),
                open: null,
                stage: null,
                ...(mark !== null && !l.gone ? { promised: true, settled: mark.settled, owed: mark.owed } : {}),
              };
            });
        }
        if (indexed) return { kind: tab as KindTab, items: rows, total: indexed.total, next: indexed.more ? rows.at(-1)?.ref ?? null : null };
        // A page starts after the row its cursor sealed (`after`, a ref), wherever that row stands now.
        const from = query.after === undefined ? 0 : rows.findIndex((r) => r.ref === query.after) + 1;
        const items = query.limit === undefined ? rows.slice(from) : rows.slice(from, from + query.limit);
        const last = from + items.length;
        return { kind: tab as KindTab, items, total: rows.length, next: last < rows.length ? (items[items.length - 1]?.ref ?? null) : null };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/world/check-books",
      access: "page",
      group: "state",
      does: "Starts the Clerk job for the World page's Check the books (`for: \"books\"`, as his own job tied to no turn): goes over each party's postings against what the story told and proposes each correction without posting anything.",
      body: checkBooksAsk,
      reply: checkBooksReply,
      handle: async ({ user, params, body }) => await ops.checkBooks(user, params.chat, body),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/world/promises",
      access: "page",
      group: "state",
      does: "Lists the chat's outstanding Promises, oldest first, for the World page's 'Promised, and not yet built' section.",
      reply: worldPromisesReply,
      async handle({ user, params }) {
        await turns.store.projections.ensureReady(user, params.chat);
        return await turns.store.afar(() => ops.listPromises(user, params.chat));
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/world/promises/deliver",
      access: "page",
      group: "state",
      does: "Starts Clerk `for: \"deliver\"` job(s) (tied to no turn, user's own) for one named Promise or all outstanding Promises oldest first, as the World page's Deliver now press does.",
      body: deliverPromisesAsk,
      reply: deliverPromisesReply,
      handle: async ({ user, params, body }) => await ops.deliverPromises(user, params.chat, body),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/world/build-further",
      access: "page",
      group: "state",
      does: "Lists places that could be built further for the World page's 'Could be built further' section, along with the chat's `worldState.buildFurther` setting.",
      reply: buildFurtherListReply,
      handle: async ({ user, params }) => await ops.buildFurtherCandidates(user, params.chat),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/world/build-further",
      access: "page",
      group: "state",
      does: "Starts a Clerk `for: \"build-further\"` job for one place (tied to no turn), or holds it until an active turn playing in that place releases its reply.",
      body: buildFurtherAsk,
      reply: startBuildFurtherReply,
      handle: async ({ user, params, body }) => await ops.startBuildFurther(user, params.chat, body),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/world/build-further/leave",
      access: "page",
      group: "state",
      does: "Marks a place dismissed ('Leave it') so it leaves the World page's 'Could be built further' list.",
      body: buildFurtherAsk,
      reply: leaveBuildFurtherReply,
      handle: async ({ user, params, body }) => await ops.leaveBuildFurther(user, params.chat, body),
    }),
  ] as const;
}

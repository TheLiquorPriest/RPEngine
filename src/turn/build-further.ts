// Building further and Promise deliveries (`4.01.md` §8.2, `4.01-means.md` §4.10, `4.01-tasks.md` 4.70):
// - Lists outstanding Promises ("Promised, and not yet built") and starts Clerk `for: "deliver"` jobs
//   for one Promise or all outstanding Promises (oldest first), passing settled facts, the turn's reply,
//   what is owed, who stands there, and lore/story context around it (`world:promise(<ref>)`).
// - Tracks places that "Could be built further", supports "Build further" and "Leave it", respects
//   `worldState.buildFurther` (`weighed`, `all`, `asked`), and enforces the active-turn place hold:
//   where a turn is currently at play in that place (or inside/holding it), RPE holds starting the
//   `build-further` job until that turn's reply goes out.

import type { Database } from "bun:sqlite";
import type { Harness, JobRefusal, JobStart, JobView, Log, Scope } from "rp-harness/contract";
import { RouteError } from "../app";
import { loadGuidance } from "../app/guidance";
import { own } from "../engine/pack-kit";
import { madeOf } from "../engine/places-in-play";
import { isGone, placeOfEntity } from "../engine/scope";
import type { NearLookPort } from "../iface/near";
import { deliverCallFor, livePromiseOf, livePromises, placeSliceOf, standsInOrOn } from "../places";
import { type BuildFurtherMode, type DueSource, ownerPlaceOf, scenePlaceOf, standing, type Store } from "../store";
import { FoldAway } from "../store/away";
import type { TreeFiles } from "../tree";
import type { Writes } from "./kv";
import type { TurnLedgerStore } from "./ledger";
import type { Expected, OwnJobs } from "./own-jobs";
import type { Runs } from "./runs";
import { turnSettings } from "./settings";
import { NO_SESSION } from "./turns";
import { compiledSpot } from "./world-overview";

const COMPANY_JOBS_PART = "company-jobs";
const DELIVER_PURPOSE = "deliver";
const BUILD_FURTHER_PURPOSE = "build-further";
const BUILD_FURTHER_LINE = "build_further";

/** One outstanding Promise shown on the World page ("Promised, and not yet built"). */
export interface WorldPromiseItem {
  ref: string;
  id: string;
  name: string;
  what: string;
  settled: string[];
  owed: string[];
  turn: string;
  n: number;
  at: number;
  stands: string[];
  begun: boolean;
  waitingConfirm: boolean;
  error?: string;
}

/** One candidate place shown on the World page ("Could be built further"). */
export interface BuildFurtherPlace {
  ref: string;
  id: string;
  name: string;
  parent: string | null;
  parentName: string | null;
  status: "ready" | "held" | "running";
  heldForTurn: string | null;
  job: string | null;
}

/** Result of starting (or holding) a Clerk `for: "build-further"` job for a place. */
export interface BuildFurtherStartResult {
  held: boolean;
  heldForTurn: string | null;
  job: JobView | null;
  place: { ref: string; id: string; name: string };
}

/** Result of starting Clerk `for: "deliver"` job(s) for one or all outstanding Promises. */
export interface DeliverPromisesResult {
  jobs: JobView[];
  promises: { ref: string; id: string; name: string }[];
}

interface BuildFurtherRow {
  user: string;
  chat: string;
  place_ref: string;
  place_id: string;
  place_name: string;
  status: string;
  job: string | null;
  held_for_turn: string | null;
  pressed: number;
  why: string | null;
  updated: number;
}

export interface BuildFurtherDeps {
  db: Database;
  writes: Writes;
  store: Store;
  runs: Runs;
  ledger: TurnLedgerStore;
  files: TreeFiles;
  harness: () => {
    jobs: Omit<Harness["jobs"], "start"> & {
      start(scope: Scope, start: JobStart, before?: () => void): Promise<JobView | JobRefusal>;
    };
    definitions: Pick<Harness["definitions"], "list">;
    windows: Pick<Harness["windows"], "read">;
  };
  ownJobs: OwnJobs;
  due: DueSource;
  nearLook?: NearLookPort;
  now: () => number;
  log: Log;
}

/** Parses `[place_id]` from a `build_further` brief if the Clerk itself started a job via `job_start`. */
function placeIdFromBrief(brief: string): string | null {
  const m = /\[([^\]]+)\]/.exec(brief);
  return m?.[1]?.trim() || null;
}

export class BuildFurtherService {
  /** Active `for: "build-further"` job ids in this process for fast `isBuildFurther` checks. */
  readonly #activeJobs = new Set<string>();

  constructor(private readonly d: BuildFurtherDeps) {}

  /** Resolves the Clerk definition name in force for `scope`, falling back to `gm-assistant` / `gm` on legacy whole-file chats. */
  async #clerkDefinition(scope: Scope): Promise<string> {
    const defs = await this.d.harness().definitions.list(scope).catch(() => []);
    const activeNames = new Set(defs.filter((d) => !d.off).map((d) => d.name));
    return activeNames.has("clerk") ? "clerk" : activeNames.has("gm-assistant") ? "gm-assistant" : activeNames.has("gm") ? "gm" : "clerk";
  }

  /** Whether `jobId` belongs to a Clerk `for: "build-further"` job (add-only & exempt from `placeCap`). */
  async isBuildFurtherJob(user: string, jobId: string | undefined): Promise<boolean> {
    if (jobId === undefined || jobId === "") return false;
    if (this.#activeJobs.has(jobId)) return true;
    try {
      const row = this.d.db
        .query<{ status: string }, [string, string]>("SELECT status FROM world_build_further WHERE user = ? AND job = ? LIMIT 1")
        .get(user, jobId);
      if (row !== null) return true;
    } catch {
      // Table may not exist in minimal test databases.
    }
    const j = await this.d.harness().jobs.get(user, jobId).catch(() => undefined);
    if (j?.for === BUILD_FURTHER_PURPOSE) {
      this.#activeJobs.add(jobId);
      return true;
    }
    return false;
  }

  /** Tracks `for: "build-further"` job lifecycle changes (called from `events.job`). */
  async onJob(job: JobView): Promise<void> {
    if (job.for !== BUILD_FURTHER_PURPOSE) return;
    if (job.ended === undefined) {
      this.#activeJobs.add(job.id);
      return;
    }
    this.#activeJobs.delete(job.id);
    const user = job.scope.user;
    const chat = job.scope.chat;
    if (chat === undefined || chat === "") return;
    const now = this.d.now();
    if (job.state === "done") {
      await this.d.writes.run((db) => {
        const res = db.run(
          "UPDATE world_build_further SET status = 'built', held_for_turn = NULL, updated = ? WHERE user = ? AND chat = ? AND job = ?",
          [now, user, chat, job.id],
        );
        if (res.changes === 0) {
          const pid = placeIdFromBrief(job.brief);
          if (pid !== null) {
            const ref = pid.startsWith("place:") ? pid : `place:${pid}`;
            const id = ref.slice("place:".length);
            const name = this.d.store.user(user).view(chat).nameOf(ref) ?? id;
            db.run(
              `INSERT INTO world_build_further (user, chat, place_ref, place_id, place_name, status, job, held_for_turn, pressed, why, updated)
               VALUES (?, ?, ?, ?, ?, 'built', ?, NULL, 0, NULL, ?)
               ON CONFLICT (user, chat, place_ref) DO UPDATE SET status = 'built', job = excluded.job, held_for_turn = NULL, updated = excluded.updated`,
              [user, chat, ref, id, name, job.id, now],
            );
          }
        }
      }, "marking place built further");
    } else if (job.state === "failed" || job.state === "cancelled") {
      await this.d.writes.run((db) => {
        db.run(
          "DELETE FROM world_build_further WHERE user = ? AND chat = ? AND job = ? AND status = 'running'",
          [user, chat, job.id],
        );
      }, "clearing unfinished build-further job row");
    }
  }

  // ---------------------------------------------------------------- Promises ("Promised, and not yet built")

  /** Lists all live outstanding Promises for `chat`, oldest first, with wall-clock `at` for "outstanding for {time}". */
  listPromises(user: string, chat: string): WorldPromiseItem[] {
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) return [];
    const folded = u.headState(chat);
    const doc = this.d.store.env.worlds(folded.state.world.revision);
    if (doc === undefined) return [];
    const ctx = this.d.store.env.registry.context(doc, folded.state.world);
    const marks = livePromises(folded.state, ctx);
    if (marks.length === 0) return [];

    const begunSet = this.d.ledger.begunDeliveriesOfChat(user, chat);
    const failures = this.d.ledger.deliveryFailuresOfChat(user, chat);
    let waitingRows: { args: string; job: string | null }[] = [];
    try {
      waitingRows = this.d.db
        .query<{ args: string; job: string | null }, [string, string]>(
          "SELECT args, job FROM approval WHERE user = ? AND chat = ? AND lane = 'engine' AND state = 'waiting'",
        )
        .all(user, chat);
    } catch {
      // Minimal test DB without approval table.
    }

    const turnCreatedCache = new Map<string, number>();
    const createdFor = (turnId: string, ref: string): number => {
      if (turnId !== "") {
        try {
          const ch = u.changes(turnId).find((c) => {
            if (!c.applied) return false;
            if (c.op !== "place.promise" && c.op !== "promise" && !c.op.endsWith(".promise")) return false;
            return typeof c.value === "object" && c.value !== null && !Array.isArray(c.value) && (c.value as Record<string, unknown>).ref === ref;
          });
          if (ch !== undefined) return ch.created;
        } catch {
          // Fall back to ledger row.
        }
        const cached = turnCreatedCache.get(turnId);
        if (cached !== undefined) return cached;
        const row = this.d.db
          .query<{ created: number }, [string, string]>("SELECT created FROM turn_ledger WHERE user = ? AND turn = ?")
          .get(user, turnId);
        if (row !== null) {
          turnCreatedCache.set(turnId, row.created);
          return row.created;
        }
        const runRow = this.d.runs.ofTurn(user, turnId)[0];
        if (runRow !== undefined) {
          turnCreatedCache.set(turnId, runRow.received);
          return runRow.received;
        }
      }
      return this.d.now();
    };

    return marks.map((m) => {
      const begun = begunSet.has(m.ref) || begunSet.has(m.id) || begunSet.has(m.name);
      const err = failures.get(m.ref) ?? failures.get(m.id) ?? failures.get(m.name);
      const waitingConfirm = waitingRows.some(
        (r) => r.job !== null && (r.args.includes(m.name) || r.args.includes(m.id) || r.args.includes('"deliver"')),
      );
      return {
        ref: m.ref,
        id: m.id,
        name: m.name,
        what: m.what,
        settled: [...m.settled],
        owed: [...m.owed],
        turn: m.turn,
        n: m.n,
        at: createdFor(m.turn, m.ref),
        stands: standsInOrOn(folded.state, ctx, m.ref),
        begun,
        waitingConfirm,
        ...(err !== undefined ? { error: err } : {}),
      };
    });
  }

  /**
   * Starts Clerk `for: "deliver"` job(s) (tied to no turn, user's own) for one named Promise or all
   * outstanding Promises oldest first (`4.70 (a), (d)`).
   */
  async deliverPromises(
    user: string,
    chat: string,
    ask: { name?: string; all?: boolean; pressed?: boolean },
  ): Promise<DeliverPromisesResult> {
    const outstanding = await this.d.store.offThread(() => this.listPromises(user, chat));
    const scope: Scope = { user, chat, session: NO_SESSION };
    const settings = await turnSettings(this.d.files, scope, this.d.log);
    if (settings.permissions.engine === "never") {
      throw new RouteError(409, "The engine's side is switched off by your own setting: nothing is staged, promised or delivered.");
    }

    let targets: WorldPromiseItem[];
    if (ask.all === true) {
      targets = outstanding;
    } else if (typeof ask.name === "string" && ask.name.trim() !== "") {
      const needle = ask.name.trim().toLowerCase();
      const match =
        outstanding.find((p) => p.ref.toLowerCase() === needle || p.id.toLowerCase() === needle || p.name.toLowerCase() === needle) ??
        outstanding.find((p) => p.name.toLowerCase().includes(needle));
      if (match === undefined) {
        throw new RouteError(404, `No outstanding Promise named ${ask.name.trim()} is in chat ${chat}.`);
      }
      targets = [match];
    } else {
      throw new RouteError(400, "Name a Promise with `name`, or pass `all: true` to deliver every outstanding Promise.");
    }

    if (targets.length === 0) return { jobs: [], promises: [] };

    const guidance = loadGuidance(this.d.files, scope);
    const part = await guidance.part(COMPANY_JOBS_PART);
    if (part?.format !== "lines") {
      throw new RouteError(409, `No job was started: the part ${COMPANY_JOBS_PART} is switched off or missing.`);
    }
    const definition = await this.#clerkDefinition(scope);
    const pressed = ask.pressed !== false;

    const jobs: JobView[] = [];
    const promises: { ref: string; id: string; name: string }[] = [];
    for (const p of targets) {
      const brief = part.line(DELIVER_PURPOSE, { name: p.name, id: p.id, ...(pressed ? { pressed: true } : {}) });
      if (brief === undefined || brief.trim() === "") {
        throw new RouteError(409, `No job was started: the part ${COMPANY_JOBS_PART} has no line ${DELIVER_PURPOSE}.`);
      }
      let expected: Expected | undefined;
      let started;
      try {
        started = await this.d.harness().jobs.start(
          scope,
          {
            agent: definition,
            brief: brief.trim(),
            for: DELIVER_PURPOSE,
            attach: [`world:promise(${p.ref})`],
          },
          () => {
            if (pressed) expected = this.d.ownJobs.expect({ user, chat, agent: definition });
          },
        );
      } finally {
        if (expected !== undefined) this.d.ownJobs.forget(expected);
      }
      if ("refused" in started) {
        const why =
          started.refused === "off"
            ? `The definition ${definition} is switched off.`
            : started.refused === "agent"
              ? `There is no definition ${definition}.`
              : `The job was refused (${started.refused}).`;
        throw new RouteError(409, `No job was started: ${why}`);
      }
      jobs.push(started);
      promises.push({ ref: p.ref, id: p.id, name: p.name });
    }

    return { jobs, promises };
  }

  // ---------------------------------------------------------------- Active-turn place hold & Building further

  /**
   * Checks whether any currently active open turn (before its reply goes out) in `chat` is at play
   * in `placeRef`, inside `placeRef`, or holding `placeRef`. Returns the blocking turn id, or null.
   */
  activeTurnAtPlace(user: string, chat: string, placeRef: string, ignoreTurn?: string): string | null {
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) return null;

    const activeTurns = new Set<string>();
    // 1. Live in-memory runs whose reply has not yet gone out.
    for (const r of this.d.runs.ofChat(user, chat)) {
      if (r.released === null && r.turn !== ignoreTurn) activeTurns.add(r.turn);
    }
    // 2. Open turns recorded on the ledger with no released_at whose store turn is still open.
    try {
      const openLedger = this.d.db
        .query<{ turn: string }, [string, string]>(
          "SELECT turn FROM turn_ledger WHERE user = ? AND chat = ? AND released_at IS NULL",
        )
        .all(user, chat);
      for (const row of openLedger) {
        if (row.turn === ignoreTurn) continue;
        const turnRow = u.turn(row.turn);
        if (turnRow !== null && turnRow.status === "open") {
          activeTurns.add(row.turn);
        }
      }
    } catch {
      // Minimal DB without turn_ledger table.
    }

    if (activeTurns.size === 0) return null;

    const headView = u.view(chat);
    const toPlace = (view: ReturnType<typeof u.view>, ref: string | null): string | null => {
      for (let at = ref; at !== null; at = view.parentOf(at)) {
        if (at.startsWith("place:")) return at;
      }
      return null;
    };
    const overlaps = (view: ReturnType<typeof u.view>, spot: string, target: string): boolean => {
      if (spot === target) return true;
      for (let up = view.parentOf(spot); up !== null; up = view.parentOf(up)) {
        if (up === target) return true;
      }
      for (let up = view.parentOf(target); up !== null; up = view.parentOf(up)) {
        if (up === spot) return true;
      }
      return false;
    };

    for (const turnId of activeTurns) {
      let view = headView;
      try {
        if (u.turn(turnId) !== null) view = u.viewAt(turnId);
      } catch (error) {
        if (error instanceof FoldAway) throw error;
        // Fallback to headView.
      }
      const places = new Set<string>();
      const scene = scenePlaceOf(view);
      if (scene !== null) places.add(scene);
      const owner = ownerPlaceOf(view);
      if (owner !== null) places.add(owner);
      try {
        const spotRows = this.d.db
          .query<{ value: string }, [string, string]>(
            "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'spot'",
          )
          .all(user, turnId);
        for (const s of spotRows) {
          const resolved = view.resolve(s.value) ?? (s.value.startsWith("place:") ? s.value : null);
          const p = toPlace(view, resolved);
          if (p !== null) places.add(p);
        }
      } catch {
        // Ignore if table unavailable.
      }
      for (const spot of places) {
        if (overlaps(view, spot, placeRef) || overlaps(headView, spot, placeRef)) {
          return turnId;
        }
      }
    }

    return null;
  }

  /** Collects candidate places that the story has played in (for one turn or across the whole chat path), off RPE's main thread. */
  async #playedPlaces(user: string, chat: string, onlyTurn?: string): Promise<string[]> {
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) return [];

    const turns =
      onlyTurn !== undefined
        ? [onlyTurn]
        : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));

    // Lifted outside `offThread` so `FoldAway` retries resume from the next unvisited turn without refolding earlier turns or thrashing `headState`.
    const visited = new Set<string>();
    const turnPlaces = new Set<string>();
    const spotValues: string[] = [];

    await this.d.store.offThread(() => {
      for (const turnId of turns) {
        if (visited.has(turnId)) continue;
        try {
          const tView = u.viewAt(turnId);
          const addFrom = (raw: string | null | undefined): void => {
            if (raw === null || raw === undefined || raw === "") return;
            const res = tView.resolve(raw) ?? (raw.startsWith("place:") ? raw : null);
            for (let at = res; at !== null; at = tView.parentOf(at)) {
              if (at.startsWith("place:")) {
                turnPlaces.add(at);
                return;
              }
            }
            spotValues.push(raw);
          };
          addFrom(scenePlaceOf(tView));
          addFrom(ownerPlaceOf(tView));
        } catch (error) {
          if (error instanceof FoldAway) throw error;
          // Ignore turns that cannot fold cleanly.
        }
        try {
          const spots = this.d.db
            .query<{ value: string }, [string, string]>(
              "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'spot'",
            )
            .all(user, turnId);
          for (const s of spots) spotValues.push(s.value);
        } catch {
          // Ignore.
        }
        visited.add(turnId);
      }
    });

    return await this.d.store.offThread(() => {
      const view = u.view(chat);
      const folded = u.headState(chat);
      const doc = this.d.store.env.worlds(folded.state.world.revision);
      if (doc === undefined) return [];
      const ctx = this.d.store.env.registry.context(doc, folded.state.world);

      const found = new Set<string>(turnPlaces);
      const addRef = (raw: string | null | undefined): void => {
        if (raw === null || raw === undefined || raw === "") return;
        const res = view.resolve(raw) ?? (raw.startsWith("place:") ? raw : null);
        for (let at = res; at !== null; at = view.parentOf(at)) {
          if (at.startsWith("place:")) {
            found.add(at);
            return;
          }
        }
      };

      for (const s of spotValues) addRef(s);

      if (onlyTurn === undefined) {
        addRef(scenePlaceOf(view));
        addRef(ownerPlaceOf(view));
        for (const [id, def] of Object.entries(ctx.world.places)) {
          if (madeOf(def) !== null) found.add(`place:${id}`);
        }
      }

      // Keep only live, non-promised places.
      return [...found].filter((ref) => {
        const id = ref.slice("place:".length);
        if (own(ctx.world.places, id) === undefined) return false;
        if (livePromiseOf(folded.state, ctx, ref) !== null) return false;
        return true;
      });
    });
  }

  /** Lists places that "Could be built further" along with the chat's active `worldState.buildFurther` mode. */
  async candidates(user: string, chat: string): Promise<{ mode: BuildFurtherMode; places: BuildFurtherPlace[] }> {
    const u = this.d.store.user(user);
    const scope: Scope = { user, chat, session: NO_SESSION };
    const settings = await turnSettings(this.d.files, scope, this.d.log);
    if (u.chat(chat) === null) return { mode: settings.worldState.buildFurther, places: [] };

    const rows = new Map<string, BuildFurtherRow>();
    try {
      for (const r of this.d.db
        .query<BuildFurtherRow, [string, string]>("SELECT * FROM world_build_further WHERE user = ? AND chat = ?")
        .all(user, chat)) {
        rows.set(r.place_ref, r);
      }
    } catch {
      // Minimal DB.
    }

    const placeRefs = new Set<string>(await this.#playedPlaces(user, chat));
    // Also include any place explicitly held or running so the user sees its status.
    for (const r of rows.values()) {
      if (r.status === "held" || r.status === "running") placeRefs.add(r.place_ref);
    }

    const places = await this.d.store.offThread(() => {
      const view = u.view(chat);
      const out: BuildFurtherPlace[] = [];
      for (const ref of placeRefs) {
        const row = rows.get(ref);
        if (row !== undefined && (row.status === "built" || row.status === "left")) continue;
        const id = ref.slice("place:".length);
        const name = view.nameOf(ref) ?? row?.place_name ?? id;
        const parent = view.parentOf(ref);
        const parentName = parent !== null && parent !== "world" ? view.nameOf(parent) : null;
        const status: BuildFurtherPlace["status"] =
          row?.status === "held" ? "held" : row?.status === "running" ? "running" : "ready";
        out.push({
          ref,
          id,
          name,
          parent: parent === "world" ? null : parent,
          parentName,
          status,
          heldForTurn: status === "held" ? (row?.held_for_turn ?? null) : null,
          job: status === "running" ? (row?.job ?? null) : null,
        });
      }
      return out;
    });

    return { mode: settings.worldState.buildFurther, places };
  }

  /** Resolves a user/assistant place string (`name`, `id`, or `place:<id>`) to a live place in `chat`. */
  #resolvePlace(user: string, chat: string, raw: string): { ref: string; id: string; name: string } {
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) throw new RouteError(404, `Chat ${chat} is not on RPE.`);
    const view = u.view(chat);
    const trimmed = raw.trim();
    if (trimmed === "") throw new RouteError(400, "Name a place to build further.");
    const direct = view.resolve(trimmed);
    if (direct !== null && direct.startsWith("place:")) {
      const id = direct.slice("place:".length);
      return { ref: direct, id, name: view.nameOf(direct) ?? id };
    }
    const lower = trimmed.toLowerCase();
    const match = view.levelsOf("place").find((l) => !l.gone && (l.id.toLowerCase() === lower || (l.name ?? "").toLowerCase() === lower));
    if (match !== undefined) {
      return { ref: match.ref, id: match.id, name: match.name ?? match.id };
    }
    throw new RouteError(404, `No place named ${trimmed} is in chat ${chat}.`);
  }

  /** Starts a Clerk `for: "build-further"` job right now (caller has already verified no active turn blocks it). */
  async #launchBuildFurtherJob(
    user: string,
    chat: string,
    place: { ref: string; id: string; name: string },
    options: { pressed: boolean; why?: string },
  ): Promise<JobView> {
    const scope: Scope = { user, chat, session: NO_SESSION };
    const guidance = loadGuidance(this.d.files, scope);
    const part = await guidance.part(COMPANY_JOBS_PART);
    const brief =
      part?.format === "lines"
        ? part.line(BUILD_FURTHER_LINE, {
            place: place.name,
            id: place.id,
            ...(options.pressed ? { pressed: true } : {}),
            ...(options.why !== undefined && options.why.trim() !== "" ? { why: options.why.trim() } : {}),
          })
        : undefined;
    if (brief === undefined || brief.trim() === "") {
      throw new RouteError(409, `No job was started: the part ${COMPANY_JOBS_PART} is switched off or has no line ${BUILD_FURTHER_LINE}.`);
    }

    const definition = await this.#clerkDefinition(scope);
    const attach = [`world:build-further(${place.ref})`];
    const courseWin = await this.d.harness().windows.read(scope, "author/notebook").catch(() => undefined);
    if (courseWin !== undefined && courseWin.parts.some((p) => p.name === "course")) {
      attach.push("window:author/notebook/course");
    }

    let expected: Expected | undefined;
    let started;
    try {
      started = await this.d.harness().jobs.start(
        scope,
        {
          agent: definition,
          brief: brief.trim(),
          for: BUILD_FURTHER_PURPOSE,
          attach,
        },
        () => {
          if (options.pressed) expected = this.d.ownJobs.expect({ user, chat, agent: definition });
        },
      );
    } finally {
      if (expected !== undefined) this.d.ownJobs.forget(expected);
    }
    if ("refused" in started) {
      const why =
        started.refused === "off"
          ? `The definition ${definition} is switched off.`
          : started.refused === "agent"
            ? `There is no definition ${definition}.`
            : `The job was refused (${started.refused}).`;
      throw new RouteError(409, `No job was started: ${why}`);
    }

    this.#activeJobs.add(started.id);
    const now = this.d.now();
    await this.d.writes.run((db) => {
      db.run(
        `INSERT INTO world_build_further (user, chat, place_ref, place_id, place_name, status, job, held_for_turn, pressed, why, updated)
         VALUES (?, ?, ?, ?, ?, 'running', ?, NULL, ?, ?, ?)
         ON CONFLICT (user, chat, place_ref) DO UPDATE SET
           place_name = excluded.place_name,
           status = 'running',
           job = excluded.job,
           held_for_turn = NULL,
           pressed = excluded.pressed,
           why = excluded.why,
           updated = excluded.updated`,
        [user, chat, place.ref, place.id, place.name, started.id, options.pressed ? 1 : 0, options.why ?? null, now],
      );
    }, "recording started build-further job");

    return started;
  }

  /**
   * Starts a Clerk `for: "build-further"` job for `place`, or holds it when an open turn is currently
   * at play in that place (or inside/holding it) until that turn's reply goes out (`4.70 (b), (d)`).
   */
  async startBuildFurther(
    user: string,
    chat: string,
    ask: { place: string; pressed?: boolean; why?: string; ignoreTurn?: string },
  ): Promise<BuildFurtherStartResult> {
    const place = await this.d.store.offThread(() => this.#resolvePlace(user, chat, ask.place));
    const scope: Scope = { user, chat, session: NO_SESSION };
    const settings = await turnSettings(this.d.files, scope, this.d.log);
    if (settings.permissions.engine === "never") {
      throw new RouteError(409, "The engine's side is switched off by your own setting: nothing is staged, promised or delivered.");
    }

    const pressed = ask.pressed !== false;
    const blockingTurn = await this.d.store.offThread(() => this.activeTurnAtPlace(user, chat, place.ref, ask.ignoreTurn));
    if (blockingTurn !== null) {
      const now = this.d.now();
      await this.d.writes.run((db) => {
        db.run(
          `INSERT INTO world_build_further (user, chat, place_ref, place_id, place_name, status, job, held_for_turn, pressed, why, updated)
           VALUES (?, ?, ?, ?, ?, 'held', NULL, ?, ?, ?, ?)
           ON CONFLICT (user, chat, place_ref) DO UPDATE SET
             place_name = excluded.place_name,
             status = 'held',
             job = NULL,
             held_for_turn = excluded.held_for_turn,
             pressed = excluded.pressed,
             why = excluded.why,
             updated = excluded.updated`,
          [user, chat, place.ref, place.id, place.name, blockingTurn, pressed ? 1 : 0, ask.why ?? null, now],
        );
      }, "holding build-further job until active turn reply");
      return { held: true, heldForTurn: blockingTurn, job: null, place };
    }

    const job = await this.#launchBuildFurtherJob(user, chat, place, { pressed, ...(ask.why !== undefined ? { why: ask.why } : {}) });
    return { held: false, heldForTurn: null, job, place };
  }

  /**
   * Releases and starts any `build-further` jobs held for `chat` whose place no longer has an active
   * turn at play in it (called when a turn's reply is released or when a turn ends).
   */
  async releaseHeld(user: string, chat: string, releasedTurn?: string): Promise<JobView[]> {
    let heldRows: BuildFurtherRow[] = [];
    try {
      heldRows = this.d.db
        .query<BuildFurtherRow, [string, string]>(
          "SELECT * FROM world_build_further WHERE user = ? AND chat = ? AND status = 'held' ORDER BY updated ASC",
        )
        .all(user, chat);
    } catch {
      return [];
    }
    if (heldRows.length === 0) return [];

    const started: JobView[] = [];
    for (const row of heldRows) {
      const stillBlocked = await this.d.store.offThread(() => this.activeTurnAtPlace(user, chat, row.place_ref, releasedTurn));
      if (stillBlocked !== null) {
        if (stillBlocked !== row.held_for_turn) {
          await this.d.writes.run((db) => {
            db.run("UPDATE world_build_further SET held_for_turn = ?, updated = ? WHERE user = ? AND chat = ? AND place_ref = ?", [
              stillBlocked,
              this.d.now(),
              user,
              chat,
              row.place_ref,
            ]);
          }, "updating held build-further blocking turn");
        }
        continue;
      }
      try {
        const job = await this.#launchBuildFurtherJob(
          user,
          chat,
          { ref: row.place_ref, id: row.place_id, name: row.place_name },
          { pressed: row.pressed === 1, ...(row.why !== null ? { why: row.why } : {}) },
        );
        started.push(job);
      } catch (error) {
        this.d.log.warn("A held build-further job could not start after the turn's reply.", {
          chat,
          place: row.place_ref,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return started;
  }

  /** Marks `place` as dismissed ("Leave it") so it leaves "Could be built further" and never auto-builds. */
  async leavePlace(user: string, chat: string, place: string): Promise<{ left: true; place: { ref: string; id: string; name: string } }> {
    const resolved = await this.d.store.offThread(() => this.#resolvePlace(user, chat, place));
    const now = this.d.now();
    await this.d.writes.run((db) => {
      db.run(
        `INSERT INTO world_build_further (user, chat, place_ref, place_id, place_name, status, job, held_for_turn, pressed, why, updated)
         VALUES (?, ?, ?, ?, ?, 'left', NULL, NULL, 0, NULL, ?)
         ON CONFLICT (user, chat, place_ref) DO UPDATE SET
           place_name = excluded.place_name,
           status = 'left',
           job = NULL,
           held_for_turn = NULL,
           updated = excluded.updated`,
        [user, chat, resolved.ref, resolved.id, resolved.name, now],
      );
    }, "leaving place out of build-further list");
    return { left: true, place: resolved };
  }

  /**
   * Automatic post-settle build-further trigger (`worldState.buildFurther`):
   * - `asked`: never starts any job automatically.
   * - `all` / `weighed` (when engine lane is not `never`): queues `for: "build-further"` jobs for
   *   unbuilt, unleft, non-promised places played in `turn` (respecting active-turn place hold).
   */
  async maybeAutoBuildFurther(user: string, chat: string, turn: string): Promise<BuildFurtherStartResult[]> {
    const u = this.d.store.user(user);
    if (u.chat(chat) === null) return [];
    const scope: Scope = { user, chat, session: NO_SESSION };
    const settings = await turnSettings(this.d.files, scope, this.d.log);
    if (settings.permissions.engine === "never") return [];
    const mode = settings.worldState.buildFurther;
    if (mode === "asked") return [];

    const played = await this.#playedPlaces(user, chat, turn);
    if (played.length === 0) return [];

    const existing = new Map<string, string>();
    try {
      for (const r of this.d.db
        .query<{ place_ref: string; status: string }, [string, string]>(
          "SELECT place_ref, status FROM world_build_further WHERE user = ? AND chat = ?",
        )
        .all(user, chat)) {
        existing.set(r.place_ref, r.status);
      }
    } catch {
      return [];
    }

    let courseText = "";
    if (mode === "weighed") {
      const notebook = await this.d.harness().windows.read(scope, "author/notebook").catch(() => undefined);
      const coursePart = notebook?.parts.find((p) => p.name === "course");
      courseText = (coursePart?.versions.at(-1)?.text ?? "").toLowerCase();
      if (courseText.trim() === "") return [];
    }

    const namesByRef =
      mode === "weighed"
        ? await this.d.store.offThread(() => {
            const view = u.view(chat);
            return new Map(played.map((ref) => [ref, view.nameOf(ref)]));
          })
        : null;
    const results: BuildFurtherStartResult[] = [];
    for (const ref of played) {
      if (existing.has(ref)) continue;
      if (mode === "weighed") {
        const id = ref.slice("place:".length).toLowerCase();
        const name = (namesByRef?.get(ref) ?? id).toLowerCase();
        if (!courseText.includes(name) && !courseText.includes(id)) continue;
      }
      const why =
        mode === "all"
          ? "worldState.buildFurther is set to all."
          : "Named in the Author's course for where the story is going.";
      try {
        results.push(await this.startBuildFurther(user, chat, { place: ref, pressed: false, why, ignoreTurn: turn }));
      } catch (error) {
        this.d.log.warn("Automatic build-further job could not be queued after turn settled.", {
          chat,
          turn,
          place: ref,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }

  // ---------------------------------------------------------------- Host context views for Clerk jobs

  /**
   * Compiles `world:promise(<ref>)` for Clerk `for: "deliver"` jobs (`4.70 (a)`):
   * what is settled of the thing, what the reply told of it, what is owed, who stands there,
   * and what the lore and story record say of it and what lies around it.
   */
  async renderPromiseContext(scope: Scope, rawRef: string): Promise<string | null> {
    const u = this.d.store.user(scope.user);
    if (u.chat(scope.chat) === null) return null;
    const loaded = await this.d.store.offThread(() => {
      const folded = u.headState(scope.chat);
      const doc = this.d.store.env.worlds(folded.state.world.revision);
      if (doc === undefined) return null;
      const ctx = this.d.store.env.registry.context(doc, folded.state.world);
      const all = livePromises(folded.state, ctx);
      const needle = rawRef.trim().toLowerCase();
      const mark = all.find(
        (m) => m.ref.toLowerCase() === needle || m.id.toLowerCase() === needle || m.name.toLowerCase() === needle,
      );
      if (mark === undefined) return null;
      return {
        folded,
        ctx,
        mark,
        stands: standsInOrOn(folded.state, ctx, mark.ref),
        parentRef: u.view(scope.chat).parentOf(mark.ref),
      };
    });
    if (loaded === null) return null;
    const { folded, mark, stands, parentRef } = loaded;

    const lines: string[] = [];
    lines.push(`# Promise: ${mark.name} [${mark.id}] (${mark.what})`);
    lines.push(`Ref: ${mark.ref}`);
    if (mark.for !== undefined) lines.push(`For: ${mark.for}`);
    lines.push(`Settled: ${mark.settled.length > 0 ? mark.settled.join("; ") : "nothing yet"}`);
    lines.push(`Owed: ${mark.owed.join(", ")}`);
    if (stands.length > 0) lines.push(`In or on it now: ${stands.join(", ")}`);
    lines.push(`Deliver call: world_apply with ${deliverCallFor(mark)}`);

    // Reply of the turn that promised it.
    if (mark.turn !== "") {
      const run = this.d.runs.ofTurn(scope.user, mark.turn).findLast((r) => r.kind !== "settle");
      const reply = run === undefined || run.released === null ? null : (run.saved ?? run.base + run.reply).trim();
      if (reply !== null && reply !== "") {
        lines.push("", "## What the reply told", reply.length > 4000 ? `${reply.slice(0, 3999)}…` : reply);
      }
    }

    // Place base / standing facts if any.
    if (mark.ref.startsWith("place:")) {
      const base = placeSliceOf(folded.state).bases[mark.id]?.text;
      if (base !== undefined && base.trim() !== "") lines.push("", "## Place base", base.trim());
    }
    const facts = standing(folded.state, mark.ref);
    if (facts.length > 0) {
      lines.push("", "## Standing facts", ...facts.slice(0, 15).map((f) => `- ${f.key}: ${String(f.value)}`));
    }

    // Lore and story record around it via four-source near look.
    if (this.d.nearLook !== undefined) {
      const placeId = mark.ref.startsWith("place:") ? mark.id : parentRef?.startsWith("place:") ? parentRef.slice("place:".length) : undefined;
      const near = await this.d.nearLook({
        scope,
        agent: { id: "clerk:deliver", definition: "clerk" },
        name: mark.name,
        kind: mark.what,
        ...(placeId !== undefined ? { placeId } : {}),
        words: mark.settled.join(" "),
        state: folded.state,
        readTool: "world_search",
      }).catch(() => null);
      if (near !== null && (near.stands.length > 0 || near.bears.length > 0)) {
        lines.push("", "## Lore, story, and what lies around it");
        for (const s of near.stands.slice(0, 10)) {
          lines.push(`- Standing near: ${s.name} [${s.id}] (${s.what}${s.where ? `, ${s.where}` : ""})`);
        }
        for (const b of near.bears.slice(0, 12)) {
          if (b.kind === "lore") lines.push(`- Lore [${b.id}] ${b.title}: ${b.line}`);
          else if (b.kind === "story") lines.push(`- Story (${b.part}${b.id ? ` [${b.id}]` : ""}): ${b.line}`);
          else if (b.kind === "world") lines.push(`- World ${b.name} [${b.id}]: ${b.line}`);
          else if (b.kind === "chat") lines.push(`- Chat message ${b.message}: ${b.words}`);
        }
      }
    }

    return lines.join("\n").trim();
  }

  /**
   * Compiles `world:build-further(<ref>)` for Clerk `for: "build-further"` jobs (`4.70 (b)`):
   * the place as it stands, its sub-places/ways/base/facts, and what the lore and story record
   * say of it and of what lies around it.
   */
  async renderBuildFurtherContext(scope: Scope, rawRef: string): Promise<string | null> {
    const u = this.d.store.user(scope.user);
    if (u.chat(scope.chat) === null) return null;
    const loaded = await this.d.store.offThread(() => {
      const view = u.view(scope.chat);
      const resolved = view.resolve(rawRef.trim()) ?? (rawRef.trim().startsWith("place:") ? rawRef.trim() : null);
      if (resolved === null || !resolved.startsWith("place:")) return null;
      const placeId = resolved.slice("place:".length);
      const folded = u.headState(scope.chat);
      const doc = this.d.store.env.worlds(folded.state.world.revision);
      if (doc === undefined) return null;
      const ctx = this.d.store.env.registry.context(doc, folded.state.world);
      const placeDef = own(ctx.world.places, placeId);
      if (placeDef === undefined) return null;
      return { resolved, placeId, folded, ctx, placeDef };
    });
    if (loaded === null) return null;
    const { resolved, placeId, folded, ctx, placeDef } = loaded;

    const lines: string[] = [];
    lines.push(`# Place to build further: ${placeDef.name} [${placeId}]`);
    if (placeDef.parent !== undefined) {
      lines.push(`Inside: ${own(ctx.world.places, placeDef.parent)?.name ?? placeDef.parent} [${placeDef.parent}]`);
    }

    const spot = await compiledSpot(
      { store: this.d.store, files: this.d.files, due: this.d.due, log: this.d.log },
      scope,
      loadGuidance(this.d.files, scope),
      [resolved],
    ).catch(() => null);
    if (spot !== null && spot.text.trim() !== "") {
      lines.push("", "## As it stands", spot.text.trim());
    }

    const base = placeSliceOf(folded.state).bases[placeId]?.text;
    if (base !== undefined && base.trim() !== "") {
      lines.push("", "## Place base", base.trim());
    }

    const children = Object.values(ctx.world.places).filter((p) => p.parent === placeId);
    if (children.length > 0) {
      lines.push("", "## Places already inside it", ...children.map((c) => `- ${c.name} [${c.id}]`));
    }

    const occupants = Object.entries(folded.state.world.entities)
      .filter(([id]) => !isGone(folded.state.world, id) && placeOfEntity(folded.state.world, id) === placeId)
      .map(([id, e]) => `- ${e.name} [${id}] (${e.kind}) — placed already; do not move`);
    if (occupants.length > 0) {
      lines.push("", "## People and things placed here (do not move)", ...occupants.slice(0, 30));
    }

    if (this.d.nearLook !== undefined) {
      const near = await this.d.nearLook({
        scope,
        agent: { id: "clerk:build-further", definition: "clerk" },
        name: placeDef.name,
        kind: "place",
        placeId,
        placeName: placeDef.name,
        ...(base !== undefined ? { words: base } : {}),
        state: folded.state,
        readTool: "world_search",
      }).catch(() => null);
      if (near !== null && (near.stands.length > 0 || near.bears.length > 0)) {
        lines.push("", "## Lore, story, and what lies around it");
        for (const s of near.stands.slice(0, 10)) {
          lines.push(`- Standing near: ${s.name} [${s.id}] (${s.what}${s.where ? `, ${s.where}` : ""})`);
        }
        for (const b of near.bears.slice(0, 12)) {
          if (b.kind === "lore") lines.push(`- Lore [${b.id}] ${b.title}: ${b.line}`);
          else if (b.kind === "story") lines.push(`- Story (${b.part}${b.id ? ` [${b.id}]` : ""}): ${b.line}`);
          else if (b.kind === "world") lines.push(`- World ${b.name} [${b.id}]: ${b.line}`);
          else if (b.kind === "chat") lines.push(`- Chat message ${b.message}: ${b.words}`);
        }
      }
    }

    return lines.join("\n").trim();
  }
}

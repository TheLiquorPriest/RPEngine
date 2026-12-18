// Standing session management and Housekeeping now (`4.01-means.md` §1.5, §6.2; `4.01-crossing.md` §3;
// `4.01-tasks.md` §4.60 (b)-(d), (f), §5.3): one service backing both the Sessions page routes and the
// Assistant's six new session tools (`session_say`, `session_tidy`, `session_let_go`, `session_pause`,
// `session_stop`, `sessions_housekeeping`).
//
// Ordering: people first (largest first), then heads, the Author last.
// By hand: zero model calls; keeps each person's identity/standing windows (and open scene unless pre-update
// pieces exist after an update) and each head's standing windows, letting go of earlier pieces to a line
// that names each so it comes back whole by name and records a durable hand notice for the session's next piece.
// By each session: dispatches `for: "tidy"` with `housekeeping_person` (people) and `housekeeping` (heads/Author)
// from `guidance/.prompts/company-jobs.md`, in order people -> heads -> Author.

import type { HeldWindowItem, StandingView, StandingWindowView } from "../app/host-contracts";
import { loadGuidance } from "../app/guidance";
import { RouteError } from "../app";
import { canonicalDefinitionName, housekeepingRoleRank, type StandingRole } from "../shared/session-name";
import { StoryRecord } from "../story/record";
import { storyAt } from "../story/path";
import type { Turns } from "./lane";
import { ChatSessionNamer } from "./session-names";
import { NO_SESSION } from "./turns";

/** One standing session as the Sessions page and Assistant tools see it, enriched with display name and held window summary. */
export interface StandingSessionSummary {
  key: string;
  session: string;
  definition: string;
  plays?: string;
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: StandingRole;
  state: StandingView["state"];
  atWork: boolean;
  doing: string | null;
  tokens: number;
  tellTokens: number | null;
  largest: { name: string; kind: string; what: string; tokens: number; state: HeldWindowItem["state"] }[];
  lastTidyAt: number | null;
  stretches: number;
  waiting: { words: number; payloads: number };
}

/** Preview of what Housekeeping now will do for one session. */
export interface HousekeepingSessionPlan {
  key: string;
  displayName: string;
  characterId?: string;
  isUnderstudy?: boolean;
  role: StandingRole;
  tokens: number;
  tellTokens: number | null;
  largest: { name: string; what: string; tokens: number }[];
  handItems: string[];
  handPieces: string[];
  handTokens: number;
  handMode: "let_go" | "handoff" | "none";
  askCalls: number;
  askTokens: number;
}

/** Preview of Housekeeping now across the chat. */
export interface HousekeepingPreview {
  totalSessions: number;
  totalTokens: number;
  afterUpdate: boolean;
  askEstimate: { calls: number; tokens: number };
  sessions: HousekeepingSessionPlan[];
}

/** Result of executing Housekeeping now (`hand` or `ask`) across the chat. */
export interface HousekeepingResult {
  how: "hand" | "ask";
  preview: false;
  afterUpdate: boolean;
  totalSessions: number;
  totalTokens: number;
  results: {
    key: string;
    displayName: string;
    role: StandingRole;
    action: "let_go" | "handoff" | "tidy" | "none";
    names?: string[];
    tokens?: number;
    became?: "at-work" | "inbox" | "woken" | "window" | null;
    purpose?: "tidy";
  }[];
}

/** Estimated calls per session for "By each session" tidy (`4.01-crossing.md` §3: 4–5 calls per session). */
const ASK_CALLS_PER_SESSION = 4;

/** Maximum number of newest on-path open-scene turns kept for a person session when a scene grows long or heavy. */
const PROTECTED_OPEN_SCENE_TURNS = 2;

/** Token threshold above which a person session trims open-scene protection to the newest `PROTECTED_OPEN_SCENE_TURNS`. */
const HEAVY_PERSON_SESSION_TOKENS = 20_000;

/** Core cast identity view parts kept whole during by-hand housekeeping (excluding heavy sweep/query views like `mind:all`, `take-in`, `what-comes-to-mind`, `present`). */
const CORE_CAST_IDENTITY_PARTS: ReadonlySet<string> = new Set(["base", "growth", "role", "mind", "carried"]);

/** Whether `name` is a core cast identity view (`given:cast:self`, `given:cast:members`, or those with only `CORE_CAST_IDENTITY_PARTS`). */
function isKeptCastIdentityView(name: string): boolean {
  const baseName = name.replace(/#\d+$/, "");
  const match = /^given:cast:(?:self|members)(?:\(([^)]*)\))?$/.exec(baseName);
  if (match === null) return false;
  const inner = match[1];
  if (inner === undefined) return true;
  const parts = inner
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  return parts.length > 0 && parts.every((part) => CORE_CAST_IDENTITY_PARTS.has(part));
}

/** Most recent tidy or by-hand housekeeping timestamp recorded on a standing session; null when neither has run. */
export function effectiveLastTidyAt(held: Pick<StandingWindowView, "lastTidyAt" | "lastHandAt"> | undefined): number | null {
  const effective = Math.max(held?.lastTidyAt ?? 0, held?.lastHandAt ?? 0);
  return effective > 0 ? effective : null;
}

/** Reads the most recent update timestamp if an update carry, shipped-file update, or update marker was recorded for this user/chat. */
export function updateTimestampOf(turns: Turns, user: string, chat: string): number | null {
  const { db } = turns.store;
  let latest: number | null = null;
  try {
    const kvRow = db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM kv WHERE user = ? AND key IN (?, ?) ORDER BY key DESC LIMIT 1")
      .get(user, `housekeeping.updateAt:${chat}`, "housekeeping.updateAt");
    if (kvRow !== null) {
      const parsed = Number(kvRow.value);
      if (Number.isFinite(parsed) && parsed > 0) latest = parsed;
    }
  } catch {
    // Ignore when kv does not hold a marker.
  }
  for (const table of ["tree_carried", "tree_default"] as const) {
    try {
      const hasTable = db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.n === 1;
      if (hasTable) {
        const row = db.query<{ at: number | null }, [string]>(`SELECT MAX(at) AS at FROM ${table} WHERE user = ?`).get(user);
        if (row !== null && typeof row.at === "number" && row.at > 0 && (latest === null || row.at > latest)) {
          latest = row.at;
        }
      }
    } catch {
      // Ignore when table is absent.
    }
  }
  return latest;
}

/** Reads the open scene id, active path turns, open-scene turns, and pre-update turns (for person housekeeping by hand). */
function currentSceneContext(turns: Turns, user: string, chat: string): { sceneId: string | null; openSceneOpened: string | null; openSceneIsPreUpdate: boolean; pathTurns: Set<string>; openSceneTurns: Set<string>; recentOpenSceneTurns: Set<string>; preUpdateTurns: Set<string>; updateAt: number | null } {
  const u = turns.store.user(user);
  const updateAt = updateTimestampOf(turns, user, chat);
  const preUpdateTurns = new Set<string>();
  const pathTurnList = u.chat(chat) !== null ? u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])) : [];
  const pathTurns = new Set<string>(pathTurnList);
  const openSceneTurnList: string[] = [];
  let sceneId: string | null = null;
  let openSceneOpened: string | null = null;

  if (u.chat(chat) !== null) {
    try {
      const story = StoryRecord.read(turns.store, user, storyAt(u, chat, null));
      const current = story.current("scene");
      if (current !== null && current.closedBy === null) {
        sceneId = current.id;
        openSceneOpened = current.opened ?? null;
        // Turns from the scene's opening turn onward on the chat's active path belong to the open scene.
        const openAt = current.opened !== null ? pathTurnList.indexOf(current.opened) : -1;
        if (openAt >= 0) {
          for (let i = openAt; i < pathTurnList.length; i += 1) {
            openSceneTurnList.push(pathTurnList[i]!);
          }
        }
      }
    } catch {
      // No story record yet.
    }
  }

  const openSceneTurns = new Set<string>(openSceneTurnList);
  const recentOpenSceneTurns = new Set<string>(openSceneTurnList.slice(-PROTECTED_OPEN_SCENE_TURNS));

  if (updateAt !== null) {
    try {
      const rows = turns.store.db
        .query<{ turn: string; received: number }, [string, string]>("SELECT turn, MIN(received) AS received FROM turn_run WHERE user = ? AND chat = ? GROUP BY turn")
        .all(user, chat);
      for (const r of rows) {
        if (r.received < updateAt) preUpdateTurns.add(r.turn);
      }
    } catch {
      // Ignore if turn_run has no rows.
    }
  }

  const openSceneIsPreUpdate =
    sceneId !== null &&
    (openSceneOpened !== null
      ? preUpdateTurns.has(openSceneOpened)
      : openSceneTurns.size > 0 && [...openSceneTurns].every((t) => preUpdateTurns.has(t)));

  return { sceneId, openSceneOpened, openSceneIsPreUpdate, pathTurns, openSceneTurns, recentOpenSceneTurns, preUpdateTurns, updateAt };
}

/** Whether a held item is a standing window or core identity block that by-hand housekeeping keeps whole. */
function isKeptStandingItem(
  item: HeldWindowItem,
  role: StandingRole,
  openSceneId: string | null,
  openSceneIsPreUpdate: boolean,
  pathTurns: ReadonlySet<string>,
  protectedOpenSceneTurns: ReadonlySet<string>,
  preUpdateTurns: ReadonlySet<string>,
): boolean {
  if (item.state !== "carried") return false;
  const name = item.name;
  // Standing windows always stay for both heads and people.
  if (name.startsWith("window:") || name.startsWith("given:window:")) return true;
  if (role === "person") {
    // Who the person is (opening prompt slices and core cast identity views) always stays;
    // transient heavy views (`mind:all`, `take-in`, `what-comes-to-mind`, `present`) re-attach fresh when needed.
    if (name.startsWith("prompt:") || isKeptCastIdentityView(name)) return true;
    // Open scene items stay unless that specific scene or turn predates the update (`preUpdateTurns`) or is off-path.
    if (name.startsWith("scene:")) {
      const sid = name.slice("scene:".length);
      if (openSceneId !== null && sid === openSceneId && !openSceneIsPreUpdate) return true;
      return false;
    }
    if (name.startsWith("piece:")) {
      const turnId = name.slice("piece:".length).split("#")[0] ?? "";
      if (!pathTurns.has(turnId)) return false;
      if (preUpdateTurns.has(turnId)) return false;
      if (protectedOpenSceneTurns.has(turnId)) return true;
      return false;
    }
    return false;
  }
  // Heads & Author: keep standing windows and opening prompt slices; let go of earlier pieces and tool results.
  if (name.startsWith("prompt:")) return true;
  return false;
}

/** Whether a held item is an earlier piece/call/briefing that by-hand housekeeping should let go. */
function isLetGoCandidate(
  item: HeldWindowItem,
  role: StandingRole,
  openSceneId: string | null,
  openSceneIsPreUpdate: boolean,
  pathTurns: ReadonlySet<string>,
  protectedOpenSceneTurns: ReadonlySet<string>,
  preUpdateTurns: ReadonlySet<string>,
): boolean {
  if (item.state !== "carried") return false;
  if (isKeptStandingItem(item, role, openSceneId, openSceneIsPreUpdate, pathTurns, protectedOpenSceneTurns, preUpdateTurns)) return false;
  const name = item.name;
  if (name.startsWith("piece:") || name.startsWith("scene:") || name.startsWith("call:") || name.startsWith("briefing:") || name.startsWith("lore:") || name.startsWith("given:")) {
    return true;
  }
  return item.kind === "call" || item.kind === "piece" || item.kind === "scene" || item.kind === "briefing" || item.kind === "lore" || item.kind === "given";
}

/** Computes the token count reported for a standing session, trusting `held.tokens` once a held window, items, or handoff exists. */
function standingTokens(held: StandingWindowView | undefined, view: StandingView): number {
  return held !== undefined && (held.tokens > 0 || held.items.length > 0 || held.lastHandAt !== undefined)
    ? held.tokens
    : (view.window?.tokens ?? 0);
}

/** Collects earlier turn ids for a standing session from `turn_ledger_piece` (or `standing.last`), skipping turns settled at or before `lastHandAt`. */
function earlierPiecesOf(
  turns: Turns,
  user: string,
  chat: string,
  standing: StandingView,
  role: StandingRole,
  pathTurns: ReadonlySet<string>,
  protectedOpenSceneTurns: ReadonlySet<string>,
  preUpdateTurns: ReadonlySet<string>,
  lastHandAt?: number,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const addTurn = (turnId: string): void => {
    if (turnId === "" || seen.has(turnId)) return;
    if (role === "person") {
      // Per-turn check: keep only protected post-update on-path open-scene turns; let go of off-path, pre-update, closed-scene, and older open-scene turns.
      if (pathTurns.has(turnId) && !preUpdateTurns.has(turnId) && protectedOpenSceneTurns.has(turnId)) return;
    }
    seen.add(turnId);
    out.push(`piece:${turnId}`);
  };
  try {
    const rows = turns.store.db
      .query<{ turn: string; started: number }, [string, string, string]>(
        "SELECT p.turn, MAX(p.started) AS started FROM turn_ledger_piece p JOIN turn_ledger l ON l.user = p.user AND l.turn = p.turn WHERE p.user = ? AND l.chat = ? AND p.key = ? GROUP BY p.turn ORDER BY started",
      )
      .all(user, chat, standing.key);
    for (const r of rows) {
      if (lastHandAt !== undefined && r.started <= lastHandAt) continue;
      addTurn(r.turn);
    }
  } catch {
    // Ledger table may not have rows yet.
  }
  const last = standing.last;
  if (last?.turn !== undefined) {
    const handled = lastHandAt !== undefined && (last.ended !== undefined ? last.ended <= lastHandAt : last.began <= lastHandAt);
    if (!handled) addTurn(last.turn);
  }
  return out;
}

/** Resolves a standing session by key (`@gm`, `gm`, `@character:c1`, `@author-assistant`), by played character name, by lane display name, or by root session id. */
export async function resolveStandingSession(
  turns: Turns,
  user: string,
  chat: string,
  raw: string,
): Promise<{ view: StandingView; namer: ChatSessionNamer; resolved: ReturnType<ChatSessionNamer["resolve"]> }> {
  const query = raw.trim();
  if (query === "") throw new RouteError(400, "Name a session by its key, by whom it plays, or by its id.");
  const standing = await turns.harness.sessions.standing(user, chat);
  const namer = await ChatSessionNamer.createOffThread(turns.store, user, chat);
  const clean = query.replace(/^@/, "");
  const cleanLower = clean.toLowerCase();
  const canonical = canonicalDefinitionName(clean);

  // 1. Direct match by key, canonicalized key, or root session id.
  for (const s of standing) {
    if (s.key === clean || s.session === clean || canonicalDefinitionName(s.key) === canonical && !s.key.includes(":") && !clean.includes(":")) {
      return { view: s, namer, resolved: namer.resolve(s) };
    }
  }

  // 2. Match by resolved display name, character id, or plays id.
  const targetPerson = namer.findPerson(clean);
  for (const s of standing) {
    const res = namer.resolve(s);
    if (res.displayName.toLowerCase() === cleanLower) return { view: s, namer, resolved: res };
    if (res.characterId !== undefined && (res.characterId === clean || (targetPerson !== null && res.characterId === targetPerson.id))) {
      return { view: s, namer, resolved: res };
    }
    if (s.plays !== undefined && s.plays.toLowerCase() === cleanLower) {
      return { view: s, namer, resolved: res };
    }
  }

  throw new RouteError(404, `Chat ${chat} has no standing session matching "${query}".`);
}

/** Lists every standing session of `chat` with its display name, Cast sheet link, current activity, token size, tell threshold, largest held items, and last tidy time. */
export async function listStandingSessions(turns: Turns, user: string, chat: string): Promise<StandingSessionSummary[]> {
  const standing = await turns.harness.sessions.standing(user, chat);
  const running = turns.harness.live.running(user).filter((r) => r.scope.chat === chat);
  const atWorkByKey = new Map<string, { state: string; stretch: string; agent: string }>();
  for (const r of running) {
    for (const s of r.sessions) atWorkByKey.set(s.key, { state: s.state, stretch: s.stretch, agent: s.agent });
  }
  const namer = await ChatSessionNamer.createOffThread(turns.store, user, chat);

  const enriched = await Promise.all(
    standing.map(async (view): Promise<StandingSessionSummary> => {
      const name = namer.resolve(view);
      let held: StandingWindowView | undefined;
      try {
        held = await turns.harness.sessions.holding(user, chat, view.key);
      } catch {
        held = undefined;
      }
      const live = atWorkByKey.get(view.key);
      const atWork = held?.atWork === true || live !== undefined || view.state === "working" || view.state === "waiting" || view.state === "listening";
      const doing = held?.on ?? (live !== undefined ? `${live.state} (${live.stretch})` : view.state === "working" || view.state === "waiting" || view.state === "listening" ? view.state : null);
      const tokens = standingTokens(held, view);
      const largest = (held?.items ?? [])
        .filter((it) => it.state === "carried")
        .slice(0, 5)
        .map((it) => ({ name: it.name, kind: it.kind, what: it.what, tokens: it.tokens, state: it.state }));
      return {
        key: view.key,
        session: view.session,
        definition: canonicalDefinitionName(view.definition) || view.definition,
        ...(view.plays !== undefined ? { plays: view.plays } : {}),
        displayName: name.displayName,
        ...(name.characterId !== undefined ? { characterId: name.characterId } : {}),
        ...(name.isUnderstudy === true ? { isUnderstudy: true } : {}),
        role: name.role,
        state: view.state,
        atWork,
        doing,
        tokens,
        tellTokens: held?.tellTokens ?? null,
        largest,
        lastTidyAt: effectiveLastTidyAt(held),
        stretches: view.stretches,
        waiting: view.waiting,
      };
    }),
  );

  // Order: people first (largest tokens first), then heads, Author last (`4.01-crossing.md` §3).
  enriched.sort(
    (a, b) =>
      housekeepingRoleRank(a.role) - housekeepingRoleRank(b.role) ||
      b.tokens - a.tokens ||
      a.displayName.localeCompare(b.displayName),
  );
  return enriched;
}

/** Reads the housekeeping brief (`housekeeping_person` for people, `housekeeping` for heads/Author) from `guidance/.prompts/company-jobs.md`. */
async function housekeepingBrief(turns: Turns, user: string, chat: string, role: StandingRole): Promise<string> {
  const part = await loadGuidance(turns.files, { user, chat, session: NO_SESSION }).part("company-jobs");
  const key = role === "person" ? "housekeeping_person" : "housekeeping";
  const line = part?.format === "lines" ? part.line(key, {}) : undefined;
  if (line !== undefined && line.trim() !== "") return line;
  throw new RouteError(500, `The shipped company-jobs prompt has no "${key}" brief.`);
}

/** Computes the by-hand housekeeping plan for one standing session. */
function planHandForSession(
  turns: Turns,
  user: string,
  chat: string,
  view: StandingView,
  role: StandingRole,
  held: StandingWindowView | undefined,
  ctx: ReturnType<typeof currentSceneContext>,
): {
  handItems: { name: string; tokens: number }[];
  keepItems: string[];
  handPieces: string[];
  handTokens: number;
  handMode: "let_go" | "handoff" | "none";
  hasPreUpdate: boolean;
} {
  const items = held?.items ?? [];
  const sessionTokens = standingTokens(held, view);
  const protectedOpenSceneTurns =
    ctx.openSceneTurns.size > PROTECTED_OPEN_SCENE_TURNS || sessionTokens > HEAVY_PERSON_SESSION_TOKENS
      ? ctx.recentOpenSceneTurns
      : ctx.openSceneTurns;
  const toLetGo: { name: string; tokens: number }[] = [];
  const toKeep: string[] = [];
  for (const item of items) {
    if (isKeptStandingItem(item, role, ctx.sceneId, ctx.openSceneIsPreUpdate, ctx.pathTurns, protectedOpenSceneTurns, ctx.preUpdateTurns)) {
      toKeep.push(item.name);
    } else if (isLetGoCandidate(item, role, ctx.sceneId, ctx.openSceneIsPreUpdate, ctx.pathTurns, protectedOpenSceneTurns, ctx.preUpdateTurns)) {
      toLetGo.push({ name: item.name, tokens: item.tokens });
    }
  }
  const earlierPieces = earlierPiecesOf(turns, user, chat, view, role, ctx.pathTurns, protectedOpenSceneTurns, ctx.preUpdateTurns, held?.lastHandAt);
  const hasPreUpdate =
    toLetGo.some((i) => {
      if (i.name.startsWith("piece:")) return ctx.preUpdateTurns.has(i.name.slice("piece:".length).split("#")[0] ?? "");
      if (i.name.startsWith("scene:")) return ctx.sceneId !== null && i.name.slice("scene:".length) === ctx.sceneId && ctx.openSceneIsPreUpdate;
      return false;
    }) ||
    earlierPieces.some((p) => ctx.preUpdateTurns.has(p.startsWith("piece:") ? p.slice("piece:".length).split("#")[0] ?? "" : p));
  const hasExplicitPieceItem = toLetGo.some((i) => i.name.startsWith("piece:") || i.name.startsWith("scene:"));
  const letGoTokens = toLetGo.reduce((sum, i) => sum + i.tokens, 0);

  if (toLetGo.length > 0 && (hasExplicitPieceItem || earlierPieces.length === 0)) {
    return {
      handItems: toLetGo,
      keepItems: toKeep,
      handPieces: earlierPieces,
      handTokens: letGoTokens,
      handMode: "let_go",
      hasPreUpdate,
    };
  }
  if (earlierPieces.length > 0 || toLetGo.length > 0) {
    // Earlier stretches exist whose conversation turns are not tracked as individual `piece:` slices:
    // use `sessions.handoff` keeping identity & standing windows (`toKeep`) and listing every earlier
    // piece by name in the note — calling zero models and leaving a durable hand notice.
    const totalTokens = held?.tokens ?? view.window?.tokens ?? letGoTokens;
    return {
      handItems: toLetGo,
      keepItems: toKeep,
      handPieces: earlierPieces,
      handTokens: Math.max(letGoTokens, totalTokens),
      handMode: "handoff",
      hasPreUpdate,
    };
  }
  return { handItems: [], keepItems: toKeep, handPieces: [], handTokens: 0, handMode: "none", hasPreUpdate: false };
}

/** Executes by-hand housekeeping on ONE standing session (zero model calls). */
async function executeHandOnSession(
  turns: Turns,
  user: string,
  chat: string,
  view: StandingView,
  role: StandingRole,
  plan: ReturnType<typeof planHandForSession>,
  afterUpdate: boolean,
): Promise<{ action: "let_go" | "handoff" | "none"; names: string[]; tokens: number }> {
  const why = afterUpdate
    ? "Housekeeping now by hand after the update: earlier pieces were let go to lines that name them; each comes back whole by its name."
    : "Housekeeping now by hand: earlier pieces were let go to lines that name them; each comes back whole by its name.";

  if (plan.handMode === "none") {
    return { action: "none", names: [], tokens: 0 };
  }

  if (plan.handMode === "let_go" && plan.handItems.length > 0) {
    const res = await turns.harness.sessions.letGo(
      user,
      chat,
      view.key,
      plan.handItems.map((i) => ({ name: i.name })),
      { why },
    );
    if (res.ok) {
      return { action: "let_go", names: res.names, tokens: res.tokens };
    }
  }

  // Fallback / earlier-stretch handoff keeping identity & standing windows, with a line for every earlier piece.
  const pieceLines = (plan.handPieces.length > 0 ? plan.handPieces : plan.handItems.map((i) => i.name)).map((name) =>
    role === "person"
      ? `- ${name} (let go by hand; comes back whole by its name, and self_read lived reads what reached you in it)`
      : `- ${name} (let go by hand; comes back whole by its name)`,
  );
  const note = [
    why,
    ...(pieceLines.length > 0 ? ["Earlier pieces:", ...pieceLines] : []),
  ].join("\n");
  const res = await turns.harness.sessions.handoff(user, chat, view.key, {
    note,
    ...(plan.keepItems.length > 0 ? { keep: plan.keepItems } : {}),
    why,
  });
  if (res.ok) {
    return {
      action: "handoff",
      names: plan.handPieces.length > 0 ? plan.handPieces : plan.handItems.map((i) => i.name),
      tokens: plan.handTokens,
    };
  }
  return { action: "none", names: [], tokens: 0 };
}

/** Builds a preview of Housekeeping now for the entire chat (doing nothing). */
export async function previewHousekeeping(turns: Turns, user: string, chat: string): Promise<HousekeepingPreview> {
  const standing = await turns.harness.sessions.standing(user, chat);
  const namer = await ChatSessionNamer.createOffThread(turns.store, user, chat);
  const ctx = currentSceneContext(turns, user, chat);
  let afterUpdate = false;

  const entries = await Promise.all(
    standing.map(async (view) => {
      const name = namer.resolve(view);
      const held = await turns.harness.sessions.holding(user, chat, view.key).catch(() => undefined);
      const tokens = standingTokens(held, view);
      const plan = planHandForSession(turns, user, chat, view, name.role, held, ctx);
      if (plan.hasPreUpdate) afterUpdate = true;
      const largest = (held?.items ?? [])
        .filter((it) => it.state === "carried")
        .slice(0, 3)
        .map((it) => ({ name: it.name, what: it.what, tokens: it.tokens }));
      const row: HousekeepingSessionPlan = {
        key: view.key,
        displayName: name.displayName,
        ...(name.characterId !== undefined ? { characterId: name.characterId } : {}),
        ...(name.isUnderstudy === true ? { isUnderstudy: true } : {}),
        role: name.role,
        tokens,
        tellTokens: held?.tellTokens ?? null,
        largest,
        handItems: plan.handItems.map((i) => i.name),
        handPieces: plan.handPieces,
        handTokens: plan.handTokens,
        handMode: plan.handMode,
        askCalls: ASK_CALLS_PER_SESSION,
        askTokens: tokens * ASK_CALLS_PER_SESSION,
      };
      return row;
    }),
  );

  entries.sort(
    (a, b) =>
      housekeepingRoleRank(a.role) - housekeepingRoleRank(b.role) ||
      b.tokens - a.tokens ||
      a.displayName.localeCompare(b.displayName),
  );

  const totalTokens = entries.reduce((sum, s) => sum + s.tokens, 0);
  const askCalls = entries.reduce((sum, s) => sum + s.askCalls, 0);
  const askTokens = entries.reduce((sum, s) => sum + s.askTokens, 0);

  return {
    totalSessions: entries.length,
    totalTokens,
    afterUpdate,
    askEstimate: { calls: askCalls, tokens: askTokens },
    sessions: entries,
  };
}

/** Runs Housekeeping now (`hand` = zero model calls; `ask` = `for: "tidy"` ordered people -> heads -> Author). */
export async function runHousekeeping(turns: Turns, user: string, chat: string, how: "hand" | "ask"): Promise<HousekeepingResult> {
  const standing = await turns.harness.sessions.standing(user, chat);
  const namer = await ChatSessionNamer.createOffThread(turns.store, user, chat);
  const ctx = currentSceneContext(turns, user, chat);

  // Gather holding + ordering: people first (largest first), then heads, Author last.
  const ordered = await Promise.all(
    standing.map(async (view) => {
      const name = namer.resolve(view);
      const held = await turns.harness.sessions.holding(user, chat, view.key).catch(() => undefined);
      const tokens = standingTokens(held, view);
      return { view, name, held, tokens };
    }),
  );
  ordered.sort(
    (a, b) =>
      housekeepingRoleRank(a.name.role) - housekeepingRoleRank(b.name.role) ||
      b.tokens - a.tokens ||
      a.name.displayName.localeCompare(b.name.displayName),
  );

  const totalTokens = ordered.reduce((sum, s) => sum + s.tokens, 0);
  const results: HousekeepingResult["results"] = [];
  let afterUpdate = false;

  for (const { view, name, held } of ordered) {
    const plan = planHandForSession(turns, user, chat, view, name.role, held, ctx);
    if (plan.hasPreUpdate) afterUpdate = true;
    if (how === "hand") {
      const done = await executeHandOnSession(turns, user, chat, view, name.role, plan, plan.hasPreUpdate);
      results.push({
        key: view.key,
        displayName: name.displayName,
        role: name.role,
        action: done.action,
        names: done.names,
        tokens: done.tokens,
      });
    } else {
      const brief = await housekeepingBrief(turns, user, chat, name.role);
      const became = await turns.harness.live.tell(user, chat, `@${view.key}`, brief, { wake: true, purpose: "tidy" });
      results.push({
        key: view.key,
        displayName: name.displayName,
        role: name.role,
        action: "tidy",
        became: became === false ? null : became,
        purpose: "tidy",
      });
    }
  }

  return {
    how,
    preview: false,
    afterUpdate,
    totalSessions: ordered.length,
    totalTokens,
    results,
  };
}

/** Tidies one standing session (preview, by hand with zero model calls, or asked via `for: "tidy"`). */
export async function tidyOneSession(
  turns: Turns,
  user: string,
  chat: string,
  sessionRef: string,
  options: { how: "ask" | "hand"; preview: boolean },
) {
  const { view, resolved } = await resolveStandingSession(turns, user, chat, sessionRef);
  const held = await turns.harness.sessions.holding(user, chat, view.key).catch(() => undefined);
  const ctx = currentSceneContext(turns, user, chat);
  const tokens = standingTokens(held, view);
  const largest = (held?.items ?? [])
    .filter((it) => it.state === "carried")
    .slice(0, 5)
    .map((it) => ({ name: it.name, what: it.what, tokens: it.tokens }));
  const plan = planHandForSession(turns, user, chat, view, resolved.role, held, ctx);

  if (options.preview) {
    return {
      preview: true as const,
      how: options.how,
      key: view.key,
      displayName: resolved.displayName,
      role: resolved.role,
      tokens,
      tellTokens: held?.tellTokens ?? null,
      largest,
      ...(options.how === "hand"
        ? { handItems: plan.handItems.map((i) => i.name), handPieces: plan.handPieces, handTokens: plan.handTokens, handMode: plan.handMode, calls: 0 }
        : { calls: ASK_CALLS_PER_SESSION, estimatedTokens: tokens * ASK_CALLS_PER_SESSION }),
    };
  }

  if (options.how === "hand") {
    const done = await executeHandOnSession(turns, user, chat, view, resolved.role, plan, plan.hasPreUpdate);
    return {
      preview: false as const,
      how: "hand" as const,
      key: view.key,
      displayName: resolved.displayName,
      role: resolved.role,
      action: done.action,
      names: done.names,
      tokens: done.tokens,
    };
  }

  const brief = await housekeepingBrief(turns, user, chat, resolved.role);
  const became = await turns.harness.live.tell(user, chat, `@${view.key}`, brief, { wake: true, purpose: "tidy" });
  return {
    preview: false as const,
    how: "ask" as const,
    key: view.key,
    displayName: resolved.displayName,
    role: resolved.role,
    action: "tidy" as const,
    became: became === false ? null : became,
    purpose: "tidy" as const,
  };
}

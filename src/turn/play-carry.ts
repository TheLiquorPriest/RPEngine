// `play_carry`, the Author's tool on a swipe or a regenerate (`4.01.md` §4.7 and §9; `4.01-means.md`
// §5.9; `4.01-workflows.md` §9.1; task 4.75 (a)-(b)): carries onto the new attempt, under its turn
// tag, everything the earlier attempt played before its reply:
//   1. Pre-reply staged world, cast, and story writes (with their exact draws, table payments,
//      spots, table perceptions rewritten to the new attempt, and pre-reply Promises with only what
//      was settled before the reply — any Promise the earlier attempt's Clerk delivered after the
//      reply is owed again and listed in `owed_again`);
//   2. Turn-owned shared windows (`outline`, `play/<name>` with knots and asides, `sandbox`, `told`;
//      never `reply`) as of reply release via RPH `WindowsApi.carry`;
//   3. Standing session pieces up to reply release via RPH `SessionsApi.beginAt` (never carrying
//      on-stage helper referees, never carrying the earlier telling or post-reply keeper/Clerk work).
// Leaves the earlier attempt completely intact so swiping back to it shows it whole as it was.

import type { HostTool, JsonObject, JsonSchema, JsonValue, Scope, SessionsApi, ToolResult, WindowsApi } from "rp-harness/contract";
import { charactersOf, chatLine } from "../cast/record";
import { type Fields, type GuidanceFiles, Lines, textOf, toolText } from "../iface/texts";
import { isRecord } from "../shared/json";
import { bySomeone, type ChangeRow, type Store } from "../store";
import type { TreeFiles } from "../tree";
import type { Writes } from "./kv";
import type { TurnLedgerStore } from "./ledger";
import type { Runs } from "./runs";

export const PLAY_CARRY_TOOLS: readonly { name: string }[] = [{ name: "play_carry" }];

const DATA_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    carried: { type: "boolean" },
    from: { type: "string" },
    staged: { type: "integer" },
    tables: { type: "integer" },
    windows: { type: "array", items: { type: "string" } },
    sessions: { type: "array", items: { type: "string" } },
    owed_again: { type: "array", items: { type: "string" } },
  },
  required: ["carried", "staged", "tables", "windows", "sessions", "owed_again"],
};

export interface PlayCarryDeps {
  store: Store;
  writes: Writes;
  runs: Runs;
  ledger: TurnLedgerStore;
  files: GuidanceFiles;
  treeFiles?: Pick<TreeFiles, "places" | "find" | "read" | "write">;
  windows(): Pick<WindowsApi, "carry">;
  sessions(): Pick<SessionsApi, "releasePoint" | "stretches" | "beginAt">;
}

/** Human-readable label for a standing session key in `play_carried`'s `people` list. */
function standingLabel(store: Store, user: string, chat: string, key: string): string {
  if (key.startsWith("character:")) {
    const id = key.slice("character:".length);
    try {
      const u = store.user(user);
      if (u.chat(chat) !== null) {
        const found = charactersOf(store.db, user, chatLine(u, chat)).find((c) => c.id === id);
        if (found !== undefined) return found.name;
      }
    } catch {
      // Fall back to raw key if cast cannot be read.
    }
    return key;
  }
  switch (key) {
    case "gm":
      return "GM";
    case "co-writer":
      return "Co-writer";
    case "director":
      return "Director";
    case "keeper":
      return "Keeper";
    case "clerk":
      return "Clerk";
    default:
      return key;
  }
}

const PROMISE_OP = "place.promise";

/** Finds pre-reply Promises carried onto the new attempt that the earlier attempt's post-reply work delivered. */
function promisesOwedAgain(preReply: readonly ChangeRow[], postReply: readonly ChangeRow[]): string[] {
  const preLive = new Map<string, string>();
  const refOf = (c: ChangeRow, val: JsonObject): string =>
    typeof val.ref === "string" && val.ref !== "" ? val.ref : typeof val.id === "string" && val.id !== "" ? val.id : `change:${c.id}`;
  for (const c of preReply) {
    if (!c.applied || c.op !== PROMISE_OP || !isRecord(c.value)) continue;
    const ref = refOf(c, c.value);
    if (c.value.clear === true) {
      preLive.delete(ref);
      continue;
    }
    const name = typeof c.value.name === "string" && c.value.name.trim() !== "" ? c.value.name.trim() : ref;
    preLive.set(ref, name);
  }
  if (preLive.size === 0) return [];
  const deliveredAfter = new Set<string>();
  for (const c of postReply) {
    if (!c.applied || c.op !== PROMISE_OP || !isRecord(c.value)) continue;
    if (c.value.clear === true) deliveredAfter.add(refOf(c, c.value));
  }
  const out: string[] = [];
  for (const [ref, name] of preLive) {
    if (deliveredAfter.has(ref)) out.push(name);
  }
  return out;
}

/** Counts distinct top-level carried `play/<name>` or `campfire` tables (counting nested knots/asides with their table). */
function countTables(carriedWindows: readonly string[]): number {
  const tables = new Set<string>();
  for (const w of carriedWindows) {
    if (w === "campfire" || w.startsWith("campfire/")) {
      tables.add("campfire");
      continue;
    }
    if (!w.startsWith("play/")) continue;
    const parts = w.split("/");
    if (parts.length >= 2 && parts[1] !== "") tables.add(`${parts[0]}/${parts[1]}`);
  }
  return tables.size;
}

type RawWindowLine = Record<string, unknown> & {
  n: number;
  at: number;
  turn?: string;
};

function parseJsonlLines(text: string): RawWindowLine[] {
  const out: RawWindowLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && typeof parsed.n === "number" && typeof parsed.at === "number") {
        out.push(parsed as RawWindowLine);
      }
    } catch {
      // Skip malformed lines.
    }
  }
  return out;
}

/**
 * Carries pre-reply lines of chat-stored `life: "scene"` windows (e.g. `campfire` or `play/*`
 * tables with `life: "scene"`) written during `fromScope.turn` onto `toScope.turn`, leaving
 * `fromScope.turn`'s own lines intact so swiping back still reads them cleanly.
 */
async function carrySceneWindows(
  treeFiles: Pick<TreeFiles, "places" | "find" | "read" | "write">,
  fromScope: Scope & { turn: string },
  toScope: Scope & { turn: string },
  cutoff: number | null,
  alreadyCarried: ReadonlySet<string>,
): Promise<string[]> {
  const [fromPlaces, toPlaces] = await Promise.all([
    treeFiles.places(fromScope).catch(() => undefined),
    treeFiles.places(toScope).catch(() => undefined),
  ]);
  const roots: { fromBase: string; toBase: string }[] = [];
  if (fromPlaces?.session !== undefined && toPlaces?.session !== undefined) {
    roots.push({ fromBase: `${fromPlaces.session}windows/`, toBase: `${toPlaces.session}windows/` });
  }
  if (fromPlaces?.windows !== undefined && toPlaces?.windows !== undefined && fromPlaces.windows !== `${fromPlaces.session}windows/`) {
    roots.push({ fromBase: fromPlaces.windows, toBase: toPlaces.windows });
  }
  if (roots.length === 0) return [];

  const carried: string[] = [];
  const seen = new Set<string>(alreadyCarried);
  const fileNames = ["record.jsonl", "versions.jsonl", "said.jsonl"] as const;

  for (const { fromBase, toBase } of roots) {
    const found = await treeFiles.find(fromScope, { by: "glob", pattern: "**/record.jsonl", path: fromBase, limit: 256 }).catch(() => undefined);
    if (found?.status !== "found") continue;

    for (const hit of found.hits) {
      if (!hit.path.startsWith(fromBase) || !hit.path.endsWith("/record.jsonl")) continue;
      const name = hit.path.slice(fromBase.length, -"/record.jsonl".length);
      if (name === "" || name === "reply" || seen.has(name)) continue;

      const fromFolder = `${fromBase}${name}/`;
      const toFolder = `${toBase}${name}/`;
      const sameFolder = fromFolder === toFolder;
      const fromReads = await Promise.all(fileNames.map((f) => treeFiles.read(fromScope, `${fromFolder}${f}`).catch(() => undefined)));
      const fromParsed = fromReads.map((r) => (r?.status === "read" ? parseJsonlLines(r.text) : []));
      const records = fromParsed[0]!;
      const isSceneWindow = records.some((line) => line.op === "made" && line.life === "scene");
      if (!isSceneWindow) continue;

      const toParsed = sameFolder
        ? fromParsed
        : (await Promise.all(fileNames.map((f) => treeFiles.read(toScope, `${toFolder}${f}`).catch(() => undefined)))).map((r) =>
            r?.status === "read" ? parseJsonlLines(r.text) : [],
          );
      if (toParsed.flat().some((line) => line.turn === toScope.turn)) continue;

      const matching: { fileIdx: number; line: RawWindowLine }[] = [];
      let maxN = 0;
      for (const line of toParsed.flat()) {
        if (line.n > maxN) maxN = line.n;
      }
      for (let fileIdx = 0; fileIdx < fromParsed.length; fileIdx += 1) {
        for (const line of fromParsed[fileIdx]!) {
          if (line.turn === fromScope.turn && (cutoff === null || line.at <= cutoff)) {
            matching.push({ fileIdx, line });
          }
        }
      }
      if (matching.length === 0) continue;

      matching.sort((a, b) => a.line.n - b.line.n);
      const appended: RawWindowLine[][] = [[], [], []];
      let nextN = maxN + 1;
      for (const item of matching) {
        appended[item.fileIdx]!.push({ ...item.line, n: nextN++, turn: toScope.turn });
      }

      for (let fileIdx = 0; fileIdx < fileNames.length; fileIdx += 1) {
        if (appended[fileIdx]!.length === 0) continue;
        const combined = [...toParsed[fileIdx]!, ...appended[fileIdx]!];
        const text = `${combined.map((line) => JSON.stringify(line)).join("\n")}\n`;
        await treeFiles.write(toScope, `${toFolder}${fileNames[fileIdx]!}`, { op: "write", text }, "harness");
      }
      seen.add(name);
      carried.push(name);
    }
  }
  return carried;
}

function answerText(lines: Lines, name: string, fields: Fields, fallback: string): string {
  const rendered = lines.line(name, fields);
  return rendered ?? fallback;
}

function okResult(text: string, data: JsonObject): ToolResult {
  return { content: [{ type: "text", text }], data };
}

function errResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], error: true };
}

/** Builds the `play_carry` `HostTool` for a chat scope; empty when `guidance/.tools/play_carry.md` is off or missing. */
export async function playCarryTools(deps: PlayCarryDeps): Promise<HostTool[]> {
  const [rawTool, rawAnswers] = await Promise.all([deps.files.read("tools", "play_carry"), deps.files.read("prompts", "engine-answers")]);
  if (rawTool === undefined) return [];
  const parsed = toolText(rawTool, "play_carry.md");
  const lines = rawAnswers === undefined ? Lines.none() : Lines.parse(rawAnswers, "engine-answers.md");

  const fromDesc = parsed.arguments.from;
  const parameters: JsonSchema = {
    type: "object",
    properties: {
      from: fromDesc !== undefined ? { type: "string", description: fromDesc } : { type: "string" },
    },
    required: [],
    additionalProperties: false,
  };

  const tool: HostTool = {
    name: "play_carry",
    family: "turn",
    tier: "write",
    right: "reply.release",
    description: parsed.description,
    parameters,
    dataSchema: DATA_SCHEMA,
    async run(rawArgs, ctx): Promise<ToolResult> {
      const args = isRecord(rawArgs) ? (rawArgs as JsonObject) : {};
      const rawFrom = typeof args.from === "string" && args.from.trim() !== "" ? args.from.trim() : undefined;
      const { user, chat, session, turn: toTurn } = ctx.scope;

      const noAttempt = (): ToolResult =>
        errResult(
          answerText(
            lines,
            "play_carry_no_attempt",
            rawFrom !== undefined ? { from: rawFrom } : {},
            rawFrom !== undefined ? `Nothing was carried: ${rawFrom} is no attempt that this turn replaces.` : "Nothing was carried: this turn replaces no earlier attempt.",
          ),
        );

      if (chat === undefined || toTurn === undefined) return noAttempt();
      const u = deps.store.user(user);
      const toRow = u.turn(toTurn);
      if (toRow === null || toRow.chat !== chat) return noAttempt();

      // Resolve the message this swipe/regenerate replaces.
      const runTarget = deps.runs.ofTurn(user, toTurn).findLast((r) => r.target !== null)?.target ?? null;
      const ledgerTarget = runTarget === null ? await deps.ledger.turnMessageTarget(user, toTurn) : null;
      const fallbackTarget = toRow.kind === "swipe" || toRow.kind === "regenerate" ? toRow.message : null;
      const replacedMessage = runTarget ?? ledgerTarget ?? fallbackTarget;
      const earlierAttempts = replacedMessage === null ? [] : u.swipes(chat, replacedMessage).filter((t) => t.id !== toTurn);
      if (earlierAttempts.length === 0) return noAttempt();

      const fromRow = rawFrom !== undefined ? earlierAttempts.find((t) => t.id === rawFrom) : earlierAttempts.at(-1);
      if (fromRow === undefined) return noAttempt();
      const fromTurn = fromRow.id;

      // Guard: already carried on this attempt.
      const already = await deps.ledger.carriedFrom(user, toTurn);
      if (already !== null) {
        return okResult(
          answerText(lines, "play_carried_already", {}, "Nothing more was carried: the earlier attempt's play is already on this attempt."),
          { carried: false, from: already, staged: 0, tables: 0, windows: [], sessions: [], owed_again: [] },
        );
      }

      // Guard: this attempt has already staged writes of its own.
      const ownStaged = u.changes(toTurn).filter((c) => c.job === null && bySomeone(c) && c.source !== "import");
      if (ownStaged.length > 0) {
        return errResult(
          answerText(
            lines,
            "play_carry_played",
            { n: ownStaged.length, one: ownStaged.length === 1 },
            `Nothing was carried: this attempt has already staged ${ownStaged.length} ${ownStaged.length === 1 ? "write" : "writes"} of its own, and the earlier play cannot be laid under them.`,
          ),
        );
      }

      const fromSession = deps.runs.ofTurn(user, fromTurn).at(-1)?.session ?? session;
      const fromScope: Scope & { turn: string } = { user, chat, session: fromSession, turn: fromTurn };
      const toScope: Scope & { turn: string } = { user, chat, session, turn: toTurn };

      // Read reply-release watermarks (both RPH's release point and RPE's staged-change watermark).
      const [release, watermark, ledgerReleasedAt, stretches] = await Promise.all([
        deps.sessions().releasePoint(fromScope),
        deps.ledger.releaseWatermark(user, fromTurn),
        deps.ledger.turnReleasedAt(user, fromTurn),
        deps.sessions().stretches(user, chat, fromTurn),
      ]);

      // Guard: an earlier-build / pre-patch turn with no pre-reply release watermark cannot safely
      // separate pre-reply play from post-reply writes (or carry standing stretches); refuse cleanly
      // so the Author runs the turn Afresh (`workflows/swipe.md`).
      if (release === undefined && (watermark === null || stretches.length > 0)) {
        return errResult(
          answerText(
            lines,
            "play_carry_no_watermark",
            { from: fromTurn },
            "Nothing was carried: the earlier attempt predates a pre-reply release watermark and cannot separate its play from post-reply writes. Run this turn afresh instead.",
          ),
        );
      }

      const releasedAt = release?.at ?? watermark?.at ?? ledgerReleasedAt;

      const fromChanges = u.changes(fromTurn);
      let maxPreReplyOrd = -1;
      if (watermark !== null) {
        maxPreReplyOrd = watermark.ord;
      } else if (releasedAt !== null) {
        for (const c of fromChanges) {
          if (c.job === null && c.created <= releasedAt && c.ord > maxPreReplyOrd) maxPreReplyOrd = c.ord;
        }
      }

      const preReplyChanges = fromChanges.filter((c) => c.job === null && c.ord <= maxPreReplyOrd);
      const postReplyChanges = fromChanges.filter((c) => c.job !== null || c.ord > maxPreReplyOrd);

      // Identify standing sessions that played/worked before the earlier reply (never helper referees, never lead/narrator).
      const fromStretchIds = new Set(stretches.map((s) => s.stretch));
      const carrySessionKeys: string[] = [];
      if (release !== undefined) {
        for (const [key, cursor] of Object.entries(release.standing)) {
          if (key === "author" || key === "narrator") continue;
          const hadPreReplyStretch =
            cursor.stretch !== undefined
              ? fromStretchIds.has(cursor.stretch)
              : stretches.some((s) => s.key === key && s.began <= release.at);
          if (hadPreReplyStretch) carrySessionKeys.push(key);
        }
      }

      // 1. Carry turn-owned shared windows (`outline`, `play/*`, `sandbox`, `told`; never `reply`) as of reply release,
      // plus any `life: "scene"` (`campfire` / scene-life table) windows written before reply release in `fromTurn`.
      const windowResult = await deps.windows().carry(fromScope, toScope, { asOf: "release" });
      const carriedSceneWindows =
        deps.treeFiles !== undefined
          ? await carrySceneWindows(deps.treeFiles, fromScope, toScope, releasedAt, new Set(windowResult.carried))
          : [];
      const carriedWindows = [...windowResult.carried, ...carriedSceneWindows];

      // Guard: earlier attempt played nothing before its reply.
      if (preReplyChanges.length === 0 && carriedWindows.length === 0 && carrySessionKeys.length === 0) {
        return okResult(
          answerText(lines, "play_carried_none", {}, "Nothing was carried: the attempt this one replaces played nothing before its reply."),
          { carried: false, from: fromTurn, staged: 0, tables: 0, windows: [], sessions: [], owed_again: [] },
        );
      }

      // 2. Re-stage pre-reply changes onto the new attempt under its tag (leaving the earlier attempt intact).
      const carriedChanges =
        preReplyChanges.length === 0
          ? []
          : await deps.writes.run(() => deps.store.user(user).carryPlayChanges(fromTurn, toTurn, maxPreReplyOrd), "carrying pre-reply staged writes onto replacement attempt");

      // 3. Fork each standing session that played/worked before the reply to its pre-reply release point.
      const carriedSessions: string[] = [];
      for (const key of carrySessionKeys) {
        const res = await deps.sessions().beginAt(toScope, { standing: key }, { turn: fromTurn, at: "release" });
        if (res.applied) carriedSessions.push(key);
      }

      // 4. Record carry on ledger and copy pre-reply spots & beat hours.
      const carriedTableNames = carriedWindows.filter((w) => w.startsWith("play/") || w === "campfire" || w.startsWith("campfire/"));
      await deps.ledger.recordPlayCarry(user, toTurn, fromTurn, carriedTableNames);

      const owedAgainNames = promisesOwedAgain(preReplyChanges, postReplyChanges);
      const tables = countTables(carriedWindows);
      const peopleLabels = carriedSessions.map((k) => standingLabel(deps.store, user, chat, k));
      const peopleText = peopleLabels.length > 0 ? textOf(peopleLabels) : "nobody";

      const text = answerText(
        lines,
        "play_carried",
        {
          staged: carriedChanges.length,
          one_write: carriedChanges.length === 1,
          tables,
          one_table: tables === 1,
          people: peopleText,
          ...(owedAgainNames.length > 0 ? { owed_again: textOf(owedAgainNames) } : {}),
        },
        `What the attempt this one replaces played is carried onto this attempt: ${carriedChanges.length} staged writes, ${tables} tables, and the work of ${peopleText}.`,
      );

      return okResult(text, {
        carried: true,
        from: fromTurn,
        staged: carriedChanges.length,
        tables,
        windows: carriedWindows,
        sessions: carriedSessions,
        owed_again: owedAgainNames,
      });
    },
  };

  return [tool];
}

// The first message after an update where any definition the turn would run is a whole-file definition
// from an earlier build (or a split copy still keeping a custom `system-prompt.md` with
// `prompt.identity: "off"`): `4.01-crossing.md` §2.6, `4.01-tasks.md` §4.62 (e), §5.1 lines 597-598,
// §5.2 line 609.
//
// Isolated in its own file to keep edits in `turns.ts` / `lane.ts` surgical alongside parallel work.

import type { PgDb } from "../app";
import type {  } from "../app/host-contracts";
type ListedDefinition = Awaited<ReturnType<import("./lane").PlacingHarness["definitions"]["list"]>>[number];
import { liveKind, shape } from "../app";
import { isRecord } from "../shared/json";
import { isWholeFileDefinitionPath, sortWholeFileNames } from "../shared/moves";
import { wholeFilesKvKey } from "../shared/state-view";
import type { Writes } from "./kv";

/** Live event emitted when a chat's whole-file definition question appears or clears. */
export const WHOLE_FILES_KIND = liveKind("whole_files", {
  data: shape.object({ waiting: shape.yesNo() }),
  does: "Whether a chat's turn is waiting on the user's choice about whole-file definitions from an earlier build changed.",
});

/** One whole-file definition (or split copy still keeping its old whole body) in force for a chat. */
export interface WholeFileInForce {
  name: string;
  path: string;
  level: "global" | "character" | "chat";
  kind: "whole-file" | "kept-body";
  /** What this file holds back in this build, for Author's `start.md` `whole_files` block. */
  holdsBack: string | null;
}

/** Waiting whole-file gate state persisted in `kv` so Play panels can render the chat chip. */
export interface WholeFileWaiting {
  chat: string;
  signature: string;
  names: string[];
  items: WholeFileInForce[];
  at: number;
}

export type WholeFileGateChoice = "bring_up_to_date" | "play_as_is";

export interface WholeFileAnswerResult {
  answered: boolean;
  choice: WholeFileGateChoice;
  applied: string[];
  remaining: WholeFileInForce[];
  openFiles: boolean;
}

export interface WholeFileGateDeps {
  db: PgDb;
  writes: Writes;
  now: () => number;
  /** Runs clean whole-file splits for `chat` (called on "Bring the files up to date"), returning split paths. */
  splitClean: (user: string, chat: string) => Promise<string[]>;
  /** Re-reads definitions in force for `chat` after clean splits run. */
  definitionsOf: (user: string, chat: string) => Promise<readonly ListedDefinition[]>;
  /** Resolves the turn-runnable configuration (`turn.lead`, `tools.reader`, moved-name resolver) for `chat`. */
  turnRunnableOf?: (user: string, chat: string) => Promise<TurnRunnableOptions>;
  /** Notifies live subscribers when the waiting chip appears or clears. */
  notify?: (chat: string, waiting: boolean) => void;
}

/**
 * The 15 shipped play, company, cast, and turn-utility definitions that a chat turn can actually run
 * (`4.01-tasks.md` §5.1 line 597, `4.01-definitions.md` §8.2 line 349). Unrelated custom definitions
 * or non-turn definitions (`assistant`, `build-*`) do not block a chat turn unless configured as
 * `turn.lead` or `tools.reader`.
 */
export const TURN_RUNNABLE_DEFINITIONS: ReadonlySet<string> = new Set([
  "author",
  "co-writer",
  "gm",
  "co-gm",
  "director",
  "narrator",
  "editor",
  "keeper",
  "clerk",
  "character",
  "ensemble",
  "reader",
  "historian",
  "mapper",
  "indexer",
]);

/** Extra definitions a chat's config can name for its turn (`turn.lead`, `tools.reader`), plus an optional moved-name resolver. */
export interface TurnRunnableOptions {
  lead?: string | null;
  reader?: string | null;
  resolve?: (name: string) => string;
}

/**
 * Restricts `detectWholeFiles(definitions)` to definitions a chat turn can actually run: the 15 shipped
 * turn-runnable definitions plus the chat's configured `turn.lead` and `tools.reader` (resolved through
 * moved names when `resolve` is supplied).
 */
export function turnRunnableWholeFiles(definitions: readonly ListedDefinition[], options?: TurnRunnableOptions): WholeFileInForce[] {
  const allowed = new Set<string>(TURN_RUNNABLE_DEFINITIONS);
  const add = (name: string | null | undefined): void => {
    if (typeof name !== "string") return;
    const trimmed = name.trim();
    if (trimmed === "") return;
    allowed.add(trimmed);
    if (options?.resolve !== undefined) {
      const moved = options.resolve(trimmed).trim();
      if (moved !== "") allowed.add(moved);
    }
  };
  add(options?.lead);
  add(options?.reader);
  return detectWholeFiles(definitions).filter((item) => allowed.has(item.name));
}

/** Human-readable description of what keeping a definition whole holds back in this build. */
function holdsBackFor(name: string, kind: "whole-file" | "kept-body"): string {
  if (kind === "kept-body") {
    return "keeps a custom system-prompt.md with prompt.identity off; this build's words are not in force";
  }
  if (name === "character") {
    return "runs on build 4's character text with no look; its new lanes do not stand";
  }
  if (name === "ensemble") {
    return "runs on build 4's ensemble text with no look; its new lanes do not stand";
  }
  return "runs on a file from an earlier build; the lanes that are new do not stand in this chat";
}

/**
 * Detects every enabled definition in force for a chat that is still a whole-file definition at a user
 * level, or a split copy still keeping a custom `system-prompt.md` (`prompt.identity: "off"`).
 * Always ordered with people's definitions (`character`, `ensemble`) first (`4.01-crossing.md` §2.6).
 */
export function detectWholeFiles(definitions: readonly ListedDefinition[]): WholeFileInForce[] {
  const found: WholeFileInForce[] = [];
  for (const def of definitions) {
    if (def.off) continue;
    if (def.level !== "shipped" && isWholeFileDefinitionPath(def.path, def.level)) {
      found.push({
        name: def.name,
        path: def.path,
        level: def.level,
        kind: "whole-file",
        holdsBack: holdsBackFor(def.name, "whole-file"),
      });
      continue;
    }
    // Split copy still keeping custom `system-prompt.md` with `prompt.identity: "off"` at a user level.
    const identityOff = def.sources?.some((s) => s.key === "prompt.identity" && s.level !== "shipped" && s.value === "off") ?? false;
    const customBody = def.parts?.find((p) => p.level !== "shipped" && p.path.endsWith("/system-prompt.md"));
    if (identityOff && customBody !== undefined && customBody.level !== "shipped") {
      found.push({
        name: def.name,
        path: customBody.path,
        level: customBody.level,
        kind: "kept-body",
        holdsBack: holdsBackFor(def.name, "kept-body"),
      });
    }
  }
  if (found.length <= 1) return found;
  const order = sortWholeFileNames(found.map((f) => f.name));
  const rank = new Map(order.map((name, i) => [name, i]));
  return found.sort((a, b) => (rank.get(a.name) ?? 999) - (rank.get(b.name) ?? 999));
}

/** Deterministic signature for the set of whole-file definitions in force in a chat. */
export function wholeFileSignature(items: readonly WholeFileInForce[]): string {
  return items.map((i) => `${i.name}:${i.level}:${i.path}:${i.kind}`).join("|");
}

/**
 * Formats the `whole_files` data block expected by Author's `start.md` (`guidance/.prompts/start.md`):
 * `{ lines: [{ name, holds_back? }] }`, or null when no whole-file definitions ran this turn.
 */
export function wholeFilesStartData(items: readonly WholeFileInForce[]): { lines: { name: string; holds_back?: string }[] } | null {
  if (items.length === 0) return null;
  return {
    lines: items.map((item) => ({
      name: item.name,
      ...(item.holdsBack !== null ? { holds_back: item.holdsBack } : {}),
    })),
  };
}

/** Persists the whole-file definitions that ran a turn in `turn_ledger_meta` (`kind = 'whole_files'`). */
export async function recordTurnWholeFiles(writes: Writes, user: string, turn: string, items: readonly WholeFileInForce[]): Promise<void> {
  if (items.length === 0) return;
  await writes.run(async (db) => {
    for (const item of items) {
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'whole_files\', $3, $4, $5) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, item.name, item.holdsBack ?? "", item.path],
      );
    }
  }, "recording whole-file definitions on turn ledger");
}

/** Reads the whole-file definitions that ran a turn (ordered with `character`, `ensemble` first). */
export async function turnWholeFiles(db: PgDb, user: string, turn: string): Promise<string[]> {
  const rows = await db.all<{ key: string }>(
    'SELECT key FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'whole_files\'',
    [user, turn],
  );
  return sortWholeFileNames(rows.map((r) => r.key));
}

async function readKvJson(db: PgDb, user: string, key: string): Promise<unknown> {
  const row = await db.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
  if (row === null) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

async function writeKvJson(writes: Writes, user: string, key: string, value: unknown): Promise<void> {
  const encoded = JSON.stringify(value);
  await writes.run(
    async (db) => await db.run('INSERT INTO kv ("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO UPDATE SET value = EXCLUDED.value', [user, key, encoded]),
    "updating whole-file gate state",
  );
}

async function deleteKv(writes: Writes, user: string, key: string): Promise<void> {
  await writes.run(async (db) => await db.run('DELETE FROM kv WHERE "user" = $1 AND key = $2', [user, key]), "clearing whole-file gate state");
}

interface PendingWait {
  resolve: (outcome: { action: "proceed" | "open_files"; items: WholeFileInForce[] }) => void;
  signature: string;
  options?: TurnRunnableOptions;
}

/**
 * Coordinates the first-message whole-file definition question per chat (`4.01-crossing.md` §2.6).
 * Persists waiting state and accepted "Play as they are" choices in `kv` so Play panels display the
 * chip immediately and survive page reloads.
 */
export class WholeFileGate {
  readonly #d: WholeFileGateDeps;
  readonly #pending = new Map<string, PendingWait>();

  constructor(deps: WholeFileGateDeps) {
    this.#d = deps;
  }

  #key(user: string, chat: string): string {
    return `${user}\u0000${chat}`;
  }

  /** Returns the currently waiting whole-file gate for `chat`, or null if none is waiting. */
  async waiting(user: string, chat: string): Promise<WholeFileWaiting | null> {
    const raw = await readKvJson(this.#d.db, user, wholeFilesKvKey("waiting", chat));
    if (!isRecord(raw) || typeof raw.signature !== "string" || !Array.isArray(raw.names) || !Array.isArray(raw.items)) return null;
    return {
      chat,
      signature: raw.signature,
      names: raw.names.filter((n): n is string => typeof n === "string"),
      items: raw.items as WholeFileInForce[],
      at: typeof raw.at === "number" ? raw.at : 0,
    };
  }

  /** Whether the user already chose "Play as they are" for `signature` in `chat`. */
  async #accepted(user: string, chat: string, signature: string): Promise<boolean> {
    const raw = await readKvJson(this.#d.db, user, wholeFilesKvKey("accepted", chat));
    return isRecord(raw) && raw.signature === signature && raw.choice === "play_as_is";
  }

  /**
   * Checks whether the chat has turn-runnable whole-file definitions that need the user's choice before running the turn.
   * If none exist, or if the user already accepted this exact set for the chat, returns immediately.
   * Otherwise invokes `onWait`, persists the waiting state (showing the chip), and waits until answered or `signal` aborts.
   */
  async check(
    user: string,
    chat: string,
    definitions: readonly ListedDefinition[],
    signal: AbortSignal,
    options?: TurnRunnableOptions & { onWait?: () => void },
  ): Promise<{ action: "proceed" | "open_files" | "aborted"; items: WholeFileInForce[] }> {
    const runnableOptions = options ?? (await this.#d.turnRunnableOf?.(user, chat));
    const items = turnRunnableWholeFiles(definitions, runnableOptions);
    const waitKey = wholeFilesKvKey("waiting", chat);
    if (items.length === 0) {
      if ((await this.waiting(user, chat)) !== null) {
        await deleteKv(this.#d.writes, user, waitKey);
        this.#d.notify?.(chat, false);
      }
      return { action: "proceed", items: [] };
    }
    const signature = wholeFileSignature(items);
    if (await this.#accepted(user, chat, signature)) {
      return { action: "proceed", items };
    }
    if (signal.aborted) return { action: "aborted", items };

    options?.onWait?.();
    const record: WholeFileWaiting = {
      chat,
      signature,
      names: items.map((i) => i.name),
      items,
      at: this.#d.now(),
    };
    await writeKvJson(this.#d.writes, user, waitKey, record);
    this.#d.notify?.(chat, true);

    const k = this.#key(user, chat);
    return await new Promise<{ action: "proceed" | "open_files" | "aborted"; items: WholeFileInForce[] }>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.#pending.get(k)?.signature === signature) this.#pending.delete(k);
        void deleteKv(this.#d.writes, user, waitKey)
          .finally(() => this.#d.notify?.(chat, false))
          .then(() => resolve({ action: "aborted", items }), reject);
      };
      // The stop may have arrived during the write of the question.
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(k, {
        signature,
        ...(runnableOptions !== undefined ? { options: runnableOptions } : {}),
        resolve: (outcome) => {
          signal.removeEventListener("abort", onAbort);
          this.#pending.delete(k);
          resolve(outcome);
        },
      });
    });
  }

  /** Answers a waiting whole-file question for `chat`. */
  async answer(user: string, chat: string, choice: WholeFileGateChoice): Promise<WholeFileAnswerResult> {
    const waitKey = wholeFilesKvKey("waiting", chat);
    const acceptedKey = wholeFilesKvKey("accepted", chat);
    const waiting = await this.waiting(user, chat);
    const k = this.#key(user, chat);
    const pending = this.#pending.get(k);
    const runnableOptions = pending?.options ?? (await this.#d.turnRunnableOf?.(user, chat));

    if (choice === "play_as_is") {
      const items = waiting?.items ?? turnRunnableWholeFiles(await this.#d.definitionsOf(user, chat), runnableOptions);
      const signature = waiting?.signature ?? wholeFileSignature(items);
      await writeKvJson(this.#d.writes, user, acceptedKey, { chat, signature, choice: "play_as_is", at: this.#d.now() });
      await deleteKv(this.#d.writes, user, waitKey);
      this.#d.notify?.(chat, false);
      pending?.resolve({ action: "proceed", items });
      return { answered: true, choice, applied: [], remaining: items, openFiles: false };
    }

    // "bring_up_to_date": run clean splits for this chat, then re-check turn-runnable definitions that remain.
    const applied = await this.#d.splitClean(user, chat);
    const remaining = turnRunnableWholeFiles(await this.#d.definitionsOf(user, chat), runnableOptions);
    await deleteKv(this.#d.writes, user, waitKey);
    this.#d.notify?.(chat, false);
    if (remaining.length === 0) {
      pending?.resolve({ action: "proceed", items: [] });
      return { answered: true, choice, applied, remaining: [], openFiles: false };
    }
    pending?.resolve({ action: "open_files", items: remaining });
    return { answered: true, choice, applied, remaining, openFiles: true };
  }
}

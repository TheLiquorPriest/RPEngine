// What the panels read beside the chat's state (plan §14, PlanChatUI-P1 item 5, PlanChatUI-P4 item 1), each from RPE's own
// records: the HUD's meter (this turn's calls, tokens, wall time and lore lookups, with the average and 95th percentile over the
// chat's last turns, from the `usage` rows of its runs), the decisions under the replies (each question a lane set to Confirm
// waits on, from the `approval` table, and the cards and chips the earlier engine kept for a carried turn on the path, from the
// `chip` table), each newest reply's clock (its turn's story time), and his changes made while a turn runs, marked pending until
// that run ends (R-22). Reads only.

import type { Database } from "bun:sqlite";
import { calendarOf, formatClock, placeOffset } from "../engine/calendar";
import { isRecord } from "../shared/json";
import { CARRY_REPORT_CHIP, type CallMeterView, type Chip, IMPROVISED_CHIP, NEXT_MESSAGE_CHIP, OBJECTION_CHIP, type PendingMark, PLAYED_FOR_CHIP, UNDERSTUDY_CHIP, UNDERSTUDY_VALUE_WORDS, understudyFirstKvKey, WHOLE_FILES_CHIP, wholeFilesKvKey } from "../shared/state-view";
import { sortWholeFileNames } from "../shared/moves";
import type { WorldDoc } from "../shared/world";
import type { UserStore } from "../store";

type Measure = CallMeterView["turn"];

/** The value at the 95th percentile of `values`, by nearest rank. */
function p95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

/**
 * The HUD's meter: the chat's newest turn that spent anything (its runs summed: calls, tokens sent and written, wall time from start
 * to end, lore searches and reads), with the average and 95th percentile over its last `turns` such turns; null before any. A run's
 * `input` already holds the tokens read from and written to the provider's cache (RPH's `Usage`), so they are not added again.
 */
export function meterOf(db: Database, user: string, chat: string, turns: number): CallMeterView | null {
  const rows = db
    .query<Measure, [string, string, number]>(
      `SELECT SUM(u.calls) AS calls, SUM(u.input + u.output) AS tokens,
         SUM(MAX(0, COALESCE(r.ended, u.at) - COALESCE(r.started, r.received, u.at))) AS ms, SUM(u.lore_searches + u.lore_reads) AS lookups
       FROM usage u LEFT JOIN turn_run r ON r.user = u.user AND r.id = u.run
       WHERE u.user = ?1 AND u.chat = ?2 GROUP BY u.turn ORDER BY MAX(u.at) DESC LIMIT ?3`,
    )
    .all(user, chat, turns);
  const newest = rows[0];
  if (newest === undefined) return null;
  const of = (pick: (m: Measure) => number): number[] => rows.map(pick);
  const keys = ["calls", "tokens", "ms", "lookups"] as const;
  const average = Object.fromEntries(keys.map((k) => [k, Math.round(of((m) => m[k]).reduce((a, b) => a + b, 0) / rows.length)])) as Measure;
  const high = Object.fromEntries(keys.map((k) => [k, p95(of((m) => m[k]))])) as Measure;
  return { turn: { calls: newest.calls, tokens: newest.tokens, ms: newest.ms, lookups: newest.lookups }, average, p95: high };
}

/** A carried chip as the earlier engine kept it, when it holds what a chip shows; null for anything else (a tool approved for the chat). */
function carriedChip(data: unknown): Chip | null {
  if (!isRecord(data) || typeof data.kind !== "string" || typeof data.messageId !== "string" || typeof data.label !== "string") return null;
  return data as unknown as Chip;
}

/** Pending next-message gate state projected into a chip under the last reply (4.01-tasks §5.1). */
export interface NextMessageChipState {
  id: string;
  state: "asking" | "waiting";
  owed: readonly string[];
  behind: number;
  turns: readonly string[];
}

/**
 * The chips under the chat's replies on its path, for the swipe shown: each question a lane set to Confirm waits on (Go ahead or
 * No, under the reply of its turn, else the path's last message while that turn has none), any pending next-message gate while
 * an earlier turn is still being recorded, and the chips and cards the earlier engine kept for a carried turn on the path, as
 * records: the engine that would have answered them is gone, so they ask nothing.
 */
export function chipsOf(db: Database, s: UserStore, user: string, chat: string, nextMessage: NextMessageChipState | null = null): Chip[] {
  if (s.chat(chat) === null) return [];
  let path: ReturnType<UserStore["path"]> | undefined;
  const entries = () => path ??= s.path(chat);
  const last = () => entries().at(-1)?.message ?? "";
  const indexed = s.projections.isCurrent(chat);
  const onPath = (turn: string) => indexed
    ? !!db.query("SELECT 1 FROM store_proj_turn WHERE user=? AND chat=? AND turn=? AND message IS NOT NULL").get(user, chat, turn)
    : entries().some(e => e.turn === turn);
  const out: Chip[] = [];
  // Active turn blockers render first so they are never buried behind passive notices or carried chips.
  // First-message whole-file definition question (`4.01-tasks.md` §5.1 line 597, `4.01-crossing.md` §2.6):
  // names people's definitions (`character`, `ensemble`) first.
  const hasKv = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
  if (hasKv) {
    const wfRow = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ?1 AND key = ?2").get(user, wholeFilesKvKey("waiting", chat));
    if (wfRow !== null) {
      try {
        const parsed: unknown = JSON.parse(wfRow.value);
        if (isRecord(parsed) && Array.isArray(parsed.names) && parsed.names.length > 0) {
          const names = sortWholeFileNames(parsed.names.filter((n): n is string => typeof n === "string"));
          out.push({
            id: `${WHOLE_FILES_CHIP}${chat}`,
            kind: "confirm",
            messageId: last(),
            label: `Some agents still run on files from an earlier build: ${names.join(", ")}.`,
            detail: "Played as they are, this turn is not this build's. Those agents work as they did, and the lanes that are new do not stand in this chat.",
            actions: [
              { id: "bring_up_to_date", label: "Bring the files up to date", style: "primary" },
              { id: "play_as_is", label: "Play as they are" },
            ],
            expires: "never",
          });
        }
      } catch {
        // Malformed waiting entry ignored.
      }
    }
  }
  const carried = db.query<{ id: string; turn: string; data: string }, [string, string]>("SELECT id, turn, data FROM chip WHERE user = ?1 AND chat = ?2 AND source = 'import' AND turn IS NOT NULL ORDER BY at, id").all(user, chat);
  for (const row of carried) {
    if (!onPath(row.turn)) continue;
    const chip = carriedChip(JSON.parse(row.data));
    // A carried review card and Keep report are shown where RPE keeps them (the turn's card, the Migration page), not under the reply.
    if (chip === null || chip.kind === "keep_report" || chip.kind === "review") continue;
    out.push({ ...chip, id: row.id, actions: [], expires: "never" });
  }
  const waiting = db
    .query<{ id: string; turn: string | null; tool: string; lane: string }, [string, string]>("SELECT id, turn, tool, lane FROM approval WHERE user = ?1 AND chat = ?2 AND state = 'waiting' ORDER BY asked, id")
    .all(user, chat);
  for (const q of waiting) {
    const message = (q.turn === null ? null : s.turn(q.turn)?.message) ?? last();
    out.push({
      id: `approval:${q.id}`,
      kind: "confirm",
      messageId: message,
      label: q.tool,
      detail: q.lane,
      actions: [
        { id: "go", label: "Go ahead", style: "primary" },
        { id: "no", label: "No", style: "danger" },
      ],
      expires: "next_send",
      ...(q.turn === null ? {} : { turns: [q.turn] }),
    });
  }
  // Carry report chip (`4.01-tasks.md` §5.1 line 598) when install carry left unseen diffs for this chat or globally.
  const hasCarry = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'tree_carry_report'").get()?.n === 1;
  if (hasCarry) {
    const reports = db
      .query<{ agent: string; scenario: string; key: string; before_json: string; now_json: string }, [string, string]>(
        "SELECT agent, scenario, key, before_json, now_json FROM tree_carry_report WHERE user = ?1 AND seen = 0 AND (chat IS NULL OR chat = ?2) ORDER BY id",
      )
      .all(user, chat);
    const diffLines: string[] = [];
    for (const r of reports) {
      const formatVal = (raw: string): string => {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed === null || parsed === undefined) return "none";
          return typeof parsed === "string" ? parsed : JSON.stringify(parsed);
        } catch {
          return raw;
        }
      };
      diffLines.push(`${r.agent}, ${r.scenario}: ${r.key} was ${formatVal(r.before_json)} and is now ${formatVal(r.now_json)}.`);
    }
    if (diffLines.length > 0) {
      out.push({
        id: `${CARRY_REPORT_CHIP}${chat}`,
        kind: "confirm",
        messageId: last(),
        label: `The update moved your settings for each agent into that agent's own files. ${diffLines.length} did not come out the same.`,
        detail: diffLines.join("\n"),
        actions: [{ id: "open_agents", label: "Open the Agents page", style: "primary" }],
        expires: "never",
      });
    }
  }
  if (nextMessage !== null) {
    const what = nextMessage.owed.join(", ");
    const repliesWord = nextMessage.behind === 1 ? "reply" : "replies";
    if (nextMessage.state === "asking") {
      out.push({
        id: `${NEXT_MESSAGE_CHIP}${nextMessage.id}`,
        kind: "next_message",
        messageId: last(),
        label: "The last turn is still being recorded.",
        detail: `Still owed: ${what}. The record is ${nextMessage.behind} ${repliesWord} behind.`,
        actions: [
          { id: "wait", label: "Wait", style: "primary" },
          { id: "go on", label: "Go on" },
        ],
        expires: "next_send",
        ...(nextMessage.turns.length > 0 ? { turns: [...nextMessage.turns] } : {}),
      });
    } else {
      out.push({
        id: `${NEXT_MESSAGE_CHIP}${nextMessage.id}`,
        kind: "next_message",
        messageId: last(),
        label: `Holding your message until the last turn is recorded. Still owed: ${what}.`,
        actions: [{ id: "go on", label: "Go on" }],
        expires: "next_send",
        ...(nextMessage.turns.length > 0 ? { turns: [...nextMessage.turns] } : {}),
      });
    }
  }
  // Non-blocking chips for improvised writes whose box is `asked` (`4.01-tasks.md` §4.67 (c), §5.1).
  const hasMeta = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'turn_ledger_meta'").get()?.n === 1;
  if (hasMeta) {
    const open = new Set<string>();
    for (const r of db.query<{ id: string }, [string, string]>("SELECT id FROM turn WHERE user = ?1 AND chat = ?2 AND status = 'open'").all(user, chat)) {
      open.add(r.id);
    }
    const impRows = db
      .query<{ turn: string; value: string }, [string, string]>(
        "SELECT turn, value FROM turn_ledger_meta WHERE user = ?1 AND kind = 'improvised' AND extra = ?2 ORDER BY rowid",
      )
      .all(user, chat);
    for (const row of impRows) {
      if (row.turn !== "" && !open.has(row.turn) && !onPath(row.turn)) continue;
      try {
        const parsed: unknown = JSON.parse(row.value);
        if (!isRecord(parsed)) continue;
        if (parsed.status !== "open" || parsed.box !== "asked") continue;
        const id = typeof parsed.id === "number" ? parsed.id : null;
        const who = typeof parsed.who === "string" ? parsed.who : "";
        const what = typeof parsed.what === "string" ? parsed.what : "";
        if (id === null || who === "" || what === "") continue;
        const near = typeof parsed.near === "string" && parsed.near.trim() !== "" ? parsed.near.trim() : null;
        const turnId = typeof parsed.turn === "string" ? parsed.turn : row.turn;
        const message = (turnId !== "" ? s.turn(turnId)?.message : null) ?? last();
        out.push({
          id: `${IMPROVISED_CHIP}${turnId}:${id}`,
          kind: "improvised_ask",
          messageId: message,
          label: `${who} made this up: ${what}.`,
          ...(near !== null ? { detail: `Near it: ${near}.` } : {}),
          actions: [
            { id: "accept", label: "Accept", style: "primary" },
            { id: "mend", label: "Mend", input: { type: "text", label: "Mend", value: what } },
            { id: "strike", label: "Strike", style: "danger" },
          ],
          expires: "never",
          ...(turnId !== "" ? { turns: [turnId] } : {}),
        });
      } catch {
        // Malformed improvised metadata ignored.
      }
    }
    // Objections where `cast.objections` is `ask` (`4.01-tasks.md` §4.73 (d), §5.1 line 600).
    const objRows = db
      .query<{ turn: string; key: string; value: string }, [string, string]>(
        "SELECT turn, key, value FROM turn_ledger_meta WHERE user = ?1 AND kind = 'objection' AND extra = ?2 ORDER BY rowid",
      )
      .all(user, chat);
    for (const row of objRows) {
      if (row.turn !== "" && !open.has(row.turn) && !onPath(row.turn)) continue;
      try {
        const parsed: unknown = JSON.parse(row.value);
        if (!isRecord(parsed)) continue;
        if (parsed.status !== "open" || parsed.mode !== "ask") continue;
        const id = typeof parsed.id === "string" && parsed.id !== "" ? parsed.id : row.key;
        const who = typeof parsed.who === "string" ? parsed.who : "";
        const words = typeof parsed.words === "string" ? parsed.words : "";
        if (id === "" || who === "" || words === "") continue;
        const turnId = typeof parsed.turn === "string" ? parsed.turn : row.turn;
        const message = (turnId !== "" ? s.turn(turnId)?.message : null) ?? last();
        out.push({
          id: `${OBJECTION_CHIP}${turnId}:${id}`,
          kind: "objection_ask",
          messageId: message,
          label: `${who} says that what was told of them is not what they would have done: ${words.replace(/\.+$/, "")}.`,
          actions: [
            { id: "keep", label: "Keep it as theirs", style: "primary" },
            { id: "revise", label: "Have that part written again" },
          ],
          expires: "never",
          ...(turnId !== "" ? { turns: [turnId] } : {}),
        });
      } catch {
        // Malformed objection metadata ignored.
      }
    }
    // Quiet reply mark for what the understudy played for the user's character (`4.01-tasks.md` §4.73 (c)).
    const hasLedger = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'turn_ledger'").get()?.n === 1;
    const playedForRows = hasLedger
      ? db
          .query<{ turn: string; key: string; value: string }, [string, string]>(
            "SELECT m.turn, m.key, m.value FROM turn_ledger_meta m JOIN turn_ledger l ON l.user = m.user AND l.turn = m.turn WHERE m.user = ?1 AND l.chat = ?2 AND m.kind = 'played_for_user' ORDER BY m.rowid",
          )
          .all(user, chat)
      : [];
    for (const row of playedForRows) {
      if (!onPath(row.turn) || row.value.trim() === "") continue;
      const message = s.turn(row.turn)?.message ?? last();
      out.push({
        id: `${PLAYED_FOR_CHIP}${row.turn}:${row.key}`,
        kind: "played_for_user",
        messageId: message,
        label: `Played for your character: ${row.value.trim()}`,
        actions: [],
        expires: "never",
        turns: [row.turn],
      });
    }
  }
  // First-turn understudy notice chip (`4.01-tasks.md` §4.73 (a), §5.1 line 601).
  if (hasKv) {
    const usRow = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ?1 AND key = ?2").get(user, understudyFirstKvKey(chat));
    if (usRow !== null) {
      try {
        const parsed: unknown = JSON.parse(usRow.value);
        if (isRecord(parsed) && parsed.seen !== true) {
          const val = parsed.value;
          if (val === "off" || val === "mind" || val === "spirit" || val === "free") {
            const turnId = typeof parsed.turn === "string" ? parsed.turn : "";
            const message = (turnId !== "" ? s.turn(turnId)?.message : null) ?? last();
            out.push({
              id: `${UNDERSTUDY_CHIP}${chat}`,
              kind: "understudy_notice",
              messageId: message,
              label: `Your character has an understudy, set to ${val}.`,
              detail: `${UNDERSTUDY_VALUE_WORDS[val]} Change it in Settings, under Story and characters.`,
              actions: [{ id: "dismiss", label: "Got it" }],
              expires: "next_send",
              ...(turnId !== "" ? { turns: [turnId] } : {}),
            });
          }
        }
      } catch {
        // Malformed understudy notice ignored.
      }
    }
  }
  return out;
}

/** The world's date and time at the end of each of the newest `most` replies' turns on the path, local to where his character is now (`place`). */
export function replyClocks(s: UserStore, chat: string, world: WorldDoc, place: string | null, most: number): Record<string, string> {
  const cal = calendarOf(world);
  const out: Record<string, string> = {};
  const count = Math.max(1, most);
  const replies = s.projections.clocks(chat, count) ?? s.path(chat).filter(e => !e.user && e.turn !== null)
    .slice(-count).map(e => ({ message: e.message, minutes: s.turn(e.turn!)?.storyTime ?? null }));
  for (const { message, minutes } of replies) {
    if (minutes !== null) out[message] = formatClock(cal, minutes, placeOffset(world, minutes, place));
  }
  return out;
}

/** His changes made since the running turn of the chat began, marked pending until it ends; none while no turn runs. */
export function pendingOf(db: Database, s: UserStore, user: string, chat: string): PendingMark[] {
  const running = db.query<{ received: number }, [string, string]>("SELECT received FROM turn_run WHERE user = ?1 AND chat = ?2 AND ended IS NULL ORDER BY received DESC LIMIT 1").get(user, chat);
  if (running === null) return [];
  return s.ownerChanges(chat).some((c) => c.source === "player" && c.created >= running.received) ? [{ panel: "*", entity: null }] : [];
}

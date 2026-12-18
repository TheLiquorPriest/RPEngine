// PLAN §3. Work owed by a released reply stays tied to the selected swipe.
import type { TurnLedgerDeps } from "../ledger";
import type { LedgerOwedItem } from "../../shared/api";
import { traceKey } from "../usage";
import { isRecord } from "../../shared/json";
import { FINANCE_EVENTS } from "../../shared/finance";
import type { ChangeRow } from "../../store";

export function postingEvidence(change: ChangeRow) {
  const v = change.value;
  if (change.op === "post" && isRecord(v) && Array.isArray(v.lines)) return { group: v.group, lines: v.lines, memo: v.memo };
  if (change.op !== FINANCE_EVENTS.txn || !isRecord(v) || !isRecord(v.data)) return undefined;
  const { payer, counterparty, kind, status, settles, unpaid, move, memo } = v.data;
  return { group: v.group, payer, counterparty, kind, status, settles, unpaid, move, memo };
}
export interface PieceRow {
  trace_scope?: string;
  turn: string;
  id: string;
  run: string;
  agent: string;
  definition: string;
  key: string | null;
  plays: string | null;
  operation: string | null;
  purpose: string | null;
  job: string | null;
  owed: number;
  woken_by: string | null;
  window: string | null;
  state: string;
  waiting_on: string;
  started: number;
  ended: number | null;
  error: string | null;
  listed_turns: string | null;
}
interface OwedDbRow {
  turn: string;
  chat: string;
  item: string;
  lane: string;
  person: string | null;
  created: number;
}
interface OwedCloseDbRow {
  turn: string;
  item: string;
  closing_turn: string;
  closing_piece: string;
  closing_run: string;
  closing_agent: string;
  at: number;
}
export function parseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
function laneOfPiece(piece: Pick<PieceRow, "definition" | "key" | "operation">): "keeper" | "clerk" | "director" | "author" | null {
  const name = piece.key ?? piece.definition;
  if (name === "keeper" || piece.definition === "keeper") return "keeper";
  if (name === "clerk" || piece.definition === "clerk") return "clerk";
  if (name === "director" || piece.definition === "director") return "director";
  if (name === "author" || piece.definition === "author" || piece.operation === "lead") return "author";
  return null;
}
export function normalizeOwedLane(raw: string): "keeper" | "clerk" | "director" | null {
  const clean = raw.trim().toLowerCase().replace(/^@/, "");
  if (clean === "story" || clean === "keeper" || clean === "cast") return "keeper";
  if (clean === "engine" || clean === "clerk") return "clerk";
  if (clean === "roleplay" || clean === "offstage" || clean === "director") return "director";
  return null;
}
const HEAD_LANES = ["keeper","clerk","director"] as const;

export class OwedWork {
  constructor(protected readonly d: TurnLedgerDeps) {}
  readonly #leftTurns = new Set<string>();
  turnLeft(user: string, _chat: string, turn: string): void {
    this.#leftTurns.add(`${user}\0${turn}`);
  }
  #closingTurnStands(user: string, chat: string, ownerTurn: string, closingTurn: string, onPath: ReadonlySet<string>): boolean {
    if (this.#leftTurns.has(`${user}\0${closingTurn}`)) return false;
    const u = this.d.store.user(user);
    const row = u.turn(closingTurn);
    if (row !== null && row.status === "dropped") return false;
    // A closure by a piece of the turn itself stands while this turn itself hasn't been dropped.
    if (closingTurn === ownerTurn) return true;
    // A closure by a later turn stands iff that later turn is on the chat's current path (or still open/running before being tied).
    if (onPath.has(closingTurn)) return true;
    if (row !== null && row.status === "open" && this.d.runs.running(user, closingTurn) !== undefined) return true;
    return false;
  }


  protected obligations(user:string,chat:string,turn:string,started:Set<string>):LedgerOwedItem[] {
    const {db,store} = this.d;
    const items = db.query<OwedDbRow,string[]>(
      "SELECT item,lane,person FROM turn_ledger_owed WHERE user=? AND turn=? ORDER BY rowid").all(user,turn);
    if (!items.length) return [];
    const closes = db.query<OwedCloseDbRow,string[]>(
      "SELECT * FROM turn_ledger_owed_close WHERE user=? AND turn=? ORDER BY at DESC").all(user,turn);
    const u = store.user(user), path = new Set(closes.length ? u.path(chat).flatMap(p => p.turn ?? []) : []);
    const byItem = Map.groupBy(closes,c => c.item);
    return items.map(({item,lane,person}) => {
      const valid = item.startsWith("landed:") && !path.has(turn) && u.turn(turn)?.status !== "open" ? undefined
        : byItem.get(item)?.find(c => this.#closingTurnStands(user,chat,turn,c.closing_turn,path));
      const closedBy = valid ? { piece:valid.closing_piece,run:valid.closing_run,agent:valid.closing_agent,turn:valid.closing_turn,at:valid.at } : null;
      return {item,lane,person,closedBy,status:closedBy ? "closed" : started.has(item) || started.has(lane) ? "begun" : "open"};
    });
  }
  untoldOwedLanes(user: string, chat: string, turn: string, partition?: string): string[] {
    const filter = traceKey(this.d.db, partition);
    const header = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (header === null || header.released_at === null) return [];
    const releasedAt = header.released_at;
    const openHeadLanes = new Set(this.obligations(user,chat,turn,new Set()).filter(o => !o.closedBy).map(o => o.lane));
    const toldLanes = new Set<string>();
    const metaRows = this.d.db.query<{ key: string; value: string }, [string, string]>("SELECT key, value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'owed_begun'").all(user, turn);
    for (const m of metaRows) {
      const at = Number(m.value);
      if (!Number.isNaN(at) && at >= releasedAt) toldLanes.add(m.key);
    }
    const pieceRows = this.d.db
      .query<Pick<PieceRow, "definition" | "key" | "operation" | "started">, (string | number)[]>(
        "SELECT definition, key, operation, started FROM turn_ledger_piece WHERE user = ? AND turn = ? AND (owed = 1 OR purpose = 'owed') AND started >= ?" + filter.where,
      )
      .all(user, turn, releasedAt, ...filter.args);
    for (const p of pieceRows) {
      const lane = laneOfPiece(p);
      if (lane !== null) toldLanes.add(lane);
    }
    return HEAD_LANES.filter((lane) => openHeadLanes.has(lane) && !toldLanes.has(lane));
  }
  #activeTurnsOnPath(user: string, chat: string, includeTurn?: string, excludeTurn?: string): { turns: string[]; onPath: Set<string> } {
    const u = this.d.store.user(user);
    const pathTurns = u.chat(chat) === null ? [] : u.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn]));
    const onPath = new Set(pathTurns);
    const ordered = [...pathTurns];
    if (includeTurn !== undefined && !onPath.has(includeTurn) && !this.#leftTurns.has(`${user}\0${includeTurn}`)) {
      const row = u.turn(includeTurn);
      const header = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, includeTurn);
      if ((row === null || row.status !== "dropped") && header !== null && header.released_at !== null) {
        ordered.push(includeTurn);
        onPath.add(includeTurn);
      }
    }
    if (includeTurn === undefined) {
      const releasedOpen = this.d.db
        .query<{ turn: string }, [string, string]>("SELECT l.turn FROM turn_ledger l JOIN turn t ON t.user=l.user AND t.id=l.turn WHERE l.user=? AND l.chat=? AND l.released_at IS NOT NULL AND t.status='open' ORDER BY l.created,l.rowid")
        .all(user, chat);
      for (const r of releasedOpen) {
        if (onPath.has(r.turn) || this.#leftTurns.has(`${user}\0${r.turn}`)) continue;
        ordered.push(r.turn);
        onPath.add(r.turn);
      }
    }
    const filtered = excludeTurn === undefined ? ordered : ordered.filter((t) => t !== excludeTurn);
    return { turns: filtered, onPath };
  }
  owedTurnsForLane(user: string, chat: string, rawLane: string, upToTurn?: string): { turn: string; items: { item: string; person: string | null }[] }[] {
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return [];
    const { turns: allTurns, onPath } = this.#activeTurnsOnPath(user, chat, upToTurn);
    if (allTurns.length === 0) return [];
    const cut = upToTurn === undefined ? -1 : allTurns.indexOf(upToTurn);
    const candidateTurns = cut >= 0 ? allTurns.slice(0, cut + 1) : allTurns;
    if (candidateTurns.length === 0) return [];
    const open = this.#open(user,chat,candidateTurns,onPath).filter(o => o.lane === lane);
    return [...Map.groupBy(open,o => o.turn)].map(([turn,items]) => ({ turn,items:items.map(({item,person}) => ({item,person})) }));
  }
  begunSummaryFor(user: string, turn: string, rawLane: string, partition?: string): string | null {
    const filter = traceKey(this.d.db, partition);
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return null;
    const parts: string[] = [];
    const metaRows = this.d.db
      .query<{ key: string; value: string }, [string, string]>("SELECT key, value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'owed_delivery_begun'")
      .all(user, turn);
    for (const m of metaRows) {
      if (m.key === lane || m.key.startsWith(`${lane}:`) || (lane === "clerk" && (m.key === "engine" || m.key.startsWith("promise:"))) || (lane === "keeper" && (m.key === "story" || m.key === "cast"))) {
        parts.push(m.value !== "begun" ? m.value : m.key);
      }
    }
    const pieceRows = this.d.db
      .query<Pick<PieceRow, "turn" | "definition" | "key" | "operation" | "job" | "state" | "listed_turns">, string[]>(
        `SELECT turn, definition, key, operation, job, state, listed_turns
         FROM turn_ledger_piece
         WHERE user = ? AND (owed = 1 OR purpose = 'owed') AND state IN ('stopped', 'failed')
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = (SELECT chat FROM turn_ledger WHERE user = ? AND turn = ?))${filter.where}`,
      )
      .all(user, user, user, turn, ...filter.args);
    type BegunJob = { listedTurns: string[]; replies?: Map<string, string>; unallocated?: object[] };
    const jobsByTurn = new Map<string, Map<string, BegunJob>>();
    for (const p of pieceRows) {
      if (laneOfPiece(p) !== lane || p.job === null) continue;
      const listedTurns = parseJson<string[]>(p.listed_turns, []);
      if (listedTurns.length === 0 ? p.turn !== turn : !listedTurns.includes(turn)) continue;
      let jobs = jobsByTurn.get(p.turn);
      if (jobs === undefined) jobsByTurn.set(p.turn, jobs = new Map());
      jobs.set(p.job, { listedTurns });
    }
    if (jobsByTurn.size === 0) return parts.length > 0 ? parts.join("; ") : null;
    const u = this.d.store.user(user);
    const owner = u.turn(turn);
    if (owner === null || owner.status === "dropped" || this.#leftTurns.has(`${user}\0${turn}`)) return null;
    let path: Set<string> | undefined;
    for (const [writerTurn, jobs] of jobsByTurn) {
      if (writerTurn !== turn) {
        path ??= this.#activeTurnsOnPath(user, owner.chat, turn).onPath;
        if (!this.#closingTurnStands(user, owner.chat, turn, writerTurn, path)) continue;
      }
      for (const c of u.changes(writerTurn)) {
        if (c.op === "cast.observe") continue;
        if (!c.applied || c.job === null) continue;
        const job = jobs.get(c.job);
        if (job === undefined) continue;
        if ((lane === "keeper" && c.lane !== "story") || (lane === "clerk" && c.lane !== "engine")) continue;
        const message = isRecord(c.cite) && typeof c.cite.message === "string" ? c.cite.message : undefined;
        if (lane === "clerk") {
          if (message !== undefined && job.replies === undefined) {
            job.replies = new Map();
            for (const id of job.listedTurns) {
              const saved = id === turn ? owner.message : u.turn(id)?.message;
              if (saved) job.replies.set(saved, id);
            }
          }
          const reply = message === undefined ? undefined : job.replies?.get(message);
          if (reply !== undefined && reply !== turn) continue;
          const entry = { change: c.id, op: c.op, message, ...postingEvidence(c) };
          if (reply === undefined) (job.unallocated ??= []).push(entry);
          else parts.push(JSON.stringify({ job: c.job, writerTurn, reply, ...entry }));
          continue;
        }
        const detail = lane === "keeper" && isRecord(c.value) ? { part: c.value.part, item: c.value.item } : undefined;
        parts.push(JSON.stringify({ turn: writerTurn, job: c.job, change: c.id, op: c.op, message, ...detail }));
      }
      for (const [job, { listedTurns, unallocated }] of jobs) {
        if (unallocated) parts.push(JSON.stringify({ job, writerTurn, listedTurns, unallocated }));
      }
    }
    return parts.length > 0 ? parts.join("; ") : null;
  }
  owedOnPath(user: string, chat: string, excludeTurn?: string): { turn: string; lane: string; item: string; person: string | null; behind: number }[] {
    const { turns: earlier, onPath } = this.#activeTurnsOnPath(user, chat, undefined, excludeTurn);
    const open = this.#open(user,chat,earlier,onPath);
    const counts = new Map([...Map.groupBy(open,o => o.lane)].map(([lane,rows]) => [lane,new Set(rows.map(o => o.turn)).size]));
    return open.map(o => ({ ...o,behind:counts.get(o.lane)! }));
  }
  #open(user:string, chat:string, turns:string[], onPath:Set<string>) {
    if (!turns.length) return [];
    const ids = JSON.stringify(turns);
    const items = this.d.db.query<Pick<OwedDbRow,"turn"|"item"|"person"|"lane">,string[]>(
      "SELECT turn,item,person,lane FROM turn_ledger_owed WHERE user=? AND turn IN (SELECT value FROM json_each(?)) ORDER BY rowid").all(user,ids);
    if (!items.length) return [];
    const closes = this.d.db.query<OwedCloseDbRow,string[]>(
      "SELECT turn,item,closing_turn FROM turn_ledger_owed_close WHERE user=? AND turn IN (SELECT value FROM json_each(?))").all(user,ids);
    const key = (r:{turn:string;item:string}) => JSON.stringify([r.turn,r.item]);
    const closed = new Set(closes.filter(c => this.#closingTurnStands(user,chat,c.turn,c.closing_turn,onPath)).map(key));
    const order = new Map(turns.map((turn,i) => [turn,i]));
    return items.filter(o => !closed.has(key(o))).sort((a,b) => order.get(a.turn)!-order.get(b.turn)!);
  }
}

// PLAN §3. Work owed by a released reply stays tied to the selected swipe.
import type { TurnLedgerDeps } from "../ledger";
import type { LedgerLandedOtherwise, LedgerNameEntry, LedgerOwedItem } from "../../shared/api";
import { fieldsOf, sliceOf } from "../../cast/fold";
import { landedItem } from "../../cast/perceive";
import { traceKey } from "../usage";
import { isRecord } from "../../shared/json";
import { FINANCE_EVENTS } from "../../shared/finance";
import { pgTextArray } from "../../store/pg-sql";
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
  private async turnStatuses(user: string, ids: Iterable<string>) {
    const turns = [...new Set(ids)];
    const rows = turns.length ? await this.d.db.all<{ id: string; status: string }>(
      `SELECT id, status FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify(turns)]) : [];
    return new Map(rows.map(row => [row.id, row.status]));
  }

  private closingTurnStands(user: string, statuses: ReadonlyMap<string, string>, ownerTurn: string, closingTurn: string, onPath: ReadonlySet<string>) {
    if (this.#leftTurns.has(`${user}\0${closingTurn}`) || statuses.get(closingTurn) === "dropped") return false;
    // A closure by a piece of the turn itself stands while this turn itself hasn't been dropped.
    if (closingTurn === ownerTurn) return true;
    // A closure by a later turn stands iff that later turn is on the chat's current path (or still open/running before being tied).
    if (onPath.has(closingTurn)) return true;
    if (statuses.get(closingTurn) === "open" && this.d.runs.running(user, closingTurn) !== undefined) return true;
    return false;
  }

  protected async obligations(user: string, chat: string, turn: string, started: Set<string>): Promise<LedgerOwedItem[]> {
    const { db, store } = this.d;
    const items = await db.all<OwedDbRow>(
      'SELECT item, lane, person FROM turn_ledger_owed WHERE "user" = $1 AND turn = $2 ORDER BY created, item',
      [user, turn],
    );
    if (!items.length) return [];
    const closes = await db.all<OwedCloseDbRow>(
      'SELECT * FROM turn_ledger_owed_close WHERE "user" = $1 AND turn = $2 ORDER BY at DESC',
      [user, turn],
    );
    const u = store.user(user);
    const path = new Set(closes.length ? (await u.path(chat)).flatMap((p) => p.turn ?? []) : []);
    const byItem = Map.groupBy(closes, (c) => c.item);
    const out: LedgerOwedItem[] = [];
    const statuses = await this.turnStatuses(user, [turn, ...closes.map(c => c.closing_turn)]);
    for (const { item, lane, person } of items) {
      let valid: OwedCloseDbRow | undefined;
      if (!(item.startsWith("landed:") && !path.has(turn) && statuses.get(turn) !== "open")) {
        for (const c of byItem.get(item) ?? []) {
          if (this.closingTurnStands(user, statuses, turn, c.closing_turn, path)) {
            valid = c;
            break;
          }
        }
      }
      const closedBy = valid ? { piece: valid.closing_piece, run: valid.closing_run, agent: valid.closing_agent, turn: valid.closing_turn, at: valid.at } : null;
      out.push({ item, lane, person, closedBy, status: closedBy ? "closed" : started.has(item) || started.has(lane) ? "begun" : "open" });
    }
    return out;
  }
  async untoldOwedLanes(user: string, chat: string, turn: string, partition?: string): Promise<string[]> {
    const filter = traceKey(this.d.db, partition);
    const header = await this.d.db.get<{ released_at: number | null }>('SELECT released_at FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, turn]);
    if (header === null || header.released_at === null) return [];
    const releasedAt = header.released_at;
    const openHeadLanes = new Set((await this.obligations(user, chat, turn, new Set())).filter((o) => !o.closedBy).map((o) => o.lane));
    const toldLanes = new Set<string>();
    const metaRows = await this.d.db.all<{ key: string; value: string }>(
      'SELECT key, value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'owed_begun\'',
      [user, turn],
    );
    for (const m of metaRows) {
      const at = Number(m.value);
      if (!Number.isNaN(at) && at >= releasedAt) toldLanes.add(m.key);
    }
    const pieceRows = await this.d.db.all<Pick<PieceRow, "definition" | "key" | "operation" | "started">>(
      'SELECT definition, key, operation, started FROM turn_ledger_piece WHERE "user" = $1 AND turn = $2 AND (owed = 1 OR purpose = \'owed\') AND started >= $3' + (filter.args.length > 0 ? " AND trace_scope = $4" : ""),
      [user, turn, releasedAt, ...filter.args],
    );
    for (const p of pieceRows) {
      const lane = laneOfPiece(p);
      if (lane !== null) toldLanes.add(lane);
    }
    return HEAD_LANES.filter((lane) => openHeadLanes.has(lane) && !toldLanes.has(lane));
  }
  async #activeTurnsOnPath(user: string, chat: string, includeTurn?: string, excludeTurn?: string): Promise<{ turns: string[]; onPath: Set<string> }> {
    const u = this.d.store.user(user);
    const pathTurns = (await u.chat(chat)) === null ? [] : (await u.path(chat)).flatMap((e) => (e.turn === null ? [] : [e.turn]));
    const onPath = new Set(pathTurns);
    const ordered = [...pathTurns];
    if (includeTurn !== undefined && !onPath.has(includeTurn) && !this.#leftTurns.has(`${user}\0${includeTurn}`)) {
      const row = await u.turn(includeTurn);
      const header = await this.d.db.get<{ released_at: number | null }>('SELECT released_at FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, includeTurn]);
      if ((row === null || row.status !== "dropped") && header !== null && header.released_at !== null) {
        ordered.push(includeTurn);
        onPath.add(includeTurn);
      }
    }
    if (includeTurn === undefined) {
      const releasedOpen = await this.d.db.all<{ turn: string }>(
        'SELECT l.turn FROM turn_ledger l JOIN turn t ON t."user" = l."user" AND t.id = l.turn WHERE l."user" = $1 AND l.chat = $2 AND l.released_at IS NOT NULL AND t.status = \'open\' ORDER BY l.created, l.turn',
        [user, chat],
      );
      for (const r of releasedOpen) {
        if (onPath.has(r.turn) || this.#leftTurns.has(`${user}\0${r.turn}`)) continue;
        ordered.push(r.turn);
        onPath.add(r.turn);
      }
    }
    const filtered = excludeTurn === undefined ? ordered : ordered.filter((t) => t !== excludeTurn);
    return { turns: filtered, onPath };
  }
  async owedTurnsForLane(user: string, chat: string, rawLane: string, upToTurn?: string): Promise<{ turn: string; items: { item: string; person: string | null }[] }[]> {
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return [];
    const { turns: allTurns, onPath } = await this.#activeTurnsOnPath(user, chat, upToTurn);
    if (allTurns.length === 0) return [];
    const cut = upToTurn === undefined ? -1 : allTurns.indexOf(upToTurn);
    const candidateTurns = cut >= 0 ? allTurns.slice(0, cut + 1) : allTurns;
    if (candidateTurns.length === 0) return [];
    const open = (await this.#open(user, chat, candidateTurns, onPath)).filter((o) => o.lane === lane);
    return [...Map.groupBy(open, (o) => o.turn)].map(([turn, items]) => ({ turn, items: items.map(({ item, person }) => ({ item, person })) }));
  }
  async begunSummaryFor(user: string, turn: string, rawLane: string, partition?: string): Promise<string | null> {
    const filter = traceKey(this.d.db, partition);
    const lane = normalizeOwedLane(rawLane);
    if (lane === null) return null;
    const parts: string[] = [];
    const metaRows = await this.d.db.all<{ key: string; value: string }>(
      'SELECT key, value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'owed_delivery_begun\'',
      [user, turn],
    );
    for (const m of metaRows) {
      if (m.key === lane || m.key.startsWith(`${lane}:`) || (lane === "clerk" && (m.key === "engine" || m.key.startsWith("promise:"))) || (lane === "keeper" && (m.key === "story" || m.key === "cast"))) {
        parts.push(m.value !== "begun" ? m.value : m.key);
      }
    }
    const pieceRows = await this.d.db.all<Pick<PieceRow, "turn" | "definition" | "key" | "operation" | "job" | "state" | "listed_turns">>(
      `SELECT turn, definition, key, operation, job, state, listed_turns
       FROM turn_ledger_piece
       WHERE "user" = $1 AND (owed = 1 OR purpose = 'owed') AND state IN ('stopped', 'failed')
         AND turn IN (SELECT turn FROM turn_ledger WHERE "user" = $1 AND chat = (SELECT chat FROM turn_ledger WHERE "user" = $1 AND turn = $2))${filter.args.length > 0 ? " AND trace_scope = $3" : ""}`,
      [user, turn, ...filter.args],
    );
    type BegunJob = { listedTurns: string[]; replies?: Map<string, string>; unallocated?: object[] };
    const jobsByTurn = new Map<string, Map<string, BegunJob>>();
    for (const p of pieceRows) {
      if (laneOfPiece(p) !== lane || p.job === null) continue;
      const listedTurns = parseJson<string[]>(p.listed_turns, []);
      if (listedTurns.length === 0 ? p.turn !== turn : !listedTurns.includes(turn)) continue;
      let jobs = jobsByTurn.get(p.turn);
      if (jobs === undefined) jobsByTurn.set(p.turn, (jobs = new Map()));
      jobs.set(p.job, { listedTurns });
    }
    if (jobsByTurn.size === 0) return parts.length > 0 ? parts.join("; ") : null;
    const u = this.d.store.user(user);
    const owner = await u.turn(turn);
    if (owner === null || owner.status === "dropped" || this.#leftTurns.has(`${user}\0${turn}`)) return null;
    const statuses = await this.turnStatuses(user, jobsByTurn.keys());
    let path: Set<string> | undefined;
    for (const [writerTurn, jobs] of jobsByTurn) {
      if (writerTurn !== turn) {
        path ??= (await this.#activeTurnsOnPath(user, owner.chat, turn)).onPath;
        if (!(this.closingTurnStands(user, statuses, turn, writerTurn, path))) continue;
      }
      for (const c of await u.changes(writerTurn)) {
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
              const saved = id === turn ? owner.message : (await u.turn(id))?.message;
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
  async owedOnPath(user: string, chat: string, excludeTurn?: string): Promise<{ turn: string; lane: string; item: string; person: string | null; behind: number }[]> {
    const { turns: earlier, onPath } = await this.#activeTurnsOnPath(user, chat, undefined, excludeTurn);
    const open = await this.#open(user, chat, earlier, onPath);
    const counts = new Map([...Map.groupBy(open, (o) => o.lane)].map(([lane, rows]) => [lane, new Set(rows.map((o) => o.turn)).size]));
    return open.map((o) => ({ ...o, behind: counts.get(o.lane)! }));
  }
  async #open(user: string, chat: string, turns: string[], onPath: Set<string>) {
    if (!turns.length) return [];
    const ids = JSON.stringify(turns);
    const items = await this.d.db.all<Pick<OwedDbRow, "turn" | "item" | "person" | "lane">>(
      `SELECT turn, item, person, lane FROM turn_ledger_owed WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) ORDER BY created, turn, item`,
      [user, ids],
    );
    if (!items.length) return [];
    const closes = await this.d.db.all<OwedCloseDbRow>(
      `SELECT turn, item, closing_turn FROM turn_ledger_owed_close WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`,
      [user, ids],
    );
    const key = (r: { turn: string; item: string }) => JSON.stringify([r.turn, r.item]);
    const closed = new Set<string>();
    const statuses = await this.turnStatuses(user, closes.map(c => c.closing_turn));
    for (const c of closes) {
      if (this.closingTurnStands(user, statuses, c.turn, c.closing_turn, onPath)) closed.add(key(c));
    }
    const order = new Map(turns.map((turn, i) => [turn, i]));
    return items.filter((o) => !closed.has(key(o))).sort((a, b) => order.get(a.turn)! - order.get(b.turn)!);
  }

  protected async resolveLandedOtherwise(
    user: string,
    chat: string,
    metaRows: readonly { kind: string; key: string; value: string; extra: string | null }[],
    name: (key: string) => LedgerNameEntry,
  ): Promise<LedgerLandedOtherwise[]> {
    const landedOtherwise: LedgerLandedOtherwise[] = [];
    const accounts = new Map<string, { index: number; writer: string; order: number | undefined }>();
    const landed = metaRows.some((m) => m.kind === "landed_otherwise");
    if (!landed) return landedOtherwise;
    const u = this.d.store.user(user);
    const onPath = (await u.chat(chat)) !== null
      ? new Set((await u.path(chat)).flatMap((e) => (e.turn === null ? [] : [e.turn])))
      : new Set<string>();
    const records = metaRows.flatMap(({ kind, value, extra }) => {
      if (kind !== "landed_otherwise") return [];
      const record = parseJson<{ who: string; what: string; writer?: string; target: string; source: string } | null>(value, null);
      return record ? [{ record, extra }] : [];
    });
    const [head, statuses] = await Promise.all([
      u.headState(chat), this.turnStatuses(user, records.flatMap(({ record: r }) => r.writer ? [r.writer, r.target] : [])),
    ]);
    let rank: Map<string, number> | undefined;
    let jobItems: Map<string, Set<string>> | undefined;
    for (const { record, extra } of records) {
      const { who, writer, target, source } = record;
      const characterId = extra ?? name(who).characterId;
      const account: LedgerLandedOtherwise = { who: name(who).displayName, what: record.what, characterId };
      if (typeof writer === "string" && typeof target === "string" && typeof source === "string") {
        if (!onPath.has(target) && statuses.get(target) !== "open") continue;
        if (!(this.closingTurnStands(user, statuses, target, writer, onPath))) continue;
        if (!characterId) continue;
        const item = landedItem(target, source, characterId);
        const folded = onPath.has(writer) ? head : await u.stateAt(writer);
        const rows = sliceOf(folded.state.areas).items[characterId]?.[item]?.rows;
        const delivery = rows?.findLast((r) => r.turn === writer && r.value.landed === true);
        if (!delivery) {
          jobItems ??= new Map();
          let items = jobItems.get(writer);
          if (!items) {
            items = new Set();
            for (const c of await u.changes(writer)) {
              if (c.job === null || !c.applied || c.op !== "cast.write" || !isRecord(c.value)) continue;
              if (typeof c.value.item !== "string" || !isRecord(c.value.value) || c.value.value.landed !== true) continue;
              if (!folded.notApplied.some((miss) => miss.change === c.id)) items.add(c.value.item);
            }
            jobItems.set(writer, items);
          }
          if (!items.has(item)) continue;
        } else if (rows && rows.at(-1) !== delivery) {
          const { fields, dropped } = fieldsOf(rows);
          if (dropped || typeof fields.content !== "string") continue;
          account.what = fields.content;
        }
        const acctKey = JSON.stringify([target, who, source]);
        const prior = accounts.get(acctKey);
        const order = delivery?.s;
        if (prior) {
          if (order === undefined || prior.order === undefined) {
            rank ??= new Map([...onPath].map((id, i) => [id, i]));
            if ((rank.get(prior.writer) ?? rank.size) >= (rank.get(writer) ?? rank.size)) continue;
          } else if (prior.order >= order) continue;
        }
        const index = prior?.index ?? landedOtherwise.length;
        accounts.set(acctKey, { index, writer, order });
        landedOtherwise[index] = account;
      } else {
        landedOtherwise.push(account);
      }
    }
    return landedOtherwise;
  }
}

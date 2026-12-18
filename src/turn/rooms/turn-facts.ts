// PLAN §3. The turn tools record facts at the point of change. The page
// and the next briefing read those same facts, including prior turns.
import type { PgTx } from "../../app";
import type { AgentRef, Scope, SharedWindowView } from "../../shared/host-contracts";
import type { LedgerHour, LedgerMessage, LedgerOwedClosure } from "../../shared/api";
import type { UnderstudyMode } from "../../cast/kit";
import { charactersOf, chatLine } from "../../cast/record";
import { understudyFirstKvKey } from "../../shared/state-view";
import { pgTextArray } from "../../store/pg-sql";
import type { FirstUnderstudyState, StoredObjection } from "../ledger";
import { traceKey } from "../usage";
import { playedUnder } from "../runs";
import { turnSettings } from "../settings";
import { OwedWork, parseJson } from "./owed";

export function parseHoursWindow(windowName: string, view: SharedWindowView | undefined, beatNames?: ReadonlySet<string>): LedgerHour[] {
  if (view == null) return [];
  const parts = [...view.parts].sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out: LedgerHour[] = [];
  for (const part of parts) {
    const isRuling = /^r\d+$/i.test(part.name);
    if (isRuling && (beatNames === undefined || !beatNames.has(part.name))) continue;
    const text = part.versions.at(-1)?.text ?? "";
    const first = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
    if (first !== "") out.push({ beat: part.name, hour: first, window: windowName });
  }
  return out;
}
export function normalizePersonKey(raw: string, definition?: string): string | null {
  const clean = raw.trim().replace(/^@/, "");
  if (clean === "") return null;
  if (clean.startsWith("character:") || clean.startsWith("ensemble:")) return clean;
  if (definition === "ensemble") return `ensemble:${clean}`;
  if (definition === "character") return `character:${clean}`;
  return null;
}
function trimCompact(text: string, max: number) {
  const clean = text.trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1).trimEnd() + "…";
}

export class TurnFacts extends OwedWork {
  readonly #pending = new Set<Promise<unknown>>();
  readonly #partBeats = new Map<string, string[]>();
  readonly #partOrder = new Map<string, string[]>();
  readonly #tellingWriters = new Set<string>();
  readonly #releaseWatermark = new Map<string, { ord: number; at: number }>();
  readonly #carriedFrom = new Map<string, string>();
  #track(p: Promise<unknown>): Promise<unknown> {
    this.#pending.add(p);
    void p.finally(() => this.#pending.delete(p));
    return p;
  }
  #queue(work: (db: PgTx) => Promise<unknown> | unknown, label: string): Promise<void> {
    const p = (this.d.writes.run(work, label))
      .then(() => undefined)
      .catch((error: unknown) => this.d.log.warn(`Turn ledger write failed (${label}).`, { error: error instanceof Error ? error.message : String(error) }));
    this.#track(p);
    return p;
  }
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }
  async beginTurn(db: PgTx, info: { user: string; turn: string; chat: string; session: string; message: LedgerMessage; understudy?: UnderstudyMode }): Promise<void> {
    await db.run(
      `INSERT INTO turn_ledger ("user", turn, chat, session, message, released_at, created)
       VALUES ($1, $2, $3, $4, $5, NULL, $6)
       ON CONFLICT ("user", turn) DO UPDATE SET session = EXCLUDED.session, message = EXCLUDED.message`,
      [info.user, info.turn, info.chat, info.session, JSON.stringify(info.message), info.message.received],
    );
    if (info.understudy !== undefined) {
      await this.ensureFirstUnderstudyTurnSync(db, info.user, info.chat, info.turn, info.understudy, info.message.received);
    }
  }
  async updateMessage(db: PgTx, user: string, turn: string, patch: Partial<LedgerMessage>): Promise<void> {
    const row = await db.get<{ message: string }>('SELECT message FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, turn]);
    if (row === null) return;
    const current = parseJson<LedgerMessage>(row.message, { text: null, id: null, kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: this.d.now() });
    const next: LedgerMessage = { ...current, ...patch };
    await db.run('UPDATE turn_ledger SET message = $1 WHERE "user" = $2 AND turn = $3', [JSON.stringify(next), user, turn]);
  }
  notePartBeats(user: string, turn: string, part: string, beats: readonly string[] | undefined): void {
    if (beats === undefined || beats.length === 0) return;
    const clean = [...new Set(beats.map((b) => b.trim()).filter((b) => b !== ""))];
    if (clean.length === 0) return;
    const turnKey = `${user}\0${turn}`;
    const orderList = this.#partOrder.get(turnKey) ?? [];
    this.#partOrder.set(turnKey, orderList);
    if (!orderList.includes(part)) orderList.push(part);
    this.#partBeats.set(turnKey + "\0" + part, clean);
    void this.#queue(async (db) => {
      const beatsJson = JSON.stringify(clean);
      await db.run('UPDATE turn_ledger_part SET beats = $1 WHERE "user" = $2 AND turn = $3 AND part = $4', [beatsJson, user, turn, part]);
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'part_beats\', $3, $4, $5) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, part, beatsJson, String(orderList.indexOf(part) + 1)],
      );
    }, "updating reply part beats");
  }
  async beatsForPart(user: string, turn: string, part: string): Promise<string[] | null> {
    const live = this.#partBeats.get([user, turn, part].join("\0"));
    if (live) return [...live];
    const rows = await this.d.db.all<{ value: string }>(
      `SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = 'part_beats' AND key = $3
       UNION ALL SELECT beats FROM turn_ledger_part WHERE "user" = $1 AND turn = $2 AND part = $3`,
      [user, turn, part],
    );
    return rows.map((r) => parseJson<string[]>(r.value, [])).find((r) => r.length) ?? null;
  }
  async beatsGivenBefore(user: string, turn: string, part: string): Promise<Set<string>> {
    const seen = new Set<string>();
    const key = user + "\0" + turn;
    for (const other of this.#partOrder.get(key) ?? []) {
      if (other === part) break;
      for (const beat of this.#partBeats.get(key + "\0" + other) ?? []) seen.add(beat);
    }
    const rows = await this.d.db.all<{ beats: string }>(
      `SELECT value AS beats FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = 'part_beats' AND key <> $3
         AND coalesce(cast(extra AS BIGINT), 0) < coalesce((SELECT cast(extra AS BIGINT) FROM turn_ledger_meta
          WHERE "user" = $1 AND turn = $2 AND kind = 'part_beats' AND key = $3), 9223372036854775807)
       UNION ALL SELECT beats FROM turn_ledger_part WHERE "user" = $1 AND turn = $2 AND part <> $3 AND ord <
         coalesce((SELECT ord FROM turn_ledger_part WHERE "user" = $1 AND turn = $2 AND part = $3), 9223372036854775807)`,
      [user, turn, part],
    );
    for (const row of rows) for (const beat of parseJson<string[]>(row.beats, [])) seen.add(beat);
    return seen;
  }
  noteTellingWriter(user: string, turn: string, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): void {
    this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`);
    if (agent.key !== undefined && agent.key !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`);
    if (agent.plays !== undefined && agent.plays !== "") this.#tellingWriters.add(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`);
    if (this.#tellingWriters.size > 1024) {
      const oldest = this.#tellingWriters.keys().next().value;
      if (oldest !== undefined) this.#tellingWriters.delete(oldest);
    }
  }
  async isTellingWriter(user: string, turn: string | undefined, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): Promise<boolean> {
    if (agent.definition === "narrator" || agent.key === "narrator") return true;
    if (turn === undefined) return false;
    if (this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`)) return true;
    if (agent.key !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`)) return true;
    if (agent.plays !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`)) return true;
    const filter = traceKey(this.d.db, partition);
    const row = await this.d.db.get<{ operation: string | null; purpose: string | null }>(
      'SELECT operation, purpose FROM turn_ledger_piece WHERE "user" = $1 AND turn = $2 AND agent = $3' + (filter.args.length > 0 ? " AND trace_scope = $4" : "") + " ORDER BY started DESC LIMIT 1",
      [user, turn, agent.id, ...filter.args],
    );
    if (row !== null && (row.operation === "writer" || row.purpose === "part" || row.purpose === "reply")) return true;
    return false;
  }
  async setBeatHour(user: string, turn: string, beat: string, hour: string): Promise<void> {
    await this.#queue(async (db) => {
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'hour\', $3, $4, NULL) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, beat, hour],
      );
    }, "recording beat hour on ledger");
  }
  async setSpot(user: string, turn: string, kind: "beat" | "table", key: string, spot: string, beat: string | null = null): Promise<void> {
    await this.#queue(async (db) => {
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, `spot:${kind}`, key, spot, beat],
      );
    }, "recording spot on ledger");
  }
  async spotOf(user: string, turn: string, key: string): Promise<string | null> {
    await this.settled();
    const runs = await this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const jsonTurns = JSON.stringify(under);
    const direct = await this.d.db.get<{ kind: string; value: string; extra: string | null }>(
      `SELECT kind, value, extra FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind IN ('spot:table', 'spot:beat') AND key = $3 ORDER BY CASE kind WHEN 'spot:table' THEN 0 ELSE 1 END LIMIT 1`,
      [user, jsonTurns, key],
    );
    if (direct === null) return null;
    if (direct.value.trim() !== "") return direct.value.trim();
    if (direct.kind === "spot:table" && direct.extra !== null && direct.extra.trim() !== "") {
      const viaBeat = await this.d.db.get<{ value: string }>(
        `SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind = 'spot:beat' AND key = $3 LIMIT 1`,
        [user, jsonTurns, direct.extra.trim()],
      );
      if (viaBeat !== null && viaBeat.value.trim() !== "") return viaBeat.value.trim();
    }
    return null;
  }
  async setTableBeat(user: string, turn: string, table: string, beat: string): Promise<void> {
    await this.#queue(async (db) => {
      const existing = await db.get<{ value: string }>(
        'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'spot:table\' AND key = $3',
        [user, turn, table],
      );
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'spot:table\', $3, $4, $5) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, table, existing?.value ?? "", beat],
      );
    }, "recording table beat on ledger");
  }
  async beatHour(user: string, chat: string, session: string, turn: string, beat: string): Promise<string | null> {
    await this.settled();
    const runs = await this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const row = await this.d.db.get<{ value: string }>(
      `SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind = 'hour' AND key = $3`,
      [user, JSON.stringify(under), beat],
    );
    if (row !== null && row.value.trim() !== "") return row.value.trim();
    if (session === "") return null;
    const scope: Scope & { turn: string } = { user, chat, session, turn };
    const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
    const hoursName = settings?.hoursWindow ?? "sandbox";
    const view = await this.d.windows().read(scope, hoursName).catch(() => undefined);
    const found = parseHoursWindow(hoursName, view).find((h) => h.beat === beat);
    return found?.hour ?? null;
  }
  async isOffstagePiece(user: string, turn: string | undefined, agent: AgentRef, partition?: string): Promise<boolean> {
    const filter = traceKey(this.d.db, partition);
    if (agent.job !== undefined) {
      const byJob = await this.d.db.get<{ purpose: string | null }>(
        'SELECT purpose FROM turn_ledger_piece WHERE "user" = $1 AND job = $2' + (filter.args.length > 0 ? " AND trace_scope = $3" : "") + " LIMIT 1",
        [user, agent.job, ...filter.args],
      );
      if (byJob?.purpose === "offscreen" || byJob?.purpose === "offstage") return true;
    }
    if (turn !== undefined) {
      const byAgent = await this.d.db.get<{ purpose: string | null }>(
        'SELECT purpose FROM turn_ledger_piece WHERE "user" = $1 AND turn = $2 AND agent = $3' + (filter.args.length > 0 ? " AND trace_scope = $4" : "") + " ORDER BY started DESC LIMIT 1",
        [user, turn, agent.id, ...filter.args],
      );
      if (byAgent?.purpose === "offscreen" || byAgent?.purpose === "offstage") return true;
    }
    return false;
  }
  async hasPriorPieceInTurns(user: string, turns: readonly string[], agent: AgentRef, partition?: string): Promise<boolean> {
    if (turns.length === 0) return false;
    const filter = traceKey(this.d.db, partition);
    const turnsJson = JSON.stringify(turns);
    const key = agent.key ?? (agent.plays !== undefined ? normalizePersonKey(agent.plays, agent.definition) : null);
    if (key !== null) {
      const byKey = await this.d.db.get<{ n: number }>(
        `SELECT 1 AS n FROM turn_ledger_piece WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND agent != $3 AND key = $4${filter.args.length > 0 ? " AND trace_scope = $5" : ""} LIMIT 1`,
        [user, turnsJson, agent.id, key, ...filter.args],
      );
      if (byKey !== null) return true;
    }
    if (agent.plays !== undefined) {
      const byPlays = await this.d.db.get<{ n: number }>(
        `SELECT 1 AS n FROM turn_ledger_piece WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND agent != $3 AND definition = $4 AND plays = $5${filter.args.length > 0 ? " AND trace_scope = $6" : ""} LIMIT 1`,
        [user, turnsJson, agent.id, agent.definition, agent.plays, ...filter.args],
      );
      if (byPlays !== null) return true;
    }
    return false;
  }
  async ensureFirstUnderstudyTurnSync(db: PgTx, user: string, chat: string, turn: string, value: UnderstudyMode, at: number): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    const existing = await db.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    const state: FirstUnderstudyState = { turn, value, at, seen: false };
    await db.run('INSERT INTO kv ("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO NOTHING', [user, key, JSON.stringify(state)]);
    return true;
  }
  async ensureFirstUnderstudyTurn(user: string, chat: string, turn: string, value: UnderstudyMode): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    const existing = await this.d.db.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    let isFirst = false;
    await this.#queue(async (db) => {
      isFirst = await this.ensureFirstUnderstudyTurnSync(db, user, chat, turn, value, this.d.now());
    }, "recording first understudy turn");
    if (isFirst) this.d.changed?.(chat);
    return isFirst;
  }
  async isFirstUnderstudyTurn(user: string, chat: string, turn: string | undefined): Promise<boolean> {
    if (turn === undefined) return false;
    const existing = await this.d.db.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, understudyFirstKvKey(chat)]);
    if (existing === null) return true;
    const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
    return parsed !== null && parsed.turn === turn;
  }
  async markUnderstudyNoticeSeen(user: string, chat: string): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    let updated = false;
    await this.#queue(async (db) => {
      const row = await db.get<{ value: string }>('SELECT value FROM kv WHERE "user" = $1 AND key = $2', [user, key]);
      if (row === null) return;
      const parsed = parseJson<FirstUnderstudyState | null>(row.value, null);
      if (parsed === null || parsed.seen) return;
      await db.run(
        'INSERT INTO kv ("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO UPDATE SET value = EXCLUDED.value',
        [user, key, JSON.stringify({ ...parsed, seen: true })],
      );
      updated = true;
    }, "marking understudy notice seen");
    if (updated) this.d.changed?.(chat);
    return updated;
  }
  async setUserCharacterPlay(user: string, turn: string, part: string, what: string): Promise<void> {
    await this.#queue(async (db) => {
      await db.run('UPDATE turn_ledger_part SET played_for_user = $1 WHERE "user" = $2 AND turn = $3 AND part = $4', [what, user, turn, part]);
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'played_for_user\', $3, $4, NULL) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, turn, part, what],
      );
    }, "recording user-character play on ledger");
  }
  async playedForUser(user: string, turn: string, part: string): Promise<string | null> {
    const meta = await this.d.db.get<{ value: string }>(
      'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'played_for_user\' AND key = $3',
      [user, turn, part],
    );
    if (meta !== null && meta.value.trim() !== "") return meta.value.trim();
    const row = await this.d.db.get<{ played_for_user: string | null }>(
      'SELECT played_for_user FROM turn_ledger_part WHERE "user" = $1 AND turn = $2 AND part = $3',
      [user, turn, part],
    );
    return row !== null && row.played_for_user !== null && row.played_for_user.trim() !== "" ? row.played_for_user.trim() : null;
  }
  async understudyPlayForTurn(user: string, turn: string, tables?: ReadonlySet<string>): Promise<{ name: string; what: string } | null> {
    const runs = await this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const rows = await this.d.db.all<{ value: string }>(
      `SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind = 'understudy_table_play' ORDER BY turn, key`,
      [user, JSON.stringify(under)],
    );
    let name = "";
    const lines: string[] = [];
    for (const r of rows) {
      const parsed = parseJson<{ name?: string; window?: string | null; text?: string } | null>(r.value, null);
      if (parsed === null || typeof parsed.text !== "string" || parsed.text.trim() === "") continue;
      if (tables !== undefined && tables.size > 0 && parsed.window !== null && parsed.window !== undefined && !tables.has(parsed.window)) continue;
      if (name === "" && typeof parsed.name === "string" && parsed.name.trim() !== "") name = parsed.name.trim();
      const t = parsed.text.trim();
      if (!lines.includes(t)) lines.push(t);
    }
    if (lines.length === 0) return null;
    return { name, what: trimCompact(lines.join(" / "), 400) };
  }
  async undeliveredObjections(user: string, chat: string): Promise<StoredObjection[]> {
    const s = this.d.store.user(user);
    if ((await s.chat(chat)) === null) return [];
    const allowed = new Set<string>((await s.path(chat)).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    for (const r of await this.d.db.all<{ id: string }>('SELECT id FROM turn WHERE "user" = $1 AND chat = $2 AND status = \'open\'', [user, chat])) {
      allowed.add(r.id);
    }
    const rows = await this.d.db.all<{ turn: string; value: string }>(
      'SELECT turn, value FROM turn_ledger_meta WHERE "user" = $1 AND kind = \'objection\' AND extra = $2 ORDER BY turn, key',
      [user, chat],
    );
    const out: StoredObjection[] = [];
    for (const r of rows) {
      const parsed = parseJson<StoredObjection | null>(r.value, null);
      if (parsed === null || parsed.delivered) continue;
      if (r.turn !== "" && !allowed.has(r.turn)) continue;
      out.push(parsed);
    }
    return out;
  }
  async markObjectionsDelivered(user: string, chat: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.#queue(
      async (db) =>
        await db.run(
          `UPDATE turn_ledger_meta SET value = jsonb_set(value::jsonb, '{delivered}', 'true'::jsonb)::text
           WHERE "user" = $1 AND kind = 'objection' AND extra = $2 AND key = ANY(${pgTextArray("$3")})`,
          [user, chat, JSON.stringify(ids)],
        ),
      "marking objections delivered",
    );
  }
  async resolveObjection(user: string, chat: string, turn: string, id: string, action: "keep" | "revise"): Promise<StoredObjection | null> {
    const row = await this.d.db.get<{ turn: string; key: string; value: string }>(
      'SELECT turn, key, value FROM turn_ledger_meta WHERE "user" = $1 AND kind = \'objection\' AND key = $2 AND extra = $3',
      [user, id, chat],
    );
    if (row === null) return null;
    const parsed = parseJson<StoredObjection | null>(row.value, null);
    if (parsed === null) return null;
    const nextStatus = action === "revise" ? "revised" : "kept";
    const updated: StoredObjection = {
      ...parsed,
      status: nextStatus,
      delivered: action === "revise" ? false : parsed.delivered,
      resolvedAt: this.d.now(),
    };
    await this.#queue(async (db) => {
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'objection\', $3, $4, $5) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, row.turn || turn, row.key, JSON.stringify(updated), chat],
      );
    }, "resolving character objection");
    this.d.changed?.(chat);
    if (action === "revise") {
      await this.d.onObjectionRevise?.({ user, chat, turn: row.turn || turn, objection: updated });
    }
    return updated;
  }
  async recordOwedStart(user: string, info: { run?: string; agent: string; job?: string; turns: readonly string[] }, partition?: string): Promise<void> {
    const filter = traceKey(this.d.db, partition);
    const clean = [...new Set(info.turns.filter((t) => t !== ""))];
    if (clean.length === 0) return;
    await this.#queue(async (db) => {
      const json = JSON.stringify(clean);
      if (info.run !== undefined) {
        await db.run('UPDATE turn_ledger_piece SET owed = 1, listed_turns = $1 WHERE "user" = $2 AND run = $3 AND agent = $4' + (filter.args.length > 0 ? " AND trace_scope = $5" : ""), [json, user, info.run, info.agent, ...filter.args]);
      } else if (info.job !== undefined) {
        await db.run('UPDATE turn_ledger_piece SET owed = 1, listed_turns = $1 WHERE "user" = $2 AND job = $3 AND agent = $4' + (filter.args.length > 0 ? " AND trace_scope = $5" : ""), [json, user, info.job, info.agent, ...filter.args]);
      } else {
        await db.run('UPDATE turn_ledger_piece SET owed = 1, listed_turns = $1 WHERE "user" = $2 AND agent = $3 AND ended IS NULL' + (filter.args.length > 0 ? " AND trace_scope = $4" : ""), [json, user, info.agent, ...filter.args]);
      }
    }, "recording owed piece listed turns");
  }

  #note(user: string, turn: string, kind: string, key: string, value: string, extra: string | null = null) {
    return this.#queue(
      async (db) =>
        await db.run(
          'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
          [user, turn, kind, key, value, extra],
        ),
      "recording " + kind,
    );
  }
  #clear(user: string, chat: string, ref: string, kinds: string[]) {
    return this.#queue(
      async (db) =>
        await db.run(
          `DELETE FROM turn_ledger_meta WHERE "user" = $1 AND key = $2 AND kind = ANY(${pgTextArray("$3")})
           AND turn IN (SELECT turn FROM turn_ledger WHERE "user" = $1 AND chat = $4)`,
          [user, ref, JSON.stringify(kinds), chat],
        ),
      "clearing a delivery marker",
    );
  }
  markDeliveryBegun(user: string, turn: string, ref: string, detail = "begun") {
    return this.#note(user, turn, "promise_delivery_begun", ref, detail);
  }
  clearDeliveryBegun(user: string, chat: string, ref: string) {
    return this.#clear(user, chat, ref, ["promise_delivery_begun", "owed_delivery_begun"]);
  }
  clearDeliveryFailure(user: string, chat: string, ref: string) {
    return this.#clear(user, chat, ref, ["promise_delivery_failed"]);
  }
  recordDeliveryFailure(user: string, turn: string, ref: string, why: string) {
    return this.#note(user, turn, "promise_delivery_failed", ref, why);
  }
  async begunDeliveriesOfChat(user: string, chat: string): Promise<Set<string>> {
    const rows = await this.d.db.all<{ key: string }>(
      `SELECT key FROM turn_ledger_meta
       WHERE "user" = $1 AND kind IN ('promise_delivery_begun', 'owed_delivery_begun')
         AND turn IN (SELECT turn FROM turn_ledger WHERE "user" = $1 AND chat = $2)`,
      [user, chat],
    );
    return new Set(rows.map((r) => r.key));
  }
  async deliveryFailuresOfChat(user: string, chat: string): Promise<Map<string, string>> {
    const rows = await this.d.db.all<{ key: string; value: string }>(
      `SELECT key, value FROM turn_ledger_meta
       WHERE "user" = $1 AND kind = 'promise_delivery_failed'
         AND turn IN (SELECT turn FROM turn_ledger WHERE "user" = $1 AND chat = $2)`,
      [user, chat],
    );
    return new Map(rows.map((r) => [r.key, r.value]));
  }
  async recordFriction(
    user: string,
    turn: string,
    entry: { surface: string; needed: string; instead: string; by: string; at?: number },
  ): Promise<string> {
    const at = entry.at ?? this.d.now();
    const id = `${at}-${crypto.randomUUID().slice(0, 8)}`;
    await this.#note(user, turn, "friction", id, JSON.stringify({ ...entry, at, doneInPlace: entry.instead }), entry.by);
    return id;
  }
  async strikeFriction(user: string, turn: string, faultId: string): Promise<boolean> {
    return await this.d.writes.run(
      async (db) => (await db.run('DELETE FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'friction\' AND key = $3', [user, turn, faultId])).changes > 0,
      "striking an engine fault",
    );
  }
  async recordLanded(db: PgTx, user: string, turn: string, entry: { who: string; characterId?: string; what: string; window?: string; line?: string; source: string; writer: string }): Promise<void> {
    const { characterId, ...account } = entry;
    const key = JSON.stringify([entry.who, entry.source, entry.writer]);
    await db.run(
      'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'landed_otherwise\', $3, $4, $5) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
      [user, turn, key, JSON.stringify({ ...account, target: turn }), characterId ?? null],
    );
  }
  async closeLanded(db: PgTx, user: string, chat: string, people: readonly string[], targetTurn: string, closer: LedgerOwedClosure): Promise<void> {
    await this.#closePeople(db, user, chat, "landed", people, targetTurn, closer);
  }
  async recordOverwrittenLater(user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }): Promise<void> {
    const key = `${entry.who}\u001f${entry.turn}\u001f${this.d.now()}\u001f${crypto.randomUUID().slice(0, 8)}`;
    await this.#note(user, turn, "overwritten_later", key, JSON.stringify(entry), entry.turn);
  }
  async tableBeat(user: string, turn: string, table: string): Promise<string | null> {
    const runs = await this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const stripped = table.startsWith("play/") ? table.slice("play/".length) : table;
    const withPrefix = table.startsWith("play/") ? table : `play/${table}`;
    const row = await this.d.db.get<{ extra: string | null }>(
      `SELECT extra FROM turn_ledger_meta WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) AND kind = 'spot:table' AND key IN ($3, $4) AND extra IS NOT NULL AND extra <> '' LIMIT 1`,
      [user, JSON.stringify(under), withPrefix, stripped],
    );
    return row?.extra ?? null;
  }
  async playWindowNames(user: string, chat: string, session: string, turn: string, _partition?: string): Promise<string[]> {
    const windows = await this.d.windows().list({ user, chat, session, turn });
    return windows.filter((w) => /^play\/[^/]+$/.test(w.id)).map((w) => w.id);
  }
  async captureReleaseWatermark(user: string, turn: string, at: number = this.d.now()): Promise<void> {
    const key = `${user}\0${turn}`;
    if (this.#releaseWatermark.has(key)) return;
    let maxOrd = -1;
    try {
      const u = this.d.store.user(user);
      if ((await u.turn(turn)) !== null) {
        for (const c of await u.changes(turn)) {
          if (c.job === null && c.ord > maxOrd) maxOrd = c.ord;
        }
      }
    } catch {
      maxOrd = -1;
    }
    this.#releaseWatermark.set(key, { ord: maxOrd, at });
    void this.#queue(async (db) => {
      await this.d.store.user(user).trials.dropOpenForTurn(turn, at);
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'release_watermark\', \'ord\', $3, $4) ON CONFLICT ("user", turn, kind, key) DO NOTHING',
        [user, turn, String(maxOrd), String(at)],
      );
    }, "recording release watermark on ledger");
  }
  async releaseWatermark(user: string, turn: string): Promise<{ ord: number; at: number } | null> {
    const mem = this.#releaseWatermark.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = await this.d.db.get<{ value: string; extra: string | null }>(
      'SELECT value, extra FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'release_watermark\' AND key = \'ord\'',
      [user, turn],
    );
    if (row === null) return null;
    const ord = Number(row.value);
    const at = Number(row.extra ?? "0");
    if (!Number.isFinite(ord)) return null;
    const parsed = { ord, at: Number.isFinite(at) ? at : 0 };
    this.#releaseWatermark.set(`${user}\0${turn}`, parsed);
    return parsed;
  }
  async turnReleasedAt(user: string, turn: string): Promise<number | null> {
    await this.settled();
    const row = await this.d.db.get<{ released_at: number | null }>('SELECT released_at FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, turn]);
    return row?.released_at ?? null;
  }
  async turnMessageTarget(user: string, turn: string): Promise<string | null> {
    await this.settled();
    const row = await this.d.db.get<{ message: string }>('SELECT message FROM turn_ledger WHERE "user" = $1 AND turn = $2', [user, turn]);
    if (row === null) return null;
    const msg = parseJson<Partial<LedgerMessage>>(row.message, {});
    return typeof msg.target === "string" && msg.target.trim() !== "" ? msg.target.trim() : null;
  }
  async carriedFrom(user: string, turn: string): Promise<string | null> {
    const mem = this.#carriedFrom.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = await this.d.db.get<{ value: string }>(
      'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'play_carry\' AND key = \'from\'',
      [user, turn],
    );
    if (row === null || row.value.trim() === "") return null;
    this.#carriedFrom.set(`${user}\0${turn}`, row.value);
    return row.value;
  }
  async recordPlayCarry(user: string, toTurn: string, fromTurn: string, tables: readonly string[]): Promise<void> {
    this.#carriedFrom.set(`${user}\0${toTurn}`, fromTurn);
    await this.#queue(async (db) => {
      await db.run(
        'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'play_carry\', \'from\', $3, NULL) ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra',
        [user, toTurn, fromTurn],
      );
      await db.run(
        `INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra)
         SELECT "user", $1, kind, key, value, extra FROM turn_ledger_meta
         WHERE "user" = $2 AND turn = $3 AND kind IN ('spot:table', 'spot:beat', 'hour')
         ON CONFLICT ("user", turn, kind, key) DO NOTHING`,
        [toTurn, user, fromTurn],
      );
      for (const table of tables) {
        await db.run(
          'INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, \'carried_table\', $3, \'\', NULL) ON CONFLICT ("user", turn, kind, key) DO NOTHING',
          [user, toTurn, table],
        );
      }
    }, "recording play_carry on ledger");
  }
  async #closePeople(db: PgTx, user: string, chat: string, prefix: "landed" | "take-in", people: readonly string[], targetTurn: string | null, closer: LedgerOwedClosure): Promise<void> {
    const items = JSON.stringify(people.map((p) => `${prefix}:${p}`));
    const rows = targetTurn !== null
      ? await db.all<{ turn: string; item: string }>(
          `SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l."user" = o."user" AND l.turn = o.turn WHERE o."user" = $1 AND o.turn = $2 AND l.released_at IS NOT NULL AND o.item = ANY(${pgTextArray("$3")})`,
          [user, targetTurn, items],
        )
      : await db.all<{ turn: string; item: string }>(
          `SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l."user" = o."user" AND l.turn = o.turn WHERE o."user" = $1 AND o.chat = $2 AND l.released_at IS NOT NULL AND o.item = ANY(${pgTextArray("$3")})`,
          [user, chat, items],
        );
    for (const row of rows) {
      await db.run(
        `INSERT INTO turn_ledger_owed_close ("user", turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT ("user", turn, item, closing_turn) DO UPDATE SET
           closing_piece = EXCLUDED.closing_piece, closing_run = EXCLUDED.closing_run, closing_agent = EXCLUDED.closing_agent, at = EXCLUDED.at`,
        [user, row.turn, row.item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
      );
    }
  }

  async raisedWaiting(user: string, chat: string, turn: string, partition?: string): Promise<{ unweighed: { by: string; what: string }[]; yours: { what: string }[] }> {
    await this.settled();
    const filter = traceKey(this.d.db, partition);
    const rows = await this.d.db.all<{ seq: number; from: string; to: string; text: string }>(
      'SELECT seq, "from", "to", text FROM turn_ledger_speech WHERE "user" = $1 AND turn = $2 AND is_window = 0' + (filter.args.length > 0 ? " AND trace_scope = $3" : "") + " ORDER BY seq",
      [user, turn, ...filter.args],
    );
    if (rows.length === 0) return { unweighed: [], yours: [] };
    const weighedRow = await this.d.db.get<{ value: string }>(
      'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = \'raised_weighed\' AND key = $3',
      [user, turn, partition ?? "co-writer"],
    );
    const weighedSeq = weighedRow !== null && Number.isFinite(Number(weighedRow.value)) ? Number(weighedRow.value) : 0;
    const norm = (raw: string): string => raw.trim().replace(/^@/, "").toLowerCase();
    const firstLine = (raw: string): string => raw.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
    let lastAuthorToCoWriterSeq = 0;
    for (const r of rows) {
      if (norm(r.from) === "author" && norm(r.to) === "co-writer" && r.seq > lastAuthorToCoWriterSeq) {
        lastAuthorToCoWriterSeq = r.seq;
      }
    }
    const nameOf = async (speaker: string): Promise<string> => {
      const clean = speaker.trim().replace(/^@/, "");
      if (!clean.startsWith("character:")) return clean;
      const charId = clean.slice("character:".length);
      try {
        const u = this.d.store.user(user);
        if ((await u.chat(chat)) !== null) {
          const found = (await charactersOf(this.d.store.db, user, await chatLine(u, chat))).find((c) => c.id === charId);
          if (found !== undefined) return found.name;
        }
      } catch {
      }
      return clean;
    };
    const unweighed: { by: string; what: string }[] = [];
    const yours: { what: string }[] = [];
    for (const r of rows) {
      const fromNorm = norm(r.from);
      const toNorm = norm(r.to);
      if (toNorm === "co-writer" && fromNorm !== "author" && fromNorm !== "owner" && fromNorm !== "co-writer" && r.seq > weighedSeq) {
        const what = firstLine(r.text);
        if (what !== "") unweighed.push({ by: await nameOf(r.from), what });
      } else if (fromNorm === "co-writer" && toNorm === "author" && r.seq > lastAuthorToCoWriterSeq) {
        const what = firstLine(r.text);
        if (what !== "") yours.push({ what });
      }
    }
    return { unweighed, yours };
  }
}

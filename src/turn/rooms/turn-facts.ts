// PLAN §3. The turn tools record facts at the point of change. The page
// and the next briefing read those same facts, including prior turns.
import type { Database } from "bun:sqlite";
import type { AgentRef, Scope, SharedWindowView } from "../../shared/host-contracts";
import type { LedgerHour, LedgerMessage, LedgerOwedClosure } from "../../shared/api";
import type { UnderstudyMode } from "../../cast/kit";
import { charactersOf, chatLine } from "../../cast/record";
import { understudyFirstKvKey } from "../../shared/state-view";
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
  #queue(work: (db: Database) => void, label: string): Promise<void> {
    const p = (this.d.writes.run(work, label))
      .catch((error: unknown) => this.d.log.warn(`Turn ledger write failed (${label}).`, { error: error instanceof Error ? error.message : String(error) }));
    this.#track(p);
    return p;
  }
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }
  beginTurn(db: Database, info: { user: string; turn: string; chat: string; session: string; message: LedgerMessage; understudy?: UnderstudyMode }): void {
    db.run(
      `INSERT INTO turn_ledger (user, turn, chat, session, message, released_at, created)
       VALUES (?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT (user, turn) DO UPDATE SET session = excluded.session, message = excluded.message`,
      [info.user, info.turn, info.chat, info.session, JSON.stringify(info.message), info.message.received],
    );
    if (info.understudy !== undefined) {
      this.ensureFirstUnderstudyTurnSync(db, info.user, info.chat, info.turn, info.understudy, info.message.received);
    }
  }
  updateMessage(db: Database, user: string, turn: string, patch: Partial<LedgerMessage>): void {
    const row = db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return;
    const current = parseJson<LedgerMessage>(row.message, { text: null, id: null, kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: this.d.now() });
    const next: LedgerMessage = { ...current, ...patch };
    db.run("UPDATE turn_ledger SET message = ? WHERE user = ? AND turn = ?", [JSON.stringify(next), user, turn]);
  }
  notePartBeats(user: string, turn: string, part: string, beats: readonly string[] | undefined): void {
    if (beats === undefined || beats.length === 0) return;
    const clean = [...new Set(beats.map((b) => b.trim()).filter((b) => b !== ""))];
    if (clean.length === 0) return;
    const turnKey = `${user}\0${turn}`;
    const orderList = this.#partOrder.get(turnKey) ?? [];
    this.#partOrder.set(turnKey,orderList);
    if (!orderList.includes(part)) orderList.push(part);
    this.#partBeats.set(turnKey+"\0"+part,clean);
    void this.#queue(db => {
      const beats = JSON.stringify(clean);
      db.run("UPDATE turn_ledger_part SET beats=? WHERE user=? AND turn=? AND part=?", [beats,user,turn,part]);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta(user,turn,kind,key,value,extra) VALUES(?,?,'part_beats',?,?,?)",
        [user,turn,part,beats,String(orderList.indexOf(part)+1)]);
    },"updating reply part beats");
  }
  beatsForPart(user:string,turn:string,part:string):string[]|null {
    const live = this.#partBeats.get([user,turn,part].join("\0"));
    if (live) return [...live];
    const rows = this.d.db.query<{value:string},string[]>(
      `SELECT value FROM turn_ledger_meta WHERE user=?1 AND turn=?2 AND kind='part_beats' AND key=?3
       UNION ALL SELECT beats FROM turn_ledger_part WHERE user=?1 AND turn=?2 AND part=?3`).all(user,turn,part);
    return rows.map(r => parseJson<string[]>(r.value,[])).find(r => r.length) ?? null;
  }
  beatsGivenBefore(user:string,turn:string,part:string):Set<string> {
    const seen = new Set<string>(), key = user+"\0"+turn;
    for (const other of this.#partOrder.get(key) ?? []) {
      if (other === part) break;
      for (const beat of this.#partBeats.get(key+"\0"+other) ?? []) seen.add(beat);
    }
    const rows = this.d.db.query<{beats:string},string[]>(
      `SELECT value AS beats FROM turn_ledger_meta WHERE user=?1 AND turn=?2 AND kind='part_beats' AND key<>?3
         AND coalesce(cast(extra AS INTEGER),0) < coalesce((SELECT cast(extra AS INTEGER) FROM turn_ledger_meta
          WHERE user=?1 AND turn=?2 AND kind='part_beats' AND key=?3),9223372036854775807)
       UNION ALL SELECT beats FROM turn_ledger_part WHERE user=?1 AND turn=?2 AND part<>?3 AND ord <
         coalesce((SELECT ord FROM turn_ledger_part WHERE user=?1 AND turn=?2 AND part=?3),9223372036854775807)`).all(user,turn,part);
    for (const row of rows) for (const beat of parseJson<string[]>(row.beats,[])) seen.add(beat);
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
  isTellingWriter(user: string, turn: string | undefined, agent: Pick<AgentRef, "id" | "definition" | "key" | "plays">, partition?: string): boolean {
    if (agent.definition === "narrator" || agent.key === "narrator") return true;
    if (turn === undefined) return false;
    if (this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0id:${agent.id}`)) return true;
    if (agent.key !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0key:${agent.key}`)) return true;
    if (agent.plays !== undefined && this.#tellingWriters.has(`${user}\0${turn}\0${partition ?? ""}\0plays:${agent.plays}`)) return true;
    const filter = traceKey(this.d.db, partition);
    const row = this.d.db
      .query<{ operation: string | null; purpose: string | null }, string[]>(
        "SELECT operation, purpose FROM turn_ledger_piece WHERE user = ? AND turn = ? AND agent = ?" + filter.where + " ORDER BY started DESC LIMIT 1",
      )
      .get(user, turn, agent.id, ...filter.args);
    if (row !== null && (row.operation === "writer" || row.purpose === "part" || row.purpose === "reply")) return true;
    return false;
  }
  async setBeatHour(user: string, turn: string, beat: string, hour: string): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'hour', ?, ?, NULL)", [user, turn, beat, hour]);
    }, "recording beat hour on ledger");
  }
  async setSpot(user: string, turn: string, kind: "beat" | "table", key: string, spot: string, beat: string | null = null): Promise<void> {
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, ?, ?, ?, ?)", [user, turn, `spot:${kind}`, key, spot, beat]);
    }, "recording spot on ledger");
  }
  async spotOf(user: string, turn: string, key: string): Promise<string | null> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const jsonTurns = JSON.stringify(under);
    const direct = this.d.db
      .query<{ kind: string; value: string; extra: string | null }, [string, string, string]>(
        "SELECT kind, value, extra FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind IN ('spot:table', 'spot:beat') AND key = ? ORDER BY CASE kind WHEN 'spot:table' THEN 0 ELSE 1 END LIMIT 1",
      )
      .get(user, jsonTurns, key);
    if (direct === null) return null;
    if (direct.value.trim() !== "") return direct.value.trim();
    if (direct.kind === "spot:table" && direct.extra !== null && direct.extra.trim() !== "") {
      const viaBeat = this.d.db
        .query<{ value: string }, [string, string, string]>(
          "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'spot:beat' AND key = ? LIMIT 1",
        )
        .get(user, jsonTurns, direct.extra.trim());
      if (viaBeat !== null && viaBeat.value.trim() !== "") return viaBeat.value.trim();
    }
    return null;
  }
  async setTableBeat(user: string, turn: string, table: string, beat: string): Promise<void> {
    await this.#queue((db) => {
      const existing = db
        .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'spot:table' AND key = ?")
        .get(user, turn, table);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'spot:table', ?, ?, ?)", [user, turn, table, existing?.value ?? "", beat]);
    }, "recording table beat on ledger");
  }
  async beatHour(user: string, chat: string, session: string, turn: string, beat: string): Promise<string | null> {
    await this.settled();
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const row = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'hour' AND key = ?")
      .get(user, JSON.stringify(under), beat);
    if (row !== null && row.value.trim() !== "") return row.value.trim();
    if (session === "") return null;
    const scope: Scope & { turn: string } = { user, chat, session, turn };
    const settings = await turnSettings(this.d.files, scope, this.d.log).catch(() => null);
    const hoursName = settings?.hoursWindow ?? "sandbox";
    const view = await this.d.windows().read(scope, hoursName).catch(() => undefined);
    const found = parseHoursWindow(hoursName, view).find((h) => h.beat === beat);
    return found?.hour ?? null;
  }
  isOffstagePiece(user: string, turn: string | undefined, agent: AgentRef, partition?: string): boolean {
    const filter = traceKey(this.d.db, partition);
    if (agent.job !== undefined) {
      const byJob = this.d.db
        .query<{ purpose: string | null }, string[]>("SELECT purpose FROM turn_ledger_piece WHERE user = ? AND job = ?" + filter.where + " LIMIT 1")
        .get(user, agent.job, ...filter.args);
      if (byJob?.purpose === "offscreen" || byJob?.purpose === "offstage") return true;
    }
    if (turn !== undefined) {
      const byAgent = this.d.db
        .query<{ purpose: string | null }, string[]>("SELECT purpose FROM turn_ledger_piece WHERE user = ? AND turn = ? AND agent = ?" + filter.where + " ORDER BY started DESC LIMIT 1")
        .get(user, turn, agent.id, ...filter.args);
      if (byAgent?.purpose === "offscreen" || byAgent?.purpose === "offstage") return true;
    }
    return false;
  }
  hasPriorPieceInTurns(user: string, turns: readonly string[], agent: AgentRef, partition?: string): boolean {
    if (turns.length === 0) return false;
    const filter = traceKey(this.d.db, partition);
    const turnsJson = JSON.stringify(turns);
    const key = agent.key ?? (agent.plays !== undefined ? normalizePersonKey(agent.plays, agent.definition) : null);
    if (key !== null) {
      const byKey = this.d.db
        .query<{ n: number }, string[]>(
          "SELECT 1 AS n FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND agent != ? AND key = ?" + filter.where + " LIMIT 1",
        )
        .get(user, turnsJson, agent.id, key, ...filter.args);
      if (byKey !== null) return true;
    }
    if (agent.plays !== undefined) {
      const byPlays = this.d.db
        .query<{ n: number }, string[]>(
          "SELECT 1 AS n FROM turn_ledger_piece WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND agent != ? AND definition = ? AND plays = ?" + filter.where + " LIMIT 1",
        )
        .get(user, turnsJson, agent.id, agent.definition, agent.plays, ...filter.args);
      if (byPlays !== null) return true;
    }
    return false;
  }
  ensureFirstUnderstudyTurnSync(db: Database, user: string, chat: string, turn: string, value: UnderstudyMode, at: number): boolean {
    const hasKv = db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
    if (!hasKv) return false;
    const key = understudyFirstKvKey(chat);
    const existing = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    const state: FirstUnderstudyState = { turn, value, at, seen: false };
    db.run("INSERT OR IGNORE INTO kv (user, key, value) VALUES (?, ?, ?)", [user, key, JSON.stringify(state)]);
    return true;
  }
  async ensureFirstUnderstudyTurn(user: string, chat: string, turn: string, value: UnderstudyMode): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    const existing = this.d.db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
    if (existing !== null) {
      const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
      return parsed !== null && parsed.turn === turn;
    }
    let isFirst = false;
    await this.#queue((db) => {
      isFirst = this.ensureFirstUnderstudyTurnSync(db, user, chat, turn, value, this.d.now());
    }, "recording first understudy turn");
    if (isFirst) this.d.changed?.(chat);
    return isFirst;
  }
  isFirstUnderstudyTurn(user: string, chat: string, turn: string | undefined): boolean {
    if (turn === undefined) return false;
    const hasKv = this.d.db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()?.n === 1;
    if (!hasKv) return false;
    const existing = this.d.db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, understudyFirstKvKey(chat));
    if (existing === null) return true;
    const parsed = parseJson<FirstUnderstudyState | null>(existing.value, null);
    return parsed !== null && parsed.turn === turn;
  }
  async markUnderstudyNoticeSeen(user: string, chat: string): Promise<boolean> {
    const key = understudyFirstKvKey(chat);
    let updated = false;
    await this.#queue((db) => {
      const row = db.query<{ value: string }, [string, string]>("SELECT value FROM kv WHERE user = ? AND key = ?").get(user, key);
      if (row === null) return;
      const parsed = parseJson<FirstUnderstudyState | null>(row.value, null);
      if (parsed === null || parsed.seen) return;
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [user, key, JSON.stringify({ ...parsed, seen: true })]);
      updated = true;
    }, "marking understudy notice seen");
    if (updated) this.d.changed?.(chat);
    return updated;
  }
  async setUserCharacterPlay(user: string, turn: string, part: string, what: string): Promise<void> {
    await this.#queue((db) => {
      db.run("UPDATE turn_ledger_part SET played_for_user = ? WHERE user = ? AND turn = ? AND part = ?", [what, user, turn, part]);
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'played_for_user', ?, ?, NULL)", [user, turn, part, what]);
    }, "recording user-character play on ledger");
  }
  playedForUser(user: string, turn: string, part: string): string | null {
    const meta = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'played_for_user' AND key = ?")
      .get(user, turn, part);
    if (meta !== null && meta.value.trim() !== "") return meta.value.trim();
    const row = this.d.db
      .query<{ played_for_user: string | null }, [string, string, string]>("SELECT played_for_user FROM turn_ledger_part WHERE user = ? AND turn = ? AND part = ?")
      .get(user, turn, part);
    return row !== null && row.played_for_user !== null && row.played_for_user.trim() !== "" ? row.played_for_user.trim() : null;
  }
  understudyPlayForTurn(user: string, turn: string, tables?: ReadonlySet<string>): { name: string; what: string } | null {
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const rows = this.d.db
      .query<{ value: string }, [string, string]>(
        "SELECT value FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'understudy_table_play' ORDER BY rowid",
      )
      .all(user, JSON.stringify(under));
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
  undeliveredObjections(user: string, chat: string): StoredObjection[] {
    const s = this.d.store.user(user);
    if (s.chat(chat) === null) return [];
    const allowed = new Set<string>(s.path(chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    for (const r of this.d.db.query<{ id: string }, [string, string]>("SELECT id FROM turn WHERE user = ? AND chat = ? AND status = 'open'").all(user, chat)) {
      allowed.add(r.id);
    }
    const rows = this.d.db
      .query<{ turn: string; value: string }, [string, string]>(
        "SELECT turn, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND extra = ? ORDER BY rowid",
      )
      .all(user, chat);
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
    await this.#queue(db => db.run(
      `UPDATE turn_ledger_meta SET value=json_set(value,'$.delivered',json('true'))
       WHERE user=? AND kind='objection' AND extra=? AND key IN (SELECT value FROM json_each(?)) AND json_valid(value)`,
      [user,chat,JSON.stringify(ids)]),"marking objections delivered");
  }
  async resolveObjection(user: string, chat: string, turn: string, id: string, action: "keep" | "revise"): Promise<StoredObjection | null> {
    const row = this.d.db
      .query<{ turn: string; key: string; value: string }, [string, string, string]>(
        "SELECT turn, key, value FROM turn_ledger_meta WHERE user = ? AND kind = 'objection' AND key = ? AND extra = ?",
      )
      .get(user, id, chat);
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
    await this.#queue((db) => {
      db.run(
        "INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'objection', ?, ?, ?)",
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
    await this.#queue((db) => {
      if (info.run !== undefined) {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND run = ? AND agent = ?" + filter.where, [JSON.stringify(clean), user, info.run, info.agent, ...filter.args]);
      } else if (info.job !== undefined) {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND job = ? AND agent = ?" + filter.where, [JSON.stringify(clean), user, info.job, info.agent, ...filter.args]);
      } else {
        db.run("UPDATE turn_ledger_piece SET owed = 1, listed_turns = ? WHERE user = ? AND agent = ? AND ended IS NULL" + filter.where, [JSON.stringify(clean), user, info.agent, ...filter.args]);
      }
    }, "recording owed piece listed turns");
  }

  #note(user:string, turn:string, kind:string, key:string, value:string, extra:string|null = null) {
    return this.#queue(db => db.run(
      "INSERT OR REPLACE INTO turn_ledger_meta(user,turn,kind,key,value,extra) VALUES(?,?,?,?,?,?)",
      [user,turn,kind,key,value,extra]), "recording " + kind);
  }
  #clear(user:string, chat:string, ref:string, kinds:string[]) {
    return this.#queue(db => db.run(
      `DELETE FROM turn_ledger_meta WHERE user=? AND key=? AND kind IN (SELECT value FROM json_each(?))
       AND turn IN (SELECT turn FROM turn_ledger WHERE user=? AND chat=?)`,
      [user,ref,JSON.stringify(kinds),user,chat]), "clearing a delivery marker");
  }
  markDeliveryBegun(user:string,turn:string,ref:string,detail = "begun") {
    return this.#note(user,turn,"promise_delivery_begun",ref,detail);
  }
  clearDeliveryBegun(user:string,chat:string,ref:string) {
    return this.#clear(user,chat,ref,["promise_delivery_begun","owed_delivery_begun"]);
  }
  clearDeliveryFailure(user:string,chat:string,ref:string) {
    return this.#clear(user,chat,ref,["promise_delivery_failed"]);
  }
  recordDeliveryFailure(user:string,turn:string,ref:string,why:string) {
    return this.#note(user,turn,"promise_delivery_failed",ref,why);
  }
  begunDeliveriesOfChat(user: string, chat: string): Set<string> {
    const rows = this.d.db
      .query<{ key: string }, [string, string, string]>(
        `SELECT key FROM turn_ledger_meta
         WHERE user = ? AND kind IN ('promise_delivery_begun', 'owed_delivery_begun')
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
      )
      .all(user, user, chat);
    return new Set(rows.map((r) => r.key));
  }
  deliveryFailuresOfChat(user: string, chat: string): Map<string, string> {
    const rows = this.d.db
      .query<{ key: string; value: string }, [string, string, string]>(
        `SELECT key, value FROM turn_ledger_meta
         WHERE user = ? AND kind = 'promise_delivery_failed'
           AND turn IN (SELECT turn FROM turn_ledger WHERE user = ? AND chat = ?)`,
      )
      .all(user, user, chat);
    return new Map(rows.map((r) => [r.key, r.value]));
  }
  async recordFriction(
    user: string,
    turn: string,
    entry: { surface: string; needed: string; instead: string; by: string; at?: number },
  ): Promise<string> {
    const at = entry.at ?? this.d.now();
    const id = `${at}-${crypto.randomUUID().slice(0, 8)}`;
    await this.#note(user,turn,"friction",id,JSON.stringify({...entry,at,doneInPlace:entry.instead}),entry.by);
    return id;
  }
  async strikeFriction(user:string,turn:string,faultId:string) {
    return this.d.writes.run(db => !!db.run("DELETE FROM turn_ledger_meta WHERE user=? AND turn=? AND kind='friction' AND key=?",
      [user,turn,faultId]).changes,"striking an engine fault");
  }
  recordLanded(db: Database, user: string, turn: string, entry: { who: string; characterId?: string; what: string; window?: string; line?: string; source: string; writer: string }): void {
    const { characterId, ...account } = entry;
    const key = JSON.stringify([entry.who, entry.source, entry.writer]);
    db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'landed_otherwise', ?, ?, ?)", [
      user, turn, key, JSON.stringify({ ...account, target: turn }), characterId ?? null,
    ]);
  }
  closeLanded(db: Database, user: string, chat: string, people: readonly string[], targetTurn: string, closer: LedgerOwedClosure): void {
    this.#closePeople(db, user, chat, "landed", people, targetTurn, closer);
  }
  async recordOverwrittenLater(user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }): Promise<void> {
    const key = `${entry.who}\0${entry.turn}\0${this.d.now()}\0${crypto.randomUUID().slice(0, 8)}`;
    await this.#note(user,turn,"overwritten_later",key,JSON.stringify(entry),entry.turn);
  }
  tableBeat(user: string, turn: string, table: string): string | null {
    const runs = this.d.runs.ofTurn(user, turn);
    const under = playedUnder(turn, runs);
    const stripped = table.startsWith("play/") ? table.slice("play/".length) : table;
    const withPrefix = table.startsWith("play/") ? table : `play/${table}`;
    const row = this.d.db
      .query<{ extra: string | null }, [string, string, string, string]>(
        "SELECT extra FROM turn_ledger_meta WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) AND kind = 'spot:table' AND key IN (?, ?) AND extra IS NOT NULL AND extra <> '' LIMIT 1",
      )
      .get(user, JSON.stringify(under), withPrefix, stripped);
    return row?.extra ?? null;
  }
  async playWindowNames(user:string,chat:string,session:string,turn:string,_partition?:string): Promise<string[]> {
    const windows = await this.d.windows().list({user,chat,session,turn});
    return windows.filter(w => /^play\/[^/]+$/.test(w.id)).map(w => w.id);
  }
  captureReleaseWatermark(user: string, turn: string, at: number = this.d.now()): void {
    const key = `${user}\0${turn}`;
    if (this.#releaseWatermark.has(key)) return;
    let maxOrd = -1;
    try {
      const u = this.d.store.user(user);
      if (u.turn(turn) !== null) {
        for (const c of u.changes(turn)) {
          if (c.job === null && c.ord > maxOrd) maxOrd = c.ord;
        }
      }
    } catch {
      maxOrd = -1;
    }
    this.#releaseWatermark.set(key, { ord: maxOrd, at });
    void this.#queue((db) => {
      this.d.store.user(user).trials.dropOpenForTurn(turn, at);
      db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'release_watermark', 'ord', ?, ?)", [user, turn, String(maxOrd), String(at)]);
    }, "recording release watermark on ledger");
  }
  async releaseWatermark(user: string, turn: string): Promise<{ ord: number; at: number } | null> {
    const mem = this.#releaseWatermark.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = this.d.db
      .query<{ value: string; extra: string | null }, [string, string]>("SELECT value, extra FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'release_watermark' AND key = 'ord'")
      .get(user, turn);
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
    const row = this.d.db.query<{ released_at: number | null }, [string, string]>("SELECT released_at FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    return row?.released_at ?? null;
  }
  async turnMessageTarget(user: string, turn: string): Promise<string | null> {
    await this.settled();
    const row = this.d.db.query<{ message: string }, [string, string]>("SELECT message FROM turn_ledger WHERE user = ? AND turn = ?").get(user, turn);
    if (row === null) return null;
    const msg = parseJson<Partial<LedgerMessage>>(row.message, {});
    return typeof msg.target === "string" && msg.target.trim() !== "" ? msg.target.trim() : null;
  }
  async carriedFrom(user: string, turn: string): Promise<string | null> {
    const mem = this.#carriedFrom.get(`${user}\0${turn}`);
    if (mem !== undefined) return mem;
    await this.settled();
    const row = this.d.db
      .query<{ value: string }, [string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'play_carry' AND key = 'from'")
      .get(user, turn);
    if (row === null || row.value.trim() === "") return null;
    this.#carriedFrom.set(`${user}\0${turn}`, row.value);
    return row.value;
  }
  async recordPlayCarry(user: string, toTurn: string, fromTurn: string, tables: readonly string[]): Promise<void> {
    this.#carriedFrom.set(`${user}\0${toTurn}`, fromTurn);
    await this.#queue((db) => {
      db.run("INSERT OR REPLACE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'play_carry', 'from', ?, NULL)", [user, toTurn, fromTurn]);
      db.run(
        `INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra)
         SELECT user, ?1, kind, key, value, extra FROM turn_ledger_meta
         WHERE user = ?2 AND turn = ?3 AND kind IN ('spot:table', 'spot:beat', 'hour')`,
        [toTurn, user, fromTurn],
      );
      for (const table of tables) {
        db.run("INSERT OR IGNORE INTO turn_ledger_meta (user, turn, kind, key, value, extra) VALUES (?, ?, 'carried_table', ?, '', NULL)", [user, toTurn, table]);
      }
    }, "recording play_carry on ledger");
  }
  #closePeople(db: Database, user: string, chat: string, prefix: "landed" | "take-in", people: readonly string[], targetTurn: string | null, closer: LedgerOwedClosure): void {
    const items = people.map((p) => `${prefix}:${p}`);
    const rows = targetTurn !== null
      ? db.query<{ turn: string; item: string }, [string, string, string]>("SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l.user = o.user AND l.turn = o.turn WHERE o.user = ? AND o.turn = ? AND l.released_at IS NOT NULL AND o.item IN (SELECT value FROM json_each(?))").all(user, targetTurn, JSON.stringify(items))
      : db.query<{ turn: string; item: string }, [string, string, string]>("SELECT o.turn, o.item FROM turn_ledger_owed o JOIN turn_ledger l ON l.user = o.user AND l.turn = o.turn WHERE o.user = ? AND o.chat = ? AND l.released_at IS NOT NULL AND o.item IN (SELECT value FROM json_each(?))").all(user, chat, JSON.stringify(items));
    for (const row of rows) {
      db.run(
        `INSERT OR REPLACE INTO turn_ledger_owed_close (user, turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [user, row.turn, row.item, closer.turn, closer.piece, closer.run, closer.agent, closer.at],
      );
    }
  }

  async raisedWaiting(user: string, chat: string, turn: string, partition?: string): Promise<{ unweighed: { by: string; what: string }[]; yours: { what: string }[] }> {
    await this.settled();
    const filter = traceKey(this.d.db, partition);
    const rows = this.d.db
      .query<{ seq: number; from: string; to: string; text: string }, string[]>(
        'SELECT seq, "from", "to", text FROM turn_ledger_speech WHERE user = ? AND turn = ? AND is_window = 0' + filter.where + ' ORDER BY seq',
      )
      .all(user, turn, ...filter.args);
    if (rows.length === 0) return { unweighed: [], yours: [] };
    const weighedRow = this.d.db
      .query<{ value: string }, [string, string, string]>("SELECT value FROM turn_ledger_meta WHERE user = ? AND turn = ? AND kind = 'raised_weighed' AND key = ?")
      .get(user, turn, partition ?? "co-writer");
    const weighedSeq = weighedRow !== null && Number.isFinite(Number(weighedRow.value)) ? Number(weighedRow.value) : 0;
    const norm = (raw: string): string => raw.trim().replace(/^@/, "").toLowerCase();
    const firstLine = (raw: string): string => raw.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
    let lastAuthorToCoWriterSeq = 0;
    for (const r of rows) {
      if (norm(r.from) === "author" && norm(r.to) === "co-writer" && r.seq > lastAuthorToCoWriterSeq) {
        lastAuthorToCoWriterSeq = r.seq;
      }
    }
    const nameOf = (speaker: string): string => {
      const clean = speaker.trim().replace(/^@/, "");
      if (!clean.startsWith("character:")) return clean;
      const charId = clean.slice("character:".length);
      try {
        const u = this.d.store.user(user);
        if (u.chat(chat) !== null) {
          const found = charactersOf(this.d.store.db, user, chatLine(u, chat)).find((c) => c.id === charId);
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
        if (what !== "") unweighed.push({ by: nameOf(r.from), what });
      } else if (fromNorm === "co-writer" && toNorm === "author" && r.seq > lastAuthorToCoWriterSeq) {
        const what = firstLine(r.text);
        if (what !== "") yours.push({ what });
      }
    }
    return { unweighed, yours };
  }
}

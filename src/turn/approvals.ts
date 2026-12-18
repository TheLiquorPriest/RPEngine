// RPE's approvals port, given to RPH (`Environment.approvals`; the engine's tools pass it on): the one home of the decision whether a
// write to a lane goes ahead (plan §6.8, §16). `permission` is the user's setting for the chat, each lane Auto, Confirm or Never
// (`permissions.story`, `permissions.engine`, and `permissions.external` for the tools outside RPE), read from the config of every level
// at each call, so a setting changed between two calls is in force at the second. `ask` keeps the question in the `approval` table,
// where the turn's card shows it as waiting (R-72), and waits for his answer, which the card's route brings (`answer`); when the signal
// ends (the turn stopped, a limit hit) the question is taken down, and the wait ends with the signal's reason. Of what is asked,
// nothing is decided here: a lane set to Never is refused by RPH's gate in the file's words, a Confirm is only waited on.

import type { PgDb, PgQueryable } from "../app";
import type { FilesPort, JsonValue, Log } from "rp-harness/contracts";
import type { ApprovalAnswer, ApprovalAsk, ApprovalDelivery, ApprovalSettled, ApprovalsApi, ApprovalsPort, LanePermission, RunScope } from "../app/host-contracts";
import { ASSISTANT_LANE } from "../assistant/kit";
import { isRecord } from "../shared/json";
import type { Writes } from "./kv";
import { turnSettings } from "./settings";

/** Where a question stands. */
export type ApprovalState = "waiting" | "answered" | "taken_down";

/** One question as the table keeps it. */
export interface ApprovalRow {
  id: string;
  chat: string;
  turn: string | null;
  job: string | null;
  agent: JsonValue;
  call: string;
  tool: string;
  lane: string;
  args: JsonValue;
  asked: number;
  state: ApprovalState;
  /** His answer as he gave it; null while it waits or was taken down. */
  answer: ApprovalAnswer | null;
  answered: number | null;
}

interface ApprovalDb {
  id: string;
  chat: string;
  turn: string | null;
  job: string | null;
  agent: string;
  call: string;
  tool: string;
  lane: string;
  args: string;
  asked: number;
  state: string;
  answer: string | null;
  answered: number | null;
}

/** What the port is made of. */
export interface ApprovalsDeps {
  db: PgDb;
  writes: Writes;
  files: Pick<FilesPort, "layers" | "read">;
  log: Log;
  now: () => number;
  /** Told when a question is asked, answered or taken down, so a page that follows the turn reads its card again. */
  changed?: (chat: string, turn: string | null) => void;
  /** Whether a call of `tool` would only answer that it does nothing (a web search where no provider is set): no question is put to him for it, and the tool says so itself. */
  idle?: (scope: RunScope, tool: string) => Promise<boolean>;
  /** Whether a run is a job he started himself (`OwnJobs.reaches`): there the Assistant's lane waits for his word, since nobody is at the page to be asked in words. */
  ownJob?: (scope: RunScope) => Promise<boolean>;
  /** Told when a question of a job is asked, answered or taken down, so the job's page reads it again. */
  jobAsked?: (user: string, job: string) => void;
  /** Delivers his word on a question to the harness (`harness.approvals.answer`), where it wakes the parked call. */
  deliver?: (user: string, id: string, answer: ApprovalAnswer) => Promise<ApprovalDelivery>;
}

/** What an answer to a question came to. */
export type Answered = { ok: true } | { ok: false; why: "unknown" | "settled" | "closed" };

function rowOf(r: ApprovalDb): ApprovalRow {
  return { id: r.id, chat: r.chat, turn: r.turn, job: r.job, agent: JSON.parse(r.agent) as JsonValue, call: r.call, tool: r.tool, lane: r.lane, args: JSON.parse(r.args) as JsonValue, asked: r.asked, state: r.state as ApprovalState, answer: r.answer === null ? null : (JSON.parse(r.answer) as ApprovalAnswer), answered: r.answered };
}

// Count the exact slice before transferring any JSON. The decision writer
// seeks only waiting calls, even when the history no longer fits a page.
export async function jobQuestions(db: PgQueryable, scope: RunScope, job: string, rows: number, bytes: number, state?: "waiting" | "answered"): Promise<ApprovalRow[] | undefined> {
  const args: (string | number | null)[] = [scope.user, scope.chat ?? "", scope.turn ?? null, job];
  let stateClause = "";
  if (state) {
    args.push(state);
    stateClause = `AND state = $${args.length}`;
  }
  args.push(rows + 1);
  const limitParam = `$${args.length}`;
  args.push(rows);
  const maxRowsParam = `$${args.length}`;
  args.push(bytes);
  const maxBytesParam = `$${args.length}`;
  const selected = await db.all<ApprovalDb & { overflow: boolean }>(`
    WITH cut AS MATERIALIZED (
      SELECT id,
        octet_length(id)+octet_length(chat)+coalesce(octet_length(turn),0)+octet_length(job)+octet_length(agent)
        +octet_length(call)+octet_length(tool)+octet_length(lane)+octet_length(args)+coalesce(octet_length(answer),0) AS size
      FROM approval
      WHERE "user" = $1 AND chat = $2 AND turn IS NOT DISTINCT FROM $3 AND job = $4 ${stateClause}
      LIMIT ${limitParam}
    ), budget AS (SELECT (count(*) > ${maxRowsParam} OR COALESCE(sum(size), 0) > ${maxBytesParam}) AS overflow FROM cut)
    SELECT budget.overflow, a.id, a.chat, a.turn, a.job, a.agent, a.call, a.tool, a.lane, a.args, a.asked, a.state, a.answer, a.answered
    FROM budget
    LEFT JOIN cut ON NOT budget.overflow
    LEFT JOIN approval a ON a."user" = $1 AND a.id = cut.id
    WHERE budget.overflow OR cut.id IS NOT NULL
    ORDER BY CASE a.state WHEN 'waiting' THEN 0 ELSE 1 END, a.asked, a.id
  `, args);
  if (!selected[0]?.overflow) return selected.map(rowOf);
  return undefined;
}

export class Approvals implements ApprovalsPort {
  private deliver?: (user: string, id: string, answer: ApprovalAnswer) => Promise<ApprovalDelivery>;

  constructor(private readonly deps: ApprovalsDeps) {
    this.deliver = deps.deliver;
    // Only questions an earlier build left waiting carry no RPH id (`ap-...`): RPH-backed questions keep waiting across restarts.
    void deps.writes.run(async (db) => await db.run("UPDATE approval SET state = 'taken_down' WHERE state = 'waiting' AND id LIKE 'ap-%'"), "taking down the questions an earlier build left waiting").catch((error) => deps.log.warn("Taking down the approval questions of an earlier build failed.", { error }));
  }

  /** Connects the harness's approvals API once the harness is built, so his answers reach the parked calls. */
  bind(api: Pick<ApprovalsApi, "answer">): void {
    this.deliver = (user, id, answer) => api.answer(user, id, answer);
  }

  /**
   * The user's setting for a lane in this chat; every lane is Auto for work tied to no chat, and a lane RPE keeps no setting for. The
   * Assistant's lane (the tools that destroy or stop) is Confirm in a job he started himself and Auto anywhere else: in a thread its
   * agent asks him in words before it calls one.
   */
  async permission(scope: RunScope, lane: string): Promise<LanePermission> {
    if (lane === ASSISTANT_LANE) return (await this.deps.ownJob?.(scope)) === true ? "confirm" : "auto";
    if (scope.chat === undefined) return "auto";
    const settings = await turnSettings(this.deps.files as FilesPort, scope, this.deps.log);
    return lane === "story" || lane === "engine" || lane === "external" ? settings.permissions[lane] : "auto";
  }

  async asked(scope: RunScope, ask: ApprovalAsk): Promise<ApprovalAnswer | undefined> {
    // Work of no chat is asked nothing, but a job of his own of no chat is asked on the Assistant's lane, its question kept with no chat.
    if (scope.chat === undefined && ask.lane !== ASSISTANT_LANE) return { go: true };
    // A call that would only answer that it does nothing here puts no question to him.
    if (await this.deps.idle?.(scope, ask.tool)) return { go: true };
    const chat = scope.chat ?? "";
    const turn = scope.turn ?? null;
    const job = ask.agent.job ?? null;
    // At Confirm, a turn's foreground staging asks once per turn; a background delivery (`job !== null` or `deliver` op) always waits (4.01-means §4.10, task 4.69 (h)).
    if (ask.lane === "engine" && job === null && turn !== null && isStagingAsk(ask.tool, ask.args)) {
      const prior = await this.deps.db.all<{ answer: string | null; tool: string; args: string }>(
        'SELECT answer, tool, args FROM approval WHERE "user" = $1 AND chat = $2 AND turn = $3 AND job IS NULL AND lane = \'engine\' AND state = \'answered\'',
        [scope.user, chat, turn],
      );
      const approvedStaging = prior.some((row) => {
        if (row.answer === null) return false;
        try {
          const parsed = JSON.parse(row.answer) as ApprovalAnswer;
          const parsedArgs = JSON.parse(row.args) as JsonValue;
          return parsed.go === true && isStagingAsk(row.tool, parsedArgs);
        } catch {
          return false;
        }
      });
      if (approvedStaging) return { go: true };
    }
    const inserted = await this.deps.writes.run(
      async (db) =>
        (await db.run(
          'INSERT INTO approval ("user", id, chat, turn, job, agent, call, tool, lane, args, asked, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, \'waiting\') ON CONFLICT ("user", id) DO NOTHING',
          [scope.user, ask.id, chat, turn, job, JSON.stringify(ask.agent), ask.callId, ask.tool, ask.lane, JSON.stringify(ask.args), ask.at],
        )).changes > 0,
      "keeping a question for your word",
    );
    // A restored Assistant question may already be on disk. Its page still needs the post-write read.
    if (inserted || (turn === null && job === null)) this.#told(scope.user, chat, turn, job);
    return undefined;
  }

  async settled(scope: RunScope, id: string, how: ApprovalSettled): Promise<void> {
    const row = await this.deps.db.get<{ chat: string; turn: string | null; job: string | null; state: string }>(
      'SELECT chat, turn, job, state FROM approval WHERE "user" = $1 AND id = $2',
      [scope.user, id],
    );
    if (row === null || row.state !== "waiting") return;
    const changed = await this.deps.writes.run(
      async (db) => {
        if ("answered" in how) {
          return (await db.run('UPDATE approval SET state = \'answered\', answer = $1, answered = $2 WHERE "user" = $3 AND id = $4 AND state = \'waiting\'', [JSON.stringify(how.answered), this.deps.now(), scope.user, id])).changes > 0;
        }
        return (await db.run('UPDATE approval SET state = \'taken_down\' WHERE "user" = $1 AND id = $2 AND state = \'waiting\'', [scope.user, id])).changes > 0;
      },
      "answered" in how ? "keeping your word on a question" : "taking a question down",
    );
    if (changed) this.#told(scope.user, row.chat, row.turn, row.job);
  }

  /** His word on a question: handed to the harness by the question's id, and kept once it lands. */
  async answer(user: string, id: string, answer: ApprovalAnswer): Promise<Answered> {
    if (this.deliver !== undefined) {
      const done = await this.deliver(user, id, answer);
      if (done.answered) {
        const row = await this.deps.db.get<{ chat: string; turn: string | null; job: string | null; state: string }>(
          'SELECT chat, turn, job, state FROM approval WHERE "user" = $1 AND id = $2',
          [user, id],
        );
        if (row !== null && row.state === "waiting") {
          const changed = await this.deps.writes.run(
            async (db) => (await db.run('UPDATE approval SET state = \'answered\', answer = $1, answered = $2 WHERE "user" = $3 AND id = $4 AND state = \'waiting\'', [JSON.stringify(answer), this.deps.now(), user, id])).changes > 0,
            "keeping your word on a question",
          );
          if (changed) this.#told(user, row.chat, row.turn, row.job);
        }
        return { ok: true };
      }
      if (done.why === "closed") return { ok: false, why: "closed" };
      if (done.why === "settled") return { ok: false, why: "settled" };
      const row = await this.deps.db.get<{ state: string }>('SELECT state FROM approval WHERE "user" = $1 AND id = $2', [user, id]);
      return { ok: false, why: row !== null && row.state !== "waiting" ? "settled" : "unknown" };
    }
    const row = await this.deps.db.get<{ state: string }>('SELECT state FROM approval WHERE "user" = $1 AND id = $2', [user, id]);
    return { ok: false, why: row === null ? "unknown" : "settled" };
  }

  /** A question asked, answered or taken down, told to whoever follows it: the chat's turn, and the job it was asked in. */
  #told(user: string, chat: string, turn: string | null, job: string | null): void {
    if (chat !== "") this.deps.changed?.(chat, turn);
    if (job !== null) this.deps.jobAsked?.(user, job);
  }

  /** The questions a job asked, waiting first, then in the order asked. */
  async ofJob(user: string, job: string): Promise<ApprovalRow[]> {
    return (await this.deps.db.all<ApprovalDb>(
      'SELECT id, chat, turn, job, agent, call, tool, lane, args, asked, state, answer, answered FROM approval WHERE "user" = $1 AND job = $2 ORDER BY CASE state WHEN \'waiting\' THEN 0 ELSE 1 END, asked, id',
      [user, job],
    )).map(rowOf);
  }

  /** The questions of a turn (waiting first, then in the order asked), or of a chat's work tied to no turn (`turn` null). */
  async ofTurn(user: string, chat: string, turn: string | null): Promise<ApprovalRow[]> {
    const rows = await this.deps.db.all<ApprovalDb>(
      'SELECT id, chat, turn, job, agent, call, tool, lane, args, asked, state, answer, answered FROM approval WHERE "user" = $1 AND chat = $2 AND turn IS NOT DISTINCT FROM $3 ORDER BY CASE state WHEN \'waiting\' THEN 0 ELSE 1 END, asked, id',
      [user, chat, turn],
    );
    return rows.map(rowOf);
  }

  /** The questions of a chat that wait for his word now. */
  async waitingIn(user: string, chat: string): Promise<ApprovalRow[]> {
    return (await this.deps.db.all<ApprovalDb>(
      'SELECT id, chat, turn, job, agent, call, tool, lane, args, asked, state, answer, answered FROM approval WHERE "user" = $1 AND chat = $2 AND state = \'waiting\' ORDER BY asked, id',
      [user, chat],
    )).map(rowOf);
  }

  /** The questions that wait for his word now, in every chat. */
  async waitingOf(user: string): Promise<ApprovalRow[]> {
    return (await this.deps.db.all<ApprovalDb>(
      'SELECT id, chat, turn, job, agent, call, tool, lane, args, asked, state, answer, answered FROM approval WHERE "user" = $1 AND state = \'waiting\' ORDER BY asked, id',
      [user],
    )).map(rowOf);
  }

  /** The cards, chips and approvals the earlier engine kept for a turn carried in, as they were (the `chip` table, source `import`). */
  async chipsOf(user: string, chat: string, turn: string): Promise<{ id: string; kind: string; at: number; data: JsonValue }[]> {
    return (await this.deps.db.all<{ id: string; kind: string; at: number; data: string }>(
      'SELECT id, kind, at, data FROM chip WHERE "user" = $1 AND chat = $2 AND turn = $3 ORDER BY at, id',
      [user, chat, turn],
    )).map((r) => ({ id: r.id, kind: r.kind, at: r.at, data: JSON.parse(r.data) as JsonValue }));
  }
}

/** Whether an engine approval ask is a foreground staging/promising call (asked once per turn at Confirm) rather than a `deliver` call. */
function isStagingAsk(tool: string, args: JsonValue): boolean {
  if (tool !== "world_apply") return false;
  if (!isRecord(args) || !Array.isArray(args.operations)) return false;
  const ops = args.operations.filter((x): x is Record<string, JsonValue> => isRecord(x)).map((op) => op.op);
  if (ops.length === 0) return false;
  return ops.every((op) => op === "stage" || op === "promise");
}

/** Whether a body is an answer: go, or no with a reason, as the card sends it. */
export function answerOf(body: unknown): ApprovalAnswer | null {
  if (!isRecord(body) || typeof body.go !== "boolean") return null;
  return body.go ? { go: true } : { go: false, ...(typeof body.reason === "string" && body.reason.trim() !== "" ? { reason: body.reason.trim() } : {}) };
}

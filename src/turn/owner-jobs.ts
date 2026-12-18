// What a job recorded, listed with the job and kept until he undoes it (plan §12, §10.9, §6.3; R-26, R-27,
// R-29). Every writer records a job's call through the store's one write target (`writeTarget`): a job
// an agent started records with its starting turn, a job he started (no turn) as his own changes of the
// chat, with the job, which take effect before the first turn that begins after the job ends and stay
// when turns are swiped or deleted. These routes list what one job recorded, change by change, with its
// source, what it cites and whether it applied, beside the job's evidence (the gap checks and consents
// it was told, `toldRows`), and which later change of his undid each; and undo one change of it, or all
// of it, as his own, by the road a thread's Undo takes (`Talks.undoAll`): a change made in an edit of his
// is taken back with the whole edit, the store recording the changes reversing it at the chat's head,
// citing what they undo; nothing recorded is taken away.

import type { JobView } from "../app/host-contracts";
import { route, RouteError, shape } from "../app";
import { leftLines, playAnswers } from "../play/service";
import { isRecord } from "../shared/json";
import { shownChange } from "../shared/cast-projection";
import { type ChangeLimits, UNDOES } from "../store/change-units";
import { pgBigintArray } from "../store/pg-sql";
import { requireEvidence } from "./evidence/scope";
import { RPE_GUIDANCE } from "../tree";
import { toldRows } from "./events";
import type { Turns } from "./lane";
import { deskTool } from "./desk-effects";
import { report, undoAnswer, undoReply } from "./review";
import { toldShown } from "./shapes";

const T = shape.text();
const nullable = shape.nullable;

const jobChange = shape.named(
  "JobChange",
  "One change a job recorded: its id, its lane and operation, its value, who decided it, where it came from, how sure it is, what it cites, whether it applied, its reports, the tool whose call made it (for a change an Assistant's tool made in the job; null for an engine write), the changes of his that undid it, the other changes that go with it (of the edit or the unit it was made in, which one Undo takes back whole), whether it is taken back already (by its own Undo or with those), and what undoing it would do now: the operations it would record (none: an Undo would take nothing back) and what would be left, as report codes and, each part one sentence, in the play answers' words, its kind, what it was done to and why it stays (a change applied and not taken back; for any other, nothing).",
  shape.object({
    id: T,
    lane: T,
    op: T,
    value: shape.json(),
    by: nullable(T),
    source: nullable(T),
    standing: nullable(T),
    precision: nullable(T),
    cite: shape.json(),
    applied: shape.yesNo(),
    reports: shape.list(report),
    tool: nullable(T),
    undoneBy: shape.list(T),
    together: shape.list(T),
    undone: shape.yesNo(),
    undo: shape.object({ ops: shape.list(T), left: shape.list(report), leftWords: shape.list(T) }),
  }),
);

const jobChangesReply = shape.named(
  "JobChangesReply",
  "What a job recorded, change by change in the order recorded, and the evidence it was told as it went (its gap checks, consents and rules fired).",
  shape.object({ job: T, changes: shape.list(jobChange), told: toldShown }),
);

/**
 * What the routes do with what a job recorded, as functions, for the parts of RPE that read and undo it as the page does (the Assistant's
 * tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function ownerJobOps(turns: Turns) {
  /** The user's job by id; a 404 for one he has none by. */
  const jobOf = async (user: string, id: string): Promise<JobView> => {
    const job = await turns.harness.jobs.get(user, id);
    if (job === undefined) throw new RouteError(404, `There is no job ${id}.`);
    requireEvidence(job.scope.user === user && job.id === id && job.scope.session, "stale");
    return job;
  };

  // The single-row seek is repeated under the writer lock for every member.
  // An owned job's tool links need both its persisted session and their target.
  const belongs = async (user: string, job: JobView, id: number): Promise<boolean> => {
    if (job.scope.user !== user) return false;
    const candidate = await turns.store.db.get<{ tool: string }>(
      'SELECT tool FROM talk_change WHERE "user" = $1 AND talk = $2 AND change = $3 AND octet_length(tool) <= 32',
      [user, job.scope.session, id],
    );
    const desk = candidate && deskTool(candidate.tool);
    return (await turns.store.db.get(
      `SELECT 1 FROM change c
      LEFT JOIN turn t ON t."user" = c."user" AND t.id = c.turn
      JOIN chat h ON h."user" = c."user" AND h.id = coalesce(c.chat, t.chat) AND h.deleted IS NULL
      JOIN job j ON j."user" = c."user" AND j.id = $3 AND j.chat = $4 AND j.turn IS NOT DISTINCT FROM $5 AND j.value IS NOT NULL AND j.state = $8
      WHERE c."user" = $1 AND c.id = $2 AND c.op <> 'cast.observe' AND
        ((c.job = j.id AND h.id = j.chat AND c.turn = coalesce(j.turn, '')
            AND NOT EXISTS (SELECT 1 FROM talk_change WHERE "user" = c."user" AND change = c.id)) OR
          ((c.job IS NULL OR c.job = j.id) AND (j.chat = '' OR j.chat = h.id OR $7::boolean) AND EXISTS (
            SELECT 1 FROM talk_change l JOIN own_job o ON o."user" = l."user" AND o.session = l.talk
            WHERE j.turn IS NULL AND l."user" = c."user" AND l.change = c.id AND l.talk = $6 AND o.job = j.id
              AND l.target = h.id AND l.invocation IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM talk WHERE "user" = l."user" AND id = l.talk)
          )))`,
      [user, id, job.id, job.scope.chat ?? "", job.scope.turn ?? null, job.scope.session, Boolean(desk), job.state],
    )) !== null;
  };

  /**
   * What the job recorded, in the order recorded: with the turn that started it, or among his own changes of its chat (an engine
   * write's, kept with the job); and, for a job of his own, what the Assistant's tools changed in it (`talk_change`, by its session, as a
   * thread's are), of whichever chat. None but those for a job of no chat.
   */
  const candidates = async (user: string, job: JobView, limits: ChangeLimits): Promise<number[] | undefined> => {
    const db = turns.store.db;
    if (!(await db.get(
      `SELECT 1 FROM job WHERE "user" = $1 AND id = $2 AND chat = $3 AND turn IS NOT DISTINCT FROM $4 AND state = $5
      AND CASE WHEN octet_length(value) <= $6 THEN CASE WHEN public.rpe_try_jsonb(value) IS NOT NULL THEN
        public.rpe_try_jsonb(value)->>'id' = id
        AND public.rpe_try_jsonb(value)#>>'{scope,user}' = "user"
        AND public.rpe_try_jsonb(value)#>>'{scope,session}' = $7
        AND (public.rpe_try_jsonb(value)#>>'{scope,turn}') IS NOT DISTINCT FROM turn
        AND coalesce(public.rpe_try_jsonb(value)#>>'{scope,chat}', '') = chat
        AND public.rpe_try_jsonb(value)->>'state' = state
        AND (public.rpe_try_jsonb(value)->>'ended')::bigint IS NOT DISTINCT FROM $8::bigint END END`,
      [user, job.id, job.scope.chat ?? "", job.scope.turn ?? null, job.state, limits.bytes, job.scope.session, job.ended ?? null],
    ))) return;
    const native = await db.all<{ id: number }>(
      'SELECT id FROM change WHERE "user" = $1 AND job = $2 LIMIT $3',
      [user, job.id, limits.members + 1],
    );
    const linked = await db.all<{ id: number }>(
      'SELECT change AS id FROM talk_change WHERE "user" = $1 AND talk = $2 LIMIT $3',
      [user, job.scope.session, limits.members + 1],
    );
    const ids = [...new Set([...native, ...linked].map((r) => Number(r.id)))].sort((a, b) => a - b);
    if (ids.length > limits.members) return;
    const visible: number[] = [];
    for (const id of ids) {
      if (!(await db.get('SELECT 1 FROM change WHERE "user" = $1 AND id = $2 AND op = \'cast.observe\'', [user, id]))) visible.push(id);
    }
    for (const id of visible) {
      if (!(await belongs(user, job, id))) return undefined;
    }
    return visible;
  };

  /** Each of `ids` with the changes of his that undid it (`cite.undoes`). */
  const undoneBy = async (user: string, ids: readonly number[], limit: number): Promise<Map<number, string[]>> => {
    const by = new Map<number, string[]>();
    if (ids.length === 0) return by;
    const rows = await turns.store.db.all<{ id: number; undoes: number }>(
      `SELECT id, ${UNDOES} AS undoes FROM change WHERE "user" = $1 AND ${UNDOES} = ANY(${pgBigintArray("$2")}) LIMIT $3`,
      [user, JSON.stringify(ids), limit + 1],
    );
    requireEvidence(rows.length <= limit, "unavailable");
    rows.sort((a, b) => Number(a.id) - Number(b.id));
    for (const r of rows) by.set(Number(r.undoes), [...(by.get(Number(r.undoes)) ?? []), String(r.id)]);
    return by;
  };

  return {
    /** What a job recorded, change by change, with what undid each and what an Undo of it would do now, beside the gap checks, consents and rules the job was told. */
    async changes(user: string, id: string) {
      const job = await jobOf(user, id);
      const limits = await turns.receipts.limits(job.scope);
      const words = await playAnswers(RPE_GUIDANCE);
      const candidatesAtRead = await candidates(user, job, limits);
      if (!candidatesAtRead) throw new RouteError(503, "unavailable");
      const { db } = turns.store;
      const s = turns.store.user(user);
      const { rows, units, deferred } = await turns.receipts.jobUnits(user, candidatesAtRead, limits);
      if (deferred.size) throw new RouteError(503, "unavailable");
      const tools = new Map<number, string>();
      const changes = [];
      for (const candidateId of candidatesAtRead) {
        const link = await db.get<{ tool: string }>(
          'SELECT tool FROM talk_change WHERE "user" = $1 AND talk = $2 AND change = $3 AND octet_length(tool) <= $4',
          [user, job.scope.session, candidateId, limits.bytes],
        );
        if (link) tools.set(candidateId, link.tool);
        // A mixed legacy tap may still show the job's own bounded rows, but
        // cannot authorize a preview or reversal. Never infer a desk origin.
        if (!rows.has(candidateId) && (units.get(candidateId)?.issue !== "uncertain" || !link || deskTool(link.tool))) throw new RouteError(503, "unavailable");
        const row = await s.change(candidateId);
        if (!row || (!rows.has(candidateId) && isRecord(row.cite) && typeof row.cite.tap === "string" && row.cite.tap.startsWith("desk:"))) {
          throw new RouteError(503, "unavailable");
        }
        changes.push(shownChange(row));
      }
      const ids = changes.map((c) => c.id);
      const undone = await undoneBy(user, ids, limits.members);
      const available = new Set(ids);
      const of = { job: job.id };
      const previews = new Map<number, Awaited<ReturnType<typeof s.undoPreview>>>();
      const stamps = new Map<string, string>();
      for (const c of changes) {
        const unit = units.get(c.id);
        if (!c.chat || !rows.get(c.id)?.tap?.startsWith("desk:") || !unit || unit.undone || unit.issue || unit.members[0] !== c.id) continue;
        const stamp = stamps.get(c.chat) ?? (await s.undoStamp(c.chat));
        stamps.set(c.chat, stamp);
        const preview = await turns.store.readChanges(user, { kind: "undo", chat: c.chat, members: unit.members, limits });
        requireEvidence(preview.kind === "undo" && preview.plan.stamp === stamp && (await s.undoStamp(c.chat)) === stamp, "stale");
        previews.set(c.id, { ops: preview.plan.inputs.map((i) => i.op), left: preview.plan.left });
      }
      if (previews.size) {
        for (const [chat, stamp] of stamps) requireEvidence((await s.undoStamp(chat)) === stamp, "stale");
        const current = await turns.receipts.jobUnits(user, ids, limits);
        requireEvidence(JSON.stringify(await candidates(user, job, limits)) === JSON.stringify(ids) && ids.every((changeId) =>
          JSON.stringify(units.get(changeId)) === JSON.stringify(current.units.get(changeId))), "stale");
      }
      let bytes = limits.bytes;
      let remaining = limits.members;
      for (const table of ["consent", "gap_check", "rule_firing"]) {
        const sizes = await db.all<{ size: number }>(
          `SELECT octet_length(body) AS size FROM ${table} WHERE "user" = $1 AND job = $2 LIMIT $3`,
          [user, job.id, remaining + 1],
        );
        remaining -= sizes.length;
        bytes -= sizes.reduce((sum, r) => sum + Number(r.size), 0);
        if (remaining < 0 || bytes < 0) throw new RouteError(503, "unavailable");
      }
      const changeEntries = [];
      for (const c of changes) {
        // What an Undo of it would do now, as the undo route would find it: a change whose turn left the chat's story is taken back by nothing.
        const unit = units.get(c.id);
        const proven = unit && !unit.issue && unit.members.every((member) => available.has(member));
        const first = unit?.members[0] ?? c.id;
        const undo = !proven ? { ops: [], left: [{ code: "not_reversible" }] } :
          c.applied && !unit.undone ? previews.get(first) ?? (await s.undoPreview(c.id, limits)) : { ops: [], left: [] };
        if (proven && c.applied) previews.set(first, undo);
        const entry = {
          id: String(c.id),
          lane: c.lane,
          op: c.op,
          value: c.value,
          by: c.by,
          source: c.source,
          standing: c.standing,
          precision: c.precision,
          cite: c.cite,
          applied: c.applied,
          reports: c.reports,
          tool: tools.get(c.id) ?? null,
          undoneBy: undone.get(c.id) ?? [],
          together: (proven ? unit.members : []).filter((other) => other !== c.id).map(String),
          undone: proven ? unit.undone : false,
          undo: { ...undo, leftWords: leftLines(words, undo.left) },
        };
        bytes -= Buffer.byteLength(JSON.stringify(entry));
        if (bytes < 0) throw new RouteError(503, "unavailable");
        changeEntries.push(entry);
      }
      const page = {
        job: job.id,
        changes: changeEntries,
        told: {
          gapChecks: (await toldRows(db, user, "gap-check", of)).map((r) => ({ check: r.body, at: r.at })),
          consents: (await toldRows(db, user, "consent", of)).map((r) => ({ grant: r.body, at: r.at })),
          rules: (await toldRows(db, user, "rule", of)).map((r) => ({ firing: r.body, at: r.at })),
          attachments: [],
          dropped: [],
        },
      };
      if (Buffer.byteLength(JSON.stringify(page)) > limits.bytes) throw new RouteError(503, "unavailable");
      return page;
    },
    /** Undoes one change a job recorded, as the user's own, by the thread's road: a change made in an edit with the whole edit. */
    async undoChange(user: string, id: string, change: string, signal?: AbortSignal) {
      const job = await jobOf(user, id);
      const changeId = Number(change);
      if (!Number.isSafeInteger(changeId) || !(await belongs(user, job, changeId))) throw new RouteError(404, `Job ${job.id} recorded no change ${change}.`);
      return await undoAnswer(await turns.receipts.undoAll(user, [changeId], (member) => belongs(user, job, member), await turns.receipts.limits(job.scope), signal, { kind: "job", job: job.id, scope: job.scope }));
    },
    /** Undoes all a job recorded that is not taken back yet, the newest first, as the user's own, by the same road, one whole group at a time. */
    async undoAll(user: string, id: string, signal?: AbortSignal) {
      const job = await jobOf(user, id);
      const limits = await turns.receipts.limits(job.scope);
      const ids = await candidates(user, job, limits);
      if (!ids) return await undoAnswer({ changes: [], left: [{ code: "not_reversible" }] });
      return await undoAnswer(await turns.receipts.undoAll(user, ids.reverse(), (member) => belongs(user, job, member), limits, signal, { kind: "job", job: job.id, scope: job.scope }));
    },
  };
}

export function ownerJobRoutes(turns: Turns) {
  const ops = ownerJobOps(turns);
  return [
    route({
      method: "GET",
      path: "/api/v1/jobs/:job/changes",
      access: "page",
      group: "jobs",
      does: "What a job recorded, change by change, with its source, what it cites, whether it applied and what undid it, beside the gap checks, consents and rules the job was told.",
      reply: jobChangesReply,
      handle: ({ user, params }) => ops.changes(user, params.job),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/changes/:change/undo",
      access: "page",
      group: "jobs",
      does: "Undoes one change a job recorded, as his own: the changes reversing it are recorded at the chat's head, citing it. Says what was recorded and what is left, as report codes and in the play answers' words.",
      reply: undoReply,
      handle: ({ user, params, signal }) => ops.undoChange(user, params.job, params.change, signal),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/undo",
      access: "page",
      group: "jobs",
      does: "Undoes all a job recorded that no change of his undid yet, the newest first, as his own. Says what was recorded and what is left, as report codes and in the play answers' words.",
      reply: undoReply,
      handle: ({ user, params, signal }) => ops.undoAll(user, params.job, signal),
    }),
  ] as const;
}

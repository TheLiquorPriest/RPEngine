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

import type { JobView } from "rp-harness/contract";
import { route, RouteError, shape } from "../app";
import { leftLines, playAnswers } from "../play/service";
import { shownChange } from "../shared/cast-projection";
import { UNDOES } from "../store/change-units";
import type { ChangeRow } from "../store";
import { RPE_GUIDANCE } from "../tree";
import { toldRows } from "./events";
import type { Turns } from "./lane";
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
    return job;
  };

  // The single-row seek is repeated under the writer lock for every member.
  // An owned job's tool links need both its persisted session and their target.
  const belongs = (user: string, job: JobView, id: number): boolean => {
    if (job.scope.user !== user) return false;
    return turns.store.db.query(`SELECT 1 FROM change c
      LEFT JOIN turn t ON t.user = c.user AND t.id = c.turn
      JOIN chat h ON h.user = c.user AND h.id = coalesce(c.chat, t.chat) AND h.deleted IS NULL
      JOIN job j ON j.user = c.user AND j.id = ?3 AND j.chat = ?4 AND j.turn IS ?5 AND j.value IS NOT NULL
      WHERE c.user = ?1 AND c.id = ?2 AND c.op <> 'cast.observe' AND
        ((c.job = j.id AND h.id = j.chat AND c.turn = coalesce(j.turn, '')) OR
          ((c.job IS NULL OR c.job = j.id) AND (j.chat = '' OR j.chat = h.id) AND EXISTS (
            SELECT 1 FROM talk_change l JOIN own_job o ON o.user = l.user AND o.session = l.talk
            WHERE l.user = c.user AND l.change = c.id AND l.talk = ?6 AND o.job = j.id
              AND l.target = h.id AND l.invocation IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM talk WHERE user = l.user AND id = l.talk)
          )))`).get(user, id, job.id, job.scope.chat ?? "", job.scope.turn ?? null, job.scope.session) !== null;
  };

  /**
   * What the job recorded, in the order recorded: with the turn that started it, or among his own changes of its chat (an engine
   * write's, kept with the job); and, for a job of his own, what the Assistant's tools changed in it (`talk_change`, by its session, as a
   * thread's are), of whichever chat. None but those for a job of no chat.
   */
  const recorded = (user: string, job: JobView): ChangeRow[] => {
    const { scope } = job;
    const s = turns.store.user(user);
    const engine = turns.store.db.query<{ id: number }, [string, string]>(
      "SELECT id FROM change INDEXED BY change_job WHERE user = ? AND job = ?"
    ).all(user, job.id).flatMap(({ id }) => belongs(user, job, id) ? s.change(id) ?? [] : []);
    const seen = new Set(engine.map((c) => c.id));
    const tools = [...turns.talks.changes(user, scope.session).values()].flat().flatMap((id) => {
      if (seen.has(id) || !belongs(user, job, id)) return [];
      seen.add(id);
      const row = s.change(id);
      return row === null ? [] : [row];
    });
    return [...engine, ...tools].filter((c) => c.op !== "cast.observe").map(shownChange).sort((a, b) => a.id - b.id);
  };

  /** Each of `ids` with the changes of his that undid it (`cite.undoes`). */
  const undoneBy = (user: string, ids: readonly number[]): Map<number, string[]> => {
    const by = new Map<number, string[]>();
    if (ids.length === 0) return by;
    const rows = turns.store.db
      .query<{ id: number; undoes: number }, [string, string]>(
        `SELECT id, ${UNDOES} AS undoes FROM change INDEXED BY change_undo WHERE user = ? AND ${UNDOES} IN (SELECT value FROM json_each(?)) ORDER BY id`,
      )
      .all(user, JSON.stringify(ids));
    for (const r of rows) by.set(r.undoes, [...(by.get(r.undoes) ?? []), String(r.id)]);
    return by;
  };

  return {
    /** What a job recorded, change by change, with what undid each and what an Undo of it would do now, beside the gap checks, consents and rules the job was told. */
    async changes(user: string, id: string) {
      const job = await jobOf(user, id);
      const limits = await turns.talks.limits(job.scope);
      const words = await playAnswers(RPE_GUIDANCE);
      const changes = recorded(user, job);
      const ids = changes.map((c) => c.id);
      const undone = undoneBy(user, ids);
      const available = new Set(ids);
      const units = turns.talks.unitsFor(user, ids, limits);
      const tools = turns.talks.madeBy(user, job.scope.session);
      const { db } = turns.store;
      const s = turns.store.user(user);
      const of = { job: job.id };
      const previews = new Map<number, ReturnType<typeof s.undoPreview>>();
      return {
        job: job.id,
        changes: changes.map((c) => {
          // What an Undo of it would do now, as the undo route would find it: a change whose turn left the chat's story is taken back by nothing.
          const unit = units.get(c.id);
          const proven = unit && !unit.issue && unit.members.every((member) => available.has(member));
          const first = unit?.members[0] ?? c.id;
          const undo = !proven ? { ops: [], left: [{ code: "not_reversible" }] } :
            c.applied && !unit.undone ? previews.get(first) ?? s.undoPreview(c.id, limits) : { ops: [], left: [] };
          if (proven && c.applied) previews.set(first, undo);
          return {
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
        }),
        told: {
          gapChecks: toldRows(db, user, "gap-check", of).map((r) => ({ check: r.body, at: r.at })),
          consents: toldRows(db, user, "consent", of).map((r) => ({ grant: r.body, at: r.at })),
          rules: toldRows(db, user, "rule", of).map((r) => ({ firing: r.body, at: r.at })),
          attachments: [],
          dropped: [],
        },
      };
    },
    /** Undoes one change a job recorded, as the user's own, by the thread's road: a change made in an edit with the whole edit. */
    async undoChange(user: string, id: string, change: string, signal?: AbortSignal) {
      const job = await jobOf(user, id);
      const changeId = Number(change);
      if (!Number.isSafeInteger(changeId) || !belongs(user, job, changeId)) throw new RouteError(404, `Job ${job.id} recorded no change ${change}.`);
      return await undoAnswer(await turns.talks.undoAll(user, [changeId], (member) => belongs(user, job, member), await turns.talks.limits(job.scope), signal));
    },
    /** Undoes all a job recorded that is not taken back yet, the newest first, as the user's own, by the same road, in one write. */
    async undoAll(user: string, id: string, signal?: AbortSignal) {
      const job = await jobOf(user, id);
      const changes = recorded(user, job);
      const ids = changes.map((c) => c.id).reverse();
      return await undoAnswer(await turns.talks.undoAll(user, ids, (member) => belongs(user, job, member), await turns.talks.limits(job.scope), signal));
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

// A job carried from legacy `jobs.json` (plan §15.2; PlanChatUI-B2), written into PostgreSQL.

import type { PgQueryable } from "../../app";
import type { UserId } from "../../shared/ids";
import type { JobSummary } from "../../shared/jobs";
import { interruptedMessage } from "./home";

export async function writeCarriedJob(db: PgQueryable, user: UserId, job: JobSummary): Promise<void> {
  const status = job.status === "running" ? "interrupted" : job.status;
  await db.run(
    `INSERT INTO build_job ("user", id, kind, world, status, progress, message, input, result, at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT ("user", id) DO UPDATE SET
       kind = EXCLUDED.kind,
       world = EXCLUDED.world,
       status = EXCLUDED.status,
       progress = EXCLUDED.progress,
       message = EXCLUDED.message,
       input = EXCLUDED.input,
       result = EXCLUDED.result,
       at = EXCLUDED.at`,
    [
      user,
      job.jobId,
      job.kind,
      job.worldId,
      status,
      job.progress,
      job.status === "running" ? interruptedMessage(job) : (job.message ?? null),
      JSON.stringify(job.input),
      job.result === undefined ? null : JSON.stringify(job.result),
      job.at,
    ],
  );
}

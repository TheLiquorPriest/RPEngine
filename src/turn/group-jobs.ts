// The jobs he starts from the Cast page for the session that plays a character (`job-routes.ts`, `ownJobs`), and how a group's such job
// is known to be for the members it was started for. Their briefs are the lines of `.prompts/cast-jobs.md`: one character's, or a
// group's members' with their names in `{{names}}`. RPH keeps a job's brief for its whole life (a restart, a resume), so the members of
// a group's job are read back from it (`membersOfBrief`), by the line of its purpose, wherever they are asked for: the members' views
// of its stretches (`events.ts`) and the chat's jobs as what waits reads them (`lane.ts`).

import { loadGuidance } from "../app/guidance";
import { type Group, membersOfBrief } from "../cast/ensemble";
import type { Member } from "../cast/record";
import { IN_ORDER_PURPOSE } from "../cast/waiting";
import type { FilesPort, Scope } from "rp-harness/contract";

/** The part whose lines brief the jobs he starts for the session that plays a character. */
export const CAST_JOBS_PART = "cast-jobs";
/** The part whose lines brief the company jobs RPE starts outside a reply's path (`known`, `books`, `build_further`, `deliver`). */
export const COMPANY_JOBS_PART = "company-jobs";
/** The purpose a character's own agent is started for when it takes in what it perceived (plan 3.2 §6.3). */
export const TAKE_IN_PURPOSE = "take-in";
/** The purpose a character's or group's session is started for by the Cast page's Weigh what is carried press (`4.73 (e)`). */
export const WEIGH_PURPOSE = "weigh";
/** The purpose the keeper is started for by the Cast page's Go over what is known press (`4.73 (e)`). */
export const KNOWN_PURPOSE = "known";
/** The purpose the user's character's understudy session is started for by the Cast page's Prepare the understudy press (`4.73 (e)`). */
export const PREPARE_PURPOSE = "prepare";
export { IN_ORDER_PURPOSE };

/** The Cast page jobs of played sessions, each with its briefs (one character's, a group's members') and the line that names one going on. */
export const OWN_JOBS = {
  [TAKE_IN_PURPOSE]: { brief: "take_in", members: "take_in_members", going: "page_take_in_going" },
  [IN_ORDER_PURPOSE]: { brief: "in_order", members: "in_order_members", going: "page_in_order_going" },
  [WEIGH_PURPOSE]: { brief: "weigh", members: "weigh_members", going: "page_in_order_going" },
} as const;
export type OwnPurpose = keyof typeof OWN_JOBS;

/** Whether a purpose is one of those character/group Cast page jobs. */
export function isOwnPurpose(purpose: string | undefined): purpose is OwnPurpose {
  return purpose === TAKE_IN_PURPOSE || purpose === IN_ORDER_PURPOSE || purpose === WEIGH_PURPOSE;
}

/**
 * How the members of a group a job of its session is for are read back from its brief (`membersOfBrief`), by the line of its purpose
 * as the chat's guidance words it now, the part read once for every job asked of; a job of another purpose by its whole brief. None
 * where it names none.
 */
export async function groupJobReader(files: Pick<FilesPort, "layers" | "read">, scope: Scope): Promise<(group: Pick<Group, "members">, job: { brief: string; for?: string }) => Member[]> {
  const part = await loadGuidance(files, scope).part(CAST_JOBS_PART);
  return (group, job) => {
    if (!isOwnPurpose(job.for) || part?.format !== "lines") return membersOfBrief(group, job.brief, null);
    const name = OWN_JOBS[job.for].members;
    return membersOfBrief(group, job.brief, (names) => part.line(name, { names }) ?? null);
  };
}

/** The members of `group` one job of its session is for (`groupJobReader`). */
export async function groupJobMembers(files: Pick<FilesPort, "layers" | "read">, scope: Scope, group: Pick<Group, "members">, job: { brief: string; for?: string }): Promise<Member[]> {
  return (await groupJobReader(files, scope))(group, job);
}

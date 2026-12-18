// Cast jobs keep the selection made at admission. Busy checks survive regrouping, but a private
// view also requires current membership. Only legacy jobs need their brief read back (5.carry).

import { loadGuidance } from "../app/guidance";
import { castHere, type Group, groupsOn, membersOfBrief, playsGroup } from "../cast/ensemble";
import { castingItemId, type Member } from "../cast/record";
import { groupKey } from "../shared/cast-group";
import type { Store } from "../store";
import { IN_ORDER_PURPOSE, type JobRead } from "../cast/waiting";
import type { FilesPort } from "rp-harness/contracts";
import type { JobView, Scope } from "../app/host-contracts";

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

type Selection = Pick<JobView, "brief" | "for" | "memberIds">;
type BriefFiles = Pick<FilesPort, "layers" | "read">;

async function groupJobReader(files: BriefFiles, scope: Scope) {
  const part = await loadGuidance(files, scope).part(CAST_JOBS_PART);
  return <T extends Pick<Member, "character">>(group: { members: readonly T[] }, job: Selection): T[] => {
    if (!isOwnPurpose(job.for) || part?.format !== "lines") return membersOfBrief(group, job.brief, null);
    const name = OWN_JOBS[job.for].members;
    return membersOfBrief(group, job.brief, (names) => part.line(name, { names }) ?? null);
  };
}

/** Include former members when reading old briefs so a shorter name cannot take over a departed member's selection. */
function pastMembers(here: ReturnType<typeof castHere>) {
  const candidates = new Map<string, Pick<Member, "character">[]>();
  if (here) for (const character of here.characters) {
    const rows = here.record.items.get(castingItemId(character.id))?.rows ?? [];
    const keys = new Set(rows.flatMap(({ value }) => typeof value.group === "string" ? [groupKey(value.group)] : []));
    for (const key of keys) {
      const members = candidates.get(key) ?? [];
      members.push({ character });
      candidates.set(key, members);
    }
  }
  return candidates;
}

/** Intersect the admitted selection with membership both at the requested reading and now. */
export async function groupJobMembers(store: Store, files: BriefFiles, scope: Scope, group: Group, job: Selection): Promise<Member[]> {
  if (job.memberIds?.length === 0) return [];
  const here = await store.afar(() => castHere(store, scope.user, scope.chat, null));
  const current = here && groupsOn(here.record, here.characters).get(group.key);
  if (!current) return [];
  const ids = job.memberIds ?? (await groupJobReader(files, scope))({ members: pastMembers(here).get(group.key) ?? [] }, job).map((m) => m.character.id);
  const admitted = new Set(ids);
  const allowed = new Set(current.members.filter((m) => admitted.has(m.character.id)).map((m) => m.character.id));
  return group.members.filter((m) => allowed.has(m.character.id));
}

/** Project only scoped jobs. A legacy Cast brief can name someone no longer in the group.
 * If the selection is lost, hold plausible past and present members for admission, never for reading. */
export async function castJobReads(store: Store, files: BriefFiles, scope: Scope, jobs: readonly JobView[]): Promise<JobRead[]> {
  const scoped = jobs.filter((j) => j.scope.user === scope.user && j.scope.chat === scope.chat);
  const legacy = scoped.some((j) => playsGroup({ definition: j.agent }) && j.memberIds === undefined);
  const read = legacy ? await groupJobReader(files, scope) : null;
  const here = legacy ? await store.afar(() => castHere(store, scope.user, scope.chat, null)) : null;
  const groups = here && groupsOn(here.record, here.characters);
  const candidates = pastMembers(here);
  return scoped.map((j): JobRead => {
    const common = { id: j.id, ...(j.for !== undefined ? { for: j.for } : {}), state: j.state, started: j.started, ended: j.ended ?? null, turn: j.scope.turn ?? null };
    if (!playsGroup({ definition: j.agent })) return { ...common, plays: j.plays ?? null };
    const key = groupKey(j.plays ?? "");
    let members = j.memberIds;
    if (members === undefined && read !== null) {
      const own = isOwnPurpose(j.for);
      const possible = (own ? candidates.get(key) : groups?.get(key)?.members) ?? [];
      const named = read({ members: possible }, j);
      members = (own && !named.length ? possible : named).map((m) => m.character.id);
    }
    return { ...common, plays: null, ...(j.plays !== undefined ? { group: j.plays } : {}), members: [...new Set(members)] };
  });
}

// The jobs as the Jobs page shows and steers them (plan §13.5, §14 l.1548, l.1560; App. A `JobsApi`), each
// route a call of RPH's jobs, live view or usage, declared in the route form so the page's types are
// written from it: the user's jobs a page at a time, of every chat or of one, in one state or all, the
// newest started first, each by its row (what a list shows of it); one job whole, alone or with its run's
// trace, the calls it made and how full each of its agents' windows is; what a job he started was told (its gap checks, consents and rules fired); the
// switches over all his jobs with the limits in force for jobs and the day's use against each that
// counts one; and every control. He starts any job, as his own and tied to no turn (R-27): of a chat, or
// of no chat (C-23); and, from the Cast page, the job in which a character's own agent takes in what it
// has perceived and not yet taken in: one for each character the cast holds by the names given, none for
// one whose own agent is at work already in a job. He starts again a job that was interrupted, failed or cancelled, with the same
// task; carries on one stopped at one of its limits with more; resumes an interrupted one from its own
// session; holds one that waits and lets it go; pauses one that runs and lets it go; says a word to
// one that runs; answers one that asks; cancels one. Where RPH starts nothing or a control does
// nothing, its fact is answered in words for the page, with a status by what kind of fact it is. A
// job's change of state reaches every page that follows his jobs through `JOB_KIND` (`jobs.ts`).

import { steerOps } from "./steer";
import type { SteerAction, SteerCall } from "./steer-binding";
import type { SteerPress } from "../shared/steer";
import { jobPressQuery, pressShape, queryPress, receiptShape } from "./steer-routes";
import type { JobAnswer, JobLimits, JobRefusal, JobResumeOptions, JobState, JobView, JsonObject, Ref, ResumePoint, RunScope, Scope, Usage, UserScope } from "rp-harness/contract";
import { loadGuidance } from "../app/guidance";
import { agentOperation, agentRef, effort, type Exactly, type Holds, type Infer, jobRow, jobView, liveWatchSummaryShape, route, RouteError, runWaitShape, shape, taskGraphNodeShape, traceRecord, usage, waitViewShape } from "../app";
import { addCharacter, CAST_ANSWERS, CAST_PLAYER_MIND, CAST_UNDERSTUDY, type Character, findCharacter, isGoing, isUserCharacter, type JobRead, playedByIn, understudyOf, worldAt, writeCast } from "../cast";
import { castHere, type Group, playerOf } from "../cast/ensemble";
import { castClock } from "../cast/kit";
import { castingInForce, castingItemId } from "../cast/record";
import { anyWaits, isFor, jobsAt, recordWaits, waitsUnasked } from "../cast/waiting";
import { textOf } from "../iface/texts";
import { ENSEMBLE_DEFINITION } from "../shared/cast-group";
import { CAST_JOBS_PART, COMPANY_JOBS_PART, IN_ORDER_PURPOSE, isOwnPurpose, KNOWN_PURPOSE, OWN_JOBS, type OwnPurpose, PREPARE_PURPOSE, TAKE_IN_PURPOSE, WEIGH_PURPOSE } from "./group-jobs";
import { type ConfigRead, portTexts, readConfig } from "../app/config-read";
import { harnessSettings } from "../app/setting-list";
import { toldRows } from "./events";
import { jobRowOf } from "./jobs";
import { readJobRecord, recordQuery, recordReply } from "./job-record";
import type { Turns } from "./lane";
import { readLiveDoc, readTaskGraph, summarizeLiveDoc, summarizeTaskGraph } from "./watches";
import type { Expected } from "./own-jobs";
import { ownerJobRoutes } from "./owner-jobs";
import { jobsPage, turnSettings } from "./settings";
import { jobToldReply, resumePoint } from "./shapes";
import { NO_SESSION, tokenCount } from "./turns";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;

/** Keep the private Cast selection and migration metadata off page and Assistant responses. */
function wholeOf(job: JobView): JobView {
  const carried: JobView & { transcript?: unknown; carried?: unknown } = job;
  const { memberIds: _memberIds, transcript: _transcript, carried: _carried, ...whole } = carried;
  return whole;
}

/** Why RPH started no job, or why a control of one did nothing, in RPE's words for the page: RPH gives the fact and its numbers. */
export function refusalWords(refusal: JobRefusal): string {
  switch (refusal.refused) {
    case "off":
      return "jobs are switched off on the Jobs page.";
    case "day-count":
      return `${refusal.value} jobs${refusal.connection !== undefined ? ` on connection ${refusal.connection}` : ""} were started in the last 24 hours, and the setting allows ${refusal.max}.`;
    case "day-tokens":
      return `jobs spent ${refusal.value} tokens in the last 24 hours, and the setting allows ${refusal.max}.`;
    case "limit":
      return `the job's ${refusal.limit} limit is ${refusal.value}, and a limit is a whole number above 0.`;
    case "agent":
      return `there is no agent definition ${refusal.agent} in force, or no model for it to run on.`;
    case "no-job":
      return `there is no job ${refusal.id}.`;
    case "state":
      return `job ${refusal.id} is ${refusal.state}; that is done only to a job that is ${refusal.applies.join(" or ")}.`;
    case "not-at-limit":
      return `job ${refusal.id} did not stop at one of its limits, so more of one would not let it go on.`;
    // The hook's reason is said in its own words.
    case "hook":
      return `your hook ${refusal.hook} kept it from starting: ${refusal.reason}`;
    case "connection":
      return `there is no connection ${refusal.connection} of yours.`;
    case "part":
      return `the part ${refusal.part} is missing, switched off, or not as a tag check needs it.`;
    case "point":
      return `job ${refusal.id}'s work holds no call ${refusal.call} to go back to.`;
    case "too-large":
      return `the ${refusal.agent}'s start is ${refusal.start} tokens and its model has room for ${refusal.room}: give it a connection with a larger window, or a smaller start.`;
  }
}

/** The status a refusal is answered with: a job or an agent that is not there, input that cannot be taken, or a state that does not allow it. */
export function refusalStatus(refusal: JobRefusal): number {
  switch (refusal.refused) {
    case "no-job":
    case "connection":
      return 404;
    case "limit":
    case "agent":
    case "too-large":
      return 400;
    default:
      return 409;
  }
}

/** A job's view as RPH answers it, or its refusal thrown as the route's answer, led by `lead`. */
function viewOrThrow(answer: JobView | JobRefusal, lead: string): JobView {
  if ("refused" in answer) throw new RouteError(refusalStatus(answer), `${lead}: ${refusalWords(answer)}`);
  return wholeOf(answer);
}

const jobState = shape.oneOf("queued", "held", "running", "asking", "done", "failed", "cancelled", "off-path", "interrupted");
type JobStateMirrored = Holds<Exactly<Infer<typeof jobState>, JobState>>;

/** The states a list's query names, a comma between two; a 400 that names the states a job can be in for one that is none of them. */
function statesIn(given: string): JobState[] {
  const named = given.split(",").map((s) => s.trim());
  const unknown = named.filter((s) => !(jobState.values as readonly string[]).includes(s));
  if (unknown.length > 0) throw new RouteError(400, `The query's state names ${unknown.map((s) => JSON.stringify(s)).join(", ")}, which is no state a job can be in: each is one of ${jobState.values.join(", ")}, a comma between two.`);
  return named as JobState[];
}

const WHOLE = shape.whole({ least: 1 });
const jobLimitsAsk = shape.named(
  "JobLimitsAsk",
  "Limits a start or a carry-on gives one job, each a whole number above 0: model calls, tokens sent, tokens written, tokens together as the day's job tokens are counted, seconds, and the tokens at which it is held and he is asked whether to go on.",
  shape.object({ calls: opt(WHOLE), tokensIn: opt(WHOLE), tokensOut: opt(WHOLE), tokens: opt(WHOLE), time: opt(WHOLE), askAt: opt(WHOLE) }),
);
type JobLimitsMirrored = Holds<Exactly<Infer<typeof jobLimitsAsk>, JobLimits>>;

const jobStartAsk = shape.named(
  "JobStartAsk",
  "A job he starts: the agent definition it runs as, what it is to do, what it is given by name, and limits of its own.",
  shape.object({
    definition: shape.text({ blank: false }),
    brief: T,
    given: opt(shape.list(T), "What it is given by name, as an agent's attachments are named."),
    for: opt(T, "The purpose it is started for, one its definition names under `purposes:`: its agent is handed that list in place of what the definition gives every start. One the definition does not have hands it what every start is given."),
    leave: opt(shape.list(T), "Names of what it would be handed that this start leaves out."),
    limits: opt(jobLimitsAsk, "Limits of its own: each holds in place of the setting's for this job."),
  }),
);

/** The definition a character's own agent runs as (`.agents/character.md`). */
const CHARACTER_DEFINITION = "character";

const takeInAsk = shape.named(
  "TakeInAsk",
  "The characters whose records the agents that play them are to work on, by their names as the cast holds them, and which work: take-in (left out), taking in what each has perceived and not yet taken in; in-order, putting each record in order, where all true names every character with something waiting in place of names. A job is started for each character its own session plays, and one for each group's session for the members of it named.",
  shape.object({ characters: opt(shape.list(shape.text({ blank: false }))), for: opt(shape.oneOf("take-in", "in-order")), all: opt(shape.yesNo()) }),
);
const takeInReply = shape.named(
  "TakeInReply",
  "The jobs started, one for each character, each as it stands after the call; and the characters no job was started for, each with why.",
  shape.object({ jobs: shape.list(shape.object({ character: T, job: jobView })), refused: shape.list(shape.object({ character: T, why: T })) }),
);
const jobControlReply = shape.object({ job: opt(jobView), receipt: receiptShape, done: opt(shape.yesNo()) });
const pins = { press: opt(pressShape), question: opt(T), questionRev: opt(T) };
export const jobReply = shape.named("JobReply", "A job as it stands after the call.", shape.object({ job: jobView }));

const castWeighAsk = shape.named(
  "CastWeighAsk",
  "Starts Weigh what is carried jobs (`for: weigh`): for each character named, or with `all` true (or no names) every character a session plays; members of one ensemble group go over theirs in one job.",
  shape.object({ characters: opt(shape.list(shape.text({ blank: false }))), all: opt(shape.yesNo()) }),
);

const castKnownAsk = shape.named(
  "CastKnownAsk",
  "Starts the keeper's Go over what is known job (`for: known`), one person at a time, for the characters named or everyone.",
  shape.object({ characters: opt(shape.list(shape.text({ blank: false }))), all: opt(shape.yesNo()) }),
);

const castKnownReply = shape.named(
  "CastKnownReply",
  "The keeper job started for Go over what is known, the characters it covers, and any names the cast did not hold.",
  shape.object({ job: jobView, characters: shape.list(T), refused: shape.list(shape.object({ character: T, why: T })) }),
);

const castPrepareReply = shape.named(
  "CastPrepareReply",
  "The understudy preparation job (`for: prepare`), or why nothing was started (e.g. `cast.understudy` is `off` or the session has already lived part of the story).",
  shape.object({
    started: shape.yesNo(),
    job: shape.nullable(jobView),
    character: shape.nullable(shape.object({ id: T, name: T })),
    why: shape.nullable(T),
  }),
);

const castPressesReply = shape.named(
  "CastPressesReply",
  "Previews for the three Cast page presses (Weigh what is carried, Go over what is known, Prepare the understudy) and the chat's Cast press jobs listed with the work owed.",
  shape.object({
    weigh: shape.object({ jobs: N, targets: shape.list(T), preview: T }),
    known: shape.object({ characters: shape.list(T), preview: T }),
    prepare: shape.object({
      shown: shape.yesNo(),
      understudy: shape.oneOf("off", "mind", "spirit", "free"),
      hasLived: shape.yesNo(),
      character: shape.nullable(shape.object({ id: T, name: T })),
      preview: T,
    }),
    jobs: shape.list(jobRow),
  }),
);

const runUsage = shape.named(
  "RunUsage",
  "What a run spent, in all, by agent, and by what its agents' calls were for (an agent whose start named none counts in no operation; absent for a run kept before RPH split them).",
  shape.object({ run: T, total: usage, agents: shape.list(shape.object({ agent: agentRef, usage })), operations: opt(shape.list(shape.object({ operation: agentOperation, usage }))) }),
);
const windowGauge = shape.named("WindowGauge", "How full an agent's context is: the tokens it holds, its model's window, and the room kept for its answer.", shape.object({ used: N, window: N, reserve: N }));

const jobShownReply = shape.named(
  "JobShownReply",
  "One job: its record, its run's trace as the live view shows a turn's, what its run spent by agent (null before it spent anything or after the record was let go), how full each of its agents' windows is while it runs, and live wait/retry/task state from the harness's watches.",
  shape.object({
    job: jobView,
    trace: shape.list(traceRecord),
    usage: shape.nullable(runUsage),
    windows: shape.list(shape.object({ agent: agentRef, gauge: windowGauge })),
    waiting: opt(runWaitShape),
    waits: opt(shape.list(waitViewShape)),
    live: opt(liveWatchSummaryShape),
    tasks: opt(shape.list(taskGraphNodeShape)),
  }),
);

const jobLimitShown = shape.named(
  "JobLimitShown",
  "A limit in force for jobs: its setting's key, its value (null: none), and the use it is held against: the jobs running now for the jobs at once, the jobs started over the window for the jobs in a day (with the window and the limit as the harness counts them), else the tokens used over the last 24 hours; null where it counts no use.",
  shape.object({ key: T, value: shape.json(), used: shape.nullable(N), window: opt(N, "For the jobs in a day: the window the count is over, in milliseconds back from now.") }),
);
const jobSwitchesReply = shape.named(
  "JobSwitchesReply",
  "His two switches over all his jobs (switched off: none starts; held: those running wait at their next call and none starts), and the limits in force for jobs with the day's use.",
  shape.object({ off: shape.yesNo(), held: shape.yesNo(), limits: shape.list(jobLimitShown) }),
);

/** Work by key, one call after another: a key's next call starts once its last has ended, however that ended; keys side by side. */
class Gate {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const mine = (this.#tails.get(key) ?? Promise.resolve()).then(work, work);
    const tail = mine.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return mine;
  }
}

/** The one gate of the jobs he starts for the sessions that play characters, by the turns they run on: the Jobs page's routes and the Assistant's tools make their own `jobOps`, and share it. */
const GATES = new WeakMap<Turns, Gate>();
function gateOf(turns: Turns): Gate {
  let gate = GATES.get(turns);
  if (gate === undefined) {
    gate = new Gate();
    GATES.set(turns, gate);
  }
  return gate;
}

/** Whether a job's scope is a chat's (the job of no chat has none, C-23). */
function ofChat(scope: RunScope): scope is Scope {
  return scope.chat !== undefined;
}

export interface JobRoutesDeps {
  turns: Turns;
  /** The levels every chat shares, read now: the limits in force for jobs of no chat. */
  shared(): ConfigRead;
}

/**
 * What the Jobs page's routes do to the user's jobs, as functions, for the parts of RPE that list, start, answer, cancel and start again a
 * job as the page does (the Assistant's tools): each does what its route did, in the same words of refusal, and the routes call them.
 */
export function jobOps(deps: JobRoutesDeps) {
  const { turns } = deps;
  const jobs = turns.harness.jobs;

  /** The user's job by id, whole (`wholeOf`); a 404 for one he has none by. */
  const jobOf = async (user: string, id: string): Promise<JobView> => {
    const job = await jobs.get(user, id);
    if (job === undefined) throw new RouteError(404, `There is no job ${id}.`);
    return wholeOf(job);
  };

  /**
   * What waits on the record of each character of the chat at its newest turn (`recordWaits`), with the session that plays it
   * (`playerOf`), read with `jobs`, the chat's jobs as one reading has them (`castJobs`, every one ended done included): what a job going
   * on has in hand left out, and a mind counted as grown since the job that last put the record in order. Null for a chat the store
   * does not hold.
   */
  const waitsHere = async (user: string, chat: string, jobsNow: readonly JobRead[]) => {
    const here = castHere(turns.store, user, chat, null);
    if (here === null) return null;
    const settings = await turnSettings(turns.files, { user, chat, session: NO_SESSION }, turns.env.log);
    const playedBy = playedByIn(turns.store.db, user, here.chats);
    const size = { tokens: tokenCount(settings.charsPerToken), mindTokens: settings.castStart.mindTokens, clock: castClock(turns.store, user, chat, null) };
    const all = recordWaits(here.record, here.characters, turns.store.user(user).playedOf(here.record.at.turns), jobsAt(jobsNow, here.record.at, Number.POSITIVE_INFINITY, playedBy), size).map((waits) => ({ waits, player: playerOf(here.record, here.characters, waits.character) }));
    return { ...here, all, playedBy };
  };

  /**
   * He starts jobs of the chat, as his own and tied to no turn, in which the agent that plays a character works on its record for
   * `purpose`: one for each character its own session plays (`playerOf`), and one for each group's session for the members of it named.
   * Each name is found as the cast finds it, two names of one character being one. A character whose job was not started is answered
   * with why: a name the cast does not hold; a job of either work going on for that character; a character no session plays,
   * or, for putting a record in order, one with nothing waiting. One call at a time for a chat, whichever work (`gateOf`): the next reads the jobs this one started.
   */
  const ownJobs = (user: string, chat: string, purpose: OwnPurpose, named: readonly string[], all: boolean) => gateOf(turns).run(`${user}\u0000${chat}`, () => ownJobsNow(user, chat, purpose, named, all));

  const ownJobsNow = async (user: string, chat: string, purpose: OwnPurpose, named: readonly string[], all: boolean) => {
    const scope: Scope = { user, chat, session: NO_SESSION };
    const names = [...new Set(named.map((name) => name.trim()).filter((name) => name !== ""))];
    if (names.length === 0 && !all) throw new RouteError(400, "No job was started: no character was named.");
    const guidance = loadGuidance(turns.files, scope);
    const [part, answers] = await Promise.all([guidance.part(CAST_JOBS_PART), guidance.part(CAST_ANSWERS)]);
    const said = (line: string, fields: JsonObject): string => (answers?.format === "lines" ? answers.line(line, fields) : undefined) ?? "";
    const brief = (line: string, fields: JsonObject): string => {
      const text = part?.format === "lines" ? part.line(line, fields) : undefined;
      if (text === undefined || text.trim() === "") throw new RouteError(409, `No job was started: the part ${CAST_JOBS_PART} is switched off or has no line ${line}, which briefs the job.`);
      return text;
    };
    const started: { character: string; job: JobView }[] = [];
    const refused: { character: string; why: string }[] = [];
    // The chat's jobs, read once: those going on, and those ended that put a record in order.
    const jobsNow = await turns.castJobs({ user, chat }, 0);
    const here = await waitsHere(user, chat, jobsNow);
    // A chat the store does not hold holds no character: each name is answered so.
    if (here === null) return { jobs: started, refused: names.map((name) => ({ character: name, why: said("no_character", { who: name }) })) };
    const of = new Map(here.all.map((w) => [w.waits.character.id, w]));
    const understudyRead = readConfig(await portTexts(turns.files, scope), turns.env.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
    const understudyMode = understudyOf(understudyRead);
    // Each name as the cast finds it, by name or id: two names of one character are one character, and one the cast does not hold is answered so.
    const characters = new Map<string, Character>();
    if (all) {
      for (const w of here.all) {
        if (w.player === null) continue;
        if (understudyMode === "off" && isUserCharacter(turns.store, user, chat, w.waits.character)) continue;
        if (purpose === WEIGH_PURPOSE || waitsUnasked(w.waits)) characters.set(w.waits.character.id, w.waits.character);
      }
    }
    for (const name of names) {
      const character = findCharacter(turns.store.db, user, here.chats, name);
      if (character === null) refused.push({ character: name, why: said("no_character", { who: name }) });
      else if (!characters.has(character.id)) characters.set(character.id, character);
    }
    // One job going on on a character's record at a time, whichever of the works: a job of its group's session for other members
    // holds nothing back, nor does a job of its own agent for anything else.
    const work = jobsNow.filter((job) => isGoing(job) && isOwnPurpose(job.for));
    const lines = OWN_JOBS[purpose];
    // Whom each job is for, in the order the characters came: a character alone, or a group's members together.
    const units: ({ character: Character } | { group: Group; members: Character[] })[] = [];
    for (const character of characters.values()) {
      const w = of.get(character.id);
      const player = w?.player ?? null;
      if (understudyMode === "off" && isUserCharacter(turns.store, user, chat, character)) {
        refused.push({ character: character.name, why: "Your character's understudy is off (cast.understudy), so no session plays them." });
        continue;
      }
      if (player === null) {
        const casting = castingInForce(here.record, character);
        const as: JsonObject = casting === null ? {} : { as: casting.as };
        refused.push({ character: character.name, why: said(purpose === TAKE_IN_PURPOSE ? "page_take_in_not_played" : "page_in_order_not_played", { who: character.name, ...as }) });
        continue;
      }
      // A job going on for the character has what waits for it in hand: it is named in its own line, before anything is said of what waits.
      const busy = work.find((job) => isFor(job, character, here.playedBy));
      if (busy !== undefined) {
        refused.push({ character: character.name, why: said(OWN_JOBS[busy.for as OwnPurpose].going, { who: character.name, job: busy.id }) });
        continue;
      }
      if (purpose === IN_ORDER_PURPOSE && w !== undefined && !anyWaits(w.waits)) {
        refused.push({ character: character.name, why: said("page_in_order_nothing", { who: character.name }) });
        continue;
      }
      if ("group" in player) {
        const together = units.find((j) => "group" in j && j.group.key === player.group.key);
        if (together !== undefined && "members" in together) together.members.push(character);
        else units.push({ group: player.group, members: [character] });
      } else units.push({ character });
    }
    for (const j of units) {
      const def = "character" in j ? CHARACTER_DEFINITION : ENSEMBLE_DEFINITION;
      let expected: Expected | undefined;
      let answer;
      try {
        answer =
          "character" in j
            ? await jobs.start(
                scope,
                { agent: CHARACTER_DEFINITION, brief: brief(lines.brief, { name: j.character.name }), plays: j.character.name, for: purpose },
                () => {
                  expected = turns.ownJobs.expect({ user, chat, agent: def });
                },
              )
            : await jobs.start(
                scope,
                { agent: ENSEMBLE_DEFINITION, memberIds: j.members.map((m) => m.id), brief: brief(lines.members, { names: textOf(j.members.map((m) => m.name)) }), plays: j.group.key, for: purpose },
                () => {
                  expected = turns.ownJobs.expect({ user, chat, agent: def });
                },
              );
      } finally {
        if (expected !== undefined) turns.ownJobs.forget(expected);
      }
      const who = "character" in j ? j.character.name : textOf(j.members.map((m) => m.name));
      if ("refused" in answer) refused.push({ character: who, why: refusalWords(answer) });
      else started.push({ character: who, job: wholeOf(answer) });
    }
    return { jobs: started, refused };
  };

  /**
   * He starts a job, as his own and tied to no turn (R-27): of the chat the scope names, or of none, which the job's first word from
   * RPH claims (`OwnJobs`).
   */
  const start = async (scope: Scope | UserScope, ask: Infer<typeof jobStartAsk>, call?: SteerCall): Promise<{ job: JobView }> => {
    // Claimed as his only once the chat is placed, as RPH starts it: no other job of the chat built meanwhile takes his start's place.
    let expected: Expected | undefined;
    try {
      const request = {
        agent: ask.definition,
        brief: ask.brief,
        ...(ask.given !== undefined ? { attach: ask.given } : {}),
        ...(ask.for !== undefined && ask.for.trim() !== "" ? { for: ask.for.trim() } : {}),
        ...(ask.leave !== undefined && ask.leave.length > 0 ? { leave: ask.leave } : {}),
        ...(ask.limits !== undefined ? { limits: ask.limits } : {}),
      };
      const view = call && turns.authority?.startJob
        ? await turns.authority.startJob(call, scope, request, turns.ownJobs, () => jobs.start(scope, request))
        : await jobs.start(scope, request, () => {
          expected = turns.ownJobs.expect({ user: scope.user, chat: "chat" in scope ? scope.chat : null, agent: ask.definition });
        });
      return { job: viewOrThrow(view, "No job was started") };
    } finally {
      if (expected !== undefined) turns.ownJobs.forget(expected);
    }
  };

  /** A control of RPH's jobs on one of his jobs: its answer, or its refusal as the route's. */
  const control = async (answer: Promise<JobView | JobRefusal>): Promise<{ job: JobView }> => ({ job: viewOrThrow(await answer, "Nothing was done") });

  // Return a .13 job view only when the same generation is still visible
  // at the command boundary. An uncertain outcome still has its receipt.
  const owner = steerOps(turns);
  async function steer(call: SteerCall, action: Extract<SteerAction, { job: string }>, press?: SteerPress) {
    const { job, ...reply } = await owner.job(call, action, press);
    if (!job) return reply;
    const { target, work, memberIds, asks, ...view } = wholeOf(job);
    return { ...reply, job: { ...view, ...(asks && { asks: { at: asks.at, tokens: asks.tokens } }) } };
  }

  // Kept for the existing tool signatures. An id alone carries no mandate.
  async function tool(user: string, action: Extract<SteerAction, { job: string }>, mandate?: Ref, press?: SteerPress) {
    if (!mandate || !press) throw new RouteError(403, "forbidden");
    const reply = await owner.assistant(user, mandate, action, press);
    if (!reply.done) throw new RouteError(409, reply.receipt.state);
    const job = await jobOf(user, action.job);
    if (job.target?.generation !== reply.receipt.generation) throw new RouteError(409, "stale");
    return { job, ...reply };
  }

  /** The switches, with each limit in force for jobs (for the chat's levels, or the shared ones) and its use: the jobs in a day as the harness counts them, with its window and its limit. */
  const switches = async (user: string, chat: string | undefined) => {
    // The settings that limit jobs, as RPH lists them: its `jobs.*` settings (none per connection) and the day's tokens of every agent.
    const listed = harnessSettings();
    const defs = listed.filter((s) => (s.key.startsWith("jobs.") && !s.key.includes("<")) || s.key === "limits.day.tokens");
    const weightDef = listed.find((d) => d.key === "limits.cachedWeight");
    const read = chat === undefined ? deps.shared() : readConfig(await portTexts(turns.files, { user, chat, session: NO_SESSION }), null, weightDef === undefined ? defs : [...defs, weightDef]);
    const [held, running, day, jobsDay, started] = await Promise.all([jobs.switches(user), jobs.list({ user, states: ["running", "asking"] }), turns.harness.usage.day(user), turns.harness.usage.day(user, "jobs"), jobs.dayCount(chat === undefined ? { user } : { user, chat, session: NO_SESSION })]);
    // Tokens as RPH counts them against a day's cap: sent, a token read again from a cache at `limits.cachedWeight`, and written.
    const weight = weightDef === undefined ? 1 : read.value(weightDef);
    const cached = typeof weight === "number" ? weight : 1;
    const tokens = (u: Usage): number => Math.round(u.input - u.cacheRead + u.cacheRead * cached) + u.output;
    const used: Record<string, number> = {
      "jobs.atOnce": running.jobs.length,
      "jobs.tokensPerDay": tokens(jobsDay),
      "limits.day.tokens": tokens(day),
    };
    // The jobs in a day from the one place that holds jobs to it: the harness's count, its window and its limit.
    const limits = defs.map((def) => (def.key === "jobs.perDay" ? { key: def.key, value: started.max, used: started.count, window: started.window } : { key: def.key, value: read.value(def), used: used[def.key] ?? null }));
    return { off: held.off, held: held.held, limits };
  };

  return {
    jobOf,
    start,
    control,
    /** His jobs a page at a time, of every chat or of one, in the states named (a comma between two) or in any, the newest started first, each by its row. */
    async list(user: string, ask: { chat?: string | undefined; state?: string | undefined; limit: number; after?: string | undefined }) {
      const shared = deps.shared();
      const states = ask.state === undefined ? undefined : statesIn(ask.state);
      const page = await jobs.list({
        user,
        ...(ask.chat !== undefined ? { chat: ask.chat } : {}),
        ...(states !== undefined ? { states } : {}),
        limit: ask.limit,
        ...(ask.after !== undefined ? { cursor: ask.after } : {}),
      });
      return { items: page.jobs.map((job) => jobRowOf(job, shared)), next: page.next ?? null };
    },
    /** Cancels a job; one that has ended already is given as it ended. */
    steer,
    cancel: (user: string, job: string, mandate?: Ref, press?: SteerPress) => tool(user, { kind: "cancelJob", job }, mandate, press),
    /** Starts again a job that was interrupted by a restart, failed or was cancelled: a new job of his with the same agent, brief, attachments and limits, tied to no turn. */
    again: async (user: string, id: string) => {
      // Started again, it is a job of his.
      const old = await jobOf(user, id);
      const expected = turns.ownJobs.expect({ user, chat: old.scope.chat ?? null, agent: old.agent });
      try {
        return await control(jobs.again(user, id));
      } finally {
        turns.ownJobs.forget(expected);
      }
    },
    /** Answers a job that asks whether to go on: it goes on in its own session, to the point it asks at next (none: it asks no more), or ends with what it has. */
    answer: (user: string, job: string, answer: JobAnswer, mandate?: Ref, press?: SteerPress, question?: string, questionRev?: string) =>
      tool(user, { kind: "answerJob", job, answer, question, questionRev }, mandate, press),
    /** He starts jobs of the chat, one for each character he names: in each, the agent that plays the character takes in what it has perceived and not yet taken in; a character whose job was not started is answered with why. */
    takeIn: (user: string, chat: string, named: readonly string[]) => ownJobs(user, chat, TAKE_IN_PURPOSE, named, false),
    /**
     * He starts jobs of the chat in which the agent that plays a character puts its record in order: for each character he names, or with
     * `all` every character a session plays with something waiting; a character whose job was not started is answered with why.
     */
    inOrder: (user: string, chat: string, named: readonly string[], all: boolean) => ownJobs(user, chat, IN_ORDER_PURPOSE, named, all),
    /**
     * Cast page press: Weigh what is carried (`for: weigh`). Each person's own session goes over its plans and wants;
     * members of one ensemble group go over theirs in one job.
     */
    weigh: (user: string, chat: string, named: readonly string[], all: boolean) => ownJobs(user, chat, WEIGH_PURPOSE, named, all || named.length === 0),
    /**
     * Cast page press: Go over what is known (`for: known`). Starts one job of the keeper, one person at a time,
     * for the characters named or everyone in the cast.
     */
    async known(user: string, chat: string, named: readonly string[], all: boolean) {
      const scope: Scope = { user, chat, session: NO_SESSION };
      const guidance = loadGuidance(turns.files, scope);
      const [part, answers] = await Promise.all([guidance.part(COMPANY_JOBS_PART), guidance.part(CAST_ANSWERS)]);
      const said = (line: string, fields: JsonObject): string => (answers?.format === "lines" ? answers.line(line, fields) : undefined) ?? "";
      const here = castHere(turns.store, user, chat, null);
      const names = [...new Set(named.map((n) => n.trim()).filter((n) => n !== ""))];
      if (here === null) throw new RouteError(404, `There is no chat ${chat}.`);
      const refused: { character: string; why: string }[] = [];
      const chosen: Character[] = [];
      if (all || names.length === 0) {
        chosen.push(...here.characters);
      } else {
        for (const name of names) {
          const found = findCharacter(turns.store.db, user, here.chats, name);
          if (found === null) refused.push({ character: name, why: said("no_character", { who: name }) });
          else if (!chosen.some((c) => c.id === found.id)) chosen.push(found);
        }
      }
      if (chosen.length === 0) {
        throw new RouteError(400, refused.length > 0 ? refused.map((r) => r.why).join(" ") : "No job was started: the cast holds no character yet.");
      }
      const briefNames = all || names.length === 0 ? "" : textOf(chosen.map((c) => c.name));
      const briefText = part?.format === "lines" ? part.line("known", briefNames === "" ? {} : { names: briefNames }) : undefined;
      if (briefText === undefined || briefText.trim() === "") {
        throw new RouteError(409, `No job was started: the part ${COMPANY_JOBS_PART} is switched off or has no line known, which briefs the job.`);
      }
      const attach = all || names.length === 0 ? ["cast:known"] : [`cast:known(${chosen.map((c) => c.id).join(",")})`];
      let expected: Expected | undefined;
      try {
        const answer = await jobs.start(
          scope,
          { agent: "keeper", brief: briefText, for: KNOWN_PURPOSE, attach },
          () => {
            expected = turns.ownJobs.expect({ user, chat, agent: "keeper" });
          },
        );
        return { job: viewOrThrow(answer, "No job was started"), characters: chosen.map((c) => c.name), refused };
      } finally {
        if (expected !== undefined) turns.ownJobs.forget(expected);
      }
    },
    /**
     * Cast page press: Prepare the understudy (`for: prepare`). Starts a job of the player character's understudy
     * session to take in the persona and what the player has said and done in this chat, as its own.
     * Refuses cleanly when `cast.understudy` is `off` or when that session has already lived part of the story.
     */
    async prepare(user: string, chat: string) {
      const scope: Scope = { user, chat, session: NO_SESSION };
      const understudyRead = readConfig(await portTexts(turns.files, scope), turns.env.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
      const understudyMode = understudyOf(understudyRead);
      const here = castHere(turns.store, user, chat, null);
      if (here === null) throw new RouteError(404, `There is no chat ${chat}.`);
      let userChar = here.characters.find((c) => isUserCharacter(turns.store, user, chat, c)) ?? null;
      if (understudyMode === "off") {
        return {
          started: false,
          job: null,
          character: userChar === null ? null : { id: userChar.id, name: userChar.name },
          why: "Your character's understudy is off (cast.understudy), so no job was started.",
        };
      }
      if (userChar === null) {
        const ctx = worldAt(turns.store, user, null, null, chat);
        const povId = ctx?.world.pov;
        if (ctx !== null && povId) {
          const povEntity = ctx.state.entities[povId];
          const povName = povEntity?.name ?? povId;
          const now = Date.now();
          userChar = addCharacter(turns.store.db, user, chat, povName, now, povId);
          writeCast(
            turns.store,
            { user, turn: null, chat, by: "player", agent: null, job: null, at: castClock(turns.store, user, chat, null)?.now ?? null, now },
            [{ character: userChar.id, part: "casting", item: castingItemId(userChar.id), value: { as: "principal", pinned: false } }],
          );
        }
      }
      if (userChar === null) {
        return {
          started: false,
          job: null,
          character: null,
          why: "No player character was found in this chat to prepare an understudy for.",
        };
      }
      const [standing, jobsNow] = await Promise.all([
        turns.harness.sessions.standing(user, chat).catch(() => []),
        turns.castJobs({ user, chat }, 0),
      ]);
      const sessionKey = `character:${userChar.id}`;
      const hasStretches = (standing.find((s) => s.key === sessionKey)?.stretches ?? 0) > 0;
      const hasRecords =
        here.record.of(userChar.id, "memory").length > 0 ||
        here.record.of(userChar.id, "perception").length > 0 ||
        here.record.of(userChar.id, "dream").length > 0;
      if (hasStretches || hasRecords) {
        return {
          started: false,
          job: null,
          character: { id: userChar.id, name: userChar.name },
          why: "Your character's understudy has already lived part of this story, so it does not need to be prepared again.",
        };
      }
      const activePrepare = jobsNow.find((j) => isGoing(j) && j.for === PREPARE_PURPOSE);
      if (activePrepare !== undefined) {
        return {
          started: false,
          job: null,
          character: { id: userChar.id, name: userChar.name },
          why: `A job to prepare your character's understudy (${activePrepare.id}) is already going on.`,
        };
      }
      const guidance = loadGuidance(turns.files, scope);
      const part = await guidance.part(CAST_JOBS_PART);
      const briefText = part?.format === "lines" ? part.line("prepare", { name: userChar.name }) : undefined;
      if (briefText === undefined || briefText.trim() === "") {
        throw new RouteError(409, `No job was started: the part ${CAST_JOBS_PART} is switched off or has no line prepare, which briefs the job.`);
      }
      let expected: Expected | undefined;
      try {
        const answer = await jobs.start(
          scope,
          { agent: CHARACTER_DEFINITION, plays: userChar.name, brief: briefText, for: PREPARE_PURPOSE, attach: ["cast:prepare"] },
          () => {
            expected = turns.ownJobs.expect({ user, chat, agent: CHARACTER_DEFINITION });
          },
        );
        if ("refused" in answer) {
          return {
            started: false,
            job: null,
            character: { id: userChar.id, name: userChar.name },
            why: refusalWords(answer),
          };
        }
        return {
          started: true,
          job: wholeOf(answer),
          character: { id: userChar.id, name: userChar.name },
          why: null,
        };
      } finally {
        if (expected !== undefined) turns.ownJobs.forget(expected);
      }
    },
    /**
     * Previews for the three Cast page presses (`4.01-tasks.md` §5.4) and the chat's Cast press jobs listed with work owed.
     */
    async castPresses(user: string, chat: string) {
      const scope: Scope = { user, chat, session: NO_SESSION };
      const understudyRead = readConfig(await portTexts(turns.files, scope), turns.env.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
      const understudyMode = understudyOf(understudyRead);
      const [jobsPageRes, standing] = await Promise.all([
        jobs.list({ user, chat, limit: 100 }),
        turns.harness.sessions.standing(user, chat).catch(() => []),
      ]);
      const shared = deps.shared();
      const here = castHere(turns.store, user, chat, null);
      const weighTargets: string[] = [];
      let weighJobs = 0;
      const seenGroups = new Set<string>();
      const knownCharacters: string[] = [];
      let userChar: Character | null = null;
      let hasLived = false;
      if (here !== null) {
        for (const c of here.characters) {
          knownCharacters.push(c.name);
          const isUser = isUserCharacter(turns.store, user, chat, c);
          if (isUser && userChar === null) userChar = c;
          if (isUser && understudyMode === "off") continue;
          const player = playerOf(here.record, here.characters, c);
          if (player === null) continue;
          if ("group" in player) {
            if (!seenGroups.has(player.group.key)) {
              seenGroups.add(player.group.key);
              weighJobs += 1;
              weighTargets.push(player.group.name);
            }
          } else {
            weighJobs += 1;
            weighTargets.push(c.name);
          }
        }
        if (userChar !== null) {
          const sessionKey = `character:${userChar.id}`;
          hasLived =
            (standing.find((s) => s.key === sessionKey)?.stretches ?? 0) > 0 ||
            here.record.of(userChar.id, "memory").length > 0 ||
            here.record.of(userChar.id, "perception").length > 0 ||
            here.record.of(userChar.id, "dream").length > 0;
        }
      }
      const pressPurposes = new Set<string>([WEIGH_PURPOSE, KNOWN_PURPOSE, PREPARE_PURPOSE, TAKE_IN_PURPOSE, IN_ORDER_PURPOSE]);
      const castPressJobs = jobsPageRes.jobs.filter((j) => j.for !== undefined && pressPurposes.has(j.for)).map((j) => jobRowOf(j, shared));
      return {
        weigh: {
          jobs: weighJobs,
          targets: weighTargets,
          preview: `Each person's own session goes over its plans and wants: it keeps each with its reason, or drops it with a word of why. ${weighJobs} ${weighJobs === 1 ? "job" : "jobs"}, one for each person.`,
        },
        known: {
          characters: knownCharacters,
          preview: "The keeper goes over what each person is recorded as knowing against what they have since lived, and ends or rewrites what no longer holds. One job, one person at a time.",
        },
        prepare: {
          shown: understudyMode !== "off" && !hasLived,
          understudy: understudyMode,
          hasLived,
          character: userChar === null ? null : { id: userChar.id, name: userChar.name },
          preview: "Your character's session takes in the persona and what your character has said and done in this chat, as its own. It takes in nothing it already holds.",
        },
        jobs: castPressJobs,
      };
    },
    /** Carries on a job that stopped at one of its own limits, from its own session where it stood, with more of each limit named. */
    carryOn: (user: string, id: string, limits: Infer<typeof jobLimitsAsk>) => control(jobs.carryOn(user, id, limits)),
    /** Goes on with a job that was interrupted by a restart, failed or was cancelled, from its own session where it stood: as it stood, or on another connection, model or effort, from an earlier point, or with more of its limits. */
    resume: (user: string, id: string, options: JobResumeOptions = {}) => control(turns.resumes.jobResume(user, id, options)),
    /** What of a job can be gone on with: its points, and whether its work is whole; or why it cannot be. */
    async resumable(user: string, id: string): Promise<{ points: ResumePoint[]; whole: boolean }> {
      const answer = await turns.resumes.jobResumable(user, id);
      if ("refused" in answer) throw new RouteError(refusalStatus(answer), `Nothing can be gone on with: ${refusalWords(answer)}`);
      return answer;
    },
    /** Holds a job that waits for a place: it keeps its place and does not start until let go. */
    hold: (user: string, job: string, mandate?: Ref, press?: SteerPress) => tool(user, { kind: "holdJob", job }, mandate, press),
    release: (user: string, job: string, mandate?: Ref, press?: SteerPress) => tool(user, { kind: "letGoJob", job }, mandate, press),
    pause: (user: string, job: string, mandate?: Ref, press?: SteerPress) => tool(user, { kind: "pauseJob", job }, mandate, press),
    word: (user: string, job: string, text: string, mandate?: Ref, press?: SteerPress) => tool(user, { kind: "sayJob", job, text }, mandate, press),
    /** His switches over all his jobs, and the limits in force for jobs (for the chat's levels, or the shared ones) with the use each is held against over the last 24 hours. */
    switches,
    /** Switches all his jobs off or on, holds them or lets them go, and answers the switches with the limits in force. */
    async setSwitches(user: string, set: { off?: boolean | undefined; held?: boolean | undefined }) {
      await jobs.setSwitches(user, { ...(set.off !== undefined ? { off: set.off } : {}), ...(set.held !== undefined ? { held: set.held } : {}) });
      return switches(user, undefined);
    },
  };
}

export function jobRoutes(deps: JobRoutesDeps) {
  const { turns } = deps;
  const jobs = turns.harness.jobs;
  const ops = jobOps(deps);
  const { jobOf, start } = ops;

  return [
    route({
      method: "GET",
      path: "/api/v1/jobs",
      access: "page",
      group: "jobs",
      does: "His jobs a page at a time (the setting jobs.page, at most jobs.maxPage), of every chat or of one, in the states named or in any, the newest started first, each by its row: what a list shows of it, its whole read by its id.",
      query: {
        chat: opt(T, "Only the jobs of this chat."),
        state: opt(T, `Only the jobs in these states, a comma between two: running,asking. Each is one of ${jobState.values.join(", ")}.`),
      },
      reply: shape.page(jobRow),
      paged: { sizes: () => jobsPage(deps.shared()) },
      handle: ({ user, query }) => ops.list(user, query),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs",
      access: "page",
      group: "jobs",
      does: "He starts a job of no chat, as his own and tied to no turn, with any agent definition, its brief, what it is given and limits of its own.",
      body: jobStartAsk,
      reply: jobReply,
      handle: call => start({ user: call.user }, call.body, call),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/jobs",
      // The installed writer verifies and places this chat under its
      // admission barrier. An earlier insert would invalidate the pin.
      ...(turns.authority?.startJob && { takesChat: false }),
      access: "page",
      group: "jobs",
      does: "He starts a job of the chat, as his own and tied to no turn, with any agent definition, its brief, what it is given and limits of its own.",
      body: jobStartAsk,
      reply: jobReply,
      handle: call => start({ user: call.user, chat: call.params.chat, session: NO_SESSION }, call.body, call),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/jobs/take-in",
      access: "page",
      group: "jobs",
      does: "He starts jobs of the chat, as his own and tied to no turn, in which the agent that plays a character works on its record: its own session, a principal's or a supporting character's in no group (the character definition, playing it), a group member's group's session (the ensemble definition, playing the group, one job for the members of it named). For take-in (for left out), it takes in what it has perceived and not yet taken in, briefed by the line take_in, or take_in_members for a group, of `.prompts/cast-jobs.md`; where a great deal waits, its agent hands it out in batches to instances of itself (the setting cast.takeInTokens). A character with no playing session cannot start either job. For in-order, it puts the record in order (takes in what waits, files the carried files, settles the mind), briefed by in_order or in_order_members; all true names every character a session plays that has something waiting (a perception not taken in, a carried file not filed, a mind larger than cast.mindTokens). Each name is found as the cast finds it, and two names of one character start one job. A character whose job was not started is answered with why, in the words of `.prompts/cast-answers.md` or RPE's own: a name the cast does not hold (no_character); a job of the chat going on for that character, of either work, which is named in its own line (page_take_in_going for a take-in, page_in_order_going for a record being put in order; a job of its session for anything else, or of its group's session for other members, holds nothing back); a character no session plays (page_take_in_not_played or page_in_order_not_played) or, for in-order, one with nothing waiting (page_in_order_nothing). The others' jobs are started all the same.",
      body: takeInAsk,
      reply: takeInReply,
      handle: ({ user, params, body }) => (body.for === IN_ORDER_PURPOSE ? ops.inOrder(user, params.chat, body.characters ?? [], body.all === true) : ops.takeIn(user, params.chat, body.characters ?? [])),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/jobs/cast-presses",
      access: "page",
      group: "jobs",
      does: "Reads the previews for the Cast page's three presses (Weigh what is carried, Go over what is known, Prepare the understudy) and the chat's Cast press jobs listed with the work owed.",
      reply: castPressesReply,
      handle: ({ user, params }) => ops.castPresses(user, params.chat),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/jobs/weigh",
      access: "page",
      group: "jobs",
      does: "Cast page press Weigh what is carried: starts a job (for: weigh) per character session (or ensemble group session) so each person weighs their carried plans and wants.",
      body: castWeighAsk,
      reply: takeInReply,
      handle: ({ user, params, body }) => ops.weigh(user, params.chat, body.characters ?? [], body.all === true),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/jobs/known",
      access: "page",
      group: "jobs",
      does: "Cast page press Go over what is known: starts one job of the keeper (for: known) to go over what each person is recorded as knowing against what they have since lived, one person at a time.",
      body: castKnownAsk,
      reply: castKnownReply,
      handle: ({ user, params, body }) => ops.known(user, params.chat, body.characters ?? [], body.all === true),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/jobs/prepare",
      access: "page",
      group: "jobs",
      does: "Cast page press Prepare the understudy: starts a job (for: prepare) of the player character's understudy session to take in the persona and what the player has said and done in this chat, as its own. Refuses cleanly when cast.understudy is off or the session has already lived part of the story.",
      reply: castPrepareReply,
      handle: ({ user, params }) => ops.prepare(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/switches",
      access: "page",
      group: "jobs",
      does: "His switches over all his jobs, and the limits in force for jobs (for the chat's levels, or the shared ones) with the use each is held against over the last 24 hours.",
      query: { chat: opt(T, "The chat whose levels the limits are read for; the shared levels when left out.") },
      reply: jobSwitchesReply,
      handle: ({ user, query }) => ops.switches(user, query.chat),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/switches",
      access: "page",
      group: "jobs",
      does: "Switches all his jobs off or on, holds them or lets them go, and answers the switches with the limits in force.",
      body: shape.object({ off: opt(shape.yesNo()), held: opt(shape.yesNo()) }),
      reply: jobSwitchesReply,
      handle: ({ user, body }) => ops.setSwitches(user, body),
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/:job",
      access: "page",
      group: "jobs",
      does: "One job: its record, its run's trace, what its run spent by agent, and how full each of its agents' windows is while it runs.",
      query: {
        trace: opt(shape.oneOf("all", "line", "none"), 'Which trace records to include: "all" (default) returns the full trace; "line" returns lifecycle records without model traffic; "none" omits trace records.'),
      },
      reply: jobShownReply,
      long: true,
      handle: async call => {
        const { user, params, query } = call;
        const traceMode = query.trace ?? "all";
        if (turns.authority) {
          // The legacy aggregate has no authenticated agent breakdown,
          // wait inventory or trace. Only the record can answer this mode.
          if (traceMode !== "none") throw new RouteError(503, "unavailable");
          const { job } = await readJobRecord(deps, call, params.job, {});
          return { job, trace: [], usage: null, windows: [] };
        }
        const job = await jobOf(user, params.job);
        const { scope } = job;
        const JOB_LINE_KINDS = new Set(["run_started", "agent_started", "paused", "resumed", "run_ended", "job"]);
        // A job's run is traced under its own id: in its turn's folder for a job a turn started, in its own session's for his own (a job of no chat's at the user's level).
        const readTrace =
          traceMode === "none"
            ? Promise.resolve([])
            : traceMode === "line"
              ? turns.trace.kept(scope, job.id).then((records) => records.filter((r) => r.run === job.id && JOB_LINE_KINDS.has(r.event.kind)))
              : turns.trace.records(scope, job.id).then((records) => records.filter((r) => r.run === job.id));
        const [trace, spent, allWaits, liveDoc, graph] = await Promise.all([
          readTrace,
          turns.harness.usage.run(user, job.id).then((got) => got ?? null),
          turns.harness.live.waiting(user, ofChat(scope) ? scope.chat : undefined),
          readLiveDoc(turns.harness.watches, { user, ...(ofChat(scope) ? { chat: scope.chat } : { session: scope.session }), run: job.id }),
          readTaskGraph(turns.harness.watches, ofChat(scope) ? { user, chat: scope.chat } : { user, session: scope.session }),
        ]);
        const windows =
          ofChat(scope) && spent !== null
            ? (
                await Promise.all(
                  spent.agents.map(async ({ agent }) => {
                    const gauge = await turns.harness.usage.window(scope, agent.id);
                    return gauge === undefined ? [] : [{ agent, gauge }];
                  }),
                )
              ).flat()
            : [];
        const running = turns.harness.live.running(user).find((r) => r.run === job.id);
        const waits = allWaits.filter((w) => w.run === job.id);
        const live = summarizeLiveDoc(job.id, liveDoc);
        const tasks = summarizeTaskGraph(graph);
        return {
          job,
          trace,
          usage: spent,
          windows,
          ...(running?.waiting !== undefined ? { waiting: running.waiting } : {}),
          ...(waits.length > 0 ? { waits } : {}),
          ...(live !== null ? { live } : {}),
          ...(tasks.length > 0 ? { tasks } : {}),
        };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/:job/record",
      access: "page",
      group: "jobs",
      does: "One job whole, as RPH keeps it, without its run's work: what a page shows of a job it opens, its trace read apart.",
      query: recordQuery,
      reply: recordReply,
      handle: call => readJobRecord(deps, call, call.params.job, call.query),
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/:job/told",
      access: "page",
      group: "jobs",
      does: "What a job he started (which belongs to no turn) was told as it went: its gap checks, consents and rules fired.",
      reply: jobToldReply,
      handle: async ({ user, params }) => {
        const job = await jobOf(user, params.job);
        const { db } = turns.store;
        const of = { job: job.id };
        return {
          job: job.id,
          told: {
            gapChecks: toldRows(db, user, "gap-check", of).map((r) => ({ check: r.body, at: r.at })),
            consents: toldRows(db, user, "consent", of).map((r) => ({ grant: r.body, at: r.at })),
            rules: toldRows(db, user, "rule", of).map((r) => ({ firing: r.body, at: r.at })),
            attachments: [],
            dropped: [],
          },
        };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/cancel",
      access: "page",
      group: "jobs",
      does: "Cancels a job; one that has ended already is given as it ended.",
      query: jobPressQuery,
      reply: jobControlReply,
      handle: call => ops.steer(call, { kind: "cancelJob", job: call.params.job }, queryPress(call.query)),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/restart",
      access: "page",
      group: "jobs",
      does: "Starts again a job that was interrupted by a restart, failed or was cancelled: a new job of his with the same agent, brief, attachments and limits, tied to no turn.",
      reply: jobReply,
      handle: ({ user, params }) => ops.again(user, params.job),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/continue",
      access: "page",
      group: "jobs",
      does: "Carries on a job that stopped at one of its own limits, from its own session where it stood, with more of each limit named.",
      body: shape.object({ limits: opt(jobLimitsAsk, "How much more of each limit; none named gives none more.") }),
      reply: jobReply,
      handle: ({ user, params, body }) => ops.carryOn(user, params.job, body.limits ?? {}),
    }),
    route({
      method: "GET",
      path: "/api/v1/jobs/:job/resumable",
      access: "page",
      group: "jobs",
      does: "What of a job that was interrupted by a restart, failed or was cancelled can be gone on with: its first agent's whole answers as points to go back to, and whether its work is whole (false: rebuilt without its thinking); or why it cannot be.",
      reply: shape.named("JobResumable", "A job's points to go back to, and whether its work is whole.", shape.object({ points: shape.list(resumePoint), whole: shape.yesNo() })),
      handle: ({ user, params }) => ops.resumable(user, params.job),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/resume",
      access: "page",
      group: "jobs",
      does: "Goes on with a job that was interrupted by a restart, failed or was cancelled, the same job, from the last call its own session holds, with what it had done and spent: as it stood, or on another connection, model or effort for its first agent, from an earlier point of its work (what its tools wrote after it stands), or with more of its limits, as the body says.",
      body: shape.object({
        connection: opt(shape.text({ blank: false }), "The connection, by its name or id, its first agent's calls go on for the rest of its run."),
        model: opt(shape.text({ blank: false }), "A model on that connection."),
        effort: opt(effort),
        from: opt(shape.whole({ least: 1 }), "A point's call, as its resumable read lists them: its work goes back to just after it."),
        more: opt(jobLimitsAsk, "More of its limits, added to what it had."),
      }),
      reply: jobReply,
      handle: call => {
        const resume = () => ops.resume(call.user, call.params.job, call.body);
        return turns.authority?.resumeJob
          ? turns.authority.resumeJob(call, call.params.job, call.body, turns.ownJobs, resume) : resume();
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/hold",
      access: "page",
      group: "jobs",
      does: "Holds a job that waits for a place: it keeps its place and does not start until let go.",
      query: jobPressQuery,
      reply: jobControlReply,
      handle: call => ops.steer(call, { kind: "holdJob", job: call.params.job }, queryPress(call.query)),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/release",
      access: "page",
      group: "jobs",
      does: "Lets go a job he held while it waited, or one he paused while it ran.",
      query: jobPressQuery,
      reply: jobControlReply,
      handle: call => ops.steer(call, { kind: "letGoJob", job: call.params.job }, queryPress(call.query)),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/pause",
      access: "page",
      group: "jobs",
      does: "Pauses a running job: every agent of its run waits at its next call until he lets it go.",
      query: jobPressQuery,
      reply: jobControlReply,
      handle: call => ops.steer(call, { kind: "pauseJob", job: call.params.job }, queryPress(call.query)),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/word",
      access: "page",
      group: "jobs",
      does: "Says a word to a running job's lead, which hears it at its next call as his.",
      body: shape.object({ text: shape.text({ blank: false }), press: opt(pressShape) }),
      reply: jobControlReply,
      handle: call => ops.steer(call, { kind: "sayJob", job: call.params.job, text: call.body.text }, call.body.press),
    }),
    route({
      method: "POST",
      path: "/api/v1/jobs/:job/answer",
      access: "page",
      group: "jobs",
      does: "Answers a job that asks whether to go on: it goes on in its own session, to the point it asks at next (none: it asks no more), or ends with what it has.",
      body: shape.union(shape.object({ ...pins, go: shape.literal("on"), askAt: opt(WHOLE) }), shape.object({ ...pins, go: shape.literal("end") })),
      reply: jobControlReply,
      handle: call => {
        const { press, question, questionRev, ...answer } = call.body;
        return ops.steer(call, { kind: "answerJob", job: call.params.job, answer, question, questionRev }, press);
      },
    }),
    ...ownerJobRoutes(turns),
  ] as const;
}

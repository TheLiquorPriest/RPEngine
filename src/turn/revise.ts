// A revision of a past turn he asked for (plan 3.2.2 build 4 §2.1.10, task 4.7): what the turn lane's run of it is given and leaves
// behind, beside the run itself (`TurnLane.revise`, `turns.ts`). Here:
//
// - the two views the revision's run reads (the turn area's `fills.views`), each laid out by its part in `.prompts/`: `turn:revised`,
//   his words and the attempt he asked revised (its reply as saved, its intent record, the beats it opened and its changes lane by lane,
//   each with the id of its copy in the revision's attempt, or none where that copy was taken out), and `turn:lived`, the sessions
//   with a stretch recorded under that attempt (`SessionsApi.stretches`, each key once) and the characters its record touched, each by
//   the key of its session;
// - the attempt's folder as the run starts: `previous-attempts/` holding the revised attempt as a swipe's earlier attempts are laid,
//   and the reply draft seeded with the revised reply's saved text, as a draft file RPH reads back at a run's start (R53);
// - the host tool `revision_drop` (family `revise`, found by search), which takes copied changes out of an open revision's attempt
//   (`UserStore.dropCopied`) and answers in a revision's run only;
// - `RevisionOps`, what the Assistant's family (4.15) calls: start, read, list, apply (the swipe tried again) and discard, each
//   answering a revision as it is shown (`RevisionShown`) or a refusal in the words of `.prompts/turn-errors.md`.
//
// Code decides nothing of the story here: what no longer happened is the reviser's to say, and every word a model reads is in a file.

import type { HostTool, DeskResult as ToolResult } from "../app/host-contracts";
import type { PgDb } from "../app";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { AgentRef, RunScope, Scope, StretchView, ToolCtx } from "../app/host-contracts";
import type { Fields, Guidance, LinesPart, PromptPart, TemplatePart } from "../app/guidance";
import { chatLine, findCharacter } from "../cast";
import { described } from "../iface/kit";
import { type ChangeRow, type Lane, REVISE_TURN, type Store, type TurnRow } from "../store";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import type { TreeFiles } from "../tree";
import type { Writes } from "./kv";
import { revisionFor, type RevisionReport, type RevisionRow, revisionOf, revisionsOf } from "./revisions";

/** The views a revision's run reads by name, and the prompt part that lays each out. */
export const REVISION_VIEWS = { "turn:revised": "turn-revised", "turn:lived": "turn-lived" } as const;
export type RevisionView = keyof typeof REVISION_VIEWS;

export function isRevisionView(ref: string): ref is RevisionView {
  return Object.hasOwn(REVISION_VIEWS, ref);
}

/** The turn-errors part's lines this file's refusals and the tool's answers are worded by. */
export const REVISE_LINES = {
  running: "revise_running",
  noTurn: "revise_no_turn",
  offPath: "revise_off_path",
  shared: "revise_shared",
  noPrompt: "revise_no_prompt",
  many: "revise_many",
  store: "revise_store",
  none: "revise_none",
  goingOn: "revise_going_on",
  applied: "revise_applied",
  discarded: "revise_discarded",
  noText: "revise_no_text",
  undo: "revise_undo",
  notRevision: "revise_drop_not_revision",
  notOwn: "revise_drop_not_own",
  dropped: "revise_dropped",
} as const;

/** The notices part's line that asks a revision's run, with his words. */
export const REVISE_ASKED = "revise_asked";

/** The situation a revision's run names (`TurnRequest.situations`), which hands it the workflow `revise` whole. */
export const REVISE_SITUATION = "revise";

/** What the views read, from the areas that hold it. */
export interface RevisionViewDeps {
  store: Store;
  /** The prompt parts in force at a scope. */
  parts(scope: Scope): { part(name: string): Promise<PromptPart | undefined> };
  /** A turn's reply as saved, by its run; null for a turn RPE kept none of. */
  reply(user: string, turn: string): Promise<string | null> | string | null;
  /** The stretches recorded under a turn, session by session (`SessionsApi.stretches`). */
  stretches(user: string, chat: string, turn: string): Promise<Pick<StretchView, "key">[]>;
}

const template = (part: PromptPart | undefined): TemplatePart | undefined => (part?.format === "template" ? part : undefined);

/** A change of the revised attempt, with the id of its copy in the revision's attempt (null where the copy was taken out). */
function copiesOf(revised: readonly ChangeRow[], attempt: readonly ChangeRow[]): { change: ChangeRow; copy: number | null }[] {
  // `reviseTurn` copies the revised attempt's changes in their order, the copy of the change at place i holding `ord` i; a copy taken out
  // (`dropCopied`) leaves its place empty, and the others keep theirs.
  const byOrd = new Map(attempt.map((c) => [c.ord, c.id]));
  return revised.map((change, i) => ({ change, copy: byOrd.get(i) ?? null }));
}

/** `turn:revised`: his words, the revised attempt's reply as saved and intent record, the beats it opened, and its changes lane by lane with their copies here. */
export async function revisedText(deps: RevisionViewDeps, scope: Scope, row: RevisionRow): Promise<string> {
  const part = template(await deps.parts(scope).part(REVISION_VIEWS["turn:revised"]));
  if (part === undefined) return "";
  const u = deps.store.user(scope.user);
  const revised = await u.turn(row.revises);
  const fields: Fields = { asked: row.asked, turn: row.revises, attempt: row.turn };
  if (revised === null) return part.render(fields).text.trim();
  const reply = await deps.reply(scope.user, revised.id);
  const record = await StoryRecord.read(deps.store, scope.user, await storyAt(u, revised.chat, revised.id));
  const beats = record.of("beat").flatMap((b) => (b.opened === revised.id && typeof b.fields.text === "string" ? [{ text: b.fields.text }] : []));
  const lanes = new Map<Lane, JsonObject[]>();
  for (const { change, copy } of copiesOf(await u.changes(revised.id), await u.changes(row.turn))) {
    const list = lanes.get(change.lane) ?? [];
    list.push({ op: change.op, value: JSON.stringify(change.value), ...(copy === null ? { gone: true } : { copy }), ...(change.applied ? {} : { refused: true }) });
    lanes.set(change.lane, list);
  }
  return part
    .render({
      ...fields,
      ...(revised.message !== null ? { message: revised.message } : {}),
      ...(reply !== null ? { reply } : {}),
      ...(revised.intent !== null ? { intent: revised.intent } : {}),
      ...(beats.length > 0 ? { beats } : {}),
      ...(lanes.size > 0 ? { lanes: [...lanes].map(([lane, changes]) => ({ lane, changes })) } : { none: true }),
    })
    .text.trim();
}

/** `turn:lived`: each session with a stretch recorded under the revised attempt, by its key once, and the characters its record touched, each by its session's key. */
export async function livedText(deps: RevisionViewDeps, scope: Scope, row: RevisionRow): Promise<string> {
  const part = template(await deps.parts(scope).part(REVISION_VIEWS["turn:lived"]));
  if (part === undefined) return "";
  const stretches = await deps.stretches(scope.user, scope.chat, row.revises);
  const counted = new Map<string, number>();
  for (const s of stretches) counted.set(s.key, (counted.get(s.key) ?? 0) + 1);
  const u = deps.store.user(scope.user);
  const line = await chatLine(u, scope.chat);
  // The cast's record writes name the character they are of (`cast.write`'s `character`).
  const touched = [...new Set((await u.changes(row.revises)).flatMap((c) => (c.op === "cast.write" && typeof c.value === "object" && c.value !== null && !Array.isArray(c.value) && typeof c.value.character === "string" ? [c.value.character] : [])))];
  const characters = await Promise.all(touched.map(async (id) => ({ key: `character:${id}`, name: (await findCharacter(deps.store.db, scope.user, line, id))?.name ?? id })));
  const sessions = [...counted].map(([key, stretches]) => ({ key, stretches }));
  return part.render({ turn: row.revises, ...(sessions.length > 0 ? { sessions } : {}), ...(characters.length > 0 ? { characters } : {}), ...(sessions.length + characters.length === 0 ? { none: true } : {}) }).text.trim();
}

/**
 * The views by name, for the turn area's `fills.views`: given to a run of a revision's attempt (the scope's turn), null for any other
 * name, and for a scope whose turn is no revision's attempt.
 */
export function revisionViews(deps: RevisionViewDeps): (scope: RunScope, agent: AgentRef, ref: string) => Promise<string | null> {
  return async (scope, _agent, ref) => {
    if (!isRevisionView(ref) || scope.chat === undefined || scope.turn === undefined || !("session" in scope)) return null;
    const row = await revisionFor(deps.store.db, scope.user, scope.turn);
    if (row === null) return null;
    const at: Scope = { user: scope.user, chat: scope.chat, session: scope.session, turn: scope.turn };
    return ref === "turn:revised" ? await revisedText(deps, at, row) : await livedText(deps, at, row);
  };
}

// ---------------------------------------------------------------- the attempt's folder

/** Where RPH keeps a turn's reply draft inside the turn's folder, a part a file (`<place>-<name>.md`), and the name of the part a reply written whole is (RPH `reply/draft.ts`: `DRAFT_FOLDER`, `PART_FILE`, `WHOLE_PART`). */
const DRAFT_FILE = "output/draft/0-reply.md";

/** The earlier attempt's file in the attempt's folder, as a swipe's are laid (`folder.ts`, the part `turn-attempt`). */
const ATTEMPT_FILE = "previous-attempts/attempt-1.md";

/**
 * The attempt's folder as its run starts: `previous-attempts/` holding the revised attempt (its reply, its intent record), laid out by
 * the part `turn-attempt`, and the reply draft seeded with the revised reply's saved text, which RPH reads back as the draft at the
 * run's start. A file that cannot be written is said in the error, and the run is not begun.
 */
export async function placeAttempt(files: Pick<TreeFiles, "places" | "write">, scope: Scope & { turn: string }, guidance: Guidance, revised: { turn: string; reply: string | null; intent: string | null }): Promise<void> {
  const folder = (await files.places(scope)).turn;
  if (folder === undefined) throw new Error(`The revision's attempt ${scope.turn} has no folder to place its draft in.`);
  const part = template(await guidance.part("turn-attempt"));
  const write = async (path: string, text: string): Promise<void> => {
    const done = await files.write(scope, `${folder}${path}`, { op: "write", text }, "harness");
    if (done.status !== "written") throw new Error(`The revision's file ${path} could not be written (${done.status}).`);
  };
  const laid = part?.render({ n: 1, turn: revised.turn, ...(revised.intent !== null ? { intent: revised.intent } : {}), ...(revised.reply !== null ? { reply: revised.reply } : {}) }).text.trim();
  if (laid !== undefined && laid !== "") await write(ATTEMPT_FILE, `${laid}\n`);
  if (revised.reply !== null && revised.reply !== "") await write(DRAFT_FILE, revised.reply);
}

// ---------------------------------------------------------------- what the Assistant reaches

/** A revision as it is shown: its row, with its report's parts at its top. */
export interface RevisionShown {
  id: string;
  /** The attempt begun for it: a turn of kind `revise`. */
  turn: string;
  /** The turn it revises. */
  revises: string;
  asked: string;
  status: RevisionRow["status"];
  text: string | null;
  notApplied: RevisionReport["notApplied"];
  rebased: RevisionReport["rebased"];
  told: string[];
  swipe: RevisionReport["swipe"];
  error: string | null;
  created: number;
  ended: number | null;
}

export function revisionShown(row: RevisionRow): RevisionShown {
  const r = row.report;
  return { id: row.id, turn: row.turn, revises: row.revises, asked: row.asked, status: row.status, text: row.text, notApplied: r?.notApplied ?? [], rebased: r?.rebased ?? null, told: r?.told ?? [], swipe: r?.swipe ?? null, error: r?.error ?? null, created: row.created, ended: row.ended };
}

/** A refusal, in the words of `.prompts/turn-errors.md`. */
export type Refused = { refused: string };

/** What the Assistant's family of revisions calls (4.15), and the routes read. */
export interface RevisionOps {
  /** Starts a revision of `turn` with his words: its run goes on after the answer. */
  start(user: string, chat: string, ask: { turn: string; asked: string }): Promise<RevisionShown | Refused>;
  read(user: string, chat: string, revision: string): Promise<RevisionShown | Refused>;
  /** The chat's revisions, the newest first. */
  list(user: string, chat: string): Promise<RevisionShown[]>;
  /** Tries the revision's swipe again: after a refusal, or where its text waits to be pasted. */
  apply(user: string, chat: string, revision: string): Promise<RevisionShown | Refused>;
  /** A running one stopped and its attempt dropped, one that waits let go; an applied one is undone by flipping the swipe back, which the refusal says. */
  discard(user: string, chat: string, revision: string): Promise<RevisionShown | Refused>;
}

/** What the turn lane does of a revision (`TurnLane.revise`, `reviseApply`, `reviseDiscard`). */
export interface RevisionLane {
  revise(user: string, chat: string, ask: { turn: string; asked: string }): Promise<{ revision: string; run: string } | Refused>;
  reviseApply(user: string, chat: string, revision: string): Promise<RevisionRow | Refused>;
  reviseDiscard(user: string, chat: string, revision: string): Promise<RevisionRow | Refused>;
}

export interface RevisionOpsDeps {
  lane: RevisionLane;
  db: PgDb;
  /** A refusal's words, a line of `.prompts/turn-errors.md`, as the chat's levels have it. */
  words(user: string, chat: string, line: string, fields?: Fields): Promise<string>;
}

/** The revisions' operations over the turn lane. */
export function revisionOps(deps: RevisionOpsDeps): RevisionOps {
  const one = async (user: string, chat: string, id: string): Promise<RevisionShown | Refused> => {
    const row = await revisionOf(deps.db, user, id);
    return row === null || row.chat !== chat ? { refused: await deps.words(user, chat, REVISE_LINES.none, { revision: id }) } : revisionShown(row);
  };
  const shownOr = (answer: RevisionRow | Refused): RevisionShown | Refused => ("refused" in answer ? answer : revisionShown(answer));
  return {
    async start(user, chat, ask) {
      const begun = await deps.lane.revise(user, chat, ask);
      return "refused" in begun ? begun : await one(user, chat, begun.revision);
    },
    read: one,
    list: async (user, chat) => (await revisionsOf(deps.db, user, chat)).map(revisionShown),
    apply: async (user, chat, revision) => shownOr(await deps.lane.reviseApply(user, chat, revision)),
    discard: async (user, chat, revision) => shownOr(await deps.lane.reviseDiscard(user, chat, revision)),
  };
}

// ---------------------------------------------------------------- revision_drop

/** The tool's family, apart from the Assistant's `revisions`, so the Author's `out_of_reach:` of those leaves it in reach (plan §7 point 28). */
export const REVISE_FAMILY = "revise";

const DROP = {
  name: "revision_drop",
  family: REVISE_FAMILY,
  tier: "write" as const,
  properties: {
    changes: { type: "array", items: { type: "integer" } },
    why: { type: "string" },
  } satisfies Record<string, JsonObject>,
  required: ["changes", "why"],
};

/** The host's revise tools, as the turn lane's tool areas name them. */
export const REVISE_TOOLS: readonly { name: string }[] = [DROP];

export interface ReviseToolDeps {
  store: Store;
  writes: Writes;
  /** The guidance in force for the chat: the tool's words from its file, its answers from `.prompts/turn-errors.md`. */
  guidance: Guidance;
  /** The definition that leads the chat's turns (`turn.lead`): the one agent of a revision's run the tool answers. */
  lead: string | null;
}

/** The answer's lines, the turn-errors part's; undefined where it is off. */
async function errorLines(guidance: Guidance): Promise<LinesPart | undefined> {
  const part = await guidance.part("turn-errors");
  return part?.format === "lines" ? part : undefined;
}

/**
 * `revision_drop { changes, why }`: takes the named copies out of the revision's attempt the call's turn is (`UserStore.dropCopied`),
 * what no longer happened; `why` stays in the call's record. It answers the lead of the run alone (the agent the run started with, of
 * the definition `turn.lead` names): any other agent of the run that finds it (a helper, a job, a session's stretch the run woke) is
 * answered as one that calls a tool it does not hold, in the words of `.prompts/tool-notices.md`, and nothing is taken out. Refused,
 * nothing taken out, outside a revision's run (the call's turn is no open attempt of a revision) and where a change named is none of
 * the attempt's. Answers how many went and the copies left.
 */
export async function reviseTools(deps: ReviseToolDeps): Promise<HostTool[]> {
  const file = await deps.guidance.tool(DROP.name);
  if (file === undefined || file.format !== "template") return [];
  const said = file.header.arguments;
  const description = file.render().text.trim();
  const text = { description, arguments: typeof said === "object" && said !== null && !Array.isArray(said) ? (said as Record<string, string>) : {} };
  return [
    {
      name: DROP.name,
      family: DROP.family,
      tier: DROP.tier,
      description,
      parameters: described(DROP.properties, DROP.required, text),
      dataSchema: { type: "object" },
      async run(args: JsonValue, ctx: ToolCtx): Promise<ToolResult> {
        const lines = await errorLines(deps.guidance);
        const answer = (data: JsonObject, line: string, fields: Fields, error: boolean): ToolResult => {
          const words = lines?.line(line, fields);
          return { content: [{ type: "text", text: [JSON.stringify(data), ...(words !== undefined && words.trim() !== "" ? [words] : [])].join("\n") }], ...(error ? { error: true as const } : { data }) };
        };
        // Only the run's lead revises: a helper has a parent, a job its job, and a standing session's stretch its own definition.
        if (ctx.agent.parent !== undefined || ctx.agent.job !== undefined || deps.lead === null || ctx.agent.definition !== deps.lead) {
          const notices = await deps.guidance.part("tool-notices");
          return { content: [{ type: "text", text: (notices?.format === "lines" ? notices.line("not_held", { tool: DROP.name }) : undefined) ?? "" }], error: true };
        }
        const turn = ctx.scope.turn;
        const u = deps.store.user(ctx.scope.user);
        const row: TurnRow | null = turn === undefined || ctx.scope.chat === undefined ? null : await u.turn(turn);
        if (row === null || row.kind !== REVISE_TURN || row.status !== "open") return answer({ refused: "not_revision" }, REVISE_LINES.notRevision, {}, true);
        const given = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
        const asked = Array.isArray(given.changes) ? given.changes.filter((c): c is number => typeof c === "number" && Number.isInteger(c)) : [];
        const own = new Set((await u.changes(row.id)).map((c) => c.id));
        const stray = asked.filter((c) => !own.has(c));
        if (stray.length > 0 || asked.length === 0) return answer({ refused: "not_own", changes: stray }, REVISE_LINES.notOwn, { changes: stray.join(", ") }, true);
        const dropped = await deps.writes.run(() => u.dropCopied(row.id, asked), "taking copies out of a revision's attempt");
        const left = (await u.changes(row.id)).map((c) => ({ id: c.id, op: c.op, applied: c.applied }));
        return answer({ dropped, left }, REVISE_LINES.dropped, { count: dropped, left: left.length }, false);
      },
    },
  ];
}

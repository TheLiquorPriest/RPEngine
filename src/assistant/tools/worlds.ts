// The Assistant's `worlds` family: the user's stored worlds and Build, as the Build pages' routes do them (`src/build/worlds-routes.ts`,
// `src/build/chats-routes.ts`, `src/build/jobs/routes.ts`): his worlds and the starters, a world made, imported and exported, its draft
// read, written by a patch at the version read, checked, committed, discarded and restored, a world deleted or attached to a chat, a chat
// moved on to a later revision of its world, and Build's background jobs with their proposals applied to the draft. The tools call the
// routes' own service (`WorldService`, `JobHome`) and the same wrappers the routes answer through, so each does what the page does, as the
// user's own act. A world's document is read with the world tools' reads (`world_read`, `world_shape`, `world_status`, `world_history`), which
// serve a stored world a talk of no chat names.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { guarded as guardedJob } from "../../build/jobs/routes";
import type { JobHome } from "../../build/jobs/home";
import { commitDraft, drafted, guarded } from "../../build/worlds-routes";
import { oneOf, OBJECT, TEXT, TEXTS, WHOLE, YES_NO } from "../../iface/kit";
import type { Reply } from "../../iface/kit";
import { chosenProposals, proposalPatch } from "../../shared/job-apply";
import type { JobKind, JobProposal } from "../../shared/jobs";
import { getAt, parsePointer } from "../../shared/json-patch";
import type { JsonPatchOp } from "../../shared/json-patch";
import type { LintIssue } from "../../shared/lint";
import { isRecord } from "../../shared/json";
import type { UpgradePicks } from "../../shared/ledger";
import type { WorldService } from "../../worlds/service";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer, readOf } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** His worlds' service (`WorldService`), which Build gives once it is mounted. */
    worlds: () => WorldService;
    /** Build's job home (`JobHome`), which Build gives once its jobs are mounted. */
    buildJobs: () => JobHome;
  }
}

/** The kinds of job Build runs, as its jobs route names them. */
const JOB_KINDS: readonly JobKind[] = ["import_lore", "refine", "describe_map", "propose_routines", "playtest", "check_world", "index_text"];

/** The inputs a kind of job reads, by the argument that carries each; the job home checks what its kind takes, in its own words. */
const JOB_INPUTS = { bookIds: TEXTS, text: TEXT, instructions: TEXT, scope: TEXT, prose: TEXT, mapId: TEXT, owners: TEXTS, after: TEXT, turns: TEXTS, days: WHOLE } as const;

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** The ops of a patch as an argument gives them: each an object with an `op` and a `path`; none where it gives anything else. */
function opsOf(value: JsonValue | undefined): JsonPatchOp[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ops: JsonPatchOp[] = [];
  for (const each of value) {
    if (!isRecord(each) || typeof each.op !== "string" || typeof each.path !== "string") return null;
    // The patch is the draft route's own: its operations are checked there, by the world's rules.
    ops.push(each as unknown as JsonPatchOp);
  }
  return ops;
}

/** The issues of a lint by severity (errors first), as many as `worldListed` allows from `from`, with how many are left and the counts of each. */
function lintOf(lint: readonly LintIssue[], listed: number, from = 0): JsonObject {
  const count = (severity: LintIssue["severity"]): number => lint.filter((i) => i.severity === severity).length;
  const rank = { error: 0, warning: 1, info: 2 } as const;
  const sorted = [...lint].sort((a, b) => rank[a.severity] - rank[b.severity]);
  const shown = sorted.slice(from, from + listed);
  const left = sorted.length - from - shown.length;
  return { errors: count("error"), warnings: count("warning"), info: count("info"), issues: shown.map((i) => ({ severity: i.severity, path: i.path, code: i.code, message: i.message })), ...(left > 0 ? { more: left } : {}) };
}

/** Where a draft stands, without the document: its version (the one a write names), the revision it began from, and whether it is stored. */
function standing(done: { version: number; base: string | null; stored: boolean }): JsonObject {
  return { version: done.version, base: done.base, stored: done.stored };
}

/** A typed view as the fields of an answer's data. */
function fields(view: object): JsonObject {
  const json = plain(view);
  return isRecord(json) ? json : {};
}

/**
 * The world a call names, else the one the thread's chat plays; null where neither names one. A thread of no chat must name it, from
 * `worlds_list`.
 */
async function worldOf(call: AssistantCall, args: JsonObject): Promise<string | null> {
  const said = text(args.world);
  if (said !== "") return said;
  const chat = text(args.chat) === "" ? call.scope.chat : text(args.chat);
  return chat === undefined ? null : ((await call.deps.turns().store.user(call.scope.user).chat(chat))?.world ?? null);
}

/** The chat a call names, else the thread's; null where neither names one. */
function chatOf(call: AssistantCall, args: JsonObject): string | null {
  return text(args.chat) === "" ? (call.scope.chat ?? null) : text(args.chat);
}

/** Runs a tool on his worlds' service as the routes do: the service's own refusals come back as the route's words, which the answer says. */
async function serving(call: AssistantCall, work: (service: WorldService, user: string) => Promise<Reply>): Promise<Reply> {
  const service = call.deps.services.worlds?.();
  if (service === undefined) return call.reply().line("not_given").fail();
  return await refusing(call, () => guarded(() => work(service, call.scope.user)));
}

/** Runs a tool on a world the call names, or says that none is named. */
async function onWorld(call: AssistantCall, args: JsonObject, work: (service: WorldService, user: string, world: string) => Promise<Reply>): Promise<Reply> {
  const world = await worldOf(call, args);
  if (world === null) return call.reply().line("world_not_named").fail();
  return await serving(call, (service, user) => work(service, user, world));
}

/** A draft write's answer, where it was made or where the draft had moved on (nothing written, the draft as it now stands). */
function wrote(call: AssistantCall, world: string, done: { version: number; base: string | null; stored: boolean; lint: LintIssue[]; moved: boolean }, line: string, fields: JsonObject): Reply {
  const state = { world, draft: standing(done), lint: lintOf(done.lint, call.settings.worldListed) };
  if (done.moved) return call.reply().line("draft_moved", { world, version: done.version }).data(state).fail();
  return receipt(call.reply().line(line, { world, version: done.version, ...fields }).data(state), { changed: [`world:${world}:draft`], changes: [] });
}

export const family: AssistantFamily = {
  name: "worlds",
  tools: [
    {
      name: "worlds_list",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await serving(call, async (service, user) => {
          const worlds = await service.list(user);
          const reply = call.reply();
          if (worlds.length === 0) return reply.line("worlds_none");
          return reply.line("worlds_listed", { n: worlds.length, one: worlds.length === 1 }).data({ worlds: plain(worlds) });
        });
      },
    },
    {
      name: "starters_list",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await serving(call, async (service) => {
          const starters = service.templates();
          return call.reply().line("starters_listed", { n: starters.length, one: starters.length === 1 }).data({ starters: plain(starters) });
        });
      },
    },
    {
      name: "world_create",
      tier: "write",
      properties: { name: TEXT, starter: TEXT },
      required: ["name"],
      example: { name: "The lighthouse", starter: "a-starter-id" },
      async run(args, call) {
        return await serving(call, async (service, user) => {
          const starter = text(args.starter);
          const made = await service.create(user, text(args.name), starter === "" ? null : starter);
          // The world is the user's own, and is taken back with world_delete, which asks first; the page has no store Undo of a new world.
          return receipt(call.reply().line("world_created", { world: made.world.id, name: made.world.name, revision: made.revision, starter: starter !== "" }).data({ world: made.world.id, name: made.world.name, revision: made.revision }), { changed: [`world:${made.world.id}`], changes: [] });
        });
      },
    },
    {
      name: "world_import",
      tier: "write",
      properties: { file: OBJECT },
      required: ["file"],
      example: { file: { format: "lre-world-export-v1" } },
      async run(args, call) {
        return await serving(call, async (service, user) => {
          const file = args.file;
          if (!isRecord(file)) return call.reply().line("file_needed").fail();
          const made = await service.importFile(user, file);
          const lint = lintOf(made.lint, call.settings.worldListed);
          return receipt(call.reply().line("world_imported", { world: made.world.id, name: made.world.name, revision: made.revision, review: made.lint.length, anyReview: made.lint.length > 0 }).data({ world: made.world.id, name: made.world.name, revision: made.revision, lint }), { changed: [`world:${made.world.id}`], changes: [] });
        });
      },
    },
    {
      name: "world_export",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, revision: TEXT, offset: WHOLE },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const revision = text(args.revision);
          const file = JSON.stringify(await service.exportFile(user, world, revision === "" ? undefined : revision));
          // The file is read in pieces as long as one world answer is: from where the last piece stopped.
          const from = Math.max(0, whole(args.offset) ?? 0);
          const piece = file.slice(from, from + call.settings.worldChars);
          const to = from + piece.length;
          return call.reply().line("world_exported", { world, from, to, size: file.length, more: to < file.length }).data({ world, ...(revision === "" ? {} : { revision }), size: file.length, offset: from, next: to < file.length ? to : null, text: piece });
        });
      },
    },
    {
      name: "world_draft_read",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, from: WHOLE },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const now = await drafted(() => service.draft(user, world, { op: "get" }));
          const head = (await service.read(user, world)).revision;
          return call.reply().line("draft_read", { world, version: now.version, stored: now.stored, behind: now.base !== null && now.base !== head }).data({ world, draft: standing(now), head, behind: now.base !== null && now.base !== head, lint: lintOf(now.lint, call.settings.worldListed, whole(args.from) ?? 0) });
        });
      },
    },
    {
      name: "world_draft_edit",
      tier: "write",
      properties: { world: TEXT, ops: { type: "array", items: OBJECT }, version: WHOLE, base: TEXT },
      required: ["ops"],
      example: { world: "w_a-world", ops: [{ op: "replace", path: "/entities/bram/name", value: "Bram Coyle" }], version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const ops = opsOf(args.ops);
          if (ops === null) return call.reply().line("ops_needed").fail();
          const version = whole(args.version);
          const base = text(args.base);
          // All of the patch or none: a write on a draft that has moved on is not written, and is answered with the draft as it now stands.
          const done = await drafted(() => service.draft(user, world, { op: "patch", ops }, { base: base === "" ? null : base, ...(version === undefined ? {} : { version }) }));
          return wrote(call, world, done, "draft_edited", { n: ops.length, one: ops.length === 1 });
        });
      },
    },
    {
      name: "world_check",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, revision: TEXT, draft: YES_NO, from: WHOLE },
      required: [],
      example: { world: "w_a-world", draft: true },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const revision = text(args.revision);
          const lint = args.draft === true ? (await service.draft(user, world, { op: "get" })).lint : await service.lint(user, world, revision === "" ? undefined : revision);
          const shown = lintOf(lint, call.settings.worldListed, whole(args.from) ?? 0);
          return call.reply().line("world_checked", { world, errors: shown.errors ?? 0, warnings: shown.warnings ?? 0, info: shown.info ?? 0, of: args.draft === true ? "draft" : revision === "" ? "head" : "revision" }).data({ world, lint: shown });
        });
      },
    },
    {
      name: "world_changes",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, from: TEXT, to: TEXT },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const from = text(args.from);
          const to = text(args.to);
          const changes = await service.changes(user, world, from === "" ? undefined : from, to === "" ? undefined : to);
          return call.reply().line("world_changes", { world }).data({ world, changes: plain(changes) });
        });
      },
    },
    {
      name: "world_draft_commit",
      tier: "write",
      properties: { world: TEXT, note: TEXT, version: WHOLE, base: TEXT },
      required: [],
      example: { world: "w_a-world", note: "Bram's inn, and the road to it", version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const now = await service.draft(user, world, { op: "get" });
          const note = text(args.note);
          const version = whole(args.version);
          // The revision the draft began from is checked against the head, as the page's commit does.
          const made = await commitDraft(service, user, world, { base: text(args.base) === "" ? now.base : text(args.base), source: "agent", ...(note === "" ? {} : { note }), ...(version === undefined ? {} : { version }) });
          const lint = lintOf(made.lint, call.settings.worldListed);
          if (made.revision === null) return call.reply().line("commit_blocked", { world, why: made.message ?? "" }).data({ world, committed: null, lint }).fail();
          return receipt(call.reply().line("world_committed", { world, revision: made.revision }).data({ world, committed: made.revision, lint }), { changed: [`world:${world}`, `revision:${made.revision}`], changes: [] });
        });
      },
    },
    {
      name: "world_draft_discard",
      asks: true,
      tier: "write",
      properties: { world: TEXT, version: WHOLE },
      required: [],
      example: { world: "w_a-world", version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const version = whole(args.version);
          const done = await drafted(() => service.draft(user, world, { op: "discard" }, version === undefined ? {} : { version }));
          return wrote(call, world, done, "draft_discarded", {});
        });
      },
    },
    {
      name: "world_draft_restore",
      tier: "write",
      properties: { world: TEXT, revision: TEXT, version: WHOLE, base: TEXT },
      required: ["revision"],
      example: { world: "w_a-world", revision: "r-3", version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const revision = text(args.revision);
          const version = whole(args.version);
          const base = text(args.base);
          const done = await drafted(() => service.draft(user, world, { op: "restore", revision }, { base: base === "" ? null : base, ...(version === undefined ? {} : { version }) }));
          return wrote(call, world, done, "draft_restored", { revision });
        });
      },
    },
    {
      name: "world_delete",
      asks: true,
      tier: "write",
      properties: { world: TEXT },
      required: ["world"],
      example: { world: "w_a-world" },
      async run(args, call) {
        // Only the world named: a chat's own world is never deleted for a call that names none.
        const world = text(args.world);
        if (world === "") return call.reply().line("world_not_named").fail();
        return await serving(call, async (service, user) => {
          const left = await service.remove(user, world);
          return receipt(call.reply().line("world_deleted", { world }).data({ world, worlds: plain(left) }), { changed: [`world:${world}`], changes: [] });
        });
      },
    },
    {
      name: "world_chats",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, chat: TEXT },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await serving(call, async (service, user) => {
          const world = text(args.world);
          const chat = text(args.chat);
          const { chats, unread } = await service.chats.chatsWithGaps(user, { ...(world === "" ? {} : { world }), ...(chat === "" ? {} : { chat }) });
          // How many play each world, counted here so that nothing needs counting: the worlds are told apart by id (two may share a name), the chats of none are not in it.
          const counted = new Map<string, { world: string; name: string; chats: number; behind: number }>();
          for (const c of chats) {
            const of = counted.get(c.world) ?? { world: c.world, name: c.worldName, chats: 0, behind: 0 };
            counted.set(c.world, { ...of, chats: of.chats + 1, behind: of.behind + (c.behind ? 1 : 0) });
          }
          const worlds = [...counted.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.world < b.world ? -1 : 1));
          const behind = chats.filter((c) => c.behind).length;
          const said = { world, chat, n: chats.length, one: chats.length === 1, worlds: worlds.length, behind, anyBehind: behind > 0, unreadable: unread.length, oneUnreadable: unread.length === 1, anyUnreadable: unread.length > 0 };
          const reply = call.reply();
          const data = { chats: plain(chats), worlds: plain(worlds), unreadable: unread };
          const asked = chat !== "" ? "chat" : world !== "" ? "world" : "all";
          if (chats.length === 0) return unread.length > 0 ? reply.line(`chats_none_${asked}`, said).data(data) : reply.line(`chats_none_${asked}`, said);
          return reply.line(`chats_of_${asked}`, { ...said, name: worlds[0]?.name ?? "", worldId: worlds[0]?.world ?? "" }).data(data);
        });
      },
    },
    {
      name: "world_attach",
      tier: "write",
      properties: { world: TEXT, chat: TEXT },
      required: ["world"],
      example: { world: "w_a-world", chat: "a-chat-id" },
      async run(args, call) {
        const world = text(args.world);
        const chat = chatOf(call, args);
        if (world === "") return call.reply().line("world_not_named").fail();
        if (chat === null) return call.reply().line("chat_not_named").fail();
        return await serving(call, async (service, user) => {
          const done = await service.chats.attach(user, world, chat);
          // Attaching is the user's own change, from the chat's next turn; the page has no Undo of it.
          return receipt(call.reply().line(done.attached ? "world_attached" : "world_not_attached", { world, chat, revision: done.revision, waiting: done.waiting }).data({ world, chat, ...fields(done) }), { changed: [`chat:${chat}:world`], changes: [] });
        });
      },
    },
    {
      name: "chat_upgrade",
      tier: "write",
      properties: { chat: TEXT, to: TEXT, apply: YES_NO, merge: OBJECT },
      required: [],
      example: { chat: "a-chat-id", to: "r-4" },
      async run(args, call) {
        const chat = chatOf(call, args);
        if (chat === null) return call.reply().line("chat_not_named").fail();
        return await serving(call, async (service, user) => {
          const said = text(args.to);
          // Left out, the revision to move to is the head of the world the chat plays.
          const world = (await call.deps.turns().store.user(user).chat(chat))?.world ?? null;
          const to = said !== "" ? said : world === null ? "" : (await service.read(user, world)).revision;
          if (to === "") return call.reply().line("chat_plays_none", { chat }).fail();
          if (args.apply !== true) return call.reply().line("chat_upgrade_preview", { chat, to }).data({ chat, to, preview: plain(await service.chats.preview(user, chat, to)) });
          const picks: UpgradePicks = isRecord(args.merge) ? (args.merge as UpgradePicks) : {};
          const done = await service.chats.upgrade(user, chat, to, picks);
          // The move is the user's own change, from the chat's next turn; chat_upgrade_undo takes it back by the id this answers.
          return receipt(call.reply().line("chat_upgraded", { chat, revision: done.revision, applied: done.applied, waiting: done.waiting }).data({ chat, ...fields(done) }), { changed: [`chat:${chat}:revision`], changes: [] });
        });
      },
    },
    {
      name: "chat_upgrade_undo",
      tier: "write",
      properties: { chat: TEXT, edit: TEXT },
      required: ["edit"],
      example: { chat: "a-chat-id", edit: "an-edit-id" },
      async run(args, call) {
        const chat = chatOf(call, args);
        if (chat === null) return call.reply().line("chat_not_named").fail();
        return await serving(call, async (service, user) => {
          const done = await service.chats.undoUpgrade(user, chat, text(args.edit));
          if (!done.undone) return call.reply().line("chat_upgrade_not_undone", { chat, words: done.words }).data({ chat, ...fields(done) }).fail();
          return receipt(call.reply().line("chat_upgrade_undone", { chat }).data({ chat, ...fields(done) }), { changed: [`chat:${chat}:revision`], changes: [] });
        });
      },
    },
    {
      name: "build_job_start",
      tier: "write",
      properties: { world: TEXT, kind: oneOf(JOB_KINDS), ...JOB_INPUTS },
      required: ["kind"],
      example: { world: "w_a-world", kind: "refine", instructions: "Give the inn a cellar." },
      async run(args, call) {
        const kind = JOB_KINDS.find((each) => each === text(args.kind));
        if (kind === undefined) return call.reply().line("job_kind_unknown", { kind: text(args.kind) }).fail();
        const world = await worldOf(call, args);
        if (world === null) return call.reply().line("world_not_named").fail();
        return await buildJobs(call, async (home, user) => {
          // What the call gives of each input; the job home checks what its kind takes and refuses in its own words.
          const input: JsonObject = {};
          for (const key of Object.keys(JOB_INPUTS)) if (args[key] !== undefined) input[key] = args[key];
          const job = await home.start(user, kind, world, input);
          // A model job asks the user's helper model and costs its calls; it is stopped with build_job_cancel, and proposes nothing into the world until it is applied.
          return receipt(call.reply().line("job_started", { job, kind, world }).data({ job, kind, world }), { changed: [`build_job:${job}`], changes: [] });
        });
      },
    },
    {
      name: "build_jobs_list",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        const world = await worldOf(call, args);
        if (world === null) return call.reply().line("world_not_named").fail();
        return await buildJobs(call, async (home, user) => {
          const jobs = await home.list(user, world);
          const reply = call.reply();
          if (jobs.length === 0) return reply.line("jobs_none", { world });
          // Each job as a line of its own: what it is, where it stands and how many proposals it holds, without the proposals.
          const rows = jobs.map((job) => ({ job: job.jobId, kind: job.kind, status: job.status, progress: job.progress, ...(job.message === undefined ? {} : { message: job.message }), at: job.at, proposals: job.result !== undefined && "proposals" in job.result ? job.result.proposals.length : null }));
          return reply.line("jobs_listed", { world, n: jobs.length, one: jobs.length === 1 }).data({ world, jobs: plain(rows) });
        });
      },
    },
    {
      name: "build_job_read",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, job: TEXT, at: TEXT, offset: WHOLE },
      required: ["job"],
      example: { world: "w_a-world", job: "a-job-id", at: "/result/proposals/0" },
      async run(args, call) {
        const world = await worldOf(call, args);
        if (world === null) return call.reply().line("world_not_named").fail();
        return await buildJobs(call, async (home, user) => {
          const id = text(args.job);
          const job = (await home.list(user, world)).find((each) => each.jobId === id);
          if (job === undefined) return call.reply().line("job_not_found", { job: id, world }).fail();
          let tokens: string[];
          try {
            tokens = parsePointer(text(args.at));
          } catch (error) {
            return call.reply().line("job_bad_pointer", { at: text(args.at), why: error instanceof Error ? error.message : String(error) }).fail();
          }
          const value = getAt(plain(job), tokens);
          if (value === undefined) return call.reply().line("job_nothing_at", { at: text(args.at) }).fail();
          const base = { world, job: id, at: text(args.at) };
          // What is longer than one answer holds is an outline to read further into, or its text read in pieces from `offset`.
          const reading = readOf(value, call.settings.worldChars, args.offset === undefined ? undefined : (whole(args.offset) ?? 0));
          if (reading.kind === "whole") return call.reply().line("job_read", { job: id, kind: job.kind, status: job.status }).data({ ...base, value: reading.value });
          if (reading.kind === "outline") return call.reply().line("job_outline", { at: text(args.at), size: reading.size }).data({ ...base, size: reading.size, outline: reading.outline });
          return call.reply().line("job_piece", { from: reading.from, to: reading.to, size: reading.size }).data({ ...base, size: reading.size, offset: reading.from, next: reading.next, text: reading.text });
        });
      },
    },
    {
      name: "build_job_apply",
      tier: "write",
      properties: { world: TEXT, job: TEXT, proposals: TEXTS, version: WHOLE },
      required: ["job"],
      example: { world: "w_a-world", job: "a-job-id", proposals: ["p1", "p2"], version: 4 },
      async run(args, call) {
        const world = await worldOf(call, args);
        if (world === null) return call.reply().line("world_not_named").fail();
        const home = call.deps.services.buildJobs?.();
        const service = call.deps.services.worlds?.();
        if (home === undefined || service === undefined) return call.reply().line("not_given").fail();
        return await refusing(call, () =>
          guarded(async () => {
            const user = call.scope.user;
            const id = text(args.job);
            const job = (await home.list(user, world)).find((each) => each.jobId === id);
            if (job === undefined) return call.reply().line("job_not_found", { job: id, world }).fail();
            if (job.status === "running") return call.reply().line("job_running", { job: id, percent: Math.round(job.progress * 100) }).fail();
            const result = job.result;
            if (result === undefined || !("proposals" in result)) return call.reply().line("job_proposes_nothing", { job: id, kind: job.kind }).fail();
            const named = Array.isArray(args.proposals) ? args.proposals.flatMap((each) => (typeof each === "string" ? [each.trim()] : [])) : undefined;
            const unknown = (named ?? []).filter((each) => !result.proposals.some((p) => p.id === each));
            if (unknown.length > 0) return call.reply().line("proposal_unknown", { job: id, unknown: unknown.join(", ") }).data({ job: id, proposals: result.proposals.map((p: JobProposal) => p.id) }).fail();
            // By default what Build's review starts ticked: a proposal with problems is applied only where it is named.
            const chosen = chosenProposals(result.proposals, named);
            if (chosen.length === 0) return call.reply().line("proposals_none_left", { job: id, problems: named === undefined && result.proposals.length > 0 }).fail();
            const draft = await service.draft(user, world, { op: "get" });
            // One patch at the version read, or the one the call names: all of it lands or none, and a write in between is refused, not overwritten.
            const version = whole(args.version) ?? draft.version;
            const done = await drafted(() => service.draft(user, world, { op: "patch", ops: proposalPatch(draft.draft, chosen) as unknown as JsonPatchOp[] }, { base: draft.base, version }));
            if (done.moved) return wrote(call, world, done, "draft_edited", {});
            return receipt(call.reply().line("job_applied", { job: id, n: chosen.length, one: chosen.length === 1, world }).data({ world, job: id, applied: chosen.map((p) => p.id), draft: standing(done), lint: lintOf(done.lint, call.settings.worldListed) }), { changed: [`world:${world}:draft`, `build_job:${id}`], changes: [] });
          }),
        );
      },
    },
    {
      name: "build_job_cancel",
      asks: true,
      tier: "write",
      properties: { job: TEXT },
      required: ["job"],
      example: { job: "a-job-id" },
      async run(args, call) {
        return await buildJobs(call, async (home, user) => {
          const job = text(args.job);
          await home.cancel(user, job);
          // What a model job had proposed by then stays with it, to review and apply; nothing is applied.
          return receipt(call.reply().line("job_cancelled", { job }).data({ job }), { changed: [`build_job:${job}`], changes: [] });
        });
      },
    },
    {
      name: "build_job_dismiss",
      tier: "write",
      properties: { job: TEXT },
      required: ["job"],
      example: { job: "a-job-id" },
      async run(args, call) {
        return await buildJobs(call, async (home, user) => {
          const job = text(args.job);
          await home.dismiss(user, job);
          return receipt(call.reply().line("job_dismissed", { job }).data({ job }), { changed: [`build_job:${job}`], changes: [] });
        });
      },
    },
    {
      name: "world_profile_apply",
      tier: "write",
      properties: { world: TEXT, profile: TEXT, choices: OBJECT, version: WHOLE, base: TEXT },
      required: ["profile"],
      example: { world: "w_a-world", profile: "a-profile-id", choices: { checks: "profile" }, version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const profile = text(args.profile);
          if (profile === "") return call.reply().line("profile_needed").fail();
          // For each part both the author's draft and the profile have, whose to keep: `mine` or `profile`.
          const choices: Record<string, "mine" | "profile"> = {};
          for (const [part, choice] of Object.entries(isRecord(args.choices) ? args.choices : {})) if (choice === "mine" || choice === "profile") choices[part] = choice;
          const version = whole(args.version);
          const base = text(args.base);
          const done = await drafted(() => service.draft(user, world, { op: "profile", profile, choices }, { base: base === "" ? null : base, ...(version === undefined ? {} : { version }) }));
          return wrote(call, world, done, "profile_applied", { profile });
        });
      },
    },
    {
      name: "world_shipped_take",
      tier: "write",
      properties: { world: TEXT, tables: TEXTS, version: WHOLE, base: TEXT },
      required: ["tables"],
      example: { world: "w_a-world", tables: ["a-table-id"], version: 4 },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const tables = Array.isArray(args.tables) ? args.tables.flatMap((t) => (typeof t === "string" && t.trim() !== "" ? [t.trim()] : [])) : [];
          if (tables.length === 0) return call.reply().line("tables_needed").fail();
          const version = whole(args.version);
          const base = text(args.base);
          const done = await drafted(() => service.draft(user, world, { op: "shipped", tables }, { base: base === "" ? null : base, ...(version === undefined ? {} : { version }) }));
          return wrote(call, world, done, "shipped_taken", { n: tables.length, one: tables.length === 1 });
        });
      },
    },
    {
      name: "world_sheet_preview",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, ruleset: OBJECT, entity: TEXT, at: TEXT, offset: WHOLE },
      required: ["ruleset"],
      example: { world: "w_a-world", ruleset: {} },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          if (!isRecord(args.ruleset)) return call.reply().line("ruleset_needed").fail();
          const entity = text(args.entity);
          // The draft with an unsaved ruleset in place of its own, read on the entity as a new chat would start; nothing is saved.
          const previewed = await service.sheet(user, world, args.ruleset, entity === "" ? undefined : entity);
          return seen(call, "sheet_read", plain({ sheet: previewed.sheet ?? null }), args, { world });
        });
      },
    },
    {
      name: "world_updates",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, revision: TEXT, at: TEXT, offset: WHOLE },
      required: [],
      example: { world: "w_a-world" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const revision = text(args.revision);
          const updates = plain({ updates: await service.updates(user, world, revision === "" ? undefined : revision) });
          return seen(call, "updates_read", updates, args, { world, ...(revision === "" ? {} : { revision }) });
        });
      },
    },
    {
      name: "draft_things",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, of: oneOf(["list", "types", "find", "thing", "person"]), words: TEXT, entity: TEXT, at: TEXT, offset: WHOLE },
      required: ["of"],
      example: { world: "w_a-world", of: "thing", entity: "a-thing-id" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const of = text(args.of);
          const words = text(args.words);
          const entity = text(args.entity);
          let read: Parameters<WorldService["things"]>[2];
          if (of === "list" || of === "types") read = { op: of };
          else if (of === "find") {
            if (words === "") return call.reply().line("things_needs_words").fail();
            read = { op: "find", words };
          } else if (of === "thing" || of === "person") {
            if (entity === "") return call.reply().line("things_needs_entity", { of }).fail();
            read = { op: of, entity };
          } else return call.reply().line("things_of_unknown", { of }).fail();
          return seen(call, "draft_things_read", plain(await service.things(user, world, read)), args, { world, of });
        });
      },
    },
    {
      name: "draft_character",
      tier: "read",
      replay: "safe",
      properties: { world: TEXT, entity: TEXT, at: TEXT, offset: WHOLE },
      required: ["entity"],
      example: { world: "w_a-world", entity: "a-person-id" },
      async run(args, call) {
        return await onWorld(call, args, async (service, user, world) => {
          const entity = text(args.entity);
          if (entity === "") return call.reply().line("character_needed").fail();
          return seen(call, "draft_character_read", plain(await service.character(user, world, entity)), args, { world, entity });
        });
      },
    },
  ],
};

/** A view of a world read at a pointer, as one answer holds it, in the family's lines. */
function seen(call: AssistantCall, line: string, view: JsonValue, args: JsonObject, base: JsonObject): Reply {
  const lines = { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
  return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, base, base);
}

/** Runs a tool on Build's job home as the jobs routes do: the home's refusals come back as the route's words, which the answer says. */
async function buildJobs(call: AssistantCall, work: (home: JobHome, user: string) => Promise<Reply>): Promise<Reply> {
  const home = call.deps.services.buildJobs?.();
  if (home === undefined) return call.reply().line("not_given").fail();
  return await refusing(call, () => guardedJob(() => work(home, call.scope.user)));
}

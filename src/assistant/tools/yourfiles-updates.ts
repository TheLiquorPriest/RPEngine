// The third file of the Assistant's `yourfiles` family (`yourfiles.ts` lists these tools with its own): what an update left waiting for
// the user's own files (D58). A copy the user made of a shipped file stands in its place as he left it, so what later updates brought to
// the shipped file is not in it; `file_updates_list` says which of his files stand so and what a merge would come to, and
// `file_update_apply` does for one what he chose: the update brought into his file, the shipped file taken in its place, his kept, or a
// copy of a shipped file that moved carried to its new name. Each calls the service the Files page's routes call (`src/tree/service.ts`),
// and an update is applied only on his word, which the tool's own text asks for first. Words: `.tools/<tool>.md`, `.tools/yourfiles.md`,
// `.prompts/yourfiles-answers.md`.

import { oneOf, TEXT, TEXTS, YES_NO } from "../../iface/kit";
import { MERGE_MARKS, type MergeMarks } from "../../tree/merge";
import { UPDATE_HOWS, type FileUpdate, type MovedSettings } from "../../tree/updates";
import { type AssistantCall, type AssistantSpec, receipt } from "../kit";
import { acting, flagOf, jsonOf, problemsOf, textOf } from "./yourfiles-support";

/** The words after the marks of a place to settle, as the family's lines give them: a model reads the merged text, so they are its file's. */
function marksOf(call: AssistantCall): MergeMarks {
  return { mine: call.lines.line("mark_mine") ?? "", theirs: call.lines.line("mark_theirs") ?? "" };
}

/** The marks as an answer's line names them, each with its words. */
function markFields(marks: MergeMarks) {
  return { open: `${MERGE_MARKS.open} ${marks.mine}`.trimEnd(), middle: MERGE_MARKS.middle, close: `${MERGE_MARKS.close} ${marks.theirs}`.trimEnd() };
}

/** A config's settings that name moved files, as a line says them: each entry, the file it named, and what carrying writes. */
function namesOf(settings: MovedSettings): string {
  return settings.names.map((n) => `${n.key} ${n.entry} (${n.from}, moved to ${n.moved}) → ${n.to}`).join("; ");
}

/** What a moved file's line says after the line of one file read alone: the new place, whether it can be carried there, the names of his config it carries, and what reads the copy where it stands. Null for a file that did not move. */
function movedFields(file: FileUpdate) {
  const moved = file.moved;
  if (moved === undefined) return null;
  const names = moved.configs.map((c) => `${c.key} ${c.entry} → ${c.to}`);
  return { to: moved.to, shipped_to: moved.shipped, taken: moved.taken, placed: moved.placed, any_names: names.length > 0, names: names.join("; "), any_readers: moved.readBy.length > 0, read_by: moved.readBy.join(", ") };
}

const fileUpdatesList: AssistantSpec = {
  name: "file_updates_list",
  tier: "read",
  replay: "safe",
  properties: { chat: TEXT, all: YES_NO, path: TEXT },
  required: [],
  example: { all: true },
  async run(args, call) {
    return await acting(call, async (files) => {
      const named = textOf(args, "chat")?.trim();
      const chat = named === undefined || named === "" ? call.chat : named;
      const path = textOf(args, "path")?.trim();
      const marks = marksOf(call);
      const reply = call.reply();
      if (path !== undefined && path !== "") {
        const read = await files.updatesWaiting(call.scope.user, { chat, path, marks });
        const one = read.files[0];
        const named = read.settings[0];
        if (named !== undefined) return reply.line("settings_read", { path: named.path, level: named.level, hash: named.hash, n: named.names.length, one: named.names.length === 1, names: namesOf(named) }).data(jsonOf(named));
        if (one === undefined) return reply.line("update_none_for", { path });
        const places = one.merged?.conflicts.length ?? 0;
        const moved = movedFields(one);
        reply.line("update_read", { path: one.path, level: one.level, hash: one.hash, added: one.added, removed: one.removed, gone: one.gone, arrived: one.arrived, untouched: one.untouched, offered: one.merge !== null, clean: one.merge?.clean === true, same: one.merge?.same === true, n: places, one: places === 1, settled: one.settled !== null, ...markFields(marks) });
        if (moved !== null) reply.line("update_read_moved", { path: one.path, ...moved });
        if (one.splitInto !== undefined) reply.line("update_read_split", { path: one.path, parts: one.splitInto.join(", ") });
        return reply.data(jsonOf(one));
      }
      const everywhere = flagOf(args, "all") || chat === null;
      const listed = await files.updatesWaiting(call.scope.user, { chat: everywhere ? null : chat, marks });
      const configs = listed.settings.length;
      if (listed.files.length === 0 && configs === 0) return reply.line("updates_none", { everywhere });
      const settled = listed.files.length - listed.waiting;
      const moved = listed.files.filter((f) => f.moved !== undefined && f.settled === null).length;
      const problems = listed.moveProblems.length;
      if (listed.files.length > 0) reply.line("updates_listed", { n: listed.files.length, one: listed.files.length === 1, waiting: listed.waiting, one_waiting: listed.waiting === 1, settled, any_settled: settled > 0, everywhere });
      if (moved > 0) reply.line("updates_moved", { n: moved, one: moved === 1 });
      if (configs > 0) reply.line("settings_moved", { n: configs, one: configs === 1, configs: listed.settings.map((c) => `${c.path} (${namesOf(c)})`).join("; ") });
      if (problems > 0) reply.line("moves_problems", { n: problems, one: problems === 1 });
      return reply.data(jsonOf(listed));
    });
  },
};

const fileUpdateApply: AssistantSpec = {
  name: "file_update_apply",
  asks: true,
  tier: "write",
  at: "level",
  properties: { path: TEXT, how: oneOf(UPDATE_HOWS), hash: TEXT, text: TEXT },
  required: ["path", "how", "hash"],
  example: { path: "@global/.agents/gm.md", how: "merge", hash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const asked = textOf(args, "how");
      const how = UPDATE_HOWS.find((h) => h === asked);
      const reply = call.reply();
      if (how === undefined) return reply.line("update_how", { how: asked ?? "" }).fail();
      const text = textOf(args, "text");
      const marks = marksOf(call);
      // The path names the file, and so its level: the kit's `level` is not read.
      const done = await files.updateApply(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", how, expect: textOf(args, "hash"), ...(text === undefined ? {} : { text }), marks });
      const problems = problemsOf(done.file);
      const names = done.names ?? 0;
      const said = { path: done.path, level: done.level, hash: done.hash ?? "", version: done.version ?? 0, kept_version: done.version !== null, gone: done.gone, found: problems.length > 0, n_problems: problems.length, one_problem: problems.length === 1, to: done.to ?? "", names, any_names: names > 0, one_name: names === 1, config: done.config ?? "" };
      const data = { path: done.path, level: done.level, did: done.did, hash: done.hash, version: done.version, gone: done.gone, ...(done.to === undefined ? {} : { to: done.to, names }), ...(done.config === undefined ? {} : { config: done.config }), ...(problems.length === 0 ? {} : { problems }) };
      if (done.did === "none") {
        const places = done.merged?.conflicts.length ?? 0;
        return reply.line("update_unsettled", { ...said, n: places, one: places === 1, carry: how === "carry", ...markFields(marks) }).data(jsonOf({ ...data, merged: done.merged }));
      }
      // A merge asked for that took the file away: the copy held nothing of the user's, or came out the shipped file itself. A moved file's copy taken so leaves the shipped file at the new name in force.
      // A config's settings carried answer with no new place: the config itself was written.
      const lines = { merged: "update_merged", shipped: done.to === undefined ? "update_shipped" : "update_shipped_moved", kept: "update_kept", written: "update_written", carried: done.to === undefined ? "settings_carried" : "update_carried" } as const;
      return receipt(reply.line(lines[done.did], { ...said, asked_merge: how === "merge" || how === "carry" }).data(data), { changed: [done.path, ...(done.did === "carried" && done.to !== undefined ? [done.to] : []), ...(done.config === undefined ? [] : [done.config])], changes: [] });
    });
  },
};

const definitionSplit: AssistantSpec = {
  name: "definition_split",
  asks: true,
  tier: "write",
  at: "level",
  properties: { path: TEXT, preview: YES_NO, carry: TEXTS, hash: TEXT },
  required: ["path"],
  example: { path: "@global/.agents/gm.md", preview: true },
  async run(args, call) {
    return await acting(call, async (files) => {
      const path = textOf(args, "path") ?? "";
      const preview = flagOf(args, "preview");
      const hash = textOf(args, "hash");
      const rawCarry = args.carry;
      const carry = Array.isArray(rawCarry) ? rawCarry.filter((x): x is string => typeof x === "string" && x.trim() !== "") : undefined;
      const done = await files.splitDefinition(call.scope.user, {
        chat: call.chat,
        path,
        ...(hash !== undefined ? { expect: hash } : {}),
        ...(carry !== undefined && carry.length > 0 ? { carry } : {}),
        preview,
      });
      const reply = call.reply().data(jsonOf(done));
      if (preview || done.result === null) return reply;
      return receipt(reply, { changed: [...done.result.written, done.result.removed], changes: [] });
    });
  },
};

const fileUpdatesApplyAll: AssistantSpec = {
  name: "file_updates_apply_all",
  asks: true,
  tier: "write",
  at: "level",
  properties: { preview: YES_NO },
  required: [],
  example: { preview: true },
  async run(args, call) {
    return await acting(call, async (files) => {
      const preview = flagOf(args, "preview");
      const done = await files.applyAllUpdates(call.scope.user, { chat: call.chat, preview });
      const reply = call.reply().data(jsonOf(done));
      if (preview) return reply;
      return receipt(reply, { changed: done.applied.map((a) => a.path), changes: [] });
    });
  },
};

/** The tools of the family that work on what an update left waiting: `yourfiles.ts` lists them with its own. */
export const updateTools: readonly AssistantSpec[] = [fileUpdatesList, fileUpdateApply, definitionSplit, fileUpdatesApplyAll];

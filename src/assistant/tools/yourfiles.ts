// The Assistant's `yourfiles` family: what the Files page lets the user do with his files (browse and search every level, open a file in
// pieces, save it as his own at a level, make, move, copy and delete, compare), as tools that call the very service the page's routes
// call (`src/tree/service.ts`, which the tree area gives once it is mounted). A save names the hash it read, so a file that changed
// underneath is never written over. What the page keeps apart (the switch, the pins, the stack, the suggestions) is
// `yourfiles-standing.ts`, a part of this family. Words: `.tools/<tool>.md`, `.tools/yourfiles.md`, `.prompts/yourfiles-answers.md`.

import type { JsonValue } from "rp-harness/contract";
import { oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import type { DiffLine } from "../../tree/defaults";
import { type AssistantFamily, type AssistantSpec, receipt } from "../kit";
import { acting, flagOf, hashOfText, problemsOf, slimEntry, textOf, wholeOf } from "./yourfiles-support";

/** What a difference changed, line by line: each line added or removed with the line of the text after it, and how many of each. */
function changesOf(lines: readonly DiffLine[]): { added: number; removed: number; changes: JsonValue[] } {
  const changes: JsonValue[] = [];
  let added = 0;
  let removed = 0;
  let line = 1;
  for (const l of lines) {
    if (l.op === "same") {
      line++;
      continue;
    }
    changes.push({ op: l.op, line, text: l.text });
    if (l.op === "added") {
      added++;
      line++;
    } else removed++;
  }
  return { added, removed, changes };
}

const PATH_PROPERTIES = { path: TEXT } as const;

const filesList: AssistantSpec = {
  name: "files_list",
  tier: "read",
  at: "level",
  properties: { folder: TEXT, search: TEXT, limit: WHOLE, after: TEXT },
  required: [],
  example: { folder: "@global/.rules" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const level = call.level ?? "global";
      const search = textOf(args, "search")?.trim();
      const searching = search !== undefined && search !== "";
      const folder = textOf(args, "folder") ?? (level === "chat" ? "" : `@${level}`);
      const page = await files.list(call.scope.user, { chat: call.chat, folder, ...(searching ? { search } : {}), limit: wholeOf(args, "limit"), after: textOf(args, "after") });
      const reply = call.reply();
      const where = searching ? `every level, for ${search}` : folder === "" ? "this chat's own level" : folder;
      if (page.items.length === 0) return reply.line(searching ? "search_empty" : "files_empty", { where, search: search ?? "" });
      const items = page.items.map((i) => ({ name: i.name, path: i.path, folder: i.folder, level: i.level, ...(i.entry === null ? {} : slimEntry(i.entry)) }));
      return reply.line("files_listed", { n: items.length, one: items.length === 1, where, more: page.next !== null, next: page.next ?? "", stopped: page.stopped !== null }).data({ folder: page.folder, items, next: page.next, levels: page.levels, stopped: page.stopped });
    });
  },
};

const fileOpen: AssistantSpec = {
  name: "file_open",
  tier: "read",
  at: "level",
  properties: { ...PATH_PROPERTIES, line: WHOLE, lines: WHOLE, offset: WHOLE, length: WHOLE },
  required: ["path"],
  example: { path: "@global/.rules/kindness.md" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const read = await files.read(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", line: wholeOf(args, "line"), lines: wholeOf(args, "lines"), offset: wholeOf(args, "offset"), length: wholeOf(args, "length") });
      const bytes = args.offset !== undefined;
      return call
        .reply()
        .line("file_opened", { path: read.path, level: read.level, unit: bytes ? "bytes" : "lines", from: read.from, to: read.to, of: bytes ? read.bytes : read.lines, more: read.more, next: bytes ? read.to : read.to + 1, hash: read.hash, editable: read.editable })
        .data(read);
    });
  },
};

const fileSave: AssistantSpec = {
  name: "file_save",
  tier: "write",
  at: "level",
  properties: { ...PATH_PROPERTIES, text: TEXT, hash: TEXT },
  required: ["path", "text", "hash"],
  example: { path: "@global/.rules/kindness.md", text: "---\ndescription: Be kind.\nagents: all\n---\nBe kind.\n", hash: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const text = textOf(args, "text") ?? "";
      const saved = await files.write(call.scope.user, { chat: call.chat, path: textOf(args, "path") ?? "", level: call.level ?? "global", text, expect: textOf(args, "hash") });
      const hash = hashOfText(text);
      const problems = problemsOf(saved.file);
      return receipt(call.reply().line("file_saved", { path: saved.path, level: saved.level, hash, found: problems.length > 0, n_problems: problems.length, one: problems.length === 1 }).data({ path: saved.path, level: saved.level, hash, problems }), { changed: [saved.path], changes: [] });
    });
  },
};

const fileNew: AssistantSpec = {
  name: "file_new",
  tier: "write",
  at: "level",
  properties: { ...PATH_PROPERTIES, text: TEXT, fromShipped: YES_NO, folder: YES_NO },
  required: ["path"],
  example: { path: "@global/.rules/kindness.md", text: "---\ndescription: Be kind.\nagents: all\n---\nBe kind.\n" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const path = textOf(args, "path") ?? "";
      const folder = flagOf(args, "folder");
      const fromShipped = flagOf(args, "fromShipped");
      const text = textOf(args, "text");
      const made = await files.make(call.scope.user, { chat: call.chat, path, level: call.level ?? "global", folder, fromShipped, ...(text === undefined ? {} : { text }) });
      const reply = call.reply();
      if (folder) return receipt(reply.line("folder_made", { path: made.path, level: made.level }).data({ path: made.path, level: made.level }), { changed: [made.path], changes: [] });
      const hash = fromShipped ? (await files.read(call.scope.user, { chat: call.chat, path: made.path, lines: 0 })).hash : hashOfText(text ?? "");
      return receipt(reply.line("file_made", { path: made.path, level: made.level, hash, from_shipped: fromShipped, blank: !fromShipped && (text === undefined || text === "") }).data({ path: made.path, level: made.level, hash }), { changed: [made.path], changes: [] });
    });
  },
};

/** The pair of tools that move and copy: the same service, a copy or not. */
function relocating(name: "file_move" | "file_copy", copy: boolean): AssistantSpec {
  return {
    name,
    tier: "write",
    at: "level",
    properties: { from: TEXT, to: TEXT },
    required: ["from", "to"],
    example: { from: "@global/.rules/kindness.md", to: "@global/.rules/gentleness.md" },
    async run(args, call) {
      return await acting(call, async (files) => {
        const from = textOf(args, "from") ?? "";
        const moved = await files.relocate(call.scope.user, { chat: call.chat, from, to: textOf(args, "to") ?? "", copy });
        return receipt(call.reply().line(copy ? "file_copied" : "file_moved", { from, path: moved.path, guidance: moved.guidance ?? "" }).data({ path: moved.path, guidance: moved.guidance ?? null }), { changed: copy ? [moved.path] : [from, moved.path], changes: [] });
      });
    },
  };
}

const fileDelete: AssistantSpec = {
  name: "file_delete",
  tier: "write",
  at: "level",
  properties: { ...PATH_PROPERTIES, contents: YES_NO, dropVersions: YES_NO },
  required: ["path"],
  example: { path: "@global/.rules/kindness.md" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const path = textOf(args, "path") ?? "";
      const dropVersions = flagOf(args, "dropVersions");
      const contents = flagOf(args, "contents");
      const removed = await files.remove(call.scope.user, { chat: call.chat, path, level: call.level === "global" || call.level === "chat" ? call.level : undefined, contents, dropVersions });
      const reply = call.reply();
      if (removed.switchedOff !== undefined) return receipt(reply.line("file_switched_off", { path: removed.removed, level: removed.switchedOff }).data({ removed: removed.removed, switchedOff: removed.switchedOff }), { changed: [removed.removed], changes: [] });
      return receipt(reply.line("file_deleted", { path: removed.removed, kept: !dropVersions }).data({ removed: removed.removed }), { changed: [removed.removed], changes: [] });
    });
  },
};

const fileCompare: AssistantSpec = {
  name: "file_compare",
  tier: "read",
  at: "level",
  properties: { ...PATH_PROPERTIES, with: oneOf(["shipped", "update", "version"]), at: WHOLE },
  required: ["path"],
  example: { path: "@global/.rules/kindness.md", with: "shipped" },
  async run(args, call) {
    return await acting(call, async (files) => {
      const path = textOf(args, "path") ?? "";
      const against = textOf(args, "with") ?? "shipped";
      const reply = call.reply();
      if (against === "version") {
        const at = wholeOf(args, "at");
        if (at === undefined) {
          const listed = await files.versionsOf(call.scope.user, { chat: call.chat, path });
          const versions = listed.versions.map((v) => ({ at: v.at, bytes: v.bytes, hash: v.hash }));
          if (versions.length === 0) return reply.line("versions_none", { path: listed.path, gone: listed.gone }).data({ path: listed.path, gone: listed.gone, versions });
          return reply.line("versions_listed", { path: listed.path, n: versions.length, one: versions.length === 1, gone: listed.gone }).data({ path: listed.path, gone: listed.gone, versions });
        }
        const compared = await files.compareVersion(call.scope.user, { chat: call.chat, path, at });
        const { added, removed, changes } = changesOf(compared.lines);
        return reply.line("compare_version", { path: compared.path, at: compared.at, added, removed, gone: compared.gone }).data({ path: compared.path, at: compared.at, changes });
      }
      const diff = await files.diff(call.scope.user, { chat: call.chat, path });
      if (against === "update") {
        if (diff.update === null) return reply.line("compare_no_update", { path: diff.path }).data({ path: diff.path, updates: [] });
        const whole = changesOf(diff.update.lines);
        const updates = (diff.updates ?? []).map((u) => ({ at: u.at, ...changesOf(u.lines) }));
        return reply.line("compare_update", { path: diff.path, at: diff.update.at, added: whole.added, removed: whole.removed, n: updates.length }).data({ path: diff.path, at: diff.update.at, changes: whole.changes, updates });
      }
      if (diff.shipped === null) return reply.line("compare_no_shipped", { path: diff.path }).data({ path: diff.path, shipped: null });
      const whole = changesOf(diff.lines);
      return reply.line("compare_shipped", { path: diff.path, shipped: diff.shipped, added: whole.added, removed: whole.removed }).data({ path: diff.path, shipped: diff.shipped, changes: whole.changes });
    });
  },
};

export const family: AssistantFamily = {
  name: "yourfiles",
  tools: [filesList, fileOpen, fileSave, fileNew, relocating("file_move", false), relocating("file_copy", true), fileDelete, fileCompare],
};

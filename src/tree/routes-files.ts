// The Files page's routes over files (plan §5.1, §5.2, §5.4, §14): the tree's listing for a chat, or with no
// chat its shipped and global levels; one file read; the file in force for a chat of a name, the one its
// agents are given (a path of the view names one level's file, so a page that wants what the agents get,
// the shipped file or the nearer one that replaces it, names the file and asks for that); the difference
// of a file from the shipped default of its name, and from the default as it stood before every update
// since the user wrote theirs; a file written as the user at a level, which for a file of another level is
// the user's own file of that name there, taken in place of the farther one; a file of the user's removed,
// which for one in place of a default is resetting to the default, and for a shipped file is switching its
// name off in the `stack.off` list of the level it is deleted at (§5.2: "Delete" on a shipped file does exactly
// that); a name switched off or on again in a level's config; and any agent's stack with where each part
// comes from. Every route is a page's: an agent has no way to them, and reaches the tree only through the
// file port, held to where it may write.
//
// The page's shape asked for switching off at `/api/v1/files/*/off`; the route table takes a `*` only as
// a path's last part, so it is `/api/v1/files-off/*`, and the difference is `/api/v1/files-diff/*`.

import { stat } from "node:fs/promises";
import { join } from "node:path";
import { route, RouteError, rawRoute, shape } from "../app";
import { readText } from "../app/disk";
import { inForceOf, kindAt, listingContext, namesInForce, userMayWrite, writtenKey } from "./catalog";
import { defaultStanding, defaultUpdateTexts, lineDiff, updatesSince } from "./defaults";
import { listFolder, searchTree } from "./listing";
import { OFF_LEVELS, type FoundFile } from "./own-files";
import { readBytes, readLines } from "./ranged";
import { chatOf, LEVELS, levelOf, type RouteKit, viewPathOf } from "./route-kit";
import { treeSettingsOf } from "./settings";
import { type ChatLocation, levelBase, locate, treeLayers, viewPath } from "./view";
import { rphStanding, withStanding } from "./standing";
import { applyBody, applyReply, chatQuery, fileMoveBody, fileMovedReply, fileRemovedReply, filePinBody, fileSwitchBody, fileVersionsReply, fileWriteBody, fileWrittenReply, folderBody, folderMadeReply, partPreviewBody, partPreviewReply, pinsReply, ruleSwitchBody, ruleSwitchedReply, stackReply, treeDiffReply, treeFileReply, treeListedReply, treeListingReply, type TreeFileDiff, versionedFilesReply } from "./shapes";
import { CHATS_FOLDER, SHIPPED_FOLDER } from "./layout";

/** The routes that name a file: its path in the chat's view follows the route's own segments. */
const FILE_PATH = "/api/v1/files/*";
const OFF_PATH = "/api/v1/files-off/*";
const PIN_PATH = "/api/v1/files-pin/*";
const DIFF_PATH = "/api/v1/files-diff/*";
const IN_FORCE_PATH = "/api/v1/files-in-force/*";
const VERSIONS_PATH = "/api/v1/files-versions/*";
const RAW_PATH = "/api/v1/files-raw/*";

/** How a read of one file names the part of it to read. */
const READ_QUERY = {
  chat: chatQuery,
  line: shape.optional(shape.whole({ least: 1 }), "The first line to read, from 1."),
  lines: shape.optional(shape.whole({ least: 0 }), "How many lines to read; the `files.readLines` setting's when left out."),
  offset: shape.optional(shape.whole({ least: 0 }), "Read bytes instead of lines: the first byte, with `length`."),
  length: shape.optional(shape.whole({ least: 0 }), "How many bytes to read from `offset`."),
};

/** A file found, read: a short file whole, a long one the lines or the bytes asked for, `files.readLines` lines when it asks for none. */
async function readFound(loc: ChatLocation, at: FoundFile, ask: { line?: number; lines?: number; offset?: number; length?: number }) {
  if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
  const file = { path: at.path, level: at.level, kind: at.kind, editable: userMayWrite(at.level, at.rest, at.kind) };
  if (ask.offset !== undefined) {
    if (ask.length === undefined) throw new RouteError(400, "A read by bytes names `offset` and `length`.");
    const part = await readBytes(at.disk, ask.offset, ask.length);
    return { ...file, bytes: part.bytes, hash: part.hash, text: part.text, lines: part.lines, from: part.offset, to: part.offset + part.length, more: part.offset + part.length < part.bytes };
  }
  const part = await readLines(at.disk, ask.line ?? 1, ask.lines ?? (await treeSettingsOf(loc)).readLines);
  return { ...file, bytes: part.bytes, hash: part.hash, text: part.text, lines: part.lines, from: part.from, to: part.to, more: part.to < part.lines };
}

/**
 * What an agent is handed whole at the start of each run, in the order RPH hands it: what its definition lists in `given:`, then each file
 * pinned for it, the farthest level's first. A pin shows the file as the view holds it now, or says there is none.
 */
async function handedOf(loc: ChatLocation, agent: string, given: readonly string[]) {
  const pins = (await namesInForce(loc)).pins.filter((p) => p.agent === agent);
  const pinned = await Promise.all(
    pins.map(async (p) => {
      const found = await locate(loc, p.file);
      const text = found.ok && found.at.is === "file" && found.at.disk !== null ? await readText(found.at.disk) : null;
      if (!found.ok || text === null) return { from: "pin" as const, ref: p.file, pinnedAt: p.level, problem: "No file of this name is in the files now, so nothing is handed for it (a file of this name in a turn's own folder is found when the turn runs)." };
      return { from: "pin" as const, ref: p.file, pinnedAt: p.level, path: found.at.path, level: found.at.level, text };
    }),
  );
  return [...given.map((ref) => ({ from: "definition" as const, ref })), ...pinned];
}

/**
 * A kept file's name (its place below the tree's folder, `writtenKey`) as the chat's view names it: its path at the level it stands at,
 * and whether the file is gone. Null for a file of another chat, or of a level this view does not have.
 */
async function viewNameOf(loc: ChatLocation, key: string): Promise<{ path: string; gone: boolean } | null> {
  const names = key.split("/");
  for (const level of ["chat", "character", "global"] as const) {
    const base = levelBase(loc, level);
    if (base === null || names.length <= base.length || !base.every((name, i) => names[i] === name)) continue;
    // The global level's own files are those that stand in neither the chats' folders nor the shipped level's.
    if (level === "global" && (names[0] === CHATS_FOLDER || names[0] === SHIPPED_FOLDER)) continue;
    const found = await locate(loc, viewPath(level, names.slice(base.length)));
    if (found.ok && found.at.disk === join(loc.files, ...names)) return { path: found.at.path, gone: found.at.is !== "file" };
  }
  return null;
}

export function fileRoutes(kit: RouteKit) {
  const { deps, own } = kit;
  /** A file as the listing shows it: with RPH's standing of it (held out, what it found wrong, whose stacks it joins), which an entry of the file alone does not have. */
  const shown = async (user: string, chat: string | null, loc: ChatLocation, path: string) => {
    const entry = await kit.entryOf(user, loc, path);
    return entry === null || (entry.item === null && entry.hooks === undefined) ? entry : withStanding(entry, await rphStanding(deps.guidance(user, chat)));
  };
  return [
    route({
      method: "GET",
      path: "/api/v1/files-stack",
      access: "page",
      group: "files",
      does: "The exact stack an agent gets in a chat, part by part, each with the file it comes from and its text, and the briefing's parts with the situations that add them; then what the agent is handed whole at the start of each run, in the order it is handed (what its definition lists in `given:`, then each file pinned for it), each with why it is there. With no chat, the stack the shipped and global levels give.",
      query: { chat: shape.optional(shape.text({ blank: false }), "The chat the agent runs in; left out, the shipped and global levels alone."), agent: shape.field(shape.text({ blank: false }), "The agent's definition.") },
      reply: stackReply,
      handle: async ({ user, query }) => {
        const chat = chatOf(query.chat);
        const [parts, definitions] = await Promise.all([deps.stack(user, chat, query.agent), deps.guidance(user, chat).definitions()]);
        const given = definitions.find((d) => d.name === query.agent)?.given ?? [];
        return { agent: query.agent, parts, handed: await handedOf(own.locationOf(user, chat), query.agent, given) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/files-preview",
      access: "page",
      group: "files",
      does: "A prompt part or a tool's description rendered as RPH renders it for a chat, as saved or as he drafts it, its fields filled from its last use there, with any problem in it; nothing is written.",
      body: partPreviewBody,
      reply: partPreviewReply,
      handle: async ({ user, body }) => {
        const chat = chatOf(body.chat);
        const found = await locate(own.locationOf(user, chat), viewPathOf(body.path));
        // A part is a `.md` file right in a level's folder of prompt parts or of tools' descriptions; its name is the file's.
        const layer = found.ok ? treeLayers().find((l) => l.level === found.at.level) : undefined;
        const [folder, file] = found.ok && found.at.rest.length === 2 ? found.at.rest : [];
        const kind = layer === undefined || folder === undefined ? undefined : kindAt(layer, folder);
        if ((kind !== "prompts" && kind !== "tools") || file === undefined || !file.endsWith(".md")) throw new RouteError(400, `${body.path} is not a prompt part or a tool's description: one is \`.prompts/<name>.md\` or \`.tools/<name>.md\` of a level.`);
        const name = file.slice(0, -".md".length);
        const partKind = kind === "prompts" ? ("prompt" as const) : ("tool" as const);
        const { part, values } = await deps.preview(user, chat, partKind, name, body.text);
        return { kind: partKind, name, values, ...part };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/files",
      access: "page",
      group: "files",
      does: "Every file of the chat's view of the tree; with no chat, of the shipped level and the user's own.",
      query: { chat: chatQuery },
      reply: treeListingReply,
      handle: async ({ user, query }) => {
        const chat = chatOf(query.chat);
        // A chat RPE has not played yet is placed as its first turn places it, so its levels have folders; where RPE cannot (Lumiverse is out of reach), its view is the shipped and global levels' alone.
        const loc = await own.locationFor(user, chat).catch(() => own.locationOf(user, chat));
        return { files: await kit.listingOf(user, loc) };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/files-list",
      access: "page",
      group: "files",
      does: "The chat's view of the tree read like a filesystem: one folder's files and folders a page at a time (the chat's own top, with the other levels' folders, when none is named), or a search by name and by text across every level, each file with whether RPH takes it and why not; with no chat, the shipped and global levels.",
      query: {
        chat: chatQuery,
        folder: shape.optional(shape.text(), "The folder to list, by its path in the view; the chat's own top when left out."),
        search: shape.optional(shape.text(), "Search every level for files whose path or text holds this, instead of listing a folder."),
        limit: shape.optional(shape.whole({ least: 1 }), "How many entries a page holds; the `files.list.page` setting's when left out, and at most `files.list.maxPage`."),
        after: shape.optional(shape.text(), "Where the page starts after: the `next` of the page before."),
      },
      reply: treeListedReply,
      handle: async ({ user, query }) => {
        const chat = chatOf(query.chat);
        const loc = await own.locationFor(user, chat).catch(() => own.locationOf(user, chat));
        const settings = await treeSettingsOf(loc);
        const ask = { limit: Math.min(query.limit ?? settings.listPage, settings.listMost), after: query.after };
        const ctx = await listingContext(loc, defaultStanding(deps.db, user));
        const wanted = query.search?.trim() ?? "";
        const page = wanted === "" ? await listFolder(ctx, query.folder ?? "", ask) : await searchTree(ctx, wanted, ask, { grepBytes: settings.grepBytes, grepMs: settings.grepMs });
        // RPH's own standing of the guidance files on the page: what it holds out and why, what it found wrong, whose stacks they join.
        if (!page.items.some((i) => i.entry !== null && (i.entry.item !== null || i.entry.hooks !== undefined))) return page;
        const standing = await rphStanding(deps.guidance(user, chat));
        return { ...page, items: page.items.map((i) => (i.entry === null ? i : { ...i, entry: withStanding(i.entry, standing) })) };
      },
    }),
    route({
      method: "GET",
      path: DIFF_PATH,
      access: "page",
      group: "files",
      does: "A file's difference from the shipped file of its name, and what the updates that changed the shipped file since it was written changed of it, together and one by one.",
      query: { chat: chatQuery },
      reply: treeDiffReply,
      handle: async ({ user, params, query }) => {
        const loc = own.locationOf(user, chatOf(query.chat));
        const at = await own.found(loc, viewPathOf(params["*"]));
        const entry = await kit.entryOf(user, loc, at.path);
        const text = entry === null ? null : await readText(at.disk);
        if (entry === null || text === null) throw new RouteError(404, `The tree has no file ${at.path}.`);
        const shipped = entry.shipped === null ? null : await readText((await own.found(loc, entry.shipped)).disk);
        const { diffCells } = await treeSettingsOf(loc);
        const diff: TreeFileDiff = { path: entry.path, shipped: entry.shipped, lines: shipped === null ? [] : lineDiff(shipped, text, diffCells), update: null, updates: [] };
        if (entry.shipped === null || shipped === null) return diff;
        // Every change updates made to the default since the user wrote this file: each one's text before it is the text after the one before.
        const standing = defaultStanding(deps.db, user);
        const since = new Set(updatesSince(standing.updates.get(entry.shipped) ?? [], standing.written.get(writtenKey(deps.files, at.disk)), (await stat(at.disk)).mtimeMs).map((u) => u.seq));
        const texts = defaultUpdateTexts(deps.db, user, entry.shipped);
        const changes = texts.flatMap((u, i) => (since.has(u.seq) && !u.removed ? [{ at: u.at, before: u.before, after: texts[i + 1]?.before ?? shipped }] : []));
        const first = changes[0];
        const last = changes.at(-1);
        if (first !== undefined && last !== undefined) {
          diff.update = { at: last.at, lines: lineDiff(first.before, shipped, diffCells) };
          diff.updates = changes.map((c) => ({ at: c.at, lines: lineDiff(c.before, c.after, diffCells) }));
        }
        return diff;
      },
    }),
    route({
      method: "GET",
      path: FILE_PATH,
      access: "page",
      group: "files",
      does: "One file of the tree, as text: a short file whole, a long one the lines (`line`, `lines`) or the bytes (`offset`, `length`) asked for, `files.readLines` lines when it asks for none; with the file's size, its count of lines, the hash of the whole file (a write's `expect`) and whether it goes on.",
      query: READ_QUERY,
      reply: treeFileReply,
      handle: async ({ user, params, query }) => {
        const loc = own.locationOf(user, chatOf(query.chat));
        return await readFound(loc, await own.found(loc, viewPathOf(params["*"])), query);
      },
    }),
    route({
      method: "GET",
      path: IN_FORCE_PATH,
      access: "page",
      group: "files",
      does: "The file a chat's agents are given by the name of the file at a path (a shipped file's, say), whether or not that file is there: the nearest level's file of that name, not switched off; read as one file of the tree is read. With no chat, of the shipped and global levels.",
      query: READ_QUERY,
      reply: treeFileReply,
      handle: async ({ user, params, query }) => {
        const loc = own.locationOf(user, chatOf(query.chat));
        // The name alone is looked for: a chat with no folder yet reads as its defaults, the nearest of the shared levels' files.
        const named = await own.located(loc, viewPathOf(params["*"]));
        const path = await inForceOf(await listingContext(loc), named.level, named.rest);
        if (path === null) throw new RouteError(404, `No file of the name of ${named.path} is in force for this chat: none is there, or its name is switched off.`);
        return await readFound(loc, await own.found(loc, path), query);
      },
    }),
    route({
      method: "PUT",
      path: FILE_PATH,
      access: "page",
      group: "files",
      does: "Writes a file's whole text as the user at a level (for a file of another level, the user's own file of its name there); says the file as the listing now shows it. With `expect`, the hash a read of the file gave, it writes only if the file is still as that read found it: a file that has changed since, or is gone, is answered 409 with its `hash` now (null where it is gone) and nothing is written.",
      body: fileWriteBody,
      reply: fileWrittenReply,
      handle: async ({ user, params, body }) => {
        const chat = chatOf(body.chat);
        const loc = await own.locationFor(user, chat);
        const level = levelOf(body.level, LEVELS, chat);
        const written = await own.writeAsUser(user, loc, viewPathOf(params["*"]), level, body.text, body.expect);
        await kit.written(user, chat, written, level);
        return { file: await shown(user, chat, loc, written) };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/files-versions",
      access: "page",
      group: "files",
      does: "The files of the chat's view that have earlier versions kept, each with how many there are, when the newest was kept and whether the file is gone: a file deleted without its versions has them listed here by its name. With no chat, the global level's.",
      query: { chat: chatQuery },
      reply: versionedFilesReply,
      handle: async ({ user, query }) => {
        const loc = own.locationOf(user, chatOf(query.chat));
        const named = await Promise.all(
          kit.versions.files(user).map(async (f) => {
            const view = await viewNameOf(loc, f.file);
            return view === null ? null : { path: view.path, versions: f.versions, last: f.last, gone: view.gone };
          }),
        );
        return { files: named.filter((f) => f !== null) };
      },
    }),
    route({
      method: "GET",
      path: VERSIONS_PATH,
      access: "page",
      group: "files",
      does: "The earlier versions kept of one of the user's own files (each save keeps the text before it, up to the `files.versionsKept` setting), the newest first, each with when it was kept, its size and its hash; with `at`, that version whole. A deleted file is asked for by the name it had, and answered `gone`.",
      query: { chat: chatQuery, at: shape.optional(shape.whole({ least: 0 }), "The time of the version to read whole, as the list gives it (`at`).") },
      reply: fileVersionsReply,
      handle: async ({ user, params, query }) => {
        const loc = own.locationOf(user, chatOf(query.chat));
        const at = await own.located(loc, viewPathOf(params["*"]));
        const key = at.disk === null ? null : writtenKey(deps.files, at.disk);
        const versions = key === null ? [] : kit.versions.list(user, key);
        const version = query.at === undefined || key === null ? null : kit.versions.read(user, key, query.at);
        if (query.at !== undefined && version === null) throw new RouteError(404, `${at.path} has no version kept at ${query.at}.`);
        return { path: at.path, gone: at.is !== "file", versions, version };
      },
    }),
    rawRoute({
      method: "GET",
      path: RAW_PATH,
      access: "page",
      group: "files",
      does: "One file of the tree whole, as it is on disk, for a download: its bytes with its name. `chat` (a query) names the chat whose view the path is of; with none, the shipped level and the user's own.",
      answers: "the file's bytes, `application/octet-stream`, with its name in `content-disposition: attachment`; 404 for no such file",
      raw: async (request, { params, user }) => {
        const loc = own.locationOf(user, chatOf(new URL(request.url).searchParams.get("chat")));
        const at = await own.found(loc, viewPathOf(params["*"]));
        if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
        const name = at.rest.at(-1) ?? "file";
        // The name for a browser that reads only ASCII in `filename`, and the whole name, as UTF-8, for one that reads `filename*`.
        const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
        return new Response(Bun.file(at.disk), { headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`, "cache-control": "no-store" } });
      },
    }),
    route({
      method: "DELETE",
      path: FILE_PATH,
      access: "page",
      group: "files",
      does: "Removes a file of the user's; for one in place of a default, that is resetting to the default. The text it held is kept as its last earlier version, and its earlier versions stay, listed by its name (`/api/v1/files-versions`), unless `dropVersions` says they go with it. \"Delete\" on a shipped file writes its name in the `stack.off` list of the level named (the chat's when a chat is named, else the global level's), so the shipped file stays and is not in force. A folder of the user's goes when it is empty; one that holds anything is refused in words that say what it holds, until `contents` asks for it to go with all it holds.",
      query: {
        chat: chatQuery,
        level: shape.optional(shape.oneOf("global", "chat"), "For a shipped file, the level whose `stack.off` list takes its name; the chat's when a chat is named, else the global level's."),
        contents: shape.optional(shape.yesNo(), "For a folder that holds files or folders: true deletes it with all it holds; left out, it is refused and the answer says what it holds."),
        dropVersions: shape.optional(shape.yesNo(), "True: the earlier versions kept of the file (of every file in the folder) go with it; left out, they are kept."),
      },
      reply: fileRemovedReply,
      handle: async ({ user, params, query }) => {
        const chat = chatOf(query.chat);
        const loc = await own.locationFor(user, chat);
        const at = await own.found(loc, viewPathOf(params["*"]));
        if (at.is === "folder") {
          await own.removeFolder(user, at, query.contents === true, query.dropVersions === true);
          await kit.written(user, chat, at.path, at.level);
          return { removed: at.path };
        }
        if (at.is !== "file") throw new RouteError(404, `The tree has no file or folder ${at.path}.`);
        if (at.level !== "shipped") {
          await own.remove(user, loc, at, query.dropVersions === true);
          await kit.written(user, chat, at.path, at.level);
          return { removed: at.path };
        }
        const level = levelOf(query.level ?? (chat === null ? "global" : "chat"), OFF_LEVELS, chat);
        const listed = await kit.entryOf(user, loc, at.path);
        if (listed?.item === null || listed === null) throw new RouteError(400, `${at.path} is not a file RPH takes by its name, so no \`stack.off\` list can name it.`);
        await own.switchOff(loc, level, listed.item, true);
        await kit.written(user, chat, at.path, level);
        return { removed: at.path, switchedOff: level };
      },
    }),
    route({
      method: "PUT",
      path: OFF_PATH,
      access: "page",
      group: "files",
      does: "Switches a file's name off or on again in the `stack.off` list of a level's config, which is what \"Delete\" on a shipped file does; for a hooks file, one hook of it by its name; says the file as the listing now shows it.",
      body: fileSwitchBody,
      reply: fileWrittenReply,
      handle: async ({ user, params, body }) => {
        const chat = chatOf(body.chat);
        const level = levelOf(body.level, OFF_LEVELS, chat);
        const loc = await own.locationFor(user, chat);
        const path = viewPathOf(params["*"]);
        const listed = await kit.entryOf(user, loc, (await own.found(loc, path)).path);
        if (listed === null) throw new RouteError(404, `The tree has no file ${path}.`);
        // A hooks file names its hooks, each switched off by its own name (`hooks/<name>`), as RPH reads them.
        const hook = body.hook === undefined ? undefined : listed.hooks?.find((h) => h.name === body.hook);
        if (body.hook !== undefined && hook === undefined) throw new RouteError(400, `${listed.path} names no hook ${body.hook}.`);
        const name = hook === undefined ? listed.item : `hooks/${hook.name}`;
        if (name === null) throw new RouteError(400, `${listed.path} is not a file RPH takes by its name, so no \`stack.off\` list can name it${listed.hooks === undefined ? "" : ": name one of its hooks"}.`);
        await own.switchOff(loc, level, name, body.off);
        await kit.written(user, chat, listed.path, level);
        return { file: await shown(user, chat, loc, listed.path) };
      },
    }),
    route({
      method: "PUT",
      path: PIN_PATH,
      access: "page",
      group: "files",
      does: "Pins a file for an agent, or takes the pin away, in the `stack.pins` list of a level's config (the global level's, or a chat's): the agent is handed the file whole at the start of each of its runs. A path the view does not hold is refused; says the file as the listing now shows it.",
      body: filePinBody,
      reply: fileWrittenReply,
      handle: async ({ user, params, body }) => {
        const chat = chatOf(body.chat);
        const level = levelOf(body.level, OFF_LEVELS, chat);
        const loc = await own.locationFor(user, chat);
        const path = await own.pin(loc, level, viewPathOf(params["*"]), body.agent, body.pinned);
        await kit.written(user, chat, path, level);
        return { file: await shown(user, chat, loc, path) };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/rules/:name/switch",
      access: "page",
      group: "rules",
      does: "Switches a rule on or off at a chat's level or the global one: its name goes into, or out of, the `stack.off` list of that level's config, the one list the Files page's switch writes; one switched off at a farther level stays off. An example is never in force and is not switched.",
      body: ruleSwitchBody,
      reply: ruleSwitchedReply,
      handle: async ({ user, params, body }) => {
        if (body.level === "chat" && body.chat === undefined) throw new RouteError(400, "A rule is switched at a chat's level for a chat: name it.");
        const chat = chatOf(body.chat);
        const loc = await own.locationFor(user, chat);
        // The rule of the name that is in the stack, not an example of it that stands beside one.
        const rule = async () => {
          const named = (await deps.guidance(user, chat).rules()).filter((r) => r.name === params.name);
          const found = named.find((r) => r.why !== "example") ?? named[0];
          if (found === undefined) throw new RouteError(404, `No rule is named ${params.name}.`);
          return found;
        };
        const before = await rule();
        if (before.why === "example") throw new RouteError(409, `${before.name} is an example, never in force: copy it into force to use it.`);
        await own.switchOff(loc, body.level, `rules/${before.name}`, !body.on);
        await kit.written(user, chat, before.path, body.level);
        return { rule: await rule() };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/files-pins",
      access: "page",
      group: "files",
      does: "Every pin the levels' configs hold for a chat (with no chat, the global level's), with whether its file is in the view and whether a definition names its agent: a pin of a file that is gone or of an agent no definition names is listed as such, never dropped.",
      query: { chat: chatQuery },
      reply: pinsReply,
      handle: async ({ user, query }) => {
        const chat = chatOf(query.chat);
        const loc = own.locationOf(user, chat);
        const [names, definitions] = await Promise.all([namesInForce(loc), deps.guidance(user, chat).definitions()]);
        const named = new Set(definitions.map((d) => d.name));
        return {
          pins: await Promise.all(
            names.pins.map(async (p) => {
              const found = await locate(loc, p.file);
              return { file: p.file, agent: p.agent, level: p.level, fileFound: found.ok && found.at.is === "file", agentNamed: named.has(p.agent) };
            }),
          ),
        };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/files-apply",
      access: "page",
      group: "files",
      does: "\"Apply now\": makes each lead's opening block of the chat's open session afresh from the files as they stand, there and then, and the next run of each takes it; says which session, or that none is open and the next one opens with the files as they stand. Nothing else carries it.",
      body: applyBody,
      reply: applyReply,
      handle: async ({ user, body }) => {
        const { session } = await deps.apply(user, body.chat);
        return { session, note: session === null ? "No session of this chat is open, so the next one opens with the files as they stand." : `The opening block of session ${session} was made afresh from the files as they stand; the next run of each agent takes it.` };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/files-folder",
      access: "page",
      group: "files",
      does: "Makes a folder of the user's, and the folders above it, at a path of a chat's view (a never-played chat is placed first); never a shipped one, or one RPE makes again.",
      body: folderBody,
      reply: folderMadeReply,
      handle: async ({ user, body }) => {
        const loc = await own.locationFor(user, chatOf(body.chat));
        return { path: (await own.makeFolder(loc, viewPathOf(body.path))).path };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/files-move",
      access: "page",
      group: "files",
      does: "Renames or moves a file or folder of the user's to a path nothing stands at; a file moved into a folder of guidance is a file of that kind, which the answer says. Never a shipped file or one RPE makes again.",
      body: fileMoveBody,
      reply: fileMovedReply,
      handle: async ({ user, body }) => {
        const chat = chatOf(body.chat);
        const loc = await own.locationFor(user, chat);
        const { at, guidance } = await own.relocate(user, loc, viewPathOf(body.from), viewPathOf(body.to), false);
        await kit.written(user, chat, at.path, at.level);
        return { path: at.path, file: await shown(user, chat, loc, at.path), guidance };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/files-copy",
      access: "page",
      group: "files",
      does: "Copies a file or folder to a path nothing stands at (the copy of a folder leaves its links out); a shipped file or folder is only read, and its copy is the user's own file; a file copied into a folder of guidance is a file of that kind, which the answer says. Never into the shipped level or a place RPE makes again.",
      body: fileMoveBody,
      reply: fileMovedReply,
      handle: async ({ user, body }) => {
        const chat = chatOf(body.chat);
        const loc = await own.locationFor(user, chat);
        const { at, guidance } = await own.relocate(user, loc, viewPathOf(body.from), viewPathOf(body.to), true);
        await kit.written(user, chat, at.path, at.level);
        return { path: at.path, file: await shown(user, chat, loc, at.path), guidance };
      },
    }),
  ] as const;
}

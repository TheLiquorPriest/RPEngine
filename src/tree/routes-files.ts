// The Files page's routes over files (plan §5.1, §5.2, §5.4, §14): the tree's listing for a chat, or with no
// chat its shipped and global levels; one file read; the file in force for a chat of a name, the one its
// agents are given (a path of the view names one level's file, so a page that wants what the agents get,
// the shipped file or the nearer one that replaces it, names the file and asks for that); the difference
// of a file from the shipped default of its name, and from the default as it stood before every update
// since the user wrote theirs; a file written as the user at a level, which for a file of another level is
// the user's own file of that name there, taken in place of the farther one; a file of the user's removed,
// which for one in place of a default is resetting to the default, and for a shipped file is switching its
// name off in the `stack.off` list of the level it is deleted at (§5.2: "Delete" on a shipped file does exactly
// that); a name switched off or on again in a level's config; any agent's stack with where each part
// comes from; and the user's own files that stand behind the shipped files of their names after an update,
// with what the update changed under each, and an update taken into one, the shipped file taken in its place,
// or the file kept as it is, each only on his word (D58). Every route is a page's: an agent has no way to them,
// and reaches the tree only through the file port, held to where it may write.
//
// The page's shape asked for switching off at `/api/v1/files/*/off`; the route table takes a `*` only as
// a path's last part, so it is `/api/v1/files-off/*`, and the difference is `/api/v1/files-diff/*`.

import type { AgentWay, RunAs } from "../shared/host-contracts";
import { route, RouteError, rawRoute, shape } from "../app";
import { namesInForce } from "./catalog";
import { chatOf, type RouteKit, viewPathOf } from "./route-kit";
import type { YourFiles } from "./service";
import { applyBody, applyReply, chatQuery, fileMoveBody, fileMovedReply, fileRemovedReply, filePinBody, fileSplitBody, fileSplitReply, fileSplitsQuery, fileSplitsReply, fileSwitchBody, fileUpdateAppliedReply, fileUpdateApplyBody, fileUpdatesApplyAllBody, fileUpdatesApplyAllReply, fileUpdatesQuery, fileUpdatesReply, fileVersionsReply, fileWriteBody, fileWrittenReply, folderBody, folderMadeReply, partPreviewBody, partPreviewReply, pinsReply, ruleSwitchBody, ruleSwitchedReply, stackReply, treeDiffReply, treeFileReply, treeListedReply, treeListingReply, versionedFilesReply } from "./shapes";
import { locate } from "./view";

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

export function fileRoutes(kit: RouteKit, files: YourFiles) {
  const { deps, own } = kit;
  return [
    route({
      method: "GET",
      path: "/api/v1/files-stack",
      access: "page",
      group: "files",
      does: "The exact stack an agent gets in a chat, part by part, each with the file it comes from and its text, and the briefing's parts with the situations that add them; then what the agent is handed whole at the start of each run, in the order it is handed (what its definition lists in `given:`, then each file pinned for it), each with why it is there. With no chat, the stack the shipped and global levels give.",
      query: {
        chat: shape.optional(shape.text({ blank: false }), "The chat the agent runs in; left out, the shipped and global levels alone."),
        agent: shape.field(shape.text({ blank: false }), "The agent's definition."),
        as: shape.optional(shape.oneOf("session", "helper", "fork", "job", "job-helper", "reader", "talk"), "The way the agent is run."),
        for: shape.optional(shape.text({ blank: false }), "The purpose the agent is run for."),
        playingUser: shape.optional(shape.yesNo(), "Whether the agent plays the user's own character."),
        session: shape.optional(shape.text({ blank: false }), "The session key."),
      },
      reply: stackReply,
      handle: async ({ user, query }) => {
        const run: RunAs | undefined =
          query.as !== undefined || query.for !== undefined || query.playingUser === true || query.session !== undefined
            ? {
                ...(query.as !== undefined ? { ways: [query.as as AgentWay] } : {}),
                ...(query.for !== undefined ? { purpose: query.for } : {}),
                ...(query.playingUser === true ? { playsUser: true as const } : {}),
                ...(query.session !== undefined ? { session: query.session } : {}),
              }
            : undefined;
        return await files.stack(user, { chat: chatOf(query.chat), agent: query.agent, ...(run === undefined ? {} : { run }) });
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
      handle: async ({ user, body }) => await files.preview(user, { chat: chatOf(body.chat), path: body.path, text: body.text }),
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
        const loc = await own.locationFor(user, chat).catch(async () => await own.locationOf(user, chat));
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
      handle: async ({ user, query }) => await files.list(user, { chat: chatOf(query.chat), folder: query.folder, search: query.search, limit: query.limit, after: query.after }),
    }),
    route({
      method: "GET",
      path: DIFF_PATH,
      access: "page",
      group: "files",
      does: "A file's difference from the shipped file of its name, and what the updates that changed the shipped file since it was written changed of it, together and one by one.",
      query: { chat: chatQuery },
      reply: treeDiffReply,
      handle: async ({ user, params, query }) => await files.diff(user, { chat: chatOf(query.chat), path: params["*"] }),
    }),
    route({
      method: "GET",
      path: FILE_PATH,
      access: "page",
      group: "files",
      does: "One file of the tree, as text: a short file whole, a long one the lines (`line`, `lines`) or the bytes (`offset`, `length`) asked for, `files.readLines` lines when it asks for none; with the file's size, its count of lines, the hash of the whole file (a write's `expect`) and whether it goes on.",
      query: READ_QUERY,
      reply: treeFileReply,
      handle: async ({ user, params, query }) => await files.read(user, { ...query, chat: chatOf(query.chat), path: params["*"] }),
    }),
    route({
      method: "GET",
      path: IN_FORCE_PATH,
      access: "page",
      group: "files",
      does: "The file a chat's agents are given by the name of the file at a path (a shipped file's, say), whether or not that file is there: the nearest level's file of that name, not switched off; read as one file of the tree is read. With no chat, of the shipped and global levels.",
      query: READ_QUERY,
      reply: treeFileReply,
      handle: async ({ user, params, query }) => await files.inForce(user, { ...query, chat: chatOf(query.chat), path: params["*"] }),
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
        const { file } = await files.write(user, { chat: chatOf(body.chat), path: params["*"], level: body.level, text: body.text, expect: body.expect });
        return { file };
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
      handle: async ({ user, query }) => await files.versioned(user, chatOf(query.chat)),
    }),
    route({
      method: "GET",
      path: VERSIONS_PATH,
      access: "page",
      group: "files",
      does: "The earlier versions kept of one of the user's own files (each save keeps the text before it, up to the `files.versionsKept` setting), the newest first, each with when it was kept, its size and its hash; with `at`, that version whole. A deleted file is asked for by the name it had, and answered `gone`.",
      query: { chat: chatQuery, at: shape.optional(shape.whole({ least: 0 }), "The time of the version to read whole, as the list gives it (`at`).") },
      reply: fileVersionsReply,
      handle: async ({ user, params, query }) => await files.versionsOf(user, { chat: chatOf(query.chat), path: params["*"], at: query.at }),
    }),
    rawRoute({
      method: "GET",
      path: RAW_PATH,
      access: "page",
      group: "files",
      does: "One file of the tree whole, as it is on disk, for a download: its bytes with its name. `chat` (a query) names the chat whose view the path is of; with none, the shipped level and the user's own.",
      answers: "the file's bytes, `application/octet-stream`, with its name in `content-disposition: attachment`; 404 for no such file",
      raw: async (request, { params, user }) => {
        const loc = await own.locationOf(user, chatOf(new URL(request.url).searchParams.get("chat")));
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
      handle: async ({ user, params, query }) => await files.remove(user, { chat: chatOf(query.chat), path: params["*"], level: query.level, contents: query.contents, dropVersions: query.dropVersions }),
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
        const { file } = await files.switchName(user, { chat: chatOf(body.chat), path: params["*"], level: body.level, off: body.off, hook: body.hook });
        return { file };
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
        const { file } = await files.pin(user, { chat: chatOf(body.chat), path: params["*"], level: body.level, agent: body.agent, pinned: body.pinned });
        return { file };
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
      handle: async ({ user, params, body }) => ({ rule: await files.switchRule(user, params.name, body) }),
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
        const loc = await own.locationOf(user, chat);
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
      handle: async ({ user, body }) => await files.apply(user, body.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/files-updates",
      access: "page",
      group: "files",
      does: "The user's own files that stand behind the shipped files of their names: each a copy made from a shipped text that updates have changed since or taken away, so what they brought is not in it and does not reach his agents. For each: where it is, when the update came, how much it changed, whether its changes would merge into the copy cleanly or leave places to settle, whether the copy is the shipped text unchanged, and whether he settled it already. A copy of a shipped file the shippers' moves lists move to a new name is listed with the new place at its own level and what carrying it there comes to (whether a file of his stands there already, the names of his config it carries, the merge at the new name); one of a file they split, with where its parts went; and what of the lists is offered nothing, with why. Of the user's own level and the levels of the chat named, or of every chat's with none; only each level's top and its folders of guidance are read. With `path`, one file alone, with the update's changes line by line and the merged text. Nothing is written.",
      query: fileUpdatesQuery,
      reply: fileUpdatesReply,
      handle: async ({ user, query }) => await files.updatesWaiting(user, { chat: chatOf(query.chat), path: query.path, level: query.level }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-updates/apply",
      access: "page",
      group: "files",
      does: "Does with an update that waits for one of the user's own files what he chose: `merge` writes his file with the update's changes brought into it (the text before is kept as an earlier version), and where the merge leaves places to settle writes nothing and answers the merged text with them marked; `shipped` takes his file away so the shipped one is in force, his text kept as an earlier version; `keep` leaves his file as it is and settles the update for it, until a later one changes the shipped file; `text` writes a text he settled by hand; `carry`, for a copy of a shipped file the shippers' moves lists move to a new name, writes the merge (or with `text` the text he settled) at the new name at his own level, carries his config's names of the old item, and takes the copy away where it stood, its text kept as an earlier version; where the merge leaves places to settle it writes nothing and answers the merged text, and a file of his at the new place is never written over. A copy he never changed, and a merge that comes out the shipped file itself, are taken away as `shipped` does. A file that changed since `expect` was read is answered 409 with its `hash` now, and nothing is done.",
      body: fileUpdateApplyBody,
      reply: fileUpdateAppliedReply,
      handle: async ({ user, body }) => await files.updateApply(user, { chat: chatOf(body.chat), path: body.path, level: body.level, how: body.how, expect: body.expect, text: body.text }),
    }),
    route({
      method: "GET",
      path: "/api/v1/files-splits",
      access: "page",
      group: "files",
      does: "Lists every whole-file agent definition from an earlier build at a user's level (global, character, chat), with what \"Split into its own files\" would carry and leave, and any header lines overridden by a profile or connection's effort in some chat.",
      query: fileSplitsQuery,
      reply: fileSplitsReply,
      handle: async ({ user, query }) => await files.wholeFileSplits(user, { chat: chatOf(query.chat), path: query.path, level: query.level }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-split",
      access: "page",
      group: "files",
      does: "Splits a user's whole-file agent definition from an earlier build into its own folder at its level (carrying only in-force differences from shipped text, or splitting an own agent whole), removing the `.md` copy and keeping it as an earlier version regardless of `files.versionsKept`; with `preview: true`, previews without writing.",
      body: fileSplitBody,
      reply: fileSplitReply,
      handle: async ({ user, body }) => await files.splitDefinition(user, { chat: chatOf(body.chat), path: body.path, level: body.level, expect: body.expect, carry: body.carry, carryOverridden: body.carryOverridden, preview: body.preview }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-updates/apply-all",
      access: "page",
      group: "files",
      does: "\"Bring all up to date\": applies every clean waiting file update, moved-settings carry, and clean whole-file split (or previews them without writing when `preview: true`), and lists the rest with why each was left.",
      body: fileUpdatesApplyAllBody,
      reply: fileUpdatesApplyAllReply,
      handle: async ({ user, body }) => await files.applyAllUpdates(user, { chat: chatOf(body.chat), preview: body.preview }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-folder",
      access: "page",
      group: "files",
      does: "Makes a folder of the user's, and the folders above it, at a path of a chat's view (a never-played chat is placed first); never a shipped one, or one RPE makes again.",
      body: folderBody,
      reply: folderMadeReply,
      handle: async ({ user, body }) => await files.makeFolder(user, { chat: chatOf(body.chat), path: body.path }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-move",
      access: "page",
      group: "files",
      does: "Renames or moves a file or folder of the user's to a path nothing stands at; a file moved into a folder of guidance is a file of that kind, which the answer says. Never a shipped file or one RPE makes again.",
      body: fileMoveBody,
      reply: fileMovedReply,
      handle: async ({ user, body }) => await files.relocate(user, { chat: chatOf(body.chat), from: body.from, to: body.to, copy: false }),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-copy",
      access: "page",
      group: "files",
      does: "Copies a file or folder to a path nothing stands at (the copy of a folder leaves its links out); a shipped file or folder is only read, and its copy is the user's own file; a file copied into a folder of guidance is a file of that kind, which the answer says. Never into the shipped level or a place RPE makes again.",
      body: fileMoveBody,
      reply: fileMovedReply,
      handle: async ({ user, body }) => await files.relocate(user, { chat: chatOf(body.chat), from: body.from, to: body.to, copy: true }),
    }),
  ] as const;
}

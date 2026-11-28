// What the Files routes do to one file or one rule, as functions the routes and the Assistant's tools both call: a file of a chat's
// view written whole as the user at a level (`PUT /api/v1/files/*`), a file read whole as text, and a rule switched on or off at the
// chat's level or the global one (`POST /api/v1/rules/:name/switch`, which writes the one `stack.off` list the Files page's switch
// writes). Each does what the route did, in the same words of refusal, and tells `deps.written` once after a file lands.

import type { LayerLevel, RuleView } from "rp-harness/contract";
import { RouteError } from "../app";
import { readText } from "../app/disk";
import { userMayWrite } from "./catalog";
import { chatOf, LEVELS, levelOf, type RouteKit, viewPathOf } from "./route-kit";
import type { ChatLocation } from "./view";

/** A file written: its path in the view as written, the level it is the user's own file at, and the chat's view it was written in. */
export interface WrittenFile {
  path: string;
  level: LayerLevel;
  chat: string | null;
  loc: ChatLocation;
}

/** Writes a file's whole text as the user at a level (for a file of another level, the user's own file of its name there). */
export async function writeFileAs(kit: RouteKit, user: string, ask: { chat?: string | null; path: string; level: string; text: string }): Promise<WrittenFile> {
  const chat = chatOf(ask.chat);
  const loc = await kit.own.locationFor(user, chat);
  const level = levelOf(ask.level, LEVELS, chat);
  const path = await kit.own.writeAsUser(user, loc, viewPathOf(ask.path), level, ask.text);
  await kit.written(user, chat, path, level);
  return { path, level, chat, loc };
}

/** A file of a chat's view, read whole. */
export interface WholeFile {
  path: string;
  level: LayerLevel;
  /** Whether the user may write a file at this place: a shipped file, a generated one and a character's file outside its folders are not written. */
  editable: boolean;
  text: string;
}

/** One file of the chat's view (the shipped and global levels with no chat), as the Files page's read finds it, its whole text. */
export async function readFileWhole(kit: RouteKit, user: string, ask: { chat?: string | null; path: string }): Promise<WholeFile> {
  const loc = kit.own.locationOf(user, chatOf(ask.chat));
  const at = await kit.own.found(loc, viewPathOf(ask.path));
  if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
  const text = await readText(at.disk);
  if (text === null) throw new RouteError(404, `The tree has no file ${at.path}.`);
  return { path: at.path, level: at.level, editable: userMayWrite(at.level, at.rest, at.kind), text };
}

/** Switches a rule on or off at a chat's level or the global one: its name goes into, or out of, the `stack.off` list of that level's config; says the rule as it stands. */
export async function switchRule(kit: RouteKit, user: string, name: string, ask: { on: boolean; level: "chat" | "global"; chat?: string | null }): Promise<RuleView> {
  if (ask.level === "chat" && (ask.chat === undefined || ask.chat === null)) throw new RouteError(400, "A rule is switched at a chat's level for a chat: name it.");
  const chat = chatOf(ask.chat);
  const loc = await kit.own.locationFor(user, chat);
  // The rule of the name that is in the stack, not an example of it that stands beside one.
  const rule = async (): Promise<RuleView> => {
    const named = (await kit.deps.guidance(user, chat).rules()).filter((r) => r.name === name);
    const found = named.find((r) => r.why !== "example") ?? named[0];
    if (found === undefined) throw new RouteError(404, `No rule is named ${name}.`);
    return found;
  };
  const before = await rule();
  if (before.why === "example") throw new RouteError(409, `${before.name} is an example, never in force: copy it into force to use it.`);
  await kit.own.switchOff(loc, ask.level, `rules/${before.name}`, !ask.on);
  await kit.written(user, chat, before.path, ask.level);
  return await rule();
}

/** The acts above over one route kit, which the tree gives the Assistant's tools. */
export interface TreeFilesService {
  read(user: string, ask: { chat?: string | null; path: string }): Promise<WholeFile>;
  write(user: string, ask: { chat?: string | null; path: string; level: string; text: string }): Promise<WrittenFile>;
  switchRule(user: string, name: string, ask: { on: boolean; level: "chat" | "global"; chat?: string | null }): Promise<RuleView>;
}

export function treeFilesService(kit: RouteKit): TreeFilesService {
  return {
    read: (user, ask) => readFileWhole(kit, user, ask),
    write: (user, ask) => writeFileAs(kit, user, ask),
    switchRule: (user, name, ask) => switchRule(kit, user, name, ask),
  };
}

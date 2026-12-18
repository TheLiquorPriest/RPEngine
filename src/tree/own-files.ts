// The user's own files of the tree, written as him (plan §5.2, §5.4, §14): a file written as the user at a
// level, which for a file of another level is his own file of that name there, taken in place of the
// farther one, and kept as written by him (`recordWritten`) so the Files page can say which updates came
// after; a file of his removed, which for one in place of a default is resetting to the default; a name
// switched off or on again in a level's config (`stack.off`), which is what "Delete" on a shipped file does;
// and a folder made, a file or folder of his renamed, moved or copied, never a shipped one or one RPE
// makes again. The Files routes call these, and so does the migration's switch-on, which writes his
// files too. Every path is a path of the chat's view, found by the view (`locate`): none leaves the tree,
// and a link is refused. A chat RPE has not played yet is placed, by the one placer its first turn and its
// jobs use, at your first write to it; read before that, it holds nothing of its own, and reads as its defaults.

import { cp, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { GuidanceKind, LayerLevel } from "rp-harness/contracts";
import { RouteError } from "../app";
import { isMissing, oneFileAtATime, readText, writeWhole } from "../app/disk";
import { LayoutRefused, valuesAt, withKeyAt } from "../app/yaml";
import { setYamlKeys, type YamlValue } from "../shared/definition-file";
import { kindAt, nameList, OFF_KEY, PINS_KEY, pinPath, pinRecords, placeAt, userMayWrite, writtenItem, writtenKey } from "./catalog";
import type { ChatFolders, TreeChats, TreeWrites } from "./chats";
import { recordWritten } from "./defaults";
import { hashOf } from "./ranged";
import { fileVersionsKeptOf } from "./settings";
import { type ChatLocation, type Located, locate, treeLayers, viewPath } from "./view";
import { type FileVersions, type HeldText, heldOf } from "./versions";

export interface OwnFilesDeps {
  /** The tree's folder: the global level. */
  files: string;
  chats: TreeChats;
  writes: TreeWrites;
  now(): number;
  /** Places a chat RPE has not played yet, by Lumiverse's own names for it and its character, as its first turn places it; absent where RPE cannot (a test's own tree). */
  place?(user: string, chat: string): Promise<ChatFolders>;
  /** Earlier versions of the user's own files: a save keeps the text before it, and a delete the file's last text. Absent where none are kept (a migration's own writes). */
  versions?: FileVersions;
}

/** A path of the view, found: where it is, and where on disk. */
export type FoundFile = Located & { disk: string };

/** The levels a config's `stack.off` list is written at (plan §5.2: `RPE-global.yml` or the chat's `RPE.yml`). */
export const OFF_LEVELS: readonly LayerLevel[] = ["global", "chat"];

export class OwnFiles {
  readonly #d: OwnFilesDeps;

  constructor(deps: OwnFilesDeps) {
    this.#d = deps;
  }

  /** The chat's view of the tree, for the user; with no chat, the shipped and global levels alone. */
  async locationOf(user: string, chat: string | null): Promise<ChatLocation> {
    const folders = chat === null ? null : await this.#d.chats.folders(user, chat);
    return { files: this.#d.files, character: folders?.character ?? null, chat: folders?.chat ?? null };
  }

  /**
   * The chat's view for a write, and for the Files page's read of a chat: a chat RPE has not played yet is placed first, so its levels
   * have folders, and a chat placed already, by this build or an earlier one, has every folder its levels hold laid where it is missing
   * (`chatPlacer`): only RPE's own empty folders, made where they are not, in a chat RPE has already taken on.
   */
  async locationFor(user: string, chat: string | null): Promise<ChatLocation> {
    if (chat !== null && this.#d.place !== undefined) await this.#d.place(user, chat);
    return await this.locationOf(user, chat);
  }

  /** A path of the view, found, wherever it is on disk or whether it has a place there yet; a 400 for one that is not a path, a 404 for one the view does not hold. */
  async located(loc: ChatLocation, path: string): Promise<Located> {
    const lookup = await locate(loc, path);
    if (!lookup.ok) throw new RouteError(lookup.reason === "invalid" ? 400 : 404, `The tree has no file ${path} that a page can reach.`);
    return lookup.at;
  }

  /** A path of the view, found on disk; a 404 too for one at a level of a chat that has no folder yet, which holds nothing of its own. */
  async found(loc: ChatLocation, path: string): Promise<FoundFile> {
    const at = await this.located(loc, path);
    if (at.disk === null) throw new RouteError(404, `There is no ${at.path} yet: the ${at.level === "character" ? "character's" : "chat's own"} level holds nothing until something is written in the chat.`);
    return { ...at, disk: at.disk };
  }

  /**
   * Writes `text` as the user at `level`, for the file at `path`: there itself, or the user's own file of its name at that level
   * (where the level has a place for it). The path written. RPE keeps that the user wrote it now, and, for a file of his that was
   * there, the text it held before as an earlier version (`versions.ts`). With `expect`, the hash a read of the file at `path` gave,
   * the write is made only if that file is still as the read found it: when it has changed since, or is gone, nothing is written and
   * the refusal is a 409 that names the file's hash now (null where it is gone). Without it, as ever.
   */
  async writeAsUser(user: string, loc: ChatLocation, path: string, level: LayerLevel, text: string, expect?: string): Promise<string> {
    const from = await this.found(loc, path);
    const place = placeAt(from.level, from.rest, level);
    if (place === null) throw new RouteError(400, `The ${level} level has no place for ${from.path}.`);
    const at = await this.found(loc, viewPath(level, place));
    if (at.is === "folder") throw new RouteError(409, `${at.path} is a folder.`);
    if (!userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(403, at.level === "shipped" ? "The shipped files are read-only: write your own at the global, character or chat level." : `${at.path} is not a file you write: RPE makes it again.`);
    const key = writtenKey(this.#d.files, at.disk);
    await oneFileAtATime(at.disk, async () => {
      if (expect !== undefined) {
        const now = await hashOf(from.disk);
        if (now !== expect) throw new RouteError(409, `${from.path} ${now === null ? "is gone" : "has changed"} since it was read: nothing was written.`, { hash: now });
      }
      // What the file held is kept before it is written over, so a failed write loses nothing; a save that changes nothing keeps nothing.
      const before = at.kind === "yours" ? await this.#held(at.disk) : null;
      if (before !== null && before.hash !== heldOf(Buffer.from(text)).hash) await this.#d.versions?.keep(user, key, before, await fileVersionsKeptOf(loc));
      await mkdir(dirname(at.disk), { recursive: true });
      await writeWhole(at.disk, text);
    });
    await recordWritten(this.#d.writes, user, key, this.#d.now());
    return at.path;
  }

  /** What a file holds, to keep as a version; null where versions are not kept, or there is no such file. */
  async #held(disk: string): Promise<HeldText | null> {
    if (this.#d.versions === undefined) return null;
    try {
      return heldOf(await readFile(disk));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /**
   * Removes a file of the user's, found already; for one in place of a default, that is resetting to the default. The text it held is kept
   * as its last version, and its versions stay, unless `dropVersions` says they go with it. With `expect`, the hash a read of the file gave,
   * it is removed only if it is still as that read found it: when it has changed since, or is gone, nothing is removed and the refusal is a
   * 409 that names the file's hash now (null where it is gone).
   */
  async remove(user: string, loc: ChatLocation, at: FoundFile, dropVersions: boolean, expect?: string): Promise<void> {
    if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
    if (!userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(403, at.level === "shipped" ? "A shipped file is not removed: switch it off instead." : `${at.path} is not a file you remove: RPE makes it again.`);
    const key = writtenKey(this.#d.files, at.disk);
    await oneFileAtATime(at.disk, async () => {
      if (expect !== undefined) {
        const now = await hashOf(at.disk);
        if (now !== expect) throw new RouteError(409, `${at.path} ${now === null ? "is gone" : "has changed"} since it was read: nothing was removed.`, { hash: now });
      }
      if (at.kind === "yours" && this.#d.versions !== undefined) {
        const before = dropVersions ? null : await this.#held(at.disk);
        if (dropVersions) await this.#d.versions.drop(user, key, false);
        else if (before !== null) await this.#d.versions.keep(user, key, before, await fileVersionsKeptOf(loc));
      }
      await rm(at.disk, { force: true });
    });
  }

  /**
   * Removes a file of the user's and ALWAYS keeps its text as an earlier version regardless of
   * `files.versionsKept` (`4.01-definitions.md` §8.2: splitting a whole-file definition keeps the
   * removed copy as a version whatever `files.versionsKept` says). Returns the kept version's timestamp.
   */
  async removeKeepingVersion(user: string, loc: ChatLocation, at: FoundFile, expect?: string): Promise<number | null> {
    if (at.is !== "file") throw new RouteError(404, `The tree has no file ${at.path}.`);
    if (!userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(403, at.level === "shipped" ? "A shipped file is not removed: switch it off instead." : `${at.path} is not a file you remove: RPE makes it again.`);
    const key = writtenKey(this.#d.files, at.disk);
    let keptHash: string | null = null;
    await oneFileAtATime(at.disk, async () => {
      if (expect !== undefined) {
        const now = await hashOf(at.disk);
        if (now !== expect) throw new RouteError(409, `${at.path} ${now === null ? "is gone" : "has changed"} since it was read: nothing was removed.`, { hash: now });
      }
      if (at.kind === "yours" && this.#d.versions !== undefined) {
        const before = await this.#held(at.disk);
        if (before !== null) {
          await this.#d.versions.keep(user, key, before, null);
          keptHash = before.hash;
        }
      }
      await rm(at.disk, { force: true });
    });
    if (keptHash === null || this.#d.versions === undefined) return null;
    return (await this.#d.versions.list(user, key)).find((v) => v.hash === keptHash)?.at ?? null;
  }

  /**
   * Edits one or more keys of a YAML part at `path` (placed at `level`), leaving every other line and comment byte-for-byte intact,
   * creating the file where there is none, keeping the text before as an earlier version, and removing the file if the last key is removed.
   */
  async writeYamlKeys(user: string, loc: ChatLocation, path: string, level: LayerLevel, edits: readonly { path: readonly string[]; value: YamlValue | undefined }[]): Promise<{ path: string; changed: boolean }> {
    const from = await this.found(loc, path);
    const place = placeAt(from.level, from.rest, level);
    if (place === null) throw new RouteError(400, `The ${level} level has no place for ${from.path}.`);
    const at = await this.found(loc, viewPath(level, place));
    if (at.is === "folder") throw new RouteError(409, `${at.path} is a folder.`);
    if (!userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(403, at.level === "shipped" ? "The shipped files are read-only: write your own at the global, character or chat level." : `${at.path} is not a file you write: RPE makes it again.`);
    const key = writtenKey(this.#d.files, at.disk);
    let changed = false;
    await oneFileAtATime(at.disk, async () => {
      const beforeHeld = at.kind === "yours" ? await this.#held(at.disk) : null;
      const before = (await readText(at.disk)) ?? "";
      const after = setYamlKeys(before, edits);
      if (after === before) return;
      changed = true;
      if (beforeHeld !== null && beforeHeld.hash !== heldOf(Buffer.from(after)).hash) {
        await this.#d.versions?.keep(user, key, beforeHeld, await fileVersionsKeptOf(loc));
      }
      if (after === "") {
        await rm(at.disk, { force: true });
      } else {
        await mkdir(dirname(at.disk), { recursive: true });
        await writeWhole(at.disk, after);
      }
    });
    if (changed) await recordWritten(this.#d.writes, user, key, this.#d.now());
    return { path: at.path, changed };
  }

  /**
   * Switches an agent off (`enabled: false`) or on again (removing `enabled`) in its own `agent.yml` at `level` (`4.01-definitions.md`,
   * section 6). When switching on, also clears any legacy `stack.off` entry for `agents/<agent>` in `level`'s config file if present.
   */
  async switchAgent(user: string, loc: ChatLocation, level: LayerLevel, agent: string, off: boolean): Promise<string> {
    const layer = treeLayers().find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    if (agentsFolder === undefined) throw new RouteError(400, `The ${level} level has no agents folder.`);
    const target = viewPath(level, [agentsFolder, agent, "agent.yml"]);
    const written = await this.writeYamlKeys(user, loc, target, level, [{ path: ["enabled"], value: off ? false : undefined }]);
    if (!off) {
      // Clear any legacy `stack.off` entry for this agent at `level` without creating a config file if none exists.
      const cfg = layer?.config === undefined ? null : await locate(loc, viewPath(level, [layer.config]));
      if (cfg !== null && cfg.ok && cfg.at.is === "file" && cfg.at.disk !== null) {
        await this.switchOff(loc, level, `agents/${agent}`, false);
      }
    }
    return written.path;
  }

  /**
   * Pins the file at `path` for `agent`, or takes the pin away, in the agent's own `context.yml` (`pins.<file>: "on"`) at `level`
   * (`4.01-definitions.md`, section 6). When unpinning, also clears any legacy `stack.pins` entry for `(file, agent)` in `level`'s config if present.
   */
  async pinAgent(user: string, loc: ChatLocation, level: LayerLevel, path: string, agent: string, pinned: boolean): Promise<string> {
    let file = pinPath(path);
    if (pinned) {
      const at = await this.found(loc, file);
      if (at.is !== "file") throw new RouteError(409, `${at.path} is not a file: only a file is pinned.`);
      file = at.path;
    }
    const layer = treeLayers().find((l) => l.level === level);
    const agentsFolder = layer?.folders.agents;
    if (agentsFolder === undefined) throw new RouteError(400, `The ${level} level has no agents folder.`);
    const target = viewPath(level, [agentsFolder, agent, "context.yml"]);
    await this.writeYamlKeys(user, loc, target, level, [{ path: ["pins", file], value: pinned ? "on" : undefined }]);
    if (!pinned) {
      const cfg = layer?.config === undefined ? null : await locate(loc, viewPath(level, [layer.config]));
      if (cfg !== null && cfg.ok && cfg.at.is === "file" && cfg.at.disk !== null) {
        await this.#changeList(loc, level, PINS_KEY, pinRecords, "a list of records, each with a file and an agent", (pins) => pins.filter((p) => !(pinPath(p.file) === file && p.agent === agent)));
      }
    }
    return file;
  }

  /**
   * Switches the name `item` off, or on again, in the `stack.off` list of the config of `level` (the global level's, or the chat's, the
   * chat being the one `loc` is the view of), keeping what else the config holds and says. A name already as asked changes nothing.
   */
  async switchOff(loc: ChatLocation, level: LayerLevel, item: string, off: boolean): Promise<void> {
    const layers = treeLayers();
    await this.#changeList(loc, level, OFF_KEY, nameList, "a list of names", (names) => {
      const kept = names.filter((n) => writtenItem(n, layers) !== item);
      return off ? [...kept, item] : kept;
    });
  }

  /**
   * Pins the file at `path` for `agent`, or takes the pin away, in the `stack.pins` list of the config of `level`, keeping what else the config
   * holds and says. Pinning names a file the view holds; a pin already as asked changes nothing, and one whose file is gone is taken away
   * all the same.
   */
  async pin(loc: ChatLocation, level: LayerLevel, path: string, agent: string, pinned: boolean): Promise<string> {
    let file = pinPath(path);
    if (pinned) {
      const at = await this.found(loc, file);
      if (at.is !== "file") throw new RouteError(409, `${at.path} is not a file: only a file is pinned.`);
      file = at.path;
    }
    await this.#changeList(loc, level, PINS_KEY, pinRecords, "a list of records, each with a file and an agent", (pins) => {
      const kept = pins.filter((p) => !(pinPath(p.file) === file && p.agent === agent));
      return pinned ? [...kept, { file, agent }] : kept;
    });
    return file;
  }

  /**
   * Changes the list at the dotted `key` in the config of `level`: `next` is given the list as it stands and answers the one to write; the rest of
   * the config, its comments and its layout, is kept. An unchanged list writes nothing; a key that is not such a list, or a config in a
   * layout the splice does not follow, is refused in words.
   */
  async #changeList<T>(loc: ChatLocation, level: LayerLevel, key: string, parse: (value: unknown) => T[] | undefined, shown: string, next: (list: readonly T[]) => T[]): Promise<void> {
    const config = await this.#config(loc, level, key);
    await oneFileAtATime(config.disk, async () => {
      const spliced = changedList((await readText(config.disk)) ?? "", config.path, key, parse, shown, next);
      if (spliced === null) return;
      await mkdir(dirname(config.disk), { recursive: true });
      await writeWhole(config.disk, spliced);
    });
  }

  /** The config of `level` in the chat's view, found; a refusal for a level that has none, or a folder where it stands. */
  async #config(loc: ChatLocation, level: LayerLevel, key: string): Promise<FoundFile> {
    const layer = treeLayers().find((l) => l.level === level);
    if (layer?.config === undefined) throw new RouteError(400, `The ${level} level has no config to write \`${key}\` in.`);
    const config = await this.found(loc, viewPath(level, [layer.config]));
    if (config.is === "folder") throw new RouteError(409, `${config.path} is a folder.`);
    return config;
  }

  /**
   * Carries the names of moved files in the config of `level`, in one write: each `stack.off` entry that names an item that is a key of
   * `off` names that key's value in its place, and each `stack.pins` entry whose file is written as a key of `pins` names that key's value;
   * each stays where it stands in its list, and the rest of the config, its comments and its layout, is kept. The config's text before is
   * kept as an earlier version, as a save keeps it. With `expect`, the hash a read of the config gave, only if it is still as that read
   * found it: else nothing is written and the refusal is a 409 that names its hash now. Nothing named changes nothing. The config's path,
   * where it was written.
   */
  async carryNames(user: string, loc: ChatLocation, level: LayerLevel, off: ReadonlyMap<string, string>, pins: ReadonlyMap<string, string>, expect?: string): Promise<string | null> {
    const config = await this.#config(loc, level, OFF_KEY);
    return await oneFileAtATime(config.disk, async () => {
      const text = (await readText(config.disk)) ?? "";
      if (expect !== undefined) {
        const now = await hashOf(config.disk);
        if (now !== expect) throw new RouteError(409, `${config.path} ${now === null ? "is gone" : "has changed"} since it was read: nothing was written.`, { hash: now });
      }
      const spliced = carriedNamesText(text, config.path, off, pins);
      if (spliced === text) return null;
      if (text !== "") await this.#d.versions?.keep(user, writtenKey(this.#d.files, config.disk), heldOf(Buffer.from(text)), await fileVersionsKeptOf(loc));
      await mkdir(dirname(config.disk), { recursive: true });
      await writeWhole(config.disk, spliced);
      await recordWritten(this.#d.writes, user, writtenKey(this.#d.files, config.disk), this.#d.now());
      return config.path;
    });
  }

  /** Refuses what is not the user's: a shipped file or folder, or one RPE makes again. A 403 that says which. */
  #yours(at: FoundFile): void {
    if (!userMayWrite(at.level, at.rest, at.kind)) throw new RouteError(403, at.level === "shipped" ? `${at.path} is shipped: the shipped files are read-only, and your own go at the global, character or chat level.` : `${at.path} is not yours to change: RPE makes it again.`);
  }

  /** Makes a folder of the user's, and the folders above it; one already there is left as it is. */
  async makeFolder(loc: ChatLocation, path: string): Promise<FoundFile> {
    const at = await this.found(loc, path);
    this.#yours(at);
    if (at.is === "file") throw new RouteError(409, `${at.path} is a file.`);
    if (at.is === "none") await mkdir(at.disk, { recursive: true }).catch(conflict);
    return at;
  }

  /**
   * Removes a folder of the user's, found already. An empty one goes at once; one that holds anything goes only with `contents`, and is
   * otherwise refused in words that say what it holds, so a folder with files is never deleted by one press. The versions of the files
   * in it stay, unless `dropVersions` says they go with it.
   */
  async removeFolder(user: string, at: FoundFile, contents: boolean, dropVersions: boolean): Promise<void> {
    this.#yours(at);
    const held = await readdir(at.disk, { recursive: true, withFileTypes: true });
    if (held.length > 0 && !contents) {
      const folders = held.filter((e) => e.isDirectory()).length;
      const files = held.length - folders;
      const parts = [...(files > 0 ? [`${files} ${files === 1 ? "file" : "files"}`] : []), ...(folders > 0 ? [`${folders} ${folders === 1 ? "folder" : "folders"}`] : [])];
      throw new RouteError(409, `${at.path} holds ${parts.join(" and ")}, which would be deleted with it: nothing was deleted.`);
    }
    if (dropVersions) await this.#d.versions?.drop(user, writtenKey(this.#d.files, at.disk), true);
    await oneFileAtATime(at.disk, () => rm(at.disk, { recursive: true, force: true }));
  }

  /**
   * Renames or moves a file or folder of the user's to a path that is not taken, or with `copy` copies it there (a copy of a folder
   * leaves its links out). The place it goes to is the user's: never the shipped level or a place RPE makes again. What is moved is the
   * user's too, since a move takes it away from where it stands; what is copied is only read, so a shipped file or folder is copied as
   * the user's own. A file written there is kept as the user's now. Answers where it went, and the kind of guidance the place is a
   * folder of, if it is one (a file moved into `rules/` is a rule).
   */
  async relocate(user: string, loc: ChatLocation, from: string, to: string, copy: boolean): Promise<{ at: FoundFile; guidance: GuidanceKind | null }> {
    const source = await this.found(loc, from);
    if (source.is === "none") throw new RouteError(404, `The tree has no file or folder ${source.path}.`);
    if (!copy) this.#yours(source);
    const target = await this.found(loc, to);
    if (target.is !== "none") throw new RouteError(409, `${target.path} is there already.`);
    this.#yours(target);
    if (source.is === "folder" && target.disk.startsWith(`${source.disk}${sep}`)) throw new RouteError(409, `${source.path} cannot go inside itself.`);
    const [first, second] = [source.disk, target.disk].sort();
    await oneFileAtATime(first ?? source.disk, () =>
      oneFileAtATime(second ?? target.disk, async () => {
        await mkdir(dirname(target.disk), { recursive: true }).catch(conflict);
        if (copy) await cp(source.disk, target.disk, { recursive: true, errorOnExist: true, force: false, filter: (path) => !lstatSync(path).isSymbolicLink() });
        else await rename(source.disk, target.disk);
      }),
    );
    const written = source.is === "file" ? [target.disk] : (await readdir(target.disk, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    for (const disk of written) await recordWritten(this.#d.writes, user, writtenKey(this.#d.files, disk), this.#d.now());
    const layer = treeLayers().find((l) => l.level === target.level);
    return { at: target, guidance: layer === undefined || target.rest.length < 2 ? null : (kindAt(layer, target.rest[0]) ?? null) };
  }
}

/** A refusal for a path that has a file where a folder is needed, or a folder where a file is. */
function conflict(error: unknown): never {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "ENOTDIR" || code === "EEXIST") throw new RouteError(409, "A file stands where a folder is needed.");
  throw error;
}

/**
 * A config's text with the list at the dotted `key` changed: `next` is given the list as the file writes it (a key written twice, `off` and
 * `"off"`, which YAML reads as one, holds the names of both) and answers the one to write; the rest of the text, its comments and its
 * layout, is kept. Null where the list comes out as it was, written under one form of its key. A key that is not such a list, or a
 * text in a layout the splice does not follow, is refused in words; nothing is written.
 */
function changedList<T>(text: string, where: string, key: string, parse: (value: unknown) => T[] | undefined, shown: string, next: (list: readonly T[]) => T[]): string | null {
  let written: unknown[];
  const read: T[] = [];
  try {
    written = valuesAt(text, key.split("."), where);
  } catch (error) {
    throw new RouteError(409, error instanceof Error ? error.message : String(error));
  }
  for (const value of written) {
    const parsed = parse(value);
    if (parsed === undefined) throw new RouteError(409, `\`${key}\` in ${where} is not ${shown}: make it one, then try again.`);
    for (const item of parsed) if (!read.some((r) => JSON.stringify(r) === JSON.stringify(item))) read.push(item);
  }
  const now = next(read);
  // A list written under two forms of its key is written back as one, whether or not the change alters it.
  if (written.length <= 1 && JSON.stringify(now) === JSON.stringify(read)) return null;
  try {
    return withKeyAt(text, key.split("."), now, where);
  } catch (error) {
    // His file in a layout the splice does not follow: nothing is written, and the answer names the line.
    if (error instanceof LayoutRefused) throw new RouteError(409, error.message);
    throw error;
  }
}

/**
 * A config's text (`where` its path) with the names of moved files carried, as `carryNames` writes it: each `stack.off` entry that names an
 * item that is a key of `off` names that key's value in its place, each `stack.pins` entry whose file is written as a key of `pins` names
 * that key's value, each where it stands in its list, and the rest of the text, its comments and its layout, kept. A list that is not a
 * plain list of names or of pins, or a layout the splice does not follow, is refused in words naming the cause and the line; nothing is
 * written, so a carry can ask this before it writes anything.
 */
export function carriedNamesText(text: string, where: string, off: ReadonlyMap<string, string>, pins: ReadonlyMap<string, string>): string {
  const layers = treeLayers();
  const withOffs =
    changedList(text, where, OFF_KEY, nameList, "a list of names", (names) => {
      const carried = names.map((n) => off.get(writtenItem(n, layers)) ?? n);
      return carried.filter((n, i) => carried.findIndex((m) => writtenItem(m, layers) === writtenItem(n, layers)) === i);
    }) ?? text;
  return changedList(withOffs, where, PINS_KEY, pinRecords, "a list of records, each with a file and an agent", (list) => list.map((p) => ({ ...p, file: pins.get(p.file) ?? p.file }))) ?? withOffs;
}

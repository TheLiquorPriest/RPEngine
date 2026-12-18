// The application after an update of the extension (plan §4.6: "After the cutover, updates are the
// ones you already do: update the extension in Lumiverse. The extension tells RPE a new app file has
// arrived; RPE checks its hash, tests that it starts, swaps and restarts. 'Update now' stays in the
// UI."). Lumiverse replaces the files in the extension's folder, and the app file the service `rpe up`
// installed runs is one of them, so the running build goes on until the process starts again.
//
// The app keeps its file's hash from the start. When the extension registers as another build, and
// whenever it is asked, it reads the file again; a file that has changed is asked its build
// (`<file> --version`), and another build is asked whether it starts on this RPE's data (`<file>
// check`: RPE's config read, the build's migrations applied to a copy of RPE's database). Where the
// file is another build that starts, the app waits until no turn and no job runs, closes as it does
// on a stop, and exits, and its service starts it again on the new file. It never restarts onto a
// file that does not start, nor where nothing would start it again (run by hand), nor, unless the
// user asks ("Update now"), with the setting `update.restart` off. Should a build start and then fail
// all the same, the service's unit stops starting it after `update.startTries` starts within
// `update.startWindowSeconds` seconds (`rpe up` writes them into it).
//
// Each update is kept stage by stage (`UpdateProgress`): its arrival, its check, its start and the restart onto
// it, each under way, passed or where it stopped and why, so the Runtime page shows it from its arrival to the
// restart and a refused one beside the build that goes on running.

import type { Presses } from "./presses";
import type { Arrival, SwapFacts } from "./recovery/unit-install";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm, stat, statfs } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import type { JsonValue, Log } from "rp-harness/contracts";
import type { BuildRead } from "../shared/build-identity";
import { BuildEvidence, unavailable } from "./build-identity";
import { selection, type BuildSlots } from "./build-identity-wire";
import { DATABASE_FILE } from "./config";
import type { ConfigRead } from "./config-read";
import { readText, writeWhole } from "./disk";
import { acquire, operationRoot } from "./recovery/operation";
import { RouteError } from "./routes";
import type { Setting } from "./setting-list";

/** What a file says its build is, or why it said none. */
export type BuildOf = { build: string } | { failed: string };

/** The update's settings, read from the global level alone: they are RPE's, not a chat's. */
const DEFS = {
  restart: { key: "update.restart", name: "Restart onto a new build", about: "RPE restarts by itself onto a new app file the extension brings, once no turn or job runs.", effect: "use", default: true, takes: { type: "yesNo" }, levels: ["shipped", "global"], perConnection: false },
  versionWait: { key: "update.versionWaitSeconds", name: "Wait for a new build to say its version", about: "Seconds a new app file is given to say its build.", effect: "use", default: 10, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
  lookEvery: { key: "update.lookEverySeconds", name: "Look again for running work", about: "Seconds a waiting restart waits before it looks again whether turns or jobs still run.", effect: "use", default: 2, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
  startTries: { key: "update.startTries", name: "Starts allowed in the start window", about: "Starts of RPE's service its unit allows within the start window before the service manager stops starting it; rpe up writes it into the unit.", effect: "use", default: 5, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
  startWindow: { key: "update.startWindowSeconds", name: "Start window", about: "Seconds within which the starts of RPE's service are counted.", effect: "use", default: 60, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
  keepCopies: { key: "update.keepCopies", name: "Known-good copies kept", about: "Copies of RPE's own build kept beside the one that runs, the newest first, for the service's pre-start step to put back when a swapped-in build does not come up.", effect: "use", default: 1, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
  checkWait: { key: "update.checkWaitSeconds", name: "Wait for a new build's check", about: "Seconds a new app file is given to check that it starts on this RPE's data.", effect: "use", default: 120, takes: { type: "whole", least: 1 }, levels: ["shipped", "global"], perConnection: false },
} as const satisfies Record<string, Setting>;

/** Every setting the update reads, as the global config file writes it. */
export const UPDATE_SETTINGS: readonly Setting[] = Object.values(DEFS);

export interface UpdateSettings {
  /** RPE restarts on a new build by itself. */
  restart: boolean;
  /** How long a new app file is given to say its build, in milliseconds. */
  versionWaitMs: number;
  /** How long a restart waits before it looks again whether turns or jobs still run, in milliseconds. */
  lookEveryMs: number;
  /** How many starts of RPE's service its unit allows within `startWindowMs` before the account's service manager stops starting it: a build that cannot serve is not started over and over. `rpe up` writes it into the unit. */
  startTries: number;
  startWindowMs: number;
  /** How long a new app file is given to check that it starts on this RPE's data, in milliseconds. */
  checkWaitMs: number;
  /** How many copies of RPE's own build are kept beside the one that runs, for the service's pre-start step to put back. */
  keepCopies: number;
}

/** The update's settings as the one reader of the config files gives them (the global level's, the shipped file's and the user's own over it). */
export function updateSettings(read: ConfigRead): UpdateSettings {
  // Each value is one its setting takes, so of the type its `takes` says.
  const value = (def: Setting): JsonValue => read.value(def);
  return { restart: value(DEFS.restart) as boolean, versionWaitMs: (value(DEFS.versionWait) as number) * 1000, lookEveryMs: (value(DEFS.lookEvery) as number) * 1000, startTries: value(DEFS.startTries) as number, startWindowMs: (value(DEFS.startWindow) as number) * 1000, checkWaitMs: (value(DEFS.checkWait) as number) * 1000, keepCopies: value(DEFS.keepCopies) as number };
}

/** A regular expression's text that matches `text` as it is. */
function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * `words` with every absolute path in them named by its place under the install, the folder the app file
 * is in (`folders`: as given, and as the system resolves it), and any other by its last part: what a build
 * says of itself reaches a page, which is told no absolute path.
 */
function placedIn(words: string, folders: readonly string[]): string {
  // A file's URL is its path.
  let out = words.replace(/file:\/\//g, "");
  // The longest first, so that a folder inside another's path is not taken for it.
  for (const folder of [...new Set(folders)].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(`(^|[\\s'"(=])${literally(`${folder}${sep}`)}`, "g"), "$1");
  return out.replace(/(^|[\s'"(=])(\/[^\s'"():]+)/g, (_all, before: string, path: string) => `${before}${basename(path)}`);
}

/** `bun <file> --version`, as the build writes it (`rpe <build>`); a file that does not answer within `waitMs` is stopped and counts as not starting. Why it gave none names no absolute path. */
export async function versionOf(bun: string, file: string, waitMs: number, signal?: AbortSignal): Promise<BuildOf> {
  const install = dirname(file);
  const folders = [install, await realpath(install).catch(() => install)];
  try {
    signal?.throwIfAborted();
    const proc = Bun.spawn([bun, file, "--version"], { stdout: "pipe", stderr: "pipe", stdin: "ignore", signal, timeout: waitMs, killSignal: "SIGKILL" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const said = /^rpe (\S+)\n?$/.exec(out);
    if (code === 0 && said?.[1] !== undefined) return { build: said[1] };
    if (proc.signalCode !== null) return { failed: `it did not say its build within ${waitMs / 1000} s` };
    // Bun ends what it writes of an error with its own version and the machine's: the error's own line says why.
    const lines = Bun.stripANSI(err.trim() || out.trim()).split("\n").map((line) => line.trim());
    const why = lines.find((line) => /^\w*error:/i.test(line)) ?? lines.at(-1) ?? "";
    return { failed: placedIn(code === 0 ? `it said "${out.trim()}" for its build` : `it exited with ${code}${why === "" ? "" : `: ${why}`}`, folders) };
  } catch (error) {
    return { failed: placedIn(error instanceof Error ? error.message : String(error), folders) };
  }
}

/**
 * The room an update needs, in bytes: one copy of the database with its log (the check starts the new build on one, and the real start after
 * the swap takes one before its migrations, never both at once), against what the data folder's disk has free for RPE now.
 */
export interface UpdateRoom {
  needed: number;
  free: number;
}

/** The room an update needs on the data folder `data`'s disk, and what it has free (`statfs`). */
export async function updateRoom(data: string): Promise<UpdateRoom> {
  const size = (file: string): Promise<number> => stat(file).then((s) => s.size, () => 0);
  const database = join(data, DATABASE_FILE);
  const [main, wal, disk] = await Promise.all([size(database), size(`${database}-wal`), statfs(data)]);
  return { needed: main + wal, free: disk.bavail * disk.bsize };
}

/** A size in words: "512 bytes", "2.0 KB", "1.4 MB", "2.0 GB". */
function sizeWords(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * Where a check's scratch copy of the data folder is made: inside the data folder, so that it takes room on the disk the room is measured on.
 * Nothing that lists, backs up or prunes reads the data folder's top for a chat's data: those read `files/` and `backups/` alone.
 */
const CHECK_PREFIX = "rpe-check-";

/** Removes what a check left in the data folder `data` when it died with the RPE that asked it: before the next check, and at every start. */
export async function removeLeftChecks(data: string): Promise<void> {
  for (const name of await readdir(data)) if (name.startsWith(CHECK_PREFIX)) await rm(join(data, name), { recursive: true, force: true });
}

/**
 * Whether the app file `file` starts on RPE's data folder `data`, as far as can be told without
 * serving: `bun <file> check`, which reads RPE's config and applies the file's migrations to a copy
 * of RPE's database, in a folder made here for it inside the data folder and removed once it ends,
 * whichever way it ends (one left by a check RPE did not see end is removed before the next). A check
 * that hasn't ended within `waitMs` is stopped, and counts as failed; one the data folder's disk has
 * no room for is not begun, and says both figures. Null where it starts; else why not.
 */
export async function startCheck(bun: string, file: string, data: string, waitMs: number, signal?: AbortSignal): Promise<string | null> {
  let into: string | null = null;
  try {
    await removeLeftChecks(data);
    const room = await updateRoom(data);
    if (room.free < room.needed) return `there is no room for its check: it needs ${sizeWords(room.needed)} for one copy of the database with its log, and the data folder's disk has ${sizeWords(room.free)} free`;
    into = await mkdtemp(join(data, CHECK_PREFIX));
    signal?.throwIfAborted();
    const proc = Bun.spawn([bun, file, "check", "--data", data, "--into", into, "--within", String(Math.max(1, Math.floor(waitMs / 1000) - 1))], { stdout: "pipe", stderr: "pipe", stdin: "ignore", signal, timeout: waitMs, killSignal: "SIGKILL" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code === 0) return null;
    if (proc.signalCode !== null) return `it did not finish checking that it starts on this RPE's data within ${waitMs / 1000} s`;
    // The command line writes its refusal first; Bun's own error line says why where it threw.
    const lines = Bun.stripANSI(err.trim() || out.trim()).split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const why = lines.find((line) => /^\w*error:/i.test(line)) ?? lines[0] ?? "";
    return `it does not start on this RPE's data (its check exited with ${code}${why === "" ? "" : `: ${why}`})`;
  } catch (error) {
    return `its check that it starts on this RPE's data could not run: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    if (into !== null) await rm(into, { recursive: true, force: true });
  }
}

async function hashOf(file: string): Promise<string | null> {
  try {
    return createHash("sha256").update(await readFile(file)).digest("hex");
  } catch {
    return null;
  }
}

/** Where a restart onto a new build stands. */
export type RestartState =
  /** There is nothing to restart onto. */
  | "none"
  /** It waits for the turns and jobs running to end. */
  | "waiting"
  | "restarting"
  /** A restart is needed, and RPE does not make it: `update.restart` is off. */
  | "off"
  /** A restart is needed, and nothing would start RPE again: it runs by hand. */
  | "by hand";

/**
 * A stage of an update (plan §4.6: "RPE checks its hash, tests that it starts, swaps and restarts"): its arrival (the extension's word with the
 * hash stated, or the app file on disk found changed), its check (every file copied against the hash stated for it, or the file asked its
 * build), its start (for real on a scratch copy of the data, or this RPE's config and migrations on a copy of its database), and the restart
 * onto it, which `RestartState` says more of.
 */
export type UpdateStageName = "arrived" | "checked" | "started" | "restart";

/** One stage an update reached: under way, passed, or where the update stopped, and why. */
export interface UpdateStage {
  stage: UpdateStageName;
  state: "going" | "done" | "refused";
  /** When it began, in milliseconds since 1970. */
  at: number;
  /** Why the update stopped here; null where it did not. */
  why: string | null;
}

/** The newest update this process heard of, stage by stage from its arrival to the restart onto it. */
export interface UpdateProgress {
  /** The build it brings, once its check said it; null before, or where the check refused it. */
  build: string | null;
  stages: UpdateStage[];
}

/** The builds that meet at RPE, as `rpe status` and the status route give them. */
export interface BuildsStatus {
  /** Only the authenticated builds read supplies these, never the public status or tools. */
  identities?: BuildSlots;
  /** The build this process runs. */
  running: string;
  /** The build waiting to be run: the app file's on disk, or, for an installed copy, the one the extension told RPE of; the running one while there is none. Null where there is no file, or it gives none. */
  disk: string | null;
  /** Why the new build was not taken: the file is not there, does not start, does not match what was stated for it, or the extension stated nothing. Never restarted onto. */
  broken: string | null;
  /** The extension's build as it said at its last registration; null before it has. */
  extension: string | null;
  /** Every build known is the running one, and the file on disk starts. */
  agree: boolean;
  restart: RestartState;
  /** The newest update this process heard of, stage by stage; null before any. */
  update: UpdateProgress | null;
  /** All of it in a sentence or two, as `rpe status` prints it and a page shows it. */
  words: string;
}

/**
 * What RPE does about a new build when it runs as its own installed copy (READINGS R-13): the one file
 * updates come from was recorded at install, and a new build is taken from it only on the extension's
 * word, with the hash stated for it; it is copied beside the installed copy, checked against that hash,
 * started for real on a scratch copy of the data, and swapped in with the one it replaces kept as
 * known-good.
 */
export interface CopyUpdate {
  /** The file updates come from, as the install recorded it. */
  source: string;
  /** The hash of the statement of the build the installed copy holds; null where it holds none. */
  installed(): Promise<string | null>;
  /** Copies the build beside the source app file next to the installed copy and checks the copy against the hash stated for the build: its build id, or why it is not taken. */
  fetch(hash: string): Promise<{ build: string } | { refused: string }>;
  /** Starts the copy fetched on a scratch copy of the data, giving it `waitMs`; null where it starts, else why not. */
  tryStart(waitMs: number): Promise<string | null>;
  /** Drops the copy fetched. */
  drop(): Promise<void>;
  /** Once the app has closed: the copy fetched takes the installed copy's place, the `keep` that it replaces kept as known-good, and the swap is marked until the new build comes up. */
  swapIn(from: string, to: string, keep: number, hash: string): Promise<void>;
  /** What the unit's pre-start step did last when a swapped-in build did not come up, in words; null where it did nothing. */
  fellBack(): Promise<string | null>;
  /** This build has come up: the mark of a swap is let go. */
  cameUp(arrival?: Arrival): Promise<void>;
}

/** The app file this process was started from, and what a restart onto another build of it needs. */
export interface AppFile {
  maintenance?(): Promise<{ release(): void }>;
  returning?(): boolean;
  prepareSwap?(facts: SwapFacts): Promise<void>;
  path: string;
  /** Asks a file its build (`versionOf`), giving it `waitMs` to say it. */
  buildOf(path: string, waitMs: number): Promise<BuildOf>;
  /** Asks a file whether it starts on this RPE's data (`startCheck`), giving it `waitMs`; null where it does, else why not. */
  startsOn(path: string, waitMs: number): Promise<string | null>;
  /** The update's settings as they stand now. */
  settings(): Promise<UpdateSettings>;
  /** Whether this process runs as its service, which starts it again when it exits. */
  service(): Promise<boolean>;
  /** The name of the service's unit where this process runs as it, for a page to say; null where it runs by hand. */
  unit?(): Promise<string | null>;
  /** Closes the app as on a stop and ends the process, for its service to start it again; `after` runs once the app has closed, before the process ends. `why` says what the restart is, for the next start to say. */
  restart(after?: () => Promise<void>, why?: { why: "restart" } | { why: "update"; to: string }): void;
  sleep(ms: number): Promise<void>;
  /** Set where this process runs as RPE's installed copy and the install recorded where updates come from. */
  copy?: CopyUpdate;
}

export interface BuildsDeps {
  /** Immutable snapshot embedded in this process, independent of the installed files. */
  running?: BuildRead;
  data?: string;
  decisionMs?: number;
  admitting?: () => boolean;
  presses?: Presses;
  version: string;
  /** Null where the process runs from no single file: it then reads none, and never restarts. */
  file: AppFile | null;
  log: Log;
  /** A known handle closed by the stop while a count was in flight. */
  closed?: (error: unknown) => boolean;
  /** The clock an update's stages are timed by; the system's where absent. */
  now?: () => number;
}

/** What `rpe status` and a page say of a new build the extension has not told RPE of, or that was not taken. */
const NOT_TOLD = "The extension's build is not the running one, and the extension has not told RPE that a new app file arrived with the hash stated for it, so RPE has taken none: an update of the extension that does not state its hash is not taken.";

/** The app's file and builds: the start's hash, the file as read last, the extension's build, and a restart onto a new one. */
type Barrier = { opening?: () => boolean; id: string; until: number; epoch: number; deadline: number; sampled?: "sync" | "async" };
type Work = "busy" | "idle" | "unknown";
export type RecoveryActivity = () => Work | Promise<Work>;
export class Builds {
  readonly #evidence?: BuildEvidence;
  #registration = 0;
  #started: string | null = null;
  /** The file as read last: its hash, and what it said of its build. */
  #seen: { hash: string | null; result: BuildOf } | null = null;
  #extension: string | null = null;
  #restart: RestartState = "none";
  #checking: Promise<BuildsStatus> | null = null;
  #waiting: PromiseWithResolvers<void> | null = null;
  readonly #stop = new AbortController();
  readonly #withdraw = new AbortController();
  #deadline = Infinity;
  readonly #pending: (() => number)[] = [];
  #epoch = 0;
  #barrier: Barrier | null = null;
  #deciding = false;
  #reserving = false;
  #preparing?: Promise<void>;
  #reservation?: { release(): void };

  /** The owner hands this to serve before close, through the delayed swap. */
  takeReservation() {
    const reservation = this.#reservation;
    this.#reservation = undefined;
    return reservation;
  }

  #release() {
    if (this.#restart !== "waiting" && this.#restart !== "restarting" && !this.#arrivals) this.takeReservation()?.release();
  }

  async #reserve(file: AppFile): Promise<boolean> {
    if (this.#blocked || this.#reserving || file.returning?.()) return false;
    const data = this.deps.data;
    // Only an explicit press for the same checked copy can take over an
    // existing wait. An unrelated same-file restart never lends its lock.
    if (this.#reservation) return this.#waitingForCopy;
    this.#reserving = true;
    try {
      if (file.maintenance) this.#reservation = await file.maintenance();
      else if (data) this.#reservation = await acquire(data, "update");
      if (!this.barred) return true;
      this.takeReservation()?.release();
      return false;
    } catch {
      return false;
    } finally {
      this.#reserving = false;
    }
  }

  #recovery?: RecoveryActivity;
  #paired = false;

  /** The paired owner supplies one cut including hidden work, effects and final delivery. */
  recoveryActivity(read: () => Promise<Work>): void;
  recoveryActivity(read: () => Work, host?: "paired" | "legacy"): void;
  recoveryActivity(read: RecoveryActivity, host?: "paired" | "legacy"): void {
    this.admitted();
    this.#paired = host === "paired";
    this.#recovery = read;
  }

  // Undefined for ordinary startup. Once the original return is lost it
  // cannot be re-established by observing a later true value.
  #initialReturn?: { file: AppFile; read: NonNullable<AppFile["returning"]>; epoch: number } | null;
  #openingInventory?: { confirmed: boolean };

  get returning() {
    const file = this.deps.file;
    const returning = !!file?.returning?.();
    const initial = this.#initialReturn;
    if (initial && (!returning || file !== initial.file || file.returning !== initial.read)) this.#initialReturn = null;
    return returning;
  }

  /** The original service gate may outlast the inventory walk. No other
   * maintenance or hold can stand in for it, even if admission stays barred. */
  get inventoryStartup() {
    const returning = this.returning;
    if (this.#initialReturn === null || this.stopping.aborted || this.#deciding || this.#barrier || this.#maintaining ||
      this.#checking || this.#waiting || this.#preparing || this.deps.admitting?.() || this.deps.presses?.count) return "blocked";
    if (!returning) return "open";
    return this.#initialReturn?.epoch === this.#epoch ? "return" : "blocked";
  }

  /** A barred result alone cannot prove that the installed inventory opened.
   * Its own open must confirm synchronously, inside this exact call. */
  openReturningInventory(open: () => void): boolean {
    if (this.#openingInventory || this.inventoryStartup !== "return") return false;
    const receipt = { confirmed: false };
    this.#openingInventory = receipt;
    try {
      open();
      return receipt.confirmed && this.inventoryStartup === "return";
    } finally {
      this.#openingInventory = undefined;
    }
  }

  confirmReturningInventory(): boolean {
    const receipt = this.#openingInventory;
    if (!receipt || receipt.confirmed || this.inventoryStartup !== "return") return false;
    receipt.confirmed = true;
    return true;
  }

  get maintenance() {
    return this.returning || this.#maintaining;
  }

  get #maintaining() {
    return this.#reserving || !!this.#reservation || this.#arrivals > 0 || this.#restart === "waiting" || this.#restart === "restarting";
  }

  // While replacing the inventory its old snapshot cannot attest activity.
  // The original reservation and its caller must still be intact.
  reserved(id: string): boolean {
    const barrier = this.#barrier;
    return !!barrier && barrier.id === id && !!barrier.sampled && barrier.epoch === this.#epoch &&
      !this.stopping.aborted && !this.maintenance && performance.now() < barrier.deadline &&
      (this.deps.now ?? Date.now)() < barrier.until && !this.#otherPress(barrier);
  }

  held(id: string): boolean {
    const barrier = this.#barrier;
    if (!barrier || barrier.id !== id || !barrier.sampled) return false;
    const current = () => this.#barrier === barrier && this.reserved(id);
    let valid = false;
    try {
      if (!current()) return false;
      // The paired inventory is synchronous. Its lease can be withdrawn even
      // when no RPE admission has changed the epoch.
      if (barrier.sampled === "sync") {
        const work = this.#recovery?.();
        if (work instanceof Promise) void work.catch(() => {});
        if (work !== "idle") return false;
      }
      valid = !this.#liveBusy(barrier) && current();
      return valid;
    } catch {
      return false;
    } finally {
      if (!valid) delete barrier.sampled;
    }
  }

  release(id: string): void {
    if (this.#barrier?.id === id) this.#barrier = null;
  }

  recoveryWork(hold?: { id: string; until: number }): Promise<Work> {
    return this.#work(hold);
  }

  refreshWork(hold: { id: string; until: number }, authorized: () => boolean): Promise<Work> {
    const opening = this.deps.presses?.takeOpening();
    if (!authorized()) return Promise.resolve("unknown");
    return this.#work(hold, opening && (() => opening() && authorized()));
  }

  async #work(hold?: { id: string; until: number }, opening?: () => boolean): Promise<Work> {
    if (this.maintenance || this.stopping.aborted) return "unknown";
    const now = this.deps.now ?? Date.now;
    if (hold) {
      if (hold.until <= now() || !Number.isSafeInteger(hold.until)) return "unknown";
      if (this.barred) {
        if (opening || this.#barrier?.opening) return "unknown";
        if (!this.held(hold.id) || this.#barrier?.until !== hold.until) {
          this.release(hold.id);
          return "unknown";
        }
      } else {
        if (this.deps.admitting?.() || (opening ? !opening() : this.deps.presses?.count)) return "busy";
        this.#barrier = { id: hold.id, until: hold.until, opening, epoch: this.#epoch, deadline: performance.now() + (hold.until - now()) };
      }
    }
    const barrier = this.#barrier;
    let work: Work = "unknown";
    try {
      work = await this.#sample(false, hold ? barrier : null);
      if (this.maintenance || this.stopping.aborted || (hold && (!this.barred || this.#barrier !== barrier || barrier?.epoch !== this.#epoch))) return "unknown";
      return work;
    } catch {
      return "unknown";
    } finally {
      if (hold && this.#barrier === barrier && (work !== "idle" || barrier?.epoch !== this.#epoch)) this.release(hold.id);
    }
  }

  #otherPress(barrier?: Barrier | null): boolean {
    return barrier?.opening ? !barrier.opening() : !!this.deps.presses?.count;
  }

  // A missing owner can invalidate a live count after the last asynchronous
  // listing. Refuse the decision instead of waiting for a different owner.
  #liveBusy(barrier?: Barrier | null): boolean {
    if (this.#otherPress(barrier)) return true;
    return this.#pending.some(count => {
      const n = count();
      if (!Number.isSafeInteger(n) || n < 0) throw new Error("RPE could not verify that all work settled.");
      return n !== 0;
    });
  }

  /** Count jobs under the gate, then sample the live aggregate last. No await
   * separates the final epoch/pending check from committing a local restart. */
  async #sample(local: boolean, barrier: Barrier | null, commit?: () => void): Promise<Work> {
    const epoch = this.#epoch;
    const counts = await Promise.all(this.#running.map(count => count()));
    if (this.stopping.aborted || (barrier && (this.#barrier !== barrier || !this.barred))) return "unknown";
    if (counts.some(n => !Number.isSafeInteger(n) || n < 0)) return "unknown";
    if (counts.some(n => n !== 0) || this.#epoch !== epoch || this.#liveBusy(barrier)) return "busy";
    // Even an observation without a hold needs a barred host inventory.
    // Close only across the synchronous read, never across its caller's wait.
    const deciding = this.#deciding;
    this.#deciding = true;
    let read;
    try {
      read = this.#recovery?.();
    } finally {
      this.#deciding = deciding;
    }
    const activity = read instanceof Promise ? await read : read;
    if (this.stopping.aborted || (barrier && (this.#barrier !== barrier || !this.barred))) return "unknown";
    if (this.#epoch !== epoch || this.#liveBusy(barrier)) return "busy";
    if (activity === "busy") return "busy";
    // A process with no turn area has no harness to consult for a local restart.
    if (activity !== "idle" && (!local || this.#recovery)) return "unknown";
    if (barrier) barrier.sampled = read instanceof Promise ? "async" : "sync";
    commit?.();
    return "idle";
  }

  async #decide(commit: () => void): Promise<boolean> {
    if (this.#liveBusy()) {
      // The POST that started this wait is itself one of the server presses.
      await new Promise<void>(resolve => setImmediate(resolve));
      return false;
    }
    const ms = this.deps.decisionMs;
    const deadline = ms === undefined ? Infinity : performance.now() + ms;
    this.#deciding = true;
    let valid = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = await this.#whileOpen(async () => {
        const probe = this.#sample(true, null, () => {
          if (!valid || performance.now() >= deadline || this.#restart !== "waiting") return;
          this.#restart = "restarting";
          commit();
        });
        if (ms === undefined) return await probe;
        return await Promise.race([probe, new Promise<Work>(resolve => {
          timer = setTimeout(() => resolve("unknown"), ms);
        })]);
      });
      if (this.#restart === "restarting" || this.stopping.aborted) return true;
      if (work !== "busy" || performance.now() >= deadline) throw new Error("RPE could not verify that all work settled.");
      return false;
    } finally {
      valid = false;
      this.#deciding = false;
      clearTimeout(timer);
    }
  }

  /** What may be running, by area: each gives how many of its turns or jobs run now. */
  readonly #running: (() => number | Promise<number>)[] = [];
  /** For an installed copy: the build of the source last told of, why it was not taken, the build checked and waiting, and what the pre-start step did. */
  #sourceBuild: string | null = null;
  #refused: string | null = null;
  #ready: { build: string; hash: string } | null = null;
  #fellBack: string | null = null;
  #arriving: Promise<unknown> = Promise.resolve();
  /** How many words of the extension that a new app file arrived are being taken now, and whether Update now was pressed while one was: the press is carried out once the build is ready. */
  #arrivals = 0;
  #pressed = false;
  #waitingForCopy = false;
  /** The newest update heard of, stage by stage. */
  #update: UpdateProgress | null = null;

  constructor(private readonly deps: BuildsDeps) {
    if (deps.data && deps.file?.copy) this.#evidence = new BuildEvidence(deps.data, deps.file.copy.source);
  }

  get stopping(): AbortSignal {
    return this.#stop.signal;
  }

  readonly #afterReturn = new Set<() => void>();

  /** Startup recovery can admit work only after the manager releases the returning process. */
  afterReturn(start: () => void) {
    if (this.returning) this.#afterReturn.add(start);
    else if (!this.barred) start();
  }

  returned() {
    if (this.barred) return;
    for (const start of this.#afterReturn) start();
    this.#afterReturn.clear();
  }

  /** Only the initial registration can proceed through the return hold. */
  get confirming() {
    return this.returning && !this.stopping.aborted && !this.withdrawing.aborted && !this.#deciding &&
      !this.#maintaining && this.#restart !== "restarting" && !this.#barrier;
  }

  /** This gate closes synchronously with the last idle check, before the service is told. */
  get barred(): boolean {
    return this.#deciding || this.#blocked;
  }

  // Admission ends immediately. Only a writer already holding a stored
  // submission can use the rest of the app's shutdown budget to settle.
  get withdrawing(): AbortSignal {
    return this.#withdraw.signal;
  }

  get writerBarred(): boolean {
    return this.withdrawing.aborted || performance.now() >= this.#deadline || this.#deciding || this.#reserved;
  }

  get #blocked() {
    return this.stopping.aborted || this.withdrawing.aborted || this.#reserved;
  }

  get #reserved() {
    return this.returning || this.#restart === "restarting" || (this.#barrier !== null && performance.now() < this.#barrier.deadline && (this.deps.now ?? Date.now)() < this.#barrier.until);
  }

  admitted(): void {
    this.#epoch++;
  }

  /** Live counts are read after the asynchronous job listing, in the same turn as the restart decision. */
  pending(count: () => number): void {
    this.#pending.push(count);
  }

  withdraw(): void {
    if (!this.withdrawing.aborted) this.#withdraw.abort();
  }

  close(deadline?: number): void {
    if (deadline === undefined || !Number.isFinite(deadline) || deadline <= performance.now()
      || this.#deciding || this.#reserved) this.withdraw();
    else this.#deadline = Math.min(this.#deadline, deadline);
    if (this.stopping.aborted) return;
    this.#stop.abort();
    this.#pressed = false;
    if (this.#restart === "waiting") this.#restart = "none";
  }

  async drained(): Promise<void> {
    await Promise.allSettled([this.#arriving, this.#checking, this.#waiting?.promise]);
    if (this.stopping.aborted) this.takeReservation()?.release();
  }

  /** A stalled count or timer cannot keep a restart alive after close. Remove the listener on
   * every normal poll, even during a long wait for work to settle. */
  async #whileOpen<T>(read: () => Promise<T>): Promise<T | null> {
    if (this.stopping.aborted) return null;
    const end = Promise.withResolvers<null>();
    const wake = () => end.resolve(null);
    this.stopping.addEventListener("abort", wake, { once: true });
    try {
      const result = read().catch((error: unknown) => {
        if (!this.stopping.aborted) throw error;
        // The race may already be over. A real failure must still reach the log.
        if (!this.deps.closed?.(error)) this.deps.log.error("A restart check failed while RPE stopped.", { error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      return await Promise.race([result, end.promise]);
    } finally {
      this.stopping.removeEventListener("abort", wake);
    }
  }

  /** A new update has arrived: its stages start again from its arrival, which `why` says was refused at once. */
  #arrivedNow(why: string | null = null): void {
    this.#update = { build: null, stages: [{ stage: "arrived", state: why === null ? "done" : "refused", at: (this.deps.now ?? Date.now)(), why }] };
  }

  /** The update goes into `stage`. */
  #enter(stage: UpdateStageName): void {
    this.#update?.stages.push({ stage, state: "going", at: (this.deps.now ?? Date.now)(), why: null });
  }

  /** The stage under way has ended: passed, or the update stopped there because of `why`. */
  #leave(why: string | null = null): void {
    const last = this.#update?.stages.at(-1);
    if (last === undefined || last.state !== "going") return;
    last.state = why === null ? "done" : "refused";
    last.why = why;
  }

  /** Keeps the app file's hash as it is at the start; an installed copy keeps what happened to the last swap. */
  async start(): Promise<void> {
    const file = this.deps.file;
    const read = file?.returning;
    if (this.#initialReturn !== undefined) this.#initialReturn = null;
    else if (file && read?.call(file)) this.#initialReturn = { file, read, epoch: this.#epoch };
    const copy = file?.copy;
    if (copy !== undefined) {
      this.#fellBack = await copy.fellBack();
      await this.#evidence?.start(() => copy.installed());
      if (this.#fellBack !== null) this.deps.log.warn("RPE's service put back the known-good copy.", { why: this.#fellBack });
      return;
    }
    if (this.deps.file !== null) this.#started = await hashOf(this.deps.file.path);
  }

  get stagedHash() {
    return this.#ready?.hash ?? null;
  }

  /** This build is up and listening: the mark of the swap that brought it is let go. */
  async cameUp(arrival?: Arrival): Promise<void> {
    await this.deps.file?.copy?.cameUp(arrival);
  }

  /** An area's turns or jobs, counted each time a restart waits for them to end. */
  counts(running: () => number | Promise<number>): void {
    this.#running.push(running);
  }

  /** How many turns and jobs run now, over every area that counts them: what a restart of RPE's service waits to be none. */
  async busy(): Promise<number> {
    if (this.barred) return 1;
    const epoch = this.#epoch;
    // A paired host exposes only a scoped busy indication. Use the same
    // barred decision as recovery, including the last live identity check.
    if (this.#paired) {
      try {
        const work = await this.#sample(false, null);
        return work === "idle" && !this.barred && this.#epoch === epoch ? 0 : 1;
      } catch {
        return 1;
      }
    }
    const counts = await Promise.all(this.#running.map((count) => count()));
    return this.#busy(epoch, counts);
  }

  #busy(epoch: number, counts: number[]): number {
    // A press may have both started and queued new work during the listing. Take another look.
    if (this.barred || this.#epoch !== epoch) return 1;
    return [...counts, this.deps.presses?.count ?? 0, ...this.#pending.map((count) => count())].reduce((sum, n) => sum + (Number.isSafeInteger(n) && n >= 0 ? n : 1), 0);
  }

  /** The extension registered, as `build`; null where it did not say. A file that is its own source reads the file again where it is another build; an installed copy takes nothing on a registration, which states no hash. */
  registered(build: string | null): void {
    // The migration owner needs the actual registration while it still
    // owns the gate. Reporting the version must not start an update.
    if (this.returning && !this.stopping.aborted) {
      if (this.#extension !== build) this.#registration++;
      this.#extension = build;
      return;
    }
    if (this.barred) return;
    if (this.#extension !== build) this.#registration++;
    this.#extension = build;
    if (this.deps.file?.copy !== undefined) return;
    if (build !== null && build !== this.deps.version) void this.check().catch((error: unknown) => this.deps.log.error("RPE's app file could not be read again", { error: error instanceof Error ? error.message : String(error) }));
  }

  /** Reads the app file again, and restarts onto a new build where its settings let it; what it found. An installed copy reads nothing: it takes a build only on the extension's word (`arrived`). */
  check(): Promise<BuildsStatus> {
    if (this.#checking) return this.#checking;
    if (this.barred || this.maintenance || this.deps.file?.copy !== undefined) return Promise.resolve(this.status());
    this.#checking ??= this.#read(false).finally(() => {
      this.#checking = null;
    });
    return this.#checking;
  }

  /**
   * The extension's word that a new app file has arrived, with the hash stated for it (installed copy
   * only). RPE copies the source it was set up from beside its own copy, takes the build only when
   * every file matches what was stated, starts it for real on a scratch copy of its data, and then
   * restarts onto it once no turn or job runs, or at once where `now` says so. A word with no stated
   * hash is not taken. Whether it was taken, and where it stands, in words.
   */
  arrived(hash: string | null, now = false): Promise<{ taken: boolean; words: string }> {
    if (this.barred || this.maintenance) return Promise.resolve({ taken: false, words: this.status().words });
    return this.#queue(hash, now);
  }

  #queue(hash: string | null, now: boolean, accepted?: PromiseWithResolvers<boolean>) {
    this.#arrivals++;
    const run = this.#arriving.then(async () => {
      const file = this.deps.file;
      if (file?.copy && !(await this.#reserve(file))) return { taken: false, words: this.status().words };
      if (this.barred) return { taken: false, words: this.status().words };
      const path = this.#inbox();
      if (accepted && hash && path) {
        await writeWhole(path, hash);
        accepted.resolve(true);
      }
      const result = await this.#arrive(hash, now);
      if (path && hash && !result.taken && !this.stopping.aborted && await readText(path) === hash) await rm(path);
      return result;
    }).catch(error => {
      // A storage failure is not a temporary refusal to admit the digest.
      accepted?.reject(error);
      throw error;
    }).finally(() => {
      accepted?.resolve(false);
      this.#arrivals--;
      if (!this.#arrivals) this.#unpress();
      this.#release();
    });
    this.#arriving = run.catch(() => undefined);
    return run;
  }

  #inbox() {
    return this.deps.data && this.deps.file?.copy ? join(operationRoot(this.deps.data), "arrival") : null;
  }

  /** Only a fixed statement digest crosses the extension boundary. The
   * installed source and every file are verified again after a crash. */
  async receive(hash: string | null): Promise<{ taken: boolean; words: string }> {
    if (!hash || !this.#inbox()) return this.told(hash);
    if (!/^[a-f0-9]{64}$/i.test(hash)) {
      if (!this.barred && !this.maintenance) this.#evidence?.invalidate();
      return { taken: false, words: "Invalid build hash." };
    }
    const accepted = Promise.withResolvers<boolean>();
    if (!this.barred && !this.maintenance) {
      void this.#queue(hash.toLowerCase(), false, accepted).catch(error => this.deps.log.error("RPE could not check the update.", { error: String(error) }));
      if (await accepted.promise) return this.#accepted();
    }
    throw new RouteError(409, "RPE could not reserve the update. Try again after maintenance.", { taken: false });
  }

  async resumeArrival() {
    const path = this.#inbox();
    if (!path || this.#fellBack || this.maintenance || this.barred) return;
    const hash = await readText(path);
    if (hash && /^[a-f0-9]{64}$/.test(hash)) await this.receive(hash);
  }

  /**
   * The extension's word that a new app file has arrived, answered at once (the route the extension calls): its request waits a short time on
   * the relay's one-request road, and the check that the build starts takes longer. A word RPE cannot take is refused in the answer, with why;
   * any other is taken in hand, and `arrived` checks it after the answer, its stages kept for the Runtime page and how it ended in RPE's log.
   */
  told(hash: string | null): { taken: boolean; words: string } {
    if (this.barred) return { taken: false, words: this.status().words };
    if (hash && this.#inbox()) return { taken: false, words: this.status().words };
    const refused = this.#refusal(hash);
    if (refused !== null) {
      if (!this.maintenance) {
        this.#evidence?.invalidate();
        this.#refused = refused;
        this.#arrivedNow(refused);
      }
      return { taken: false, words: `RPE takes no app file: ${refused}.` };
    }
    if (this.maintenance || this.deps.file?.maintenance) return { taken: false, words: this.status().words };
    void this.arrived(hash).catch((error: unknown) => this.deps.log.error("RPE could not take the app file the extension brought", { error: error instanceof Error ? error.message : String(error) }));
    return this.#accepted();
  }

  #accepted() {
    return { taken: true, words: "RPE checks the app file the extension brought against the hash stated for it, and that it starts on a copy of its data, after this answer: the Runtime page shows each stage, and RPE's log says how it ended." };
  }

  /** Why a word that an app file arrived cannot be taken at all, whatever else stands; null where it can be checked. */
  #refusal(hash: string | null): string | null {
    if (this.deps.file?.copy === undefined) return "RPE runs from no installed copy of its own, so it takes no app file the extension brings: restart it onto a new one by hand";
    if (hash === null || hash === "") return "the extension said an app file arrived and stated no hash for it, so RPE takes none";
    return null;
  }

  /** A remembered press of Update now is let go: the build it waited for was not taken, so there is nothing to restart onto. */
  #unpress(): void {
    if (!this.#pressed) return;
    this.#pressed = false;
    if (this.#restart === "waiting" && !this.#waiting) this.#restart = "none";
  }

  async #arrive(hash: string | null, now: boolean): Promise<{ taken: boolean; words: string }> {
    const { file, log, version } = this.deps;
    const copy = file?.copy;
    const answer = (taken: boolean): { taken: boolean; words: string } => {
      // A build not taken leaves nothing for a remembered press to restart onto: it is let go before the words are said.
      if (!taken) this.#unpress();
      return { taken, words: this.status().words };
    };
    if (this.barred) return { taken: false, words: this.status().words };
    this.#evidence?.invalidate();
    const refused = this.#refusal(hash);
    if (file === null || copy === undefined || hash === null || refused !== null) {
      this.#refused = refused;
      this.#arrivedNow(refused);
      if (copy !== undefined) log.warn("RPE did not take the app file the extension brought: no hash was stated for it.");
      return answer(false);
    }
    const settings = await file.settings();
    if (this.barred) return answer(false);
    const stated = hash.toLowerCase();
    if ((await copy.installed()) === stated && this.#ready === null) {
      this.#refused = null;
      this.#sourceBuild = null;
      await this.#evidence?.accepted(stated, true);
      return answer(false);
    }
    if (this.barred) return answer(false);
    this.#ready = null;
    this.#arrivedNow();
    this.#enter("checked");
    const fetched = await copy.fetch(stated);
    if (this.barred) return answer(false);
    if ("refused" in fetched) {
      await copy.drop();
      this.#refused = fetched.refused;
      this.#sourceBuild = null;
      this.#leave(fetched.refused);
      log.warn("RPE did not take the app file the extension brought; it goes on running its own build.", { running: version, why: fetched.refused });
      return answer(false);
    }
    this.#sourceBuild = fetched.build;
    if (this.#update !== null) this.#update.build = fetched.build;
    this.#leave();
    this.#enter("started");
    const why = await copy.tryStart(settings.checkWaitMs);
    if (this.barred) return answer(false);
    if (why !== null) {
      await copy.drop();
      this.#refused = why;
      this.#leave(why);
      log.warn("RPE did not take the app file the extension brought: the build does not start; it goes on running its own build.", { running: version, build: fetched.build, why });
      return answer(false);
    }
    this.#leave();
    this.#refused = null;
    if (this.#evidence) {
      await this.#evidence.accepted(stated, false);
      if (this.barred) return answer(false);
    }
    this.#ready = { build: fetched.build, hash: stated };
    this.#enter("restart");
    // Update now pressed while this build arrived is carried out now, as the press is at any other time.
    const service = (now || this.#pressed || settings.restart) && await file.service();
    if (this.barred) return answer(false);
    const pressed = now || this.#pressed;
    this.#pressed = false;
    if (pressed) log.info("RPE has a new build that starts, and restarts onto it now, as you pressed Update now.", { running: version, build: fetched.build });
    else if (settings.restart) log.info("RPE has a new build that starts, and will restart onto it once no turn or job runs.", { running: version, build: fetched.build });
    else log.info(`RPE has a new build that starts, and waits for you to press Update now: "${DEFS.restart.name}" is off, so RPE does not restart onto it by itself.`, { running: version, build: fetched.build });
    if (!settings.restart && !pressed) this.#restart = "off";
    else if (!service) this.#restart = "by hand";
    else {
      this.#restart = "waiting";
      void this.#waitThenRestart(file, copy, pressed).catch((error: unknown) => {
        this.#restart = "none";
        this.#release();
        this.#leave(error instanceof Error ? error.message : String(error));
        log.error("RPE's restart onto its new build failed; it goes on running its build", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    return answer(true);
  }

  /**
   * "Update now": reads the file again, and restarts onto a new build whatever `update.restart` says,
   * once no turn or job runs; an installed copy restarts at once onto the build checked and waiting.
   * Pressed while a new build is still arriving or being checked, an installed copy remembers it and
   * restarts as soon as the build is ready (`#arrive`), the answer saying so. Run by hand, it cannot.
   */
  async now(): Promise<BuildsStatus> {
    if (this.#blocked) return this.status();
    const { file } = this.deps;
    if (file?.copy !== undefined) {
      const arrival = this.#arriving;
      const service = await file.service();
      if (this.#blocked || arrival !== this.#arriving || (this.#waiting && !this.#waitingForCopy)) return this.status();
      // The build is not ready yet: where one is arriving or being checked, the press is remembered and carried out when it is (`#arrive`).
      if (this.#ready === null || (this.#arrivals && !this.#waiting)) {
        if (service && this.#arrivals > 0) {
          this.#pressed = true;
          this.#restart = "waiting";
        }
        return this.status();
      }
      if (!service) this.#restart = "by hand";
      else if (this.#restart !== "restarting") {
        const ready = this.#ready;
        if (!(await this.#reserve(file))) throw new RouteError(409, "RPE is busy with maintenance.");
        if (this.#blocked || this.#ready !== ready) {
          this.#release();
          return this.status();
        }
        try {
          if (file.prepareSwap) {
            const reservation = this.#reservation;
            await this.#prepare(file, await file.settings());
            if (this.#blocked || this.#ready !== ready) return this.status();
            if (!reservation || this.#reservation !== reservation) throw new RouteError(409, "RPE is busy with maintenance.");
          }
          this.#restart = "restarting";
          this.#swap(file, file.copy);
        } catch (error) {
          this.#restart = "none";
          this.#release();
          throw error;
        }
      }
      return this.status();
    }
    // Asked by the user, a file whose check failed is checked again: the check may have failed for a reason that has passed (a full temporary folder, a machine under load).
    if (this.#seen !== null && "failed" in this.#seen.result) this.#seen = null;
    if (this.#checking) await this.#checking;
    if (this.barred || this.maintenance) return this.status();
    this.#checking ??= this.#read(true).finally(() => { this.#checking = null; });
    return await this.#checking;
  }

  /** Only the authenticated builds route performs both the existing check
   * and the read of statement-covered files. */
  async runtime() {
    await this.check();
    return this.#withSlots(status => status);
  }

  /** Never run check() for history. A file run by hand can start an update. */
  changelog(build: string, project: "engine" | "harness", after?: string) {
    return this.#withSlots((_, selected) => selected.page(build, project, after), build);
  }

  async #withSlots<T>(answer: (status: BuildsStatus, selected: ReturnType<typeof selection>) => T, build?: string) {
    const selected = selection();
    const stamped = this.deps.running;
    const version = this.deps.version;
    const running = selected.slot("running", stamped?.id === version ? stamped : unavailable(version), "");
    if (running.state === "verified" && running.key === build) return answer(this.status(), selected);
    const registration = this.#registration;
    const arrival = this.#arriving;
    const ready = this.#ready;
    const before = this.status();
    const expected = ready || before.disk === version ? before.disk : null;
    const read = await this.#evidence?.read(expected, before.extension, ready);
    const status = this.status();
    const current = !this.stopping.aborted && !this.returning && arrival === this.#arriving && ready === this.#ready &&
      before.disk === status.disk && registration === this.#registration ? read?.() : undefined;
    const external = (name: "disk" | "extension" | "waiting", id: string | null) => {
      const found = current?.[name];
      const value = found?.value.id === id ? found.value : unavailable(id);
      return selected.slot(name, value, [current?.generation, name === "extension" ? registration : "", found?.revision].join("/"));
    };
    status.identities = {
      running,
      disk: external("disk", status.disk),
      extension: external("extension", status.extension),
      waiting: external("waiting", this.#ready?.build ?? null),
    };
    return answer(status, selected);
  }

  /** As known now, without reading the file. */
  status(): BuildsStatus {
    const { version } = this.deps;
    const copy = this.deps.file?.copy !== undefined;
    const seen = this.#seen?.result ?? null;
    const disk = this.deps.file === null ? null : copy ? (this.#ready?.build ?? this.#sourceBuild ?? version) : seen === null ? version : "build" in seen ? seen.build : null;
    const broken = copy ? this.#refused : seen !== null && "failed" in seen ? seen.failed : null;
    const extension = this.#extension;
    const agree = broken === null && (disk === null || disk === version) && (extension === null || extension === version);
    const parts = { running: version, disk, broken, extension, agree, restart: this.#restart };
    const update = this.#update === null ? null : { build: this.#update.build, stages: this.#update.stages.map((s) => ({ ...s })) };
    // A remembered press is said in its own words (`#extras`), not as a restart that waits for the turns and jobs running.
    return { ...parts, update, words: wordsOf({ ...parts, restart: this.#pressed ? "none" : parts.restart }, copy, this.#extras(copy, disk)) };
  }

  /** What an installed copy adds to the words: that the extension's build is not taken until it says so with its hash, what a remembered press of Update now waits for, and what the pre-start step did. */
  #extras(copy: boolean, disk: string | null): string[] {
    if (!copy) return [];
    const { version } = this.deps;
    const extras: string[] = [];
    if (this.#pressed) extras.push(`You pressed Update now: RPE will restart on ${this.#sourceBuild === null ? "the new build" : `build ${this.#sourceBuild}`} as soon as it has checked that it starts.`);
    else if (this.#extension !== null && this.#extension !== version && this.#ready === null && this.#refused === null && (disk === null || disk === version)) extras.push(NOT_TOLD);
    if (this.#fellBack !== null) extras.push(this.#fellBack);
    return extras;
  }

  async #read(asked: boolean): Promise<BuildsStatus> {
    const { file, version } = this.deps;
    if (file === null || this.barred || this.maintenance) return this.status();
    // The file can be checked by a registration, status or an explicit
    // press. Serialize a changed file before launching any child process.
    const hash = await hashOf(file.path);
    if (this.barred || this.maintenance) return this.status();
    if (hash !== null && hash === this.#started) {
      this.#seen = null;
      this.#restart = "none";
      return this.status();
    }
    if (!(await this.#reserve(file))) {
      if (asked) throw new RouteError(409, "RPE is busy with maintenance.");
      return this.status();
    }
    try {
      return await this.#checkedFile(file, version, asked);
    } finally {
      this.#release();
    }
  }

  async #checkedFile(file: AppFile, version: string, asked: boolean) {
    const settings = await file.settings();
    await this.#readFile(file, settings);
    if (this.barred) return this.status();
    const status = this.status();
    if (status.disk === null || status.disk === version) {
      this.#restart = "none";
      return this.status();
    }
    if (this.#restart === "waiting" || this.#restart === "restarting") return status;
    if (this.#update !== null && this.#update.stages.at(-1)?.stage !== "restart") this.#enter("restart");
    if (!asked && !settings.restart) this.#restart = "off";
    else if (!(await file.service())) this.#restart = "by hand";
    else if (this.barred) return this.status();
    else {
      this.#restart = "waiting";
      void this.#waitThenRestart(file, undefined, false, asked).catch((error: unknown) => {
        this.#restart = "none";
        this.#release();
        this.#leave(error instanceof Error ? error.message : String(error));
        this.deps.log.error("RPE's restart onto its new app file failed; it goes on running its build", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    return this.status();
  }

  /** The file's hash now and, for a file other than the one at the start, what it says of its build: asked once for each file. */
  async #readFile(file: AppFile, settings: UpdateSettings): Promise<void> {
    const { version, log } = this.deps;
    if (this.barred) return;
    const hash = await hashOf(file.path);
    if (this.barred) return;
    if (hash !== null && hash === this.#started) {
      this.#seen = null;
      return;
    }
    if (this.#seen !== null && this.#seen.hash === hash) return;
    // A file other than the one at the start, or than the one read last, is an update: its stages are kept from here.
    this.#arrivedNow();
    this.#enter("checked");
    let result: BuildOf = hash === null ? { failed: "the file is not there" } : await file.buildOf(file.path, settings.versionWaitMs);
    if (this.barred) return;
    if ("failed" in result) this.#leave(result.failed);
    else if (result.build === version) this.#update = null;
    else {
      if (this.#update !== null) this.#update.build = result.build;
      this.#leave();
      // Another build is restarted onto only once it is known to start on this RPE's data: its config read, its migrations applied to a copy of the database.
      this.#enter("started");
      const why = await file.startsOn(file.path, settings.checkWaitMs);
      if (this.barred) return;
      this.#leave(why);
      if (why !== null) result = { failed: why };
    }
    this.#seen = { hash, result };
    if ("failed" in result) log.warn("RPE's app file on disk was replaced by one that does not start; RPE goes on running its build and does not restart onto it.", { running: version, why: result.failed });
    else if (result.build !== version) log.info("RPE's app file on disk is another build.", { running: version, disk: result.build });
  }

  async #prepare(file: AppFile, settings: UpdateSettings) {
    const ready = this.#ready;
    if (!ready || this.#blocked || !file.prepareSwap) return;
    if (!this.#reservation) throw new RouteError(409, "RPE is busy with maintenance.");
    const facts = { from: this.deps.version, to: ready.build, hash: ready.hash, keep: settings.keepCopies };
    // A simultaneous explicit press shares the same reservation and check.
    this.#preparing ??= file.prepareSwap(facts).finally(() => { this.#preparing = undefined; });
    await this.#preparing;
  }

  /** Closes the app and ends the process for its service to start it again; an installed copy first swaps the build checked into the copy's place, once the app has closed. The restart says it is an update, to the build asked for. */
  #swap(file: AppFile, copy: CopyUpdate | undefined): void {
    const ready = this.#ready;
    const to = ready?.build ?? this.status().disk ?? "";
    this.deps.log.info("RPE restarts on the new build.", { running: this.deps.version, build: to });
    if (copy === undefined || ready === null) file.restart(undefined, { why: "update", to });
    else
      file.restart(
        async () => {
          const settings = await file.settings();
          await copy.swapIn(this.deps.version, ready.build, settings.keepCopies, ready.hash);
        },
        { why: "update", to },
      );
  }

  /** Waits until no turn or job runs (at once where `now`), then restarts; a file read again first, and given up where it is the running build again, or does not start. */
  async #waitThenRestart(file: AppFile, copy: CopyUpdate | undefined, now: boolean, asked = now): Promise<void> {
    if (this.#waiting || this.barred) return;
    this.#waiting = Promise.withResolvers<void>();
    this.#waitingForCopy = !!copy;
    try {
      for (;;) {
        const settings = await this.#whileOpen(() => file.settings());
        if (settings === null || this.barred) return;
        if (copy === undefined) {
          await this.#readFile(file, settings);
          if (this.barred) return;
          const disk = this.status().disk;
          if (disk === null || disk === this.deps.version) {
            this.#restart = "none";
            return;
          }
          if (this.#update !== null && this.#update.stages.at(-1)?.stage !== "restart") this.#enter("restart");
        } else if (this.#ready === null) {
          this.#restart = "none";
          return;
        }
        if (!asked && !settings.restart) {
          this.#restart = "off";
          return;
        }
        const service = await this.#whileOpen(() => file.service());
        if (this.barred) return;
        if (!service) {
          this.#restart = "by hand";
          return;
        }
        if (copy && file.prepareSwap) {
          await this.#whileOpen(() => this.#prepare(file, settings));
          if (this.barred) return;
        }
        if (now) {
          this.#restart = "restarting";
          this.#swap(file, copy);
          return;
        }
        if (await this.#decide(() => this.#swap(file, copy))) return;
        await this.#whileOpen(() => file.sleep(settings.lookEveryMs));
        if (this.barred) return;
      }
    } finally {
      this.#waiting.resolve();
      this.#waitingForCopy = false;
      this.#waiting = null;
      this.#release();
    }
  }

  /** How this process runs: as its service (its unit's name), or by hand; and what the unit's pre-start step did when a swapped-in build did not come up, in words, if it did. */
  async runs(): Promise<{ service: boolean; unit: string | null; fellBack: string | null }> {
    const { file } = this.deps;
    const service = file !== null && (await file.service());
    return { service, unit: service ? ((await file?.unit?.()) ?? null) : null, fellBack: this.#fellBack };
  }

  /**
   * A restart onto the same files, for values that hold only at a restart: once no turn and no job runs, as "Update now" restarts. Run by
   * hand, it cannot, and says so; while one is waiting or under way it is not asked twice.
   */
  async restartHere(extension = false): Promise<BuildsStatus> {
    if (this.barred) return this.status();
    const { file, log } = this.deps;
    const service = file && await file.service();
    if (this.barred || this.maintenance || this.#checking) return this.status();
    if (!file || !service) {
      this.#restart = "by hand";
      return this.status();
    }
    if (!(await this.#reserve(file))) throw new RouteError(409, "RPE is busy with maintenance.");
    if (extension && this.deps.data) {
      const root = operationRoot(this.deps.data);
      try {
        // A stale drawer or missing browser pin cannot downgrade an enrolled
        // installation to the ordinary extension restart.
        if (await readText(join(root, "allowed.json")) !== null || await readText(join(root, "revoked.json")) !== null) throw new Error();
      } catch {
        this.#release();
        throw new RouteError(409, "Use runtime recovery for this installation.");
      }
    }
    if (this.barred) {
      this.#release();
      return this.status();
    }
    this.#restart = "waiting";
    void this.#waitIdle(file).catch((error: unknown) => {
      this.#restart = "none";
      this.#release();
      log.error("RPE's restart asked from a page failed; it goes on running", { error: error instanceof Error ? error.message : String(error) });
    });
    return this.status();
  }

  /** Waits until no turn or job runs, then restarts onto the same files. */
  async #waitIdle(file: AppFile): Promise<void> {
    if (this.#waiting || this.barred) return;
    this.#waiting = Promise.withResolvers<void>();
    try {
      for (;;) {
        if (await this.#decide(() => {
          this.deps.log.info("RPE restarts, as it was asked from a page.", { running: this.deps.version });
          file.restart(undefined, { why: "restart" });
        })) return;
        const settings = await this.#whileOpen(() => file.settings());
        if (settings === null) return;
        await this.#whileOpen(() => file.sleep(settings.lookEveryMs));
        if (this.barred) return;
        const service = await this.#whileOpen(() => file.service());
        if (this.barred) return;
        if (!service) {
          this.#restart = "by hand";
          return;
        }
      }
    } finally {
      this.#waiting.resolve();
      this.#waiting = null;
      this.#release();
    }
  }
}

/** What a restart onto the same files says of itself where it is asked for: that RPE is restarting and its page is back in a few seconds, or that nothing would start RPE again. */
function restarting(state: BuildsStatus["restart"]): string {
  switch (state) {
    case "waiting":
      return " RPE is restarting: it waits until no turn or job is running, and this page is back a few seconds after.";
    case "restarting":
      return " RPE is restarting now; this page is back in a few seconds.";
    case "by hand":
      return " RPE was started by hand, so nothing would start it again: it did not restart. Stop it, and start it again.";
    default:
      return "";
  }
}

/** The builds in a sentence or two, as `rpe status` prints them and a page shows them; `extras` are what an installed copy adds. */
function wordsOf(s: Omit<BuildsStatus, "words" | "update">, copy: boolean, extras: readonly string[] = []): string {
  const more = extras.length === 0 ? "" : ` ${extras.join(" ")}`;
  const extension = s.extension === null ? "the extension has not said its build yet" : `the extension is build ${s.extension}`;
  if (s.broken !== null) return `RPE runs build ${s.running}. ${copy ? `A new app file was not taken (${s.broken})` : `Its app file on disk was replaced by one that does not start (${s.broken})`}, so RPE goes on running build ${s.running}; ${extension}.${more}`;
  if (s.disk === null) return `RPE runs build ${s.running}, from no single app file; ${extension}.${restarting(s.restart)}${more}`;
  if (s.disk === s.running) return `${s.agree ? `RPE runs build ${s.running}, the build of its app file on disk${s.extension === null ? `; ${extension}` : " and of the extension"}.` : `RPE runs build ${s.running}, the build of its app file on disk; ${extension}.`}${restarting(s.restart)}${more}`;
  const head = `RPE runs build ${s.running}; its app file on disk is build ${s.disk}; ${extension}.`;
  switch (s.restart) {
    case "waiting":
      return `${head} RPE restarts on build ${s.disk} once no turn or job is running.${more}`;
    case "restarting":
      return `${head} RPE is restarting on build ${s.disk}.${more}`;
    case "off":
      return `${head} A restart is needed to run build ${s.disk}: RPE does not restart by itself while update.restart is off. Choose "Update now", or restart RPE's service.${more}`;
    case "by hand":
      return `${head} A restart is needed to run build ${s.disk}: RPE was started by hand, so nothing would start it again. Stop it, and start it again.${more}`;
    case "none":
      return `${head} A restart is needed to run build ${s.disk}.${more}`;
  }
}

// The switch for anything that runs a command or calls out (plan §16): hooks, rule commands, command
// tools, an MCP server started by a command, and the address an HTTP tool or an MCP server calls.
// Each is listed by its name and by exactly what it runs or calls. A definition RPE has not seen
// before is listed as waiting, and only `rpe allow` and `rpe deny` on the server switch one on or
// off. A switch holds the definition the user was shown: when what a name runs changes, the new
// definition waits again, so whoever can edit a file still cannot change what an allowed name runs.
//
// No API route can switch anything. The server's own connection is guarded so that it can only add
// a definition as waiting, never switch one, change one or take one away; the command line opens a
// connection of its own, which carries no guard.
//
// The registry is each user's own: a thing on for one user is not on for another of the same kind, name
// and target. RPH asks it through its `switches` port (`Switches.state`) before anything runs a command
// or calls out, and before a provider key goes to a connection whose place changed; a thing it has not
// seen for that user is listed as waiting at that moment.

import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Switchable, SwitchesPort } from "rp-harness/contract";
import { LIMIT_DEFAULTS } from "./config";
import type { WriteQueue } from "./database";

export type SwitchState = "waiting" | "on" | "off";

export interface SwitchEntry {
  /** The user whose own it is. */
  user: string;
  name: string;
  /** What sort of thing it is, in the words of the area that lists it (a hook, an MCP server, …). */
  kind: string;
  /** Exactly what it runs or calls, as the user approves it. */
  what: string;
  state: SwitchState;
  /** When this definition was first listed. */
  listed: number;
  /** When the command line last switched it; null if never. */
  changed: number | null;
}

const GUARD_WORDS = "Only the command line on the server (rpe allow, rpe deny) changes a switch.";

/**
 * Holds the server's connection to adding definitions as waiting. Run once on it, after the
 * migrations and before anything else uses it. The triggers are the connection's own (TEMP), so no
 * other connection to the file is held by them. They give way only inside `asCommand`, which the
 * server's command routes alone call: the command line's own switching, made by the one writer.
 */
export function guardSwitches(db: Database): void {
  // A REPLACE takes the old row away without firing its delete trigger unless triggers recurse.
  db.run("PRAGMA recursive_triggers = ON");
  db.run("CREATE TEMP TABLE IF NOT EXISTS switch_command (held INTEGER)");
  const unlessCommand = "NOT EXISTS (SELECT 1 FROM temp.switch_command)";
  db.run(`CREATE TEMP TRIGGER switch_added_waiting BEFORE INSERT ON main.switch WHEN NEW.state <> 'waiting' AND ${unlessCommand} BEGIN SELECT RAISE(ABORT, '${GUARD_WORDS}'); END`);
  db.run(`CREATE TEMP TRIGGER switch_kept BEFORE UPDATE ON main.switch WHEN ${unlessCommand} BEGIN SELECT RAISE(ABORT, '${GUARD_WORDS}'); END`);
  db.run(`CREATE TEMP TRIGGER switch_not_removed BEFORE DELETE ON main.switch WHEN ${unlessCommand} BEGIN SELECT RAISE(ABORT, '${GUARD_WORDS}'); END`);
}

/**
 * Runs `change` as the server's own command line: the guard of `guardSwitches` does not hold for it.
 * Inside a write of the queue; on a connection that is not guarded it changes nothing.
 */
export function asCommand<T>(db: Database, change: () => T): T {
  db.run("CREATE TEMP TABLE IF NOT EXISTS switch_command (held INTEGER)");
  db.run("INSERT INTO temp.switch_command (held) VALUES (1)");
  try {
    return change();
  } finally {
    db.run("DELETE FROM temp.switch_command");
  }
}

/** What keys a definition besides its name: the hash of its kind and what it runs or calls. */
export function switchDigest(kind: string, what: string): string {
  return createHash("sha256").update(`${kind}\n${what}`).digest("hex");
}

/**
 * What the files name now, as the last look at them found it (`switches-listing.ts`): each thing by its kind and name, for the user this
 * RPE belongs to. A thing whose file is gone, or no longer names it, is not here.
 */
export interface NamedNow {
  user: string;
  names: ReadonlySet<string>;
}

/** How a thing is told apart in what the files name: its kind and its name. */
export function namedKey(kind: string, name: string): string {
  return `${kind}\n${name}`;
}

/**
 * Whether a thing is listed: what a file names must be named by one now, so a thing whose file is gone is left out of the list (its switch is
 * kept, and is there again when a file names it again); a connection's address is no file's to name, and another user's things are not judged
 * by this RPE's files. Where the files were not looked at (`named` null), everything the registry holds is listed.
 */
export function isNamed(row: Pick<SwitchEntry, "user" | "kind" | "name">, named: NamedNow | null): boolean {
  return named === null || row.user !== named.user || row.kind === "connection" || row.kind === "code-mode" || row.kind === "mcp-sign-in" || named.names.has(namedKey(row.kind, row.name));
}

/** How two listed rows are kept apart: a server's sign-in origins (`mcp-sign-in`) stand beside the server itself and beside each other. */
function listedKey(row: Pick<SwitchEntry, "kind" | "name" | "what">): string {
  return row.kind === "mcp-sign-in" ? `${row.kind}\n${row.name}\n${row.what}` : `${row.kind}\n${row.name}`;
}

/** Each name's newest definition listed for `user`, by name, those the files name now (every one where `named` is null). */
export function listSwitches(db: Database, user: string, named: NamedNow | null = null): SwitchEntry[] {
  const newest = new Map<string, SwitchEntry>();
  for (const row of db.query<SwitchEntry, [string]>("SELECT user, name, kind, what, state, listed, changed FROM switch WHERE user = ? ORDER BY name, listed, rowid").all(user)) newest.set(listedKey(row), row);
  return [...newest.values()].filter((row) => isNamed(row, named));
}

/** Each user's own: every name's newest definition for each user the registry lists a thing for, by user and name, those the files name now (every one where `named` is null). */
export function listAllSwitches(db: Database, named: NamedNow | null = null): SwitchEntry[] {
  const newest = new Map<string, SwitchEntry>();
  for (const row of db.query<SwitchEntry, []>("SELECT user, name, kind, what, state, listed, changed FROM switch ORDER BY user, name, listed, rowid").all()) newest.set(JSON.stringify([row.user, listedKey(row)]), row);
  return [...newest.values()].filter((row) => isNamed(row, named));
}

/**
 * The command line's switch: sets every current definition listed for `user` under `name` on or off
 * (a server's `mcp-server` and each of its `mcp-sign-in` origins share one name) and returns the row
 * that moved (or the newest one); null when nothing of that name is listed for him (a thing the
 * files no longer name is not listed). For the command line's own connection: on the server's, the
 * guard refuses it.
 */
export function setSwitch(db: Database, user: string, name: string, state: "on" | "off", now: number, named: NamedNow | null = null): SwitchEntry | null {
  const newest = new Map<string, SwitchEntry & { id: number }>();
  for (const row of db.query<SwitchEntry & { id: number }, [string, string]>("SELECT rowid AS id, user, name, kind, what, state, listed, changed FROM switch WHERE user = ? AND name = ? ORDER BY listed, rowid").all(user, name)) {
    newest.set(listedKey(row), row);
  }
  const active = [...newest.values()].filter((row) => isNamed(row, named));
  if (active.length === 0) return null;
  for (const row of active) db.run("UPDATE switch SET state = ?, changed = ? WHERE rowid = ?", [state, now, row.id]);
  const picked = active.findLast((row) => row.state !== state) ?? active.at(-1)!;
  const { id: _id, ...entry } = picked;
  return { ...entry, state, changed: now };
}

/**
 * The server's side: RPH's `switches` port, backed by the registry, and what is listed for the user this
 * RPE belongs to. `nameLength` is the longest name it takes (`switches.maxNameChars`).
 */
export class Switches implements SwitchesPort {
  constructor(
    private readonly db: Database,
    private readonly writes: WriteQueue,
    private readonly now: () => number,
    private readonly user: string,
    private readonly nameLength: number = LIMIT_DEFAULTS.switches.nameLength,
  ) {}

  /** What is listed for the user this RPE belongs to: every thing the registry holds, or with `named` those the files name now. */
  list(named: NamedNow | null = null): SwitchEntry[] {
    return listSwitches(this.db, this.user, named);
  }

  /**
   * Where `thing` stands for `user`: on, off, or waiting. A definition seen for the first time for that
   * user is listed as waiting, for `rpe allow`; what is on for another user is not on for this one.
   */
  async state(user: string, thing: Switchable): Promise<SwitchState> {
    const { name, kind, target: what } = thing;
    if (name.trim() === "" || name.length > this.nameLength || /[\u0000-\u001f]/.test(name)) throw new Error(`A switch's name is one line of text of at most ${this.nameLength} characters (the setting switches.maxNameChars).`);
    if (kind.trim() === "") throw new Error(`Say what sort of thing ${name} is.`);
    const digest = switchDigest(kind, what);
    const row = this.db.query<{ state: SwitchState }, [string, string, string]>("SELECT state FROM switch WHERE user = ? AND name = ? AND digest = ?").get(user, name, digest);
    if (row !== null) return row.state;
    await this.writes.run((db) => db.run("INSERT OR IGNORE INTO switch (user, name, digest, kind, what, state, listed) VALUES (?, ?, ?, ?, ?, 'waiting', ?)", [user, name, digest, kind, what, this.now()]), `listing ${name} as waiting`);
    return "waiting";
  }
}

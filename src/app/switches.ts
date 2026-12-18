// The switch for anything that runs a command or calls out (plan §16), on PostgreSQL.
// No API route can switch anything: a PostgreSQL trigger holds the `"switch"` table to inserting
// `'waiting'` rows unless the current transaction explicitly enters `asCommand` (which sets the
// transaction-local GUC `rpe.switch_command = '1'`). Only the owner's command routes and CLI call
// `asCommand`.

import { createHash } from "node:crypto";
import type { PgDb, PgQueryable } from "../store/postgres";
import type { Switchable, SwitchesPort } from "./host-contracts";
import { LIMIT_DEFAULTS } from "./config";
import type { WriteQueue } from "./database";

export type SwitchState = "waiting" | "on" | "off";

export interface SwitchEntry {
  /** The user whose own it is. */
  user: string;
  name: string;
  /** What sort of thing it is (a hook, an MCP server, …). */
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
 * Installs the PostgreSQL trigger guarding `"switch"` so no code path can insert a non-waiting
 * switch, update a switch, or delete a switch unless inside `asCommand(tx, ...)`.
 */
export async function guardSwitches(db: PgQueryable): Promise<void> {
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.rpe_guard_switch() RETURNS TRIGGER
    LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('rpe.switch_command', true) = '1' THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;
      IF TG_OP = 'INSERT' AND NEW.state = 'waiting' THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION '${GUARD_WORDS}';
    END;
    $$;
    DROP TRIGGER IF EXISTS rpe_switch_guard ON "switch";
    CREATE TRIGGER rpe_switch_guard
      BEFORE INSERT OR UPDATE OR DELETE ON "switch"
      FOR EACH ROW EXECUTE FUNCTION public.rpe_guard_switch();
  `);
}

/**
 * Runs `change` as the server's own command line inside a transaction: sets transaction-local
 * `rpe.switch_command = '1'` so `rpe_switch_guard` allows state changes for this call alone.
 */
export async function asCommand<T>(db: PgQueryable, change: (tx: PgQueryable) => Promise<T> | T): Promise<T> {
  return await db.tx(async (tx) => {
    await tx.get("SELECT set_config('rpe.switch_command', '1', true)");
    return await change(tx);
  });
}

/** What keys a definition besides its name: the hash of its kind and what it runs or calls. */
export function switchDigest(kind: string, what: string): string {
  return createHash("sha256").update(`${kind}\n${what}`).digest("hex");
}

export interface NamedNow {
  user: string;
  names: ReadonlySet<string>;
}

/** How a thing is told apart in what the files name: its kind and its name. */
export function namedKey(kind: string, name: string): string {
  return `${kind}\n${name}`;
}

export function isNamed(row: Pick<SwitchEntry, "user" | "kind" | "name">, named: NamedNow | null): boolean {
  return named === null || row.user !== named.user || row.kind === "connection" || row.kind === "code-mode" || row.kind === "mcp-sign-in" || named.names.has(namedKey(row.kind, row.name));
}

function listedKey(row: Pick<SwitchEntry, "kind" | "name" | "what">): string {
  return row.kind === "mcp-sign-in" ? `${row.kind}\n${row.name}\n${row.what}` : `${row.kind}\n${row.name}`;
}

/** Each name's newest definition listed for `user`, by name. */
export async function listSwitches(db: PgQueryable, user: string, named: NamedNow | null = null): Promise<SwitchEntry[]> {
  const newest = new Map<string, SwitchEntry>();
  const rows = await db.all<SwitchEntry>(
    'SELECT "user", name, kind, what, state, listed, changed FROM "switch" WHERE "user" = $1 ORDER BY name ASC, listed ASC, digest ASC',
    [user],
  );
  for (const row of rows) newest.set(listedKey(row), row);
  return [...newest.values()].filter((row) => isNamed(row, named));
}

/** Every name's newest definition for each user the registry lists a thing for. */
export async function listAllSwitches(db: PgQueryable, named: NamedNow | null = null): Promise<SwitchEntry[]> {
  const newest = new Map<string, SwitchEntry>();
  const rows = await db.all<SwitchEntry>(
    'SELECT "user", name, kind, what, state, listed, changed FROM "switch" ORDER BY "user" ASC, name ASC, listed ASC, digest ASC',
  );
  for (const row of rows) newest.set(JSON.stringify([row.user, listedKey(row)]), row);
  return [...newest.values()].filter((row) => isNamed(row, named));
}

/** Sets every current definition listed for `user` under `name` on or off; returns the moved row or null. */
export async function setSwitch(
  db: PgQueryable,
  user: string,
  name: string,
  state: "on" | "off",
  now: number,
  named: NamedNow | null = null,
): Promise<SwitchEntry | null> {
  const newest = new Map<string, SwitchEntry & { digest: string }>();
  const rows = await db.all<SwitchEntry & { digest: string }>(
    'SELECT "user", name, digest, kind, what, state, listed, changed FROM "switch" WHERE "user" = $1 AND name = $2 ORDER BY listed ASC, digest ASC',
    [user, name],
  );
  for (const row of rows) newest.set(listedKey(row), row);
  const active = [...newest.values()].filter((row) => isNamed(row, named));
  if (active.length === 0) return null;
  for (const row of active) {
    await db.run(
      'UPDATE "switch" SET state = $1, changed = $2 WHERE "user" = $3 AND name = $4 AND digest = $5',
      [state, now, row.user, row.name, row.digest],
    );
  }
  const picked = active.findLast((row) => row.state !== state) ?? active.at(-1)!;
  const { digest: _digest, ...entry } = picked;
  return { ...entry, state, changed: now };
}

/** The server's side: RPH's `switches` port, backed by PostgreSQL. */
export class Switches implements SwitchesPort {
  constructor(
    private readonly db: PgDb,
    private readonly writes: WriteQueue,
    private readonly now: () => number,
    private readonly user: string,
    private readonly nameLength: number = LIMIT_DEFAULTS.switches.nameLength,
  ) {}

  list(named: NamedNow | null = null): Promise<SwitchEntry[]> {
    return listSwitches(this.db, this.user, named);
  }

  async state(user: string, thing: Switchable): Promise<SwitchState> {
    const { name, kind, target: what } = thing;
    if (name.trim() === "" || name.length > this.nameLength || /[\u0000-\u001f]/.test(name)) {
      throw new Error(`A switch's name is one line of text of at most ${this.nameLength} characters (the setting switches.maxNameChars).`);
    }
    if (kind.trim() === "") throw new Error(`Say what sort of thing ${name} is.`);
    const digest = switchDigest(kind, what);
    const row = await this.db.get<{ state: SwitchState }>(
      'SELECT state FROM "switch" WHERE "user" = $1 AND name = $2 AND digest = $3',
      [user, name, digest],
    );
    if (row !== null) return row.state;
    await this.writes.run(
      (tx) => tx.run(
        'INSERT INTO "switch" ("user", name, digest, kind, what, state, listed) VALUES ($1, $2, $3, $4, $5, \'waiting\', $6) ON CONFLICT ("user", name, digest) DO NOTHING',
        [user, name, digest, kind, what, this.now()],
      ),
      `listing ${name} as waiting`,
    );
    return "waiting";
  }
}

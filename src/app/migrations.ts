// RPE's PostgreSQL schema & migration runner (plan §4.6, Appendix B, 4.1.1.3 W2).
// Ensures the canonical 11-area PostgreSQL schema is present, enforces forward-only version
// tracking per area in `migration` / `meta` (refusing downgrades when a database was migrated by a
// newer build), and runs any incremental PostgreSQL migrations in transactions.

import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Log } from "rp-harness/contracts";
import { ensureRpePostgresSchema, type PgDb, type PgQueryable, type PgTx } from "../store/postgres";
import { NO_OWNER } from "./auth";

/** The areas that bring tables, in the order their migrations run. */
export const MIGRATION_AREAS = ["app", "store", "cast", "story", "lore", "prompt", "files", "harness", "retention", "migrate", "build"] as const;
export type MigrationArea = (typeof MIGRATION_AREAS)[number];

/**
 * One versioned step of an area's schema metadata or incremental PostgreSQL migration.
 * `version` orders an area's steps and is never reused; `pgSql` / `pgUp` run on PostgreSQL when
 * adding future post-4.1.1.3 schema steps, while historical SQLite-era steps are satisfied by
 * `ensureRpePostgresSchema`.
 */
export type Migration = {
  readonly version: number;
  readonly name?: string;
  readonly sql?: string;
  readonly pgSql?: string;
  readonly up?: (db: PgTx, user: string) => Promise<void> | void;
  readonly pgUp?: (db: PgTx, user: string) => Promise<void> | void;
};

export class MigrationError extends Error {
  override name = "MigrationError";
}

/** Every area's migrations, gathered before the database is opened. */
export class Migrations {
  private readonly byArea = new Map<MigrationArea, readonly Migration[]>();

  add(area: MigrationArea, migrations: readonly Migration[]): void {
    if (!MIGRATION_AREAS.includes(area)) {
      throw new MigrationError(`"${area}" is not an area with tables: the areas are ${MIGRATION_AREAS.join(", ")}.`);
    }
    if (this.byArea.has(area)) {
      throw new MigrationError(`The ${area} area's migrations were given twice.`);
    }
    const seen = new Set<number>();
    for (const m of migrations) {
      if (!Number.isInteger(m.version) || m.version < 1) {
        throw new MigrationError(`A ${area} migration's version must be a whole number from 1: ${String(m.version)}.`);
      }
      if (seen.has(m.version)) {
        throw new MigrationError(`The ${area} area has two migrations numbered ${m.version}.`);
      }
      seen.add(m.version);
    }
    this.byArea.set(area, [...migrations].sort((a, b) => a.version - b.version));
  }

  ordered(): { area: MigrationArea; migration: Migration }[] {
    return MIGRATION_AREAS.flatMap((area) => (this.byArea.get(area) ?? []).map((migration) => ({ area, migration })));
  }

  areas(): MigrationArea[] {
    return MIGRATION_AREAS.filter((area) => this.byArea.has(area));
  }
}

export interface Applied {
  area: MigrationArea;
  version: number;
  name: string | null;
}

export interface MigrationOutcome {
  /** What ran this time, in order. */
  applied: Applied[];
  /** Legacy copy path (always null on PostgreSQL; snapshots use pg_dump / non-destructive SQLite import). */
  backup: string | null;
}

export interface MigrateOptions {
  /** The user the database belongs to, as the install named him; null or empty refuses before writing. */
  user: string | null;
  /** This build's version. */
  version: string;
  /** Backup folder (unused on PostgreSQL; retained in signature for call-site clarity). */
  backups: string | null;
  now: () => number;
}

/** The start of every legacy pre-migration copy's name, and its UTC stamp. */
export const COPY_PREFIX = "rpe-before-";
export const STAMP = /(\d{8}T\d{6}Z)\.[a-z]+$/;

/** When a backup's name says it was made (epoch milliseconds); null for a name with no stamp. */
export function stampOf(name: string): number | null {
  const stamp = STAMP.exec(name)?.[1];
  if (stamp === undefined) return null;
  const at = Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`);
  return Number.isNaN(at) ? null : at;
}

/** Keeps the `kept` newest legacy pre-migration copies and removes older ones. */
export async function pruneCopies(backups: string, kept: number, log: Log): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(backups);
  } catch {
    return [];
  }
  const copies = names.filter((name) => name.startsWith(COPY_PREFIX) && name.endsWith(".db")).sort((a, b) => (stampOf(b) ?? 0) - (stampOf(a) ?? 0));
  const removed: string[] = [];
  for (const name of copies.slice(kept)) {
    await rm(join(backups, name), { force: true });
    removed.push(name);
    log.info("a copy of the database taken before an earlier version's migrations was removed, past the copies the setting keeps", { copy: name, kept });
  }
  return removed;
}

/** What migration versions have been recorded in PostgreSQL, by area. */
export async function appliedMigrations(db: PgQueryable): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  const has = await db.get<{ ok: number }>(
    "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'migration'",
  );
  if (!has) return out;
  const rows = await db.all<{ area: string; version: number }>("SELECT area, version FROM migration");
  for (const row of rows) {
    let versions = out.get(row.area);
    if (versions === undefined) out.set(row.area, (versions = new Set()));
    versions.add(row.version);
  }
  return out;
}

/**
 * Ensures the canonical 11-area PostgreSQL schema exists, validates that the database was not
 * brought further by a newer build, applies any incremental PostgreSQL steps (`pgSql`/`pgUp`),
 * and records every version in `migration`.
 */
export async function migrate(db: PgDb, migrations: Migrations, options: MigrateOptions): Promise<MigrationOutcome> {
  const user = options.user;
  if (user === null || user === "") throw new MigrationError(NO_OWNER);

  await ensureRpePostgresSchema(db);
  const applied = await appliedMigrations(db);

  for (const area of migrations.areas()) {
    const ran = applied.get(area);
    if (ran === undefined || ran.size === 0) continue;
    const known = migrations.ordered().filter((m) => m.area === area);
    const newest = Math.max(...ran);
    const knownNewest = Math.max(0, ...known.map((m) => m.migration.version));
    if (newest > knownNewest) {
      throw new MigrationError(`This database was brought up by a newer RPE (its ${area} tables are at ${newest}; this build knows up to ${knownNewest}). Run that RPE, or restore a copy made before it.`);
    }
    const below = known.find((m) => !ran.has(m.migration.version) && m.migration.version < newest);
    if (below !== undefined) {
      throw new MigrationError(`The ${area} migration ${below.migration.version} is numbered below one that has already run (${newest}): give it a number above ${newest}.`);
    }
  }

  const pending = migrations.ordered().filter((m) => !(applied.get(m.area)?.has(m.migration.version) ?? false));
  const ran: Applied[] = [];

  for (const { area, migration } of pending) {
    try {
      await db.tx(async (tx) => {
        if (migration.pgSql !== undefined) {
          await tx.exec(migration.pgSql);
        } else if (migration.pgUp !== undefined) {
          await migration.pgUp(tx, user);
        }
        await tx.run(
          'INSERT INTO migration ("user", area, version, name, build, at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", area, version) DO NOTHING',
          [user, area, migration.version, migration.name ?? null, options.version, options.now()],
        );
      }, { lockKey: `rpe:migration:${area}` });
      ran.push({ area, version: migration.version, name: migration.name ?? null });
    } catch (error) {
      throw new MigrationError(`The ${area} migration ${migration.version}${migration.name ? ` (${migration.name})` : ""} failed and was undone, so the database is as it was before it, and nothing after it ran: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await db.run(
    'INSERT INTO meta ("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO UPDATE SET value = EXCLUDED.value',
    [user, "build", options.version],
  );

  return { applied: ran, backup: null };
}

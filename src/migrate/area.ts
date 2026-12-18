// The migration's registration with the application (plan §4.1): its tables, its setting and its page's routes, with the
// page's rehearsals held in memory for as long as RPE runs, and the presses of what waits on him.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Area } from "../app";
import { createRegistry } from "../engine/registry-impl";
import { ALL_PACKS } from "../packs/index";
import { rehearsal } from "./migrate";
import { importSqliteRpeToPostgres } from "./postgres";
import { Rehearsals } from "./rehearse-job";
import { type MigrationActs, migrationActs, type MigrationReads, migrationReads, migrateRoutes, type MigratePresses, type MigrateRoutesDeps } from "./routes";
import { MIGRATE_SETTINGS } from "./setting-list";
import { MIGRATE_TABLES } from "./tables";

/**
 * What the migration takes from the composition: the extension's identifier, which the Migration page names; the file tree's
 * writer as him at the global level (`OwnFiles.writeAsUser`, which the migration may not import), which one press uses to switch
 * an attached file on: `text` written at `path` below the global level, the path written answered; the folders agents, skills and
 * prompts are read from at a level of the tree (`GLOBAL_FOLDERS`); and RPE's store, where his answer to a paused chat lands the
 * held turns' changes.
 */
export type MigrateTakes = Pick<MigrateRoutesDeps, "identifier"> & Pick<MigratePresses, "writeAsUser" | "store" | "folders">;

export function migrateArea(takes: MigrateTakes): Area {
  let pressed: MigrationActs | null = null;
  let read: MigrationReads | null = null;
  return {
    name: "migrate",
    tables: [{ area: "migrate", migrations: MIGRATE_TABLES }],
    settings: MIGRATE_SETTINGS,
    fills: {
      // What the page's presses do, as the Assistant's tools of the migration call them: the same functions the routes use.
      assistant: {
        migrationActs: () => {
          if (pressed === null) throw new Error("The migration's routes are not made yet.");
          return pressed;
        },
        migrationReads: () => {
          if (read === null) throw new Error("The migration's routes are not made yet.");
          return read;
        },
      },
    },
    mount: async (at) => {
      // Non-destructive one-way first-boot import from legacy `rpe.db` into PostgreSQL (idempotent; skips in <10ms on restarts).
      const sqlitePath = join(at.paths.root, "rpe.db");
      if (existsSync(sqlitePath)) {
        const imported = await importSqliteRpeToPostgres({ sqlitePath, db: at.db, now: at.now });
        if (!imported.skipped) {
          at.log.info("imported legacy rpe.db into PostgreSQL without modifying the source file", {
            sourcePath: imported.sourcePath,
            totalRows: imported.totalRows,
            elapsedMs: imported.elapsedMs,
            canonicalizedCharacters: imported.canonicalizedCharacters,
            autoTitledSessions: imported.autoTitledSessions,
            warnings: imported.warnings.length,
          });
        }
      }
      // A rehearsal from the page reads today's data and RPE's database through the running RPE's own connection, and writes nothing.
      const rehearsals = new Rehearsals((sources) => rehearsal(sources, { data: at.paths.root, db: at.db, owner: at.config.lumiverse.user, now: () => new Date(at.now()) }), at.now);
      const registry = createRegistry(ALL_PACKS);
      const routes: MigrateRoutesDeps = {
        db: at.db,
        identifier: takes.identifier,
        paths: at.paths,
        config: at.config,
        rehearsals,
        presses: {
          now: at.now,
          write: (work, label) => at.writes.run((tx) => work(tx), label),
          registry,
          ...(takes.store === undefined ? {} : { store: takes.store }),
          ...(takes.writeAsUser === undefined ? {} : { writeAsUser: takes.writeAsUser }),
          ...(takes.folders === undefined ? {} : { folders: takes.folders }),
        },
      };
      pressed = migrationActs(routes);
      read = migrationReads(routes);
      at.routes.add("migration", migrateRoutes(routes));
    },
  };
}

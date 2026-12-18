// The PostgreSQL database as a command of `rpe` meets it (plan 4.1.1.3 W2).

import { NO_OWNER } from "../auth";
import type { AppConfig, DataPaths } from "../config";
import { migrate, Migrations } from "../migrations";
import { openRpePostgres, type RpePostgresRuntime } from "../postgres";
import { APP_MIGRATIONS } from "../schema";

/** Opens RPE's PostgreSQL runtime for a standalone CLI command, bringing up the app's schema when missing. */
export async function commandLineDatabase(
  paths: DataPaths,
  config: AppConfig,
  version: string,
  now: () => number,
): Promise<RpePostgresRuntime> {
  const user = config.lumiverse.user;
  if (user === null) throw new Error(NO_OWNER);
  const pg = await openRpePostgres({ dataDir: paths.root });
  try {
    const migrations = new Migrations();
    migrations.add("app", APP_MIGRATIONS);
    await migrate(pg.db, migrations, { user, version, backups: paths.backups, now });
  } catch (error) {
    await pg.close();
    throw error;
  }
  return pg;
}

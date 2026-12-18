// The tidy that runs by itself (item 10): where he switched `storage.tidy.auto` on, after a turn's reply has
// landed and once `storage.tidy.everyHours` have passed since its last run, the tree is tidied exactly as
// Tidy now on the Storage page would (`planPrune` with `tidy`: every kind by its own setting, never a chat
// with a turn going on), with no token, since nobody is asked. What it took is logged and kept, by kind, for
// the Storage page; the chats it took from are measured again at their next read. Off as shipped, and every
// setting it follows keeps all as shipped, so nothing is removed by itself unless he set both.

import type { Log } from "rp-harness/contracts";
import { type PruneDeps, type PruneItem, planPrune } from "./prune";
import { keepSettingsOf } from "./settings";

/** What one kind of place the tidy took: how many places, files and bytes. */
export interface TidyTook {
  kind: PruneItem["kind"];
  places: number;
  files: number;
  bytes: number;
}

/** The tidy's last run by itself: when, and what it took by kind (nothing, where nothing was due). */
export interface TidyRun {
  at: number;
  files: number;
  bytes: number;
  took: TidyTook[];
}

/** The user's last tidy by itself, as kept; null where it never ran. */
export async function lastTidy(db: PruneDeps["db"], user: string): Promise<TidyRun | null> {
  const row = await db.get<{ at: number; files: number; bytes: number; took: string }>(
    'SELECT at, files, bytes, took FROM tree_tidy WHERE "user" = $1',
    [user],
  );
  return row === null ? null : { at: row.at, files: row.files, bytes: row.bytes, took: JSON.parse(row.took) as TidyTook[] };
}

/** The places of a plan counted by kind, in the order the plan first names each. */
export function tookByKind(items: readonly PruneItem[]): TidyTook[] {
  const by = new Map<PruneItem["kind"], TidyTook>();
  for (const item of items) {
    const t = by.get(item.kind) ?? { kind: item.kind, places: 0, files: 0, bytes: 0 };
    t.places += 1;
    t.files += item.files;
    t.bytes += item.bytes;
    by.set(item.kind, t);
  }
  return [...by.values()];
}

export class Tidy {
  /** The users whose tidy is under way: a turn that ends meanwhile starts none beside it. */
  readonly #going = new Set<string>();

  constructor(private readonly deps: PruneDeps & { log: Log }) {}

  /**
   * A turn's reply has landed: the tree is tidied where his setting says so and its hours have passed. It never holds the turn back (the
   * turn does not wait for what this answers), and what fails is logged; the next turn's end tries again.
   */
  afterTurn(user: string): Promise<void> {
    if (this.#going.has(user)) return Promise.resolve();
    this.#going.add(user);
    return this.#run(user)
      .catch((error: unknown) => this.deps.log.warn("The tree's tidy by itself could not run; the next turn's end tries again.", { error: error instanceof Error ? error.message : String(error) }))
      .finally(() => this.#going.delete(user));
  }

  async #run(user: string): Promise<void> {
    const { tidy } = await keepSettingsOf({ files: this.deps.files, character: null, chat: null }, this.deps.log);
    if (!tidy.auto) return;
    const last = await lastTidy(this.deps.db, user);
    const now = this.deps.now();
    if (last !== null && now - last.at < tidy.everyHours * 3_600_000) return;
    const plan = await planPrune(this.deps, user, { what: "tidy" });
    if (plan.items.length > 0) await plan.take("tidy");
    const took = tookByKind(plan.items);
    await this.deps.writes.run(async (db) => {
      await db.run(
        'INSERT INTO tree_tidy ("user", at, files, bytes, took) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("user") DO UPDATE SET at = EXCLUDED.at, files = EXCLUDED.files, bytes = EXCLUDED.bytes, took = EXCLUDED.took',
        [user, now, plan.files, plan.bytes, JSON.stringify(took)],
      );
      // What the chats it took from take is measured again at their next read.
      for (const chat of plan.chats) await db.run('DELETE FROM tree_size WHERE "user" = $1 AND chat = $2', [user, chat]);
    }, "keeping what the tidy took");
    if (plan.items.length > 0) this.deps.log.info(`RPE tidied the files by itself: ${plan.items.length} places, ${plan.files} files, ${plan.bytes} bytes.`, { took: took.map((t) => `${t.kind}: ${t.places}`).join(", ") });
  }
}

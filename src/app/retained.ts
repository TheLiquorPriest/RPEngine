// Harness 35+ retained evidence & cleanup guards on PostgreSQL (plan 4.1.1.3 W2).
// Cleanup reads only producer-attested reverse indexes. Digest equality, user input and
// serialized bodies are never evidence of location.

import type { PgQueryable } from "../store/postgres";

const sources = [
  "evidence_revision", "evidence_head", "evidence_edge", "evidence_audience", "evidence_stale",
  "dependency", "delivery", "evidence_cut", "event_inbox", "effect_intent", "effect_receipt",
  "effect_member", "effect_reversal", "effect_fence", "effect_pin", "event_outbox", "event_ack",
];
const records = [...sources, "effect_refusal", "evidence_retention", "evidence_peer", "evidence_unplaced"];
const ALL_RETAINED_TABLES = [...records, "dependency_choice", "trace_projection"];

/** On PostgreSQL, the canonical 11-area schema ensures all retained tables exist. */
export async function retainedSchema(db: PgQueryable): Promise<"absent" | "partial" | "complete"> {
  const rows = await db.all<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [ALL_RETAINED_TABLES as unknown as never],
  ).catch(async () => {
    const placeholders = ALL_RETAINED_TABLES.map((_, i) => `$${i + 1}`).join(", ");
    return await db.all<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN (${placeholders})`,
      ALL_RETAINED_TABLES,
    );
  });
  if (rows.length === 0) return "absent";
  return rows.length === ALL_RETAINED_TABLES.length ? "complete" : "partial";
}

export async function placeDerived(
  db: PgQueryable,
  scope: { user: string; chat: string | undefined },
  destination: string,
  session: string,
  origin:
    | { table: "work_link"; row: number | bigint; interval: number | bigint; store: string; generation: string }
    | { table: "dependency_choice"; row: number | bigint; run: string },
): Promise<void> {
  const { user, chat } = scope;
  if (
    !db.inTransaction
    || removing(db, user)
    || !Object.hasOwn(scope, "chat")
    || !session
    || !(await db.get(
      'SELECT 1 FROM evidence_retention WHERE "user" = $1 AND origin = $2 AND kind = \'session\' AND item = $3 AND destination = $4',
      [user, chat ?? "", session, destination],
    ))
  ) {
    throw new Error("unavailable");
  }
  const clear = async (table: string, row: number | bigint) => {
    const res = await db.run(
      'DELETE FROM evidence_unplaced WHERE "user" = $1 AND source = $2 AND record = $3',
      [user, table, Number(row)],
    );
    if (res.changes !== 1) throw new Error("unavailable");
  };
  if (origin.table === "work_link") {
    if (!(await db.get(
      'SELECT 1 FROM evidence_peer WHERE "user" = $1 AND store = $2 AND generation = $3',
      [user, origin.store, origin.generation],
    ))) {
      throw new Error("unavailable");
    }
    await clear("work_interval", origin.interval);
  } else {
    if (!origin.run) throw new Error("unavailable");
    await db.run(
      'INSERT INTO evidence_retention ("user", destination, origin, kind, item) VALUES ($1, $2, $3, \'run\', $4) ON CONFLICT DO NOTHING',
      [user, destination, chat ?? "", origin.run],
    );
  }
  await clear(origin.table, origin.row);
}

export type SourceLocation = { chat: string | undefined } & (
  | { kind: "scope" | "notes" | "suggestions" | "files" }
  | { kind: "turn" | "session" | "job" | "run"; item: string }
);

export async function unplaced(db: PgQueryable, user: string): Promise<boolean> {
  if ((await retainedSchema(db)) !== "complete") return true;
  return !!(await db.get('SELECT 1 FROM evidence_unplaced WHERE "user" = $1 LIMIT 1', [user]));
}

const cleaning = new WeakMap<object, Map<string, number>>();

export function removing(db: PgQueryable, user: string): boolean {
  return !!cleaning.get(db)?.has(user);
}

export async function duringCleanup<T>(db: PgQueryable, user: string, remove: () => Promise<T>): Promise<T> {
  const users = cleaning.get(db) ?? new Map<string, number>();
  cleaning.set(db, users);
  users.set(user, (users.get(user) ?? 0) + 1);
  try {
    return await remove();
  } finally {
    const left = (users.get(user) ?? 1) - 1;
    if (left) users.set(user, left);
    else users.delete(user);
  }
}

export async function retainedSources(
  db: PgQueryable,
  user: string,
  chat: string | undefined,
  kind?: SourceLocation["kind"],
  item?: string,
): Promise<boolean> {
  const schema = await retainedSchema(db);
  if (schema !== "complete") return schema === "partial";
  if (await unplaced(db, user)) return true;
  const origin = chat ?? "";
  const prefix = 'SELECT 1 FROM evidence_retention WHERE "user" = $1 AND origin = $2';
  if (!kind) return !!(await db.get(`${prefix} LIMIT 1`, [user, origin]));
  if (await db.get(`${prefix} AND kind = 'scope' LIMIT 1`, [user, origin])) return true;
  if (item === undefined) return !!(await db.get(`${prefix} AND kind = $3 LIMIT 1`, [user, origin, kind]));
  return !!(await db.get(`${prefix} AND kind = $3 AND item = $4 LIMIT 1`, [user, origin, kind, item]));
}

export async function retainedLink(
  db: PgQueryable,
  user: string,
  kind: "session" | "job",
  id: string,
): Promise<boolean> {
  const schema = await retainedSchema(db);
  if (schema !== "complete") return schema === "partial";
  if (await unplaced(db, user)) return true;
  return !!(await db.get(
    'SELECT 1 FROM evidence_retention WHERE "user" = $1 AND kind = $2 AND item = $3 LIMIT 1',
    [user, kind, id],
  ));
}

export async function expiryFilter(
  db: PgQueryable,
  user: string,
  table: "job" | "call" | "agent_sent" | "turn_prompt" | "own_job",
): Promise<string> {
  const schema = await retainedSchema(db);
  if (schema === "absent") return "";
  if (schema === "partial" || (await unplaced(db, user))) return " AND FALSE";
  const where = `SELECT 1 FROM evidence_retention p WHERE p."user" = ${table}."user"`;
  if (table === "own_job") {
    return ` AND NOT EXISTS(${where} AND p.kind = 'session' AND p.item = own_job.session)
      AND NOT EXISTS(${where} AND p.kind = 'job' AND p.item = own_job.job)`;
  }
  const origin = `p.origin = COALESCE(${table}.chat, '')`;
  const scope = ` AND NOT EXISTS(${where} AND ${origin} AND p.kind = 'scope')`;
  const keep = (kind: string, column: string) =>
    ` AND NOT EXISTS(${where} AND ${origin} AND p.kind = '${kind}' AND p.item = ${table}.${column})`;
  if (table === "job") return scope + keep("job", "id") + keep("turn", "turn");
  if (table === "turn_prompt") return scope + keep("turn", "turn");
  return scope + keep("turn", "turn") + keep("run", "run") + keep("job", "job");
}

export async function retainedBackup(db: PgQueryable, owner: string | null): Promise<boolean> {
  const schema = await retainedSchema(db);
  if (schema === "partial") throw new Error("unavailable");
  if (schema === "absent") return false;
  let present = false;
  for (const table of ALL_RETAINED_TABLES) {
    const row = await db.get<{ mine: boolean; other: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM ${table} WHERE "user" = $1) AS mine,
              (EXISTS(SELECT 1 FROM ${table} WHERE "user" < $1) OR EXISTS(SELECT 1 FROM ${table} WHERE "user" > $1)) AS other`,
      [owner ?? ""],
    );
    if (!row || row.other || (row.mine && !owner)) throw new Error("forbidden");
    if (row.mine) present = true;
  }
  if (owner && (await unplaced(db, owner))) throw new Error("unavailable");
  if (present) {
    for (const table of ["meta", "tree_chat"]) {
      const has = await db.get(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
        [table],
      );
      if (!has) continue;
      if (await db.get(
        `SELECT 1 WHERE EXISTS(SELECT 1 FROM ${table} WHERE "user" < $1) OR EXISTS(SELECT 1 FROM ${table} WHERE "user" > $1)`,
        [owner ?? ""],
      )) {
        throw new Error("forbidden");
      }
    }
  }
  return present;
}

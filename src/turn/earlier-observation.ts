// A worker sees one independently selected file and one read transaction.
// Neither text nor comparison facts are written back into the store.
import { Database } from "bun:sqlite";
import { lstatSync, realpathSync } from "node:fs";
import { inspectEarlierTalk, type EarlierTalkCall, type EarlierTalkHold } from "rp-harness";
import { sessionDatabases } from "../tree/session-database";
import { kvStore } from "./kv";

export interface Observation {
  database: string;
  identity: string;
  files: string;
  selected: NonNullable<ReturnType<EarlierTalkHold["current"]>>;
}

export function identity(path: string) {
  try {
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (file?.isFile() && file.nlink === 1n && realpathSync.native(path) === path)
      return [file.dev, file.ino, file.birthtimeNs].join("/");
  } catch { return; }
}

export function location(db: Database, files: string) {
  return sessionDatabases({ files, folders(user, chat) {
    const row = db.query<{ character: string; folder: string }, [string, string]>(
      "SELECT character,folder FROM tree_chat WHERE user=? AND chat=? AND deleted IS NULL").get(user, chat);
    if (!row || [row.character, row.folder].some(part =>
      !part || part === "." || part === ".." || /[\\/\0]/.test(part) || !part.isWellFormed())) throw Error("unavailable");
    return { character: row.character, chat: row.folder };
  } });
}

function matches(db: Database, { user, chat }: Observation["selected"], fact: EarlierTalkCall) {
  const { run, agent, definition, call, model, connection, usage } = fact;
  return usage.calls === 1 && fact.stop === "stop" && !!db.query(
    `SELECT 1 FROM call INDEXED BY call_dedup
      WHERE user=? AND run=? AND agent=? AND n=? AND is_save=0
        AND chat IS ? AND turn IS NULL AND job IS NULL AND definition=? AND model=? AND connection=?
        AND stop='stop' AND error IS NULL AND cut_short=0 AND input=? AND cache_read=? AND cache_write=?
        AND output=? AND reasoning IS ? AND image_output=? AND estimated IS ? AND cost IS ? AND cost_known=1`
  ).get(user, run, agent, call, chat ?? null, definition, model, connection, usage.input, usage.cacheRead,
    usage.cacheWrite, usage.output, usage.reasoning ?? null, usage.imageOutput ?? 0,
    JSON.stringify(usage.estimated) ?? null, JSON.stringify(usage.cost) ?? null)
    && !db.query("SELECT 1 FROM call INDEXED BY call_dedup WHERE user=? AND run=? LIMIT 1 OFFSET 1").get(user, run);
}

export async function observe(input: Observation) {
  const { database, selected, files } = input;
  const current = () => identity(database) === input.identity ? selected : undefined;
  let db: Database | undefined;
  try {
    if (!current()) return;
    const from = db = new Database(database, { readonly: true });
    from.run("PRAGMA query_only=ON; PRAGMA busy_timeout=0; BEGIN");
    const facts: EarlierTalkCall[] = [];
    const store = kvStore(from, { async run() { throw Error("unavailable"); } });
    let left = selected.limits.bytes;
    store.get = async (scope, key) => {
      if (scope.user !== selected.user) throw Error("unavailable");
      const row = from.query<{ value: string | null; bytes: number }, [number, string, string]>(
        `SELECT CASE WHEN octet_length(value)<=? AND typeof(value)='text' THEN value END AS value,
          octet_length(value) AS bytes FROM kv WHERE user=? AND key=?`).get(left, scope.user, key);
      if (!row) return;
      if (row.value === null) throw Error("unavailable");
      left -= row.bytes;
      return JSON.parse(row.value);
    };
    const result = await inspectEarlierTalk({ store, durable: location(from, files) }, {
      current,
      accepts(fact) {
        if (!matches(from, selected, fact)) return false;
        facts.push(fact);
        return true;
      },
    }, new AbortController().signal);
    if (result === "unavailable" || !current() || !facts.length || facts.length !== result.exchanges.length ||
        !facts.every(fact => matches(from, selected, fact))) return;
    return { kind: result.kind, exchanges: result.exchanges };
  } catch {
    return;
  } finally {
    db?.close();
  }
}

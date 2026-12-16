// The ordinary turn ledger already records speech and reply parts. Keep a
// dense index for the player's table, without copying anyone's words into it.
// Nested windows and private messages never enter the public table index.
import type { Database } from "bun:sqlite";
import type { TraceRecord } from "rp-harness/contract";
import type { SceneEvent } from "../../shared/scene-events";
import { digest, sequence } from "../evidence/scope";
import { ceiling } from "./record";

export const tableFeed = "scene:table";
type Mark = { speech: number; actor: string } | {
  part: string; order: number; stage: "draft" | "release" | "correction" | "replacement"; actor: string | null; beat: string | null;
};

export function markScene(db: Database, record: TraceRecord, mark: Mark) {
  const { run, seq, scope: { user, chat, turn } } = record;
  if (!turn || !chat) return;
  const id = digest([chat, turn, run, seq]);
  const n = sequence((ceiling(db, user, turn, tableFeed) ?? 0) + 1);
  const inserted = db.run("INSERT OR IGNORE INTO turn_ledger_meta(user,turn,kind,key,value) VALUES(?,?,?,?,?)",
    [user, turn, tableFeed, "event:" + id, n]);
  if (!inserted.changes) return;
  const hash = digest([id, record.at, record.event]);
  db.run("INSERT INTO turn_ledger_meta(user,turn,kind,key,value,extra) VALUES(?,?,?,?,?,?)",
    [user, turn, tableFeed, "seq:" + n, JSON.stringify({ id, hash, mark }), digest([id, n, hash, mark])]);
  db.run("INSERT OR REPLACE INTO turn_ledger_meta(user,turn,kind,key,value) VALUES(?,?,?,'high',?)",
    [user, turn, tableFeed, n]);
}

export function eventAt(db: Database, user: string, turn: string, scene: string, node: string,
  space: string, generation: string, seq: string, bytes: number): SceneEvent | "missing" | "unreadable" | "oversize" {
  const row = db.query<{ value: string | null; extra: string }, [number, string, string, string, string]>(
    `SELECT CASE WHEN octet_length(value)<=? THEN value END AS value, extra
     FROM turn_ledger_meta WHERE user=? AND turn=? AND kind=? AND key=?`).get(bytes, user, turn, tableFeed, "seq:" + seq);
  if (!row) return "missing";
  if (row.value === null) return "oversize";
  try {
    const { id, hash, mark }: { id: string; hash: string; mark: Mark } = JSON.parse(row.value);
    if (row.extra !== digest([id, seq, hash, mark])) return "unreadable";
    const common = {
      id: digest([node, scene, id]), seq, scene, generation, take: null, trial: null, clock: null, actor: mark.actor,
      playedBy: null, voice: null, understudy: null, audience: null, respondsTo: null, parallelGroup: null,
      basis: [], sourceRef: { space, kind: "trace", id, rev: hash, digest: hash },
      changeRef: null, supersedes: null, roomRev: null,
    };
    if ("speech" in mark) {
      const line = db.query<{ name: string; text: string | null }, [number, string, string, number]>(
        `SELECT "to" AS name, CASE WHEN octet_length(text)<=? THEN text END AS text
         FROM turn_ledger_speech WHERE user=? AND turn=? AND seq=? AND is_window=1`).get(bytes, user, turn, mark.speech);
      if (!line || !/^play\/[^/]+$/.test(line.name)) return "missing";
      if (line.text === null) return "oversize";
      return { ...common, kind: "speech", window: line.name, text: line.text, stage: "actual", beat: null,
        to: null, returnBeat: null, line: id };
    }
    return { ...common, kind: "part", part: mark.part, order: mark.order, stage: mark.stage, beat: mark.beat };
  } catch { return "unreadable"; }
}

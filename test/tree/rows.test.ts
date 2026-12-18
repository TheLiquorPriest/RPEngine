// What RPE's database holds of a chat is found by the columns of its tables (plan §5.5), and removed where nothing is lost: a deleted
// chat's rows go from every table that carries it, those that name it through a turn or a path's node first; another chat's rows and
// the tree's own mark of the chat stay. Tables, names and values are invented.

import { expect, test } from "bun:test";
import { chatRows, removeChatRows, rowShares } from "../../src/tree/rows";
import { openTestPgDb, type TestPgDatabase } from "../helpers/pg-test";

async function laid(): Promise<TestPgDatabase> {
  const pg = await openTestPgDb();
  const db = pg.db;
  await db.exec('CREATE TABLE IF NOT EXISTS settings_row ("user" TEXT NOT NULL, name TEXT NOT NULL)');
  for (const chat of ["c1", "c2"]) {
    await db.run('INSERT INTO chat ("user", id, created, deleted) VALUES (\'u\', $1, 0, NULL)', [chat]);
    await db.run('INSERT INTO turn ("user", id, chat, node, depth, kind, status, created) VALUES (\'u\', $1, $2, $3, 0, \'new\', \'done\', 0)', [`${chat}-t1`, chat, `${chat}-n1`]);
    await db.run('INSERT INTO path_node ("user", key, turn, depth) VALUES (\'u\', $1, $2, 0)', [`${chat}-n1`, `${chat}-t1`]);
    await db.run('INSERT INTO snapshot ("user", node, kind, fingerprint, upto, state, created) VALUES (\'u\', $1, \'state\', \'fp\', 0, \'the state of the sea\', 0)', [`${chat}-n1`]);
    await db.run('INSERT INTO change ("user", turn, ord, lane, op, value, applied, created, chat) VALUES (\'u\', $1, 0, \'story\', \'set\', \'the tide came in\', 0, 0, NULL)', [`${chat}-t1`]);
    await db.run('INSERT INTO note_version ("user", chat, turn, agent, path, at, text) VALUES (\'u\', $1, $2, \'{}\', \'n.md\', 0, \'Fog, turn 1.\')', [chat, `${chat}-t1`]);
    await db.run('INSERT INTO tree_chat ("user", chat, "character", folder) VALUES (\'u\', $1, \'hero\', \'folder-\' || $1)', [chat]);
  }
  // A change of his own names the chat itself, and no turn.
  await db.run('INSERT INTO change ("user", turn, ord, lane, op, value, applied, created, chat) VALUES (\'u\', \'\', 1, \'story\', \'set\', \'his own edit\', 0, 0, \'c1\')');
  await db.run('INSERT INTO settings_row ("user", name) VALUES (\'u\', \'mine\')');
  return pg;
}

test("a chat's rows are counted in every table that carries it, however each names it, and removed through a turn or a node first, the other chat's, the installation's and the tree's own mark of it left", async () => {
  const pg = await laid();
  const db = pg.db;
  try {
    const held = await chatRows(db, "u", "c1");
    expect(held.map((t) => [t.table, t.rows]).sort()).toEqual([
      ["change", 2],
      ["chat", 1],
      ["note_version", 1],
      ["path_node", 1],
      ["snapshot", 1],
      ["turn", 1],
    ]);
    expect(held.every((t) => t.bytes > 0)).toBe(true);
    expect((await chatRows(db, "u", "c1", ["snapshot"])).map((t) => t.table)).toEqual(["snapshot"]);

    expect(await removeChatRows(db, "u", "c1")).toBe(7);
    expect(await chatRows(db, "u", "c1")).toEqual([]);
    expect(await chatRows(db, "u", "c2")).toHaveLength(6);
    expect(await db.get("SELECT count(*)::bigint AS n FROM tree_chat WHERE chat = 'c1'")).toEqual({ n: 1 });
    expect(await db.get("SELECT count(*)::bigint AS n FROM settings_row")).toEqual({ n: 1 });
  } finally {
    await pg.close();
  }
});

test("an evidence digest equal to a path node stays private and is never pruned as a snapshot", async () => {
  const pg = await laid();
  const db = pg.db;
  try {
    const before = await rowShares(db, "u", 1_000_000);
    await db.run('INSERT INTO evidence_stale ("user", path, node, source) VALUES (\'u\', \'path\', \'c1-n1\', \'source\')');
    await db.run('INSERT INTO effect_refusal ("user", owner, op, idx, identity) VALUES (\'u\', \'key\', \'op\', 0, \'identity\')');
    await db.run('INSERT INTO evidence_retention ("user", destination, origin, kind, item) VALUES (\'u\', \'path\', \'c1\', \'session\', \'private\')');
    await db.run('INSERT INTO evidence_peer ("user", store, generation) VALUES (\'u\', \'seat\', \'boot\')');
    const after = await rowShares(db, "u", 1_010_000);
    expect(after.chats).toEqual(before.chats);
    expect(after.rest).toBe(before.rest + 10_000);
    expect(await chatRows(db, "u", "c1", ["evidence_stale", "effect_refusal", "evidence_retention", "evidence_peer"])).toEqual([]);
    expect(await removeChatRows(db, "u", "c1")).toBe(7);
    expect(await db.get("SELECT node FROM evidence_stale")).toEqual({ node: "c1-n1" });
    expect(await db.get("SELECT op FROM effect_refusal")).toEqual({ op: "op" });
    expect(await db.get("SELECT item FROM evidence_retention")).toEqual({ item: "private" });
    expect(await db.get("SELECT store FROM evidence_peer")).toEqual({ store: "seat" });
  } finally {
    await pg.close();
  }
});

test("what each chat's rows take is shared among the chats by the length of its rows, and with the installation's own they add up to the file", async () => {
  const pg = await laid();
  const db = pg.db;
  try {
    await db.run('INSERT INTO note_version ("user", chat, turn, agent, path, at, text) VALUES (\'u\', \'c1\', \'c1-t1\', \'{}\', \'n.md\', 1, $1)', ["x".repeat(4000)]);
    const shares = await rowShares(db, "u", 1_000_000);
    expect(shares.chats.get("c1") ?? 0).toBeGreaterThan(shares.chats.get("c2") ?? 0);
    expect([...shares.chats.values()].reduce((a, b) => a + b, 0) + shares.rest).toBe(1_000_000);
  } finally {
    await pg.close();
  }
});

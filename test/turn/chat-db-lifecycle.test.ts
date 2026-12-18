// PLAN §3. Native sessions survive restart and idle compaction. An older
// database indexed in place is still an original and must survive pruning.
import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatKeepingReply, CompactReply, StoragePruneReply } from "../../src/shared/api";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, USER } from "./bed";

test("a catalog story survives restart and compaction without pruning earlier databases", async () => {
  const b = await openTurnBed({ answers: [replying("First light."), replying("The tide turns.")] });
  try {
    async function play() {
      b.host.send(CHAT,"I watch.");
      const gen = await b.host.generate({chat:CHAT,connection:CONNECTION,preset:PRESET});
      expect(gen.error).toBeNull();
      const turn = await settledTurn(b,gen.generationId!);
      return (await b.turns.runs.record(USER,turn.id))!.session;
    }
    const session = await play();
    const catalog = () => b.composition.rph()!.daemon.catalog;
    expect((await catalog().getSession(session))?.kind).toBe("story");
    const { dbPath } = await catalog().location(session);
    expect(Bun.file(dbPath).size).toBeGreaterThan(0);
    const folders = (await b.turns.chats.folders(USER,CHAT))!;
    const earlier = join(b.app.paths.files,"chats",folders.character,folders.chat,"sessions","s-uncarried");
    await mkdir(earlier,{recursive:true});
    await writeFile(join(earlier,"rph.sqlite"),"not sqlite");
    const to = join(b.app.paths.root,"story-copy.sqlite");
    expect(await b.turns.harness.sessions.copyStore({user:USER,chat:CHAT},to)).toMatchObject({copied:true});
    expect(Bun.file(to).size).toBeGreaterThan(0);
    await b.restart();
    expect(await play()).toBe(session);
    expect((await catalog().location(session)).dbPath).toBe(dbPath);
    const keeping = await b.page<ChatKeepingReply>("GET","/api/v1/storage/chat?chat="+CHAT);
    expect(keeping.body.earlierStores.find(s => s.session === "s-uncarried")?.state)
      .toMatchObject({uncarried:{code:"seat_uncarried",cause:expect.any(String)}});
    const dry = await b.page<StoragePruneReply>("POST","/api/v1/storage-prune",{what:"earlier-stores",chat:CHAT});
    expect(dry.body.items).toEqual([]);
    expect(dry.body.spared?.some(s => s.session === "s-uncarried" && s.why === "uncarried")).toBe(true);
    const compacted = await b.page<CompactReply>("POST","/api/v1/storage/compact",{chat:CHAT});
    expect(compacted.status).toBe(200);
    expect("bytes" in compacted.body).toBe(true);
    expect(await Bun.file(join(earlier,"rph.sqlite")).text()).toBe("not sqlite");
  } finally { await b.close(); }
},60000);

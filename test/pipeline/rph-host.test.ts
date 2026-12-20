// CORE §6 and RPH §§2,8. Real Chord workers with isolated PG17 and no provider account.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRphDaemon, openSessionClient, type RphDaemonHandle } from "rp-harness";
import { createWorld } from "../../src/kernel/cow";
import { createRphTurnHost } from "../../src/pipeline/phase-a";
import { pipelineOperations } from "../../src/pipeline";
import { KernelSupervisor } from "../../src/supervisor";
import { openV5TestDb } from "../helpers/pg-v5";

// Bun can finish a timed-out test while its body is still suspended.
const pending = new Map<string, RphDaemonHandle | undefined>();
async function removeDataDir(dataDir: string) {
  await rm(dataDir, { recursive: true, force: true });
  pending.delete(dataDir);
}
afterAll(async () => {
  await Promise.all([...pending].map(async ([dir, daemon]) => {
    try { await daemon?.close(); }
    finally { await removeDataDir(dir); }
  }));
});

for (const configured of [false, true]) test("RPH branch publishes and settles a locked outline " +
  (configured ? "with a configured Pi model" : "offline"), async () => {
  await using db = await openV5TestDb();
  const dataDir = await mkdtemp(join(tmpdir(),"pipeline-"));
  pending.set(dataDir, undefined);
  try {
    const daemon = await createRphDaemon({ dataDir, databaseUrl: db.connectionUrl, listen: false,
      workerMode:"prebuilt", workerBundlePath:resolve("node_modules/rp-harness/dist/workers/rph-worker.js"),
      hostGuidance:{ async roots() { return { workspace:resolve("guidance"),global:dataDir }; } },
      faux: configured ? ["Sea mist.", "A bell."] : undefined });
    pending.set(dataDir, daemon);
    try {
      const scope = { worldId:"shore",branchId:"inlet" };
      const { id } = await daemon.catalog.createSession({ kind:"branch",scope });
      await createWorld(db.sql,{ ...scope,title:"Inlet",rphSessionId:id });
      const released: string[] = [];
      const alerts: string[] = [];
      await using host = await createRphTurnHost(db.sql,{ ...scope,daemon,onRelease(part) { released.push(part.prose); },
        async observe(_,beat) { return { witnesses:[{ actorId:"jay",perceivedText:beat.prose,clarity:"clear",
          addressed:beat.partName === "0" }] }; },
        salience:{ wake(receipt) { alerts.push(receipt.perceivedText); } },
      });
      const outline = ["Mist.","Chime."];
      await using supervisor = new KernelSupervisor();
      const ops = pipelineOperations(db.sql,host);
      const turn = await supervisor.runAsync(ops.send,{ ...scope,expectedHeadSeq:0,rawInput:"I wait.",outline });
      if (!turn || typeof turn !== "object" || !("settlement" in turn) || !("artifact" in turn)) throw Error("missing turn");
      expect(await turn.settlement).toMatchObject({ status:"settled" });
      expect(released).toEqual(configured ? ["Sea mist.","A bell."] : outline);
      expect(alerts).toEqual([released[0]]);
      expect((await db.sql`SELECT subjective_text FROM rpe_v5.rpe_cast_tier2_memory WHERE actor_id='jay' LIMIT 1`)[0]
        .subjective_text).toBe(released[1]);
      const client = await openSessionClient(daemon.hostInstance,id);
      try {
        expect(client.getSnapshot().rooms.find(r => r.id === "company")?.parts.released).toContain(turn.artifact!.id);
        expect(await client.readArtifact({ id:turn.artifact!.id })).toBeTruthy();
      } finally { await client.close(); }
      expect((await db.sql`SELECT phase_b1_status,phase_b2_status FROM rpe_v5.rpe_chronicle_turn LIMIT 1`)[0])
        .toEqual({ phase_b1_status:"settled", phase_b2_status:"settled" });
      if (!configured) {
        const ref = { ...scope,turnSeq:1,expectedHeadSeq:1 };
        expect(await supervisor.runAsync(ops.swipe,{ ...ref,mode:"another_telling" })).toMatchObject({
          settlement:{ status:"settled" } });
        expect(await supervisor.runAsync(ops.continue,ref)).toMatchObject({ joined:true,settlement:{ status:"settled" } });
        const draft = (await supervisor.runAsync(ops.chronicle,scope)).items[0];
        expect(draft.beats).toHaveLength(2);
        const original = host.play;
        host.play = async function* () {
          yield { authorSeatId:"narrator",partName:"0",prose:"A light." };
          throw new Error("interrupted");
        };
        const interrupted = await supervisor.runAsync(ops.send,{ ...scope,expectedHeadSeq:1,outline })
          .then(() => { throw Error("expected interruption"); }, (error: { artifactId:string }) => error.artifactId);
        host.play = original;
        expect(await supervisor.runAsync(ops.recover,{ artifactId:interrupted,action:"continue_from_here" }))
          .toMatchObject({ turnSeq:2,settlement:{ status:"settled" } });
        expect((await supervisor.runAsync(ops.chronicle,scope)).items[0].beats.map(b => b.proseLiteral))
          .toEqual(["A light.","Chime."]);
      }
    } finally { await daemon.close(); }
  } finally { await removeDataDir(dataDir); }
},30000);

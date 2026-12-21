// CORE §6 and RPH §§2,8. Real Chord workers with isolated PG17 and no provider account.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRphDaemon, openSessionClient, seatId, type RphDaemonHandle } from "rp-harness";
import { createWorld } from "../../src/kernel/cow";
import { ensureAcpSchema } from "../../src/api/acp/store";
import { createRphTurnHost } from "../../src/pipeline/phase-a";
import { composeDraft } from "../../src/pipeline/phase-a/draft";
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

const scope = { worldId:"shore",branchId:"inlet" };
async function withBranch(faux: string[] | undefined,
  run: (db: Awaited<ReturnType<typeof openV5TestDb>>, daemon: RphDaemonHandle, id: string) => Promise<void>) {
  await using db = await openV5TestDb();
  await ensureAcpSchema(db.sql);
  const dataDir = await mkdtemp(join(tmpdir(),"pipeline-"));
  pending.set(dataDir, undefined);
  try {
    const daemon = await createRphDaemon({ dataDir, databaseUrl: db.connectionUrl, listen: false,
      workerMode:"prebuilt", workerBundlePath:resolve("node_modules/rp-harness/dist/workers/rph-worker.js"),
      hostGuidance:{ async roots() { return { workspace:resolve("guidance"),global:dataDir }; } },
      faux });
    pending.set(dataDir, daemon);
    try {
      const { id } = await daemon.catalog.createSession({ kind:"branch",scope });
      await createWorld(db.sql,{ ...scope,title:"Inlet",rphSessionId:id });
      await run(db,daemon,id);
    } finally { await daemon.close(); }
  } finally { await removeDataDir(dataDir); }
}

test("RPH releases and settles the narrator's named draft instead of the assistant handoff", async () => {
  const handoff = "I wrote the narration. Ready for review.";
  const action = "I wait.", narration = "A bell sounded across the inlet.";
  await withBranch([handoff],async (db,daemon) => {
    const released: string[] = [];
    await using host = await createRphTurnHost(db.sql,{ ...scope,daemon,onRelease(part,doc) {
      expect(doc.releasedThroughPart).toBe(part.partName);
      released.push(part.prose);
    } });
    const play = host.play;
    host.play = async function* (plan) {
      yield { authorSeatId:host.author,partName:"player-action",prose:action };
      const artifactId = "reply-" + plan.takeId;
      const written = await host.rph!.client.mutateArtifact({ action:"upsertPart",artifactId,expectedRevision:4,
        authorSeatId:"narrator",partId:"narration",content:narration,metadata:{ beatIds:["chime"] } });
      expect(written).toMatchObject({ ok:true,artifact:{ revision:5,partOrder:["player-action","narration"] } });
      for await (const beat of await play(plan)) {
        expect(beat).toMatchObject({ authorSeatId:"narrator",partName:"0",prose:handoff });
        yield beat;
      }
    };
    await using supervisor = new KernelSupervisor();
    const turn = await supervisor.runAsync(pipelineOperations(db.sql,host).send,{ ...scope,expectedHeadSeq:0,rawInput:action });
    if (!turn || typeof turn !== "object" || !("artifact" in turn)) throw Error("missing turn");
    expect(turn.settlement).toMatchObject({ status:"settled" });
    expect(released).toEqual([action,narration]);
    expect(turn.artifact).toMatchObject({ locked:true,revision:9,signOffs:[host.author],releasedThroughPart:"narration" });
    expect(turn.beats[1]).toMatchObject({ partName:"narration",authorSeatId:"narrator",beatId:"chime",partRevision:2 });
    expect(await host.rph!.client.readArtifact({ id:turn.artifact!.id })).toMatchObject({ locked:true,text:action+"\n"+narration });
    const beats = await db.sql`SELECT part_name,prose_literal FROM rpe_v5.rpe_chronicle_beat
      WHERE world_id=${scope.worldId} AND branch_id=${scope.branchId} AND turn_seq=1 AND take_id=${turn.takeId}
      ORDER BY beat_index LIMIT 3`;
    expect([...beats]).toEqual([{ part_name:"player-action",prose_literal:action },{ part_name:"narration",prose_literal:narration }]);
    expect((await db.sql`SELECT phase_b1_status,phase_b2_status FROM rpe_v5.rpe_chronicle_turn
      WHERE world_id=${scope.worldId} AND branch_id=${scope.branchId} AND turn_seq=1 AND active_take_id=${turn.takeId}`)[0])
      .toEqual({ phase_b1_status:"settled",phase_b2_status:"settled" });
  });
},30000);

test("RPH edits named parts in order and accepts direct prose after a revision-only change", async () => {
  await withBranch(undefined,async (db,daemon) => {
    const released: string[] = [];
    await using host = await createRphTurnHost(db.sql,{ ...scope,daemon,
      editor:async part => part.prose.replace("rose","lifted"),
      onRelease(part) { released.push(part.prose); },
    });
    const { client } = host.rph!;
    const artifactId = "reply-tide", authorSeatId = "narrator";
    async function* play() {
      for (const [partId,content] of [["mist","<think>Notes</think>Mist rose."],["wake","<b>A wake.</b>"]]) {
        expect((await client.mutateArtifact({ action:"upsertPart",artifactId,partId,authorSeatId,content })).ok).toBeTrue();
      }
      yield { partName:"0",authorSeatId,prose:"Both parts are ready." };
      expect(released).toEqual([]);
      expect((await client.mutateArtifact({ action:"signOff",artifactId,seatId:authorSeatId })).ok).toBeTrue();
      yield { partName:"end",authorSeatId,prose:"A boat." };
    }
    const draft = await composeDraft(host,artifactId,play(),{ workflow:"scene",completed:[],pacing:"full_table_before_release" });
    expect(draft.artifact.partOrder).toEqual(["mist","wake","end"]);
    expect(draft.beats.map(b => b.partRevision)).toEqual([3,3,2]);
    expect(new Set(draft.beats.map(b => b.beatId)).size).toBe(3);
    expect(released).toEqual(["Mist lifted.","A wake.","A boat."]);
    expect((await client.readArtifact({ id:artifactId }))?.text).toBe(released.join("\n"));
  });
},30000);

test("RPH verifies the actual character line and rejects an externally locked draft", async () => {
  await withBranch(undefined,async (db,daemon) => {
    const released: string[] = [];
    await using host = await createRphTurnHost(db.sql,{ ...scope,daemon,onRelease(part) { released.push(part.prose); } });
    const { client } = host.rph!;
    const lineSeat = "character:jay";
    await client.ensureActor({ id:lineSeat,name:"Jay",standing:true });
    async function* play(artifactId: string, lock: boolean) {
      expect((await client.mutateArtifact({ action:"upsertPart",artifactId,expectedRevision:1,partId:"call",
        content:'"Wait!"',authorSeatId:seatId(lineSeat) })).ok).toBeTrue();
      if (lock) expect((await client.mutateArtifact({ action:"lock",artifactId,seatId:host.author,expectedRevision:2 })).ok).toBeTrue();
      yield { partName:"0",authorSeatId:"narrator",prose:"Line complete." };
    }
    const draft = (id: string, lock: boolean) => composeDraft(host,id,play(id,lock),{
      workflow:"line",completed:[],lineSeat,verifyLine:async text => text === '"Wait!"',
    });
    expect((await draft("reply-line",false)).beats[0].authorSeatId).toBe(lineSeat);
    await expect(draft("reply-locked",true)).rejects.toMatchObject({ code:"head_seq_conflict",status:409 });
    expect(released).toEqual(['"Wait!"']);
  });
},30000);

for (const configured of [false, true]) test("RPH branch publishes and settles a locked outline " +
  (configured ? "with a configured Pi model" : "offline"), async () => {
    await withBranch(configured ? ["Sea mist.", "A bell."] : undefined, async (db,daemon,id) => {
      const released: string[] = [];
      const alerts: string[] = [];
      await using host = await createRphTurnHost(db.sql,{ ...scope,daemon,onRelease(part) { released.push(part.prose); },
        async observe(_,beat) { return { witnesses:[{ actorId:"jay",perceivedText:beat.prose,clarity:"clear",
          addressed:beat.partName === "0" }] }; },
        salience:{ wake(receipt) { alerts.push(receipt.perceivedText); } },
      });
      const offlineProse = "Inlet · 1970-01-01T00:00:00.000Z";
      const headSeq = async () => Number((await db.sql`SELECT head_seq FROM rpe_v5.rpe_branch WHERE branch_id=${scope.branchId}`)[0].head_seq);
      const outline = ["Mist.","Chime."];
      await using supervisor = new KernelSupervisor();
      const ops = pipelineOperations(db.sql,host);
      const turn = await supervisor.runAsync(ops.send,{ ...scope,expectedHeadSeq:await headSeq(),rawInput:"I wait.",outline });
      if (!turn || typeof turn !== "object" || !("settlement" in turn) || !("artifact" in turn)) throw Error("missing turn");
      expect(await turn.settlement).toMatchObject({ status:"settled" });
      expect(released).toEqual(configured ? ["Sea mist.","A bell."] : [offlineProse,offlineProse]);
      expect(alerts).toEqual([]);
      expect((await db.sql`SELECT summary_md FROM rpe_v5.rpe_cast_episode WHERE actor_id='jay' ORDER BY state_seq,episode_id LIMIT 2`)
        .map(r => r.summary_md)).toContain(released[1]);
      const client = await openSessionClient(daemon.hostInstance,id);
      try {
        expect(client.getSnapshot().rooms.find(r => r.id === "company")?.parts.released).toContain(turn.artifact!.id);
        expect(await client.readArtifact({ id:turn.artifact!.id })).toBeTruthy();
      } finally { await client.close(); }
      expect((await db.sql`SELECT phase_b1_status,phase_b2_status FROM rpe_v5.rpe_chronicle_turn LIMIT 1`)[0])
        .toEqual({ phase_b1_status:"settled", phase_b2_status:"settled" });
      if (!configured) {
        const ref = async () => ({ ...scope,turnSeq:1,expectedHeadSeq:await headSeq() });
        expect(await supervisor.runAsync(ops.swipe,{ ...await ref(),mode:"another_telling" })).toMatchObject({
          settlement:{ status:"settled" } });
        expect(await supervisor.runAsync(ops.continue,await ref())).toMatchObject({ joined:true,settlement:{ status:"settled" } });
        const draft = (await supervisor.runAsync(ops.chronicle,scope)).items[0];
        expect(draft.beats).toHaveLength(3);
        const original = host.play;
        host.play = async function* () {
          yield { authorSeatId:"narrator",partName:"0",prose:"A light." };
          throw new Error("interrupted");
        };
        const interrupted = await supervisor.runAsync(ops.send,{ ...scope,expectedHeadSeq:await headSeq(),outline })
          .then(() => { throw Error("expected interruption"); }, (error: { artifactId:string }) => error.artifactId);
        host.play = original;
        expect(await supervisor.runAsync(ops.recover,{ artifactId:interrupted,action:"continue_from_here" }))
          .toMatchObject({ turnSeq:2,settlement:{ status:"settled" } });
        expect((await supervisor.runAsync(ops.chronicle,scope)).items[0].beats.map(b => b.proseLiteral))
          .toEqual(["A light.",offlineProse]);
      }
    });
},30000);

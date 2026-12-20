// CORE §§5–7 and RPH §§2–3. One isolated database with a distinct durable multiplex per branch.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { bindLineage, createChannel, initSessionLineage, registerSeat } from "pi-multiplex";
import { openPostgresStorage } from "rp-harness";
import { openV5TestDb } from "../helpers/pg-v5";
import type { TurnHost, Beat } from "../../src/pipeline/phase-a";
import type { EntityState } from "../../src/kernel/cow";

export const branch = { worldId: "isles", branchId: "east" };
export const start = { ...branch, expectedHeadSeq: 0 };
export const narrator = (prose: string, partName = "dock"): Beat => ({ prose, partName, authorSeatId: "narrator", placeId: "pier" });
export const cast = [{ canonicalName: "Reed", entityId: "reed", speakerColor: "#369" }];
export const mind = { ...branch, actorId:"reed", callerRole:"Keeper" as const };
export const self = { voiceFingerprint:"quiet",coreConvictions:[],scarsAndTraumas:[],instinctiveReflexes:[],originLensIds:[],
  standingGraph:{ jay:{ targetEntityId:"jay", trust:0.5, affection:0, leverage:"a debt", summary:"uneasy", updatedAtTurnSeq:0 } } };
export const proposal = { ...mind,turnSeq:1,justification:"The crossing",supportingMemoryIds:[] };
export const wiki = { ...branch,realityId:"r1",principal:{ authenticated:true, principalKind:"owner" as const,
  allowedPostures:[], veilPolicy:"open" as const } };
export function entity(entityId: string, kind: EntityState["kind"], physicalParent?: EntityState["physicalParent"]): EntityState {
  return { entityId,kind,canonicalName:entityId,aliases:[],standing:"provisional",aliveOrIntact:true,createdAtTurnSeq:1,
    pronouns:{ subj:"they",obj:"them",poss:"their",refl:"themself" },...(physicalParent && { physicalParent }) };
}
export const write = { ...branch,actorSeat:"GM",opKind:"place" };

export async function fixture() {
  const db = await openV5TestDb();
  const { sql } = db;
  const sessions: ReturnType<typeof createSession>[] = [];
  async function openHost(sessionId: string) {
    const storage = await openPostgresStorage(sql, sessionId, { ownsPool:false });
    const session = createSession(storage);
    sessions.push(session);
    await session.commit(async tx => {
      await initSessionLineage(tx, { sessionId });
      const members = ["author", "keeper", "clerk", "narrator"];
      for (const id of members) await registerSeat(tx, { id, name: id, kind: "pi_agent" });
      await createChannel(tx, { id: "company", archetype: "backstage", members });
    }, BACKGROUND_CONTEXT);
    const host: TurnHost = {
      session, context: BACKGROUND_CONTEXT, author: "author", keeper: "keeper", clerk: "clerk", company: "company",
      multiplex: { id: sessionId, async bind(tx, ctx) { await bindLineage(tx, storage, ctx); } },
      async canonCheck(plan) {
        const [lock] = await sql`SELECT 1 FROM rpe_v5.rpe_protected_unknown WHERE world_id=${plan.worldId}
          AND status='locked' AND subject=${plan.prefix ?? ""} LIMIT 1`;
        return lock ? "LOCKED_UNKNOWN" : "clear";
      },
      play: plan => [narrator(`At ${plan.endClock}, the bell rang.`)],
    };
    return { ...host, session };
  }
  async function close() {
    try {
      for (const session of sessions) await session.close(BACKGROUND_CONTEXT);
    } finally { await db.close(); }
  }
  try {
    await sql`INSERT INTO rpe_v5.rpe_world(world_id,title,forged_sovereignty,default_sovereignty,created_at,updated_at)
      VALUES('isles','Isles','{}','{}',1,1)`;
    await sql`INSERT INTO rpe_v5.rpe_branch(world_id,branch_id,lineage_path,disposition,label,sovereignty_profile,rph_session_id,created_at,updated_at)
      VALUES('isles','east','east','live','East','{"master":0.5}','room',1,1)`;
    await sql`INSERT INTO rpe_v5.rpe_reality(world_id,branch_id,reality_id,label,source_kind,source_world_id,clock_epoch_ms,active_scene)
      VALUES('isles','east','r1','Here','world_revision','isles',1000,true)`;
    const host = await openHost("room");
    return { sql, host, session:host.session, openHost, [Symbol.asyncDispose]:close };
  } catch (error) { await close(); throw error; }
}

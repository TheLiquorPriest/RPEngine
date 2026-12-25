// CORE §6.6. Each row is an independent, fenced lease. No branch-wide polling
// or branch advisory lock while waiting for another narrative path to yield.
import type { Sql, TransactionSql } from "postgres";
import { TrackedTimerRegistry } from "../../supervisor";
import { problem, type BranchRef } from "../phase-a/store";
import type { FlightLogger } from "../phase-a/progress";

export type ClaimStage="live_turn"|"clerk"|"keeper"|"castlife"|"build_further"|"external_mcp";
export type ClaimVerb="resume_holder"|"supersede_requeue"|"hold_turn";
export interface ClaimHolder {
  claim_key:string; holder_run_id:string; holder_seat:string; holder_stage:ClaimStage;
  lease_epoch:number; holder_status:"active"|"paused"|"faulted"; expires_at:number;
}
export function claimKeys(input:{placeIds?:readonly string[];actorIds?:readonly string[];entityIds?:readonly string[];
  storeIds?:readonly string[];promiseIds?:readonly string[]}) {
  return (["place","actor","entity","store","promise"] as const).flatMap(kind=>
    (input[(kind+"Ids") as keyof typeof input] ?? []).map(id=>kind+":"+id));
}
const ttl=15_000;
export class ClaimGate implements AsyncDisposable {
  private timers=new TrackedTimerRegistry();
  private epochs=new Map<string,number>();
  private renew?:Promise<void>;
  private suspended?:"paused"|"faulted";
  private transition=Promise.resolve();
  private resumed?:ReturnType<typeof Promise.withResolvers<void>>;
  private async waitForOwner() {
    while (this.suspended && !this.stopped && !this.lost) {
      if (this.suspended==="faulted") throw problem("target_changed",409);
      this.signal?.throwIfAborted();
      const resumed=this.resumed!;
      const abort=()=>resumed.resolve();
      this.signal?.addEventListener("abort",abort,{once:true});
      try {await resumed.promise;} finally {this.signal?.removeEventListener("abort",abort);}
    }
    if (this.stopped || this.lost) throw this.lost ?? problem("target_changed",409);
  }
  private schedule() {
    this.timers.scheduleInterval(()=>{
      if (!this.renew && !this.lost && !this.suspended) this.renew=this.heartbeat().catch(error=>{
        this.lost=error;
        this.change?.();
      }).finally(()=>{this.renew=undefined;});
    },ttl/3);
  }
  private required=new Set<string>();
  private serial=Promise.resolve();
  private generation=0;
  private resolving=false;
  private held?:"hold_turn"|"resume_holder";
  private stopped=false;
  private lost?:unknown;
  private wake?:()=>void;
  contention?:ClaimHolder & {createdAtMs:number};
  constructor(private sql:Sql,private ref:BranchRef,readonly runId:string,readonly seat:string,readonly stage:ClaimStage,
    private signal?:AbortSignal,private log?:FlightLogger,private change?:()=>void) {}

  private event(event:string,message:string,start:number) {
    this.log?.info({...this.ref,area:"seat",seatId:this.seat,event,message,durationMs:performance.now()-start,
      data:{runId:this.runId,keys:this.epochs.size}});
  }
  private async heartbeat() {
    const now=Date.now(),{worldId,branchId}=this.ref;
    const n=this.epochs.size;
    const rows=await this.sql`UPDATE rpe_v5.rpe_structural_claim_lease SET heartbeat_at=${now},expires_at=${now+ttl}
      WHERE world_id=${worldId} AND branch_id=${branchId} AND holder_run_id=${this.runId}
        AND claim_key=ANY(${[...this.epochs.keys()]}::text[]) AND holder_status='active' AND expires_at>${now}`;
    if (rows.count!==n && !this.stopped) throw problem("target_changed",409);
  }
  async acquire(keys:readonly string[]) {
    if (this.stopped || this.lost) throw this.lost ?? problem("target_changed",409);
    if (this.suspended) await this.waitForOwner();
    for (const key of keys) this.required.add(key);
    if (this.required.size===this.epochs.size) return;
    // Parallel tool calls can discover the same key on the same turn.
    const previous=this.serial,done=Promise.withResolvers<void>();
    this.serial=done.promise;
    await previous;
    try {
      do {
        await this.waitForOwner();
        await this.take([...this.required]);
      } while (this.required.size!==this.epochs.size || this.suspended);
    } finally { done.resolve(); }
  }
  private async take(keys:string[]) {
    const start=performance.now(),generation=this.generation;
    const {worldId,branchId}=this.ref,sql=this.sql;
    const wanted=[...new Set(keys)].filter(k=>!this.epochs.has(k)).sort();
    if (wanted.some(k=>! /^(place|actor|store|entity|promise):.+$/.test(k))) throw problem("schema_invalid");
    while (wanted.length) {
      this.signal?.throwIfAborted();
      if (generation!==this.generation) return;
      if (this.lost || this.stopped) throw this.lost ?? problem("target_changed",409);
      const now=Date.now();
      // One indexed statement on the disjoint path. Never retain a partial
      // acquisition behind a competitor that may itself need the other key.
      const conflict=Symbol("intersection");
      try {
        const rows=await sql.begin(async tx=>{
          const held=await tx`INSERT INTO rpe_v5.rpe_structural_claim_lease AS l
            (world_id,branch_id,claim_key,holder_run_id,holder_seat,holder_stage,lease_epoch,holder_status,heartbeat_at,expires_at)
            SELECT ${worldId},${branchId},k,${this.runId},${this.seat},${this.stage},1,'active',${now},${now+ttl}
            FROM unnest(${wanted}::text[]) k ORDER BY k
            ON CONFLICT (world_id,branch_id,claim_key) DO UPDATE SET holder_run_id=excluded.holder_run_id,
              holder_seat=excluded.holder_seat,holder_stage=excluded.holder_stage,lease_epoch=l.lease_epoch+1,
              heartbeat_at=excluded.heartbeat_at,expires_at=excluded.expires_at
              WHERE l.holder_status='active' AND l.expires_at<=excluded.heartbeat_at RETURNING claim_key,lease_epoch`;
          if (held.length!==wanted.length) throw conflict;
          return held;
        });
        if (generation!==this.generation || this.stopped) {
          await this.releaseEpochs(rows.map(r=>[r.claim_key,Number(r.lease_epoch)]),"released");
          return;
        }
        if (!this.epochs.size) this.schedule();
        for (const row of rows) this.epochs.set(row.claim_key,Number(row.lease_epoch));
        this.event("lease.checked","Structural claims acquired.",start);
        return;
      } catch (e) {
        if ((e as {code?:string})?.code==="42P01")
          throw Object.assign(problem("claim_schema_unavailable",503),{cause:e});
        if (e!==conflict) throw e;
      }
      const [holder]=await sql<ClaimHolder[]>`SELECT * FROM rpe_v5.rpe_structural_claim_lease
        WHERE world_id=${worldId} AND branch_id=${branchId} AND claim_key=ANY(${wanted}::text[])
          AND (holder_status<>'active' OR expires_at>${Date.now()})
        ORDER BY (holder_status='active'),claim_key LIMIT 1`;
      if (!holder) continue;
      if (holder.holder_run_id===this.runId) throw problem("target_changed",409);
      this.event("lease.contended","Waiting for an intersecting structural claim.",start);
      if (holder.holder_status==="active") {
        await Bun.sleep(Math.min(200,Math.max(1,Number(holder.expires_at)-Date.now())));
        continue;
      }
      this.contention={...holder,lease_epoch:Number(holder.lease_epoch),createdAtMs:Date.now()};
      this.change?.();
      try {
        const ready=Promise.withResolvers<void>();
        this.wake=ready.resolve;
        const abort=()=>ready.resolve();
        this.signal?.addEventListener("abort",abort,{once:true});
        try {
          this.signal?.throwIfAborted();
          await ready.promise;
        } finally { this.signal?.removeEventListener("abort",abort); }
      } finally { this.wake=undefined;this.contention=undefined;this.change?.(); }
    }
  }
  async resolve(holder:ClaimHolder,verb:ClaimVerb,act:(verb:ClaimVerb)=>Promise<void>) {
    if (this.resolving || this.contention!==holder || !this.wake) throw problem("already_answered",409);
    const {worldId,branchId}=this.ref;
    this.resolving=true;
    try {
      if (verb==="resume_holder") {
        // take() is parked on wake. Stop renewal before reserving a
        // connection, then retry the entire footprint after settlement.
        this.generation++;
        this.timers.clearAll();
        await this.renew;
      }
      await this.sql.begin(async tx=>{
        const [same]=await tx`SELECT 1 FROM rpe_v5.rpe_structural_claim_lease
          WHERE world_id=${worldId} AND branch_id=${branchId} AND claim_key=${holder.claim_key}
          AND holder_run_id=${holder.holder_run_id} AND lease_epoch=${holder.lease_epoch}
          AND holder_status=${holder.holder_status} LIMIT 1 FOR UPDATE`;
        if (!same) throw problem("target_changed",409);
        await act(verb);
        if (verb==="hold_turn") return;
        if (verb==="resume_holder") await this.releaseEpochs([...this.epochs],"released",tx);
        // Resume and supersede both fence stale writes. The holder must
        // reacquire an epoch before publishing any new work.
        const now=Date.now();
        await tx`UPDATE rpe_v5.rpe_structural_claim_lease SET holder_status='active',
          heartbeat_at=${now},expires_at=${now},lease_epoch=lease_epoch+1
          WHERE world_id=${worldId} AND branch_id=${branchId} AND holder_run_id=${holder.holder_run_id}
          AND holder_status=${holder.holder_status}`;
      });
      this.contention=undefined;
      if (verb==="resume_holder") this.epochs.clear();
      if (verb==="supersede_requeue") this.wake();
      else this.held=verb;
      this.change?.();
    } catch (error) {
      if (verb==="resume_holder" && this.epochs.size && !this.suspended && !this.stopped) {
        this.timers.clearAll();
        this.schedule();
      }
      throw error;
    } finally {this.resolving=false;}
  }
  resumeWait(reason:"hold_turn"|"resume_holder"="hold_turn") {
    if (this.held===reason) {this.held=undefined;this.wake?.();}
  }
  async assertOwned(tx:TransactionSql) {
    if (this.suspended || this.stopped) throw problem("target_changed",409);
    if (this.lost) throw this.lost;
    if (this.epochs.size!==this.required.size) throw problem("target_changed",409);
    if (!this.epochs.size) return;
    const {worldId,branchId}=this.ref;
    const rows=await tx`SELECT claim_key,lease_epoch FROM rpe_v5.rpe_structural_claim_lease WHERE world_id=${worldId}
      AND branch_id=${branchId} AND claim_key=ANY(${[...this.epochs.keys()]}::text[])
      AND holder_run_id=${this.runId} AND holder_status='active' AND expires_at>${Date.now()} LIMIT ${this.epochs.size} FOR UPDATE`;
    if (rows.length!==this.epochs.size || rows.some(r=>this.epochs.get(r.claim_key)!==Number(r.lease_epoch)))
      throw problem("target_changed",409);
  }
  private async releaseEpochs(entries:[string,number][],status:"paused"|"faulted"|"released",sql:Sql|TransactionSql=this.sql) {
    if (!entries.length) return;
    const {worldId,branchId}=this.ref;
    await sql`UPDATE rpe_v5.rpe_structural_claim_lease l SET holder_status=${status==="released"?"active":status},
      expires_at=CASE WHEN ${status==="released"} THEN ${Date.now()} ELSE l.expires_at END FROM unnest(${entries.map(e=>e[0])}::text[],${entries.map(e=>e[1])}::bigint[]) r(k,epoch)
      WHERE l.world_id=${worldId} AND l.branch_id=${branchId} AND l.holder_run_id=${this.runId}
        AND l.claim_key=r.k AND l.lease_epoch=r.epoch`;
  }
  yield(status:"paused"|"faulted"|"released") {
    if (status!=="released" && this.stopped) return this.transition;
    this.generation++;
    this.timers.clearAll();
    if (status!=="released") {
      this.suspended=status;
      this.resumed??=Promise.withResolvers<void>();
      if (status==="faulted") this.resumed.resolve();
    }
    return this.serialize(async()=>{
      await this.renew;
      await this.releaseEpochs([...this.epochs],status);
      // Retain keys and epochs through a hold so a live actor can resume.
      if (status==="released") {
        this.epochs.clear();
        this.required.clear();
        this.suspended=undefined;
        this.resumed?.resolve();
      }
    });
  }
  private serialize(work:()=>Promise<void>) {
    const result=this.transition.then(work);
    this.transition=result.catch(error=>{
      this.lost=error;
      this.resumed?.resolve();
      this.change?.();
    });
    return result;
  }
  resumePaused() {
    if (this.suspended!=="paused" || this.stopped) return;
    const generation=this.generation;
    return this.serialize(async()=>{
      if (generation!==this.generation || this.suspended!=="paused") return;
      const {worldId,branchId}=this.ref,entries=[...this.epochs],now=Date.now();
      if (entries.length) {
        const rows=await this.sql`UPDATE rpe_v5.rpe_structural_claim_lease l SET
          holder_status='active',heartbeat_at=${now},expires_at=${now+ttl}
          FROM unnest(${entries.map(e=>e[0])}::text[],${entries.map(e=>e[1])}::bigint[]) r(k,epoch)
          WHERE l.world_id=${worldId} AND l.branch_id=${branchId} AND l.holder_run_id=${this.runId}
            AND l.claim_key=r.k AND l.lease_epoch=r.epoch AND l.holder_status='paused'`;
        if (rows.count!==entries.length) throw problem("target_changed",409);
      }
      if (generation!==this.generation) return;
      if (entries.length) this.schedule();
      this.suspended=undefined;
      this.resumed?.resolve();
      this.resumed=undefined;
    });
  }
  async [Symbol.asyncDispose]() {
    this.stopped=true;
    this.wake?.();
    this.resumed?.resolve();
    try {
      // A failed settlement hands ownership to the explicit retry or
      // supersession decision. Expiring it here would let N+1 pass silently.
      const settlement=this.stage==="clerk" || this.stage==="keeper" || this.stage==="castlife";
      if (settlement && this.suspended) await this.transition;
      else await this.yield("released");
    } finally {this.timers[Symbol.dispose]();}
  }
}

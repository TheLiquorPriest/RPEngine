// API §12.1 and CORE §12. One ordered binary Chord link per socket or authenticated relay.
import { EventEmitter } from "node:events";
import { createHost, defineFacet, remote, str, unknown, binaryCodec,
  type Link, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { arr, compile, int, obj, oneOf, opt, str as text, union, bool } from "@earendil-works/pi-schema";
import type { RphDaemonHandle } from "rp-harness";
import { BoundedLru, TrackedTimerRegistry } from "../../supervisor";
import { branchKey, bytes, denied, id, invalid, json, missing, one, type Viewer } from "../server/wire";

import type { FlightLogger } from "../server/active-turns";
import { pendingDecisions } from "../routes/decisions";
import { readCut } from "../../kernel/cow/read";
import { scopedAccess } from "./access";
import { ServerKind } from "rp-harness/contracts";
export const BranchWatch = remote("rpe.branch.watch", {
  version: 1, params: { worldId: str(), branchId: str() }, hostAddress: () => ServerKind({}), state: { snapshot: unknown() },
});
const segment = text({ pattern: "^[A-Za-z0-9+/]+={0,2}$", maxLength: bytes });
const relayAsk = compile(obj({
  op: oneOf(["open", "send", "poll", "close"]), linkId: id, maxBytes: opt(int({ minimum: 128, maximum: bytes })),
  frames: opt(arr(union([segment, obj({ data: segment, more: bool() })]), { maxItems: 512 })),
}));
const maxLinks = 128, queueLimit = 4 * 1024 * 1024;
type Socket = Bun.ServerWebSocket<Viewer>;

export async function chordBridge(daemon: RphDaemonHandle, log: (error: unknown) => void,
  getBranchActivity: (branchKey:string)=>{working:boolean;activeTurnSeq:number|null;phase:string|null;updatedAtMs:number},
  flightLog:FlightLogger) {
  const timers = new TrackedTimerRegistry();
  const changes = new EventEmitter();
  changes.setMaxListeners(maxLinks);
  const links = new BoundedLru<string | Socket, Road>({ maxEntries: maxLinks, maxBytes: maxLinks * queueLimit,
    sizeOf: () => queueLimit });
  const active: Road[] = [];
  let stopped = false;

  async function snapshot(w: string, b: string, open: boolean):Promise<Record<string,string|number|boolean|null>> {
    const activity=getBranchActivity(b);
    const values=await daemon.pg.sql.begin("isolation level repeatable read read only",async sql=>{
      const cut=open ? await readCut(sql,{worldId:w,branchId:b}) : undefined;
      return one(await sql`select ${cut ? sql`(select count(*)::int from (${pendingDecisions(sql,cut)}) pending)` : sql`null`} as "pendingDecisionsCount",
        b.head_seq::float8 as "headSeq",t.phase_b1_status as "phaseB1Status",
        t.phase_b2_status as "phaseB2Status",case when ${open} then (select count(*)::int from
          rpe_v5.rpe_pending_external_request where world_id=${w} and branch_id=${b} and status='pending') end as "pendingExternalRequests"
        from rpe_v5.rpe_branch b left join lateral (select phase_b1_status,phase_b2_status from rpe_v5.rpe_chronicle_turn
          where world_id=${w} and branch_id=${b} and turn_seq<=b.head_turn_seq order by turn_seq desc limit 1) t on true
        where b.world_id=${w} and b.branch_id=${b} and disposition in ('live','rehearsal') limit 1`);
    });
    if (open) return {...values,...activity};
    const updating=values.phaseB1Status==="pending" || values.phaseB2Status==="pending";
    return {headSeq:values.headSeq,working:activity.working,activeTurnSeq:activity.activeTurnSeq,
      updatedAtMs:activity.updatedAtMs,settlementStatus:updating?"updating":"idle"};
  }

  // All watchers with the same lens can share the current SQL read. A
  // transition during that read still needs a fresh cut on the next pass.
  const reads=new BoundedLru<string,ReturnType<typeof snapshot>>({
    maxEntries:maxLinks*2,maxBytes:maxLinks*2*bytes,sizeOf:()=>bytes,
  });
  function shared(w:string,b:string,open:boolean) {
    const key=Number(open)+b;
    const pending=reads.get(key);
    if (pending) return pending;
    const read=snapshot(w,b,open).finally(()=>{
      if (reads.get(key)===read) reads.delete(key);
    });
    reads.set(key,read);
    return read;
  }

  const facet = defineFacet(service => {
    service.serve(BranchWatch, ({ worldId, branchId }, caller, self) => ({
      snapshot: self.follow(async observer => {
        const viewer = caller as Principal & { worldId?: string; branchId?: string; veilState: string };
        if (viewer.worldId && (viewer.worldId !== worldId || viewer.branchId !== branchId)) denied();
        const b = branchKey(worldId, branchId);
        const load = () => shared(worldId, b, viewer.kind==="owner" && viewer.veilState === "open");
        let dirty = false, reading = true, detached = false;
        const detach = () => { detached = true; changes.off(b, refresh); };
        function refresh() {
          dirty = true;
          if (reading || detached) return;
          reading = true;
          void (async () => {
            while (dirty && !detached) {
              dirty = false;
              const value = await load();
              if (!detached) observer.advance({ kind: "value", value, retired: false, ops: [["r", value]] }, ctx);
            }
          })().catch(error => { detach(); observer.end({ kind: "failed", error }); }).finally(() => {
            reading = false;
            if (dirty) refresh();
          });
        }
        changes.on(b, refresh);
        try {
          const value = await load();
          reading = false;
          if (dirty) refresh();
          flightLog.info({area:"chord",event:"chord.branch_watch_attached",message:"Branch watch attached.",
            worldId,branchId:b,turnSeq:typeof value.activeTurnSeq==="number"?value.activeTurnSeq:undefined,data:{working:value.working}});
          return { value, detach };
        } catch (error) { detach(); throw error; }
      }),
    }));
  });
  const watch = createHost({ address: ServerKind({}),principal:{kind:"server"},onError:log });
  const report = await watch.load([{ name: "rpe.branch", facet }], ctx);
  if (report.failed.length) throw new Error("Branch watch did not load.");

  class Road implements Link {
    readonly access?:ReturnType<typeof scopedAccess>;
    readonly queue: Buffer[] = [];
    readonly partial: Buffer[] = [];
    size = 0;
    pending = 0;
    touched = Date.now();
    closed = false;
    listener?: (data: Uint8Array) => void;
    finish?: () => void;
    tail: Promise<void>;
    // RPH has already published its own facet set. BranchWatch has no methods or events.
    // Its native Chord host shares the client's holds and the ordered state-credit window.
    readonly holds = new Map<number, boolean>();
    readonly credits: boolean[] = [];
    watchReceive?: (data: Uint8Array) => void;
    watchFinish?: () => void;
    constructor(readonly handle: string | Socket, readonly viewer: Viewer) {
      if (stopped || active.length >= maxLinks || links.has(handle)) denied();
      active.push(this);
      links.set(handle, this);
      const principal: Principal = { kind: viewer.principalKind, seatId: viewer.seatId ?? null,
        worldId: viewer.worldId ?? null, branchId: viewer.branchId ?? null, veilState: viewer.veilPolicy,
        sessionId: viewer.sessionId ?? null, grantId: viewer.grantId ?? null };
      if (viewer.veilPolicy==="down") this.access=scopedAccess(daemon,viewer);
      daemon.acceptLink(this, principal);
      watch.accept({
        send: frame => this.forward(frame, true),
        onMessage: fn => { this.watchReceive = fn; },
        close: () => this.close(),
        onClose: fn => { this.watchFinish = fn; },
      }, { principal }, ctx);
      this.tail = this.recheck().catch(() => this.close());
    }
    async recheck() {
      // A revocation can commit between the HTTP authentication read and registration above.
      if (!this.viewer.sessionId) return;
      const sql = daemon.pg.sql;
      const [session] = await sql`select b.rph_session_id from rpe_v5.rpe_auth_session s
        left join rpe_v5.rpe_branch b on b.world_id=s.world_id and b.branch_id=s.branch_id and b.disposition in ('live','rehearsal')
        where s.session_id=${this.viewer.sessionId} and s.revoked_at is null and s.expires_at>${Date.now()} limit 1`;
      if (!session || this.viewer.worldId && !session.rph_session_id) return this.close();
      if (this.viewer.worldId) await this.access?.bind(session.rph_session_id);
    }
    onMessage(fn: (data: Uint8Array) => void) { if (!this.closed) this.listener = fn; }
    onClose(fn: () => void) { if (this.closed) fn(); else this.finish = fn; }
    send(data: Uint8Array) {
      try { this.forward(this.access?.outbound(data) ?? data,false); }
      catch { this.close(); }
    }
    forward(data: Uint8Array, local: boolean) {
      if (this.closed) return;
      const { kind } = binaryCodec.decode(data);
      if (local && (kind === "hello" || kind === "pong")) return;
      if (kind === "state" || kind === "bound") {
        if (this.credits.length >= 1024) return this.close();
        this.credits.push(local);
      }
      if (typeof this.handle !== "string") {
        if (this.handle.sendBinary(data) === 0) this.close();
      } else if ((this.size += data.length) > queueLimit || this.queue.length >= 2048) this.close();
      else this.queue.push(Buffer.from(data));
    }
    receive(frame: Uint8Array) {
      if (this.closed || (this.pending += frame.length) > queueLimit) { this.close(); return; }
      this.tail = this.tail.then(async () => {
        this.pending -= frame.length;
        if (this.closed) return;
        if (this.viewer.expiresAt && this.viewer.expiresAt <= Date.now()) return this.close();
        const msg = binaryCodec.decode(frame);
        if (msg.kind === "hello" || msg.kind === "ping" || msg.kind === "pong") {
          this.watchReceive?.(frame);
          this.listener?.(frame);
          return;
        }
        if (msg.kind === "hold") {
          if (this.holds.has(msg.hold) || this.holds.size >= 512) return this.close();
          const local = msg.address.kind === "rph.server" && msg.type === "rpe.branch.watch";
          if (msg.principal) return this.close();
          this.holds.set(msg.hold,local);
        }
        const local = msg.kind === "ack" && msg.events == null ? this.credits.shift()
          : "hold" in msg && this.holds.get(msg.hold);
        if (msg.kind === "release") this.holds.delete(msg.hold);
        if (local) this.watchReceive?.(frame);
        else if (this.access) {
          try {
            const checked=await this.access.accept(msg);
            if (!this.closed) this.listener?.(checked);
          } catch {
            const error={kind:"plugin" as const,code:"seat_forbidden",message:"Access to this facet is restricted."};
            if (msg.kind==="call") this.forward(binaryCodec.encode({kind:"error",call:msg.call,error}),false);
            else if (msg.kind==="hold") this.forward(binaryCodec.encode({kind:"failed",hold:msg.hold,cause:{kind:"denied",error}}),false);
            else this.close();
          }
        } else this.listener?.(frame);
      }).catch(() => this.close());
      return this.tail;
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      links.delete(this.handle);
      active.splice(active.indexOf(this), 1);
      this.queue.length = this.partial.length = 0;
      this.listener = undefined;
      this.holds.clear();
      this.watchReceive = undefined;
      this.watchFinish?.();
      this.finish?.();
      if (typeof this.handle !== "string") this.handle.close(1008, "Link closed");
    }
    poll(max: number) {
      const frames: (string | { data: string; more: boolean })[] = [];
      let remaining = max - 64;
      while (this.queue.length && remaining >= 40) {
        const source = this.queue[0], length = Math.min(source.length, Math.floor((remaining - 32) / 4) * 3);
        const data = source.toString("base64", 0, length);
        if (length < source.length) {
          this.queue[0] = source.subarray(length);
          frames.push({ data, more: true });
        } else {
          this.queue.shift();
          frames.push(data);
        }
        this.size -= length;
        remaining -= data.length + 32;
      }
      return json({ frames, pending: this.queue.length > 0 });
    }
  }

  timers.scheduleInterval(() => {
    const now = Date.now();
    for (const road of [...active]) {
      if ((road.viewer.expiresAt ?? Infinity) <= now || typeof road.handle === "string" && now - road.touched > 60000) road.close();
    }
  }, 1000);

  return {
    websocket: {
      open(ws: Socket) { try { new Road(ws, ws.data); } catch { ws.close(1013); } },
      message(ws: Socket, data: string | Buffer) {
        if (typeof data === "string") links.get(ws)?.close();
        else return links.get(ws)?.receive(Buffer.from(data));
      },
      close(ws: Socket) { links.get(ws)?.close(); },
      maxPayloadLength: queueLimit, backpressureLimit: queueLimit, closeOnBackpressureLimit: true,
    },
    async relay(viewer: Viewer, input: unknown) {
      if (!relayAsk.check(input)) invalid();
      const { linkId, op, frames, maxBytes } = input;
      if ((op === "send") !== !!frames?.length || (op !== "poll" && maxBytes !== undefined)) invalid();
      const handle = JSON.stringify([viewer.sessionId ?? "owner", viewer.veilPolicy, viewer.seatId, linkId]);
      const road = op === "open" ? new Road(handle, viewer) : links.get(handle) ?? missing();
      road.touched = Date.now();
      if (op === "close") road.close();
      else if (op === "poll") return road.poll(maxBytes ?? bytes);
      else if (op === "send") {
        for (const f of frames!) {
          const buf = Buffer.from(typeof f === "string" ? f : f.data, "base64");
          road.partial.push(buf);
          if (!buf.length || road.partial.length > 512 || road.partial.reduce((n, b) => n + b.length, 0) > queueLimit) {
            road.close(); invalid();
          }
          if (typeof f === "string" || !f.more) {
            void road.receive(Buffer.concat(road.partial.splice(0)));
          }
        }
        await road.tail;
        if (road.closed) denied();
      }
      if (op === "open") { await road.tail; if (road.closed) denied(); }
      return json({ op, linkId });
    },
    changed(b: string) {
      reads.delete("0"+b);
      reads.delete("1"+b);
      changes.emit(b);
    },
    disconnect(scope: Partial<Viewer>) {
      for (const road of [...active]) if (Object.entries(scope).every(([k, v]) => road.viewer[k as keyof Viewer] === v)) road.close();
    },
    async close() {
      stopped = true;
      timers[Symbol.dispose]();
      for (const road of [...active]) road.close();
      await watch.close(ctx);
    },
  };
}

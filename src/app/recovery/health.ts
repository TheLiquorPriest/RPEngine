// 5.resiliency. A single miss never establishes a freeze. A delay in the
// monitor itself discards continuity, including after sleep or clock change.
import type { RecoveryObservation as View } from "../../shared/recovery";
import { sha256 } from "../build-statement";
import type { AppConfig } from "../config";
import type { Health, Pulse } from "./runtime";
import { newId } from "./runtime";

export interface Sample {
  state: View["service"];
  invocation: string;
  pid: number;
  build: string;
  target: string;
  /** Local evidence only. The wire carries the opaque revision. */
  statement?: string;
  unit?: string;
  generation?: string;
  pulse?: Pulse;
  ready?: Health;
  maintenance: View["maintenance"];
  issue?: View["issue"];
}

export function matches(sample: Sample, pulse: Pulse | undefined): pulse is Pulse {
  return !!pulse && /^[0-9a-f]{32}$/.test(pulse.boot) && pulse.invocation === sample.invocation &&
    pulse.pid === sample.pid && pulse.build === sample.build && pulse.target === sample.target &&
    Number.isSafeInteger(pulse.sequence) && pulse.sequence > 0;
}

export function identity(sample: Sample) {
  return JSON.stringify([sample.invocation, sample.state, sample.pulse?.boot ?? null, sample.pid,
    sample.build, sample.target, sample.statement, sample.unit, sample.generation]);
}

export class HealthHistory {
  private previous?: { key: string; sequence: number; at: number; wall: number; advanced: number; ready: number; since: number; seen: boolean; answered: boolean };
  private last = "";
  private revision = newId();

  constructor(private config: Pick<AppConfig, "service" | "commandLine">) {}

  observe(sample: Sample, blocked: boolean, wall = Date.now(), at = performance.now()): View {
    const { service, commandLine } = this.config;
    const { state, pulse, ready } = sample;
    const fresh = matches(sample, pulse);
    const boot = fresh ? pulse.boot : null;
    const key = identity(sample);
    const reachable = fresh && matches(sample, ready) && ready.boot === boot;
    let maintenance = sample.maintenance;
    if (reachable && ready.updating) maintenance = "update";
    const valid = fresh && state === "running" && maintenance === "none" && (!sample.issue || sample.issue === "timeout");
    const gap = service.heartbeatMs * 3 + commandLine.waitMs * 2;
    let prev = this.previous;
    if (!prev || !valid || prev.key !== key || at - prev.at > gap || at < prev.at ||
        Math.abs(wall - prev.wall - (at - prev.at)) > service.heartbeatMs || pulse.sequence < prev.sequence) {
      prev = { key, sequence: pulse?.sequence ?? 0, at, wall, advanced: at, ready: at, since: at, seen: false, answered: false };
    }
    if (fresh && pulse.sequence > prev.sequence) {
      prev.sequence = pulse.sequence;
      prev.advanced = at;
      prev.seen = true;
    }
    if (reachable) {
      prev.ready = at;
      prev.answered = true;
    }
    prev.at = at;
    prev.wall = wall;
    this.previous = valid ? prev : undefined;
    const lost = Math.max(service.lossMs, service.heartbeatMs * 3, commandLine.waitMs * 2);
    const grace = at - prev.since < commandLine.startMs;
    const heartbeat = !valid ? "unknown" : !grace && at - prev.advanced >= lost ? "lost" :
      prev.seen && at - prev.advanced < service.heartbeatMs * 2 ? "advancing" : "missed";
    const readiness = !valid ? "unknown" : reachable ? "ready" : !grace && at - prev.ready >= lost ? "lost" : "missed";
    const work = reachable && (ready.work === "idle" || ready.work === "busy") ? ready.work : "unknown";
    const issue = state === "running" && valid && (!prev.answered || !prev.seen) ? "unverified" : sample.issue;
    const limited = issue === "limit" && (state === "failed" || state === "stopped") &&
      sample.pid === 0 && !boot && !!sample.generation && work !== "busy";
    const action = blocked || maintenance !== "none" ? null : limited ? "start" :
      issue && issue !== "timeout" ? null : state === "stopped" ? "start" :
      heartbeat === "advancing" && readiness === "ready" && work === "idle" ? "restart" :
      sample.issue === "timeout" && heartbeat === "lost" && readiness === "lost" ? "interrupt" : null;
    const risk = sha256(JSON.stringify([key, issue, heartbeat, readiness, work, maintenance, action]));
    if (risk !== this.last) {
      this.last = risk;
      this.revision = newId();
    }
    return { boot, issue, revision: this.revision, service: state, heartbeat, readiness, maintenance, work, checkedAt: wall, action };
  }
}

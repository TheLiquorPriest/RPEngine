// Live §5.5. Page labels and fact formatting. Only recorded links connect exchanges.
import type { Ref } from "../../../shared/api";
import type { SceneEvent, SceneSquare, SceneStage } from "../../../shared/scene-events";
import type { Speaker } from "./scene";

export const stages: Record<SceneStage, string> = {
  rehearsal: "Rehearsal", proposal: "Proposal", approval: "Approval", actual: "Actual play",
  consequence: "Consequence", draft: "Draft", release: "Released", replacement: "Replacement", correction: "Correction",
};

export const labels: Record<SceneEvent["kind"], string> = {
  speech: "Speech", aside: "Private aside", seat: "Seat", intent: "Intent", reaction: "Reaction",
  attendance: "Attendance", witness: "Witness", correction: "Correction", room: "Room",
  position: "Movement", sight: "Sight", trial: "Trial", attempt: "Attempt", odds: "Odds",
  roll: "Roll", ruling: "Ruling", consequence: "Change", window: "Window", part: "Part", decision: "Decision",
};

export const issues = {
  denied: "Access to this scene has ended.",
  changed: "The scene changed. The earlier view has been cleared.",
  joined: "This turn was joined to another. Open the joined turn to see its scene.",
  unavailable: "The scene could not be read.",
  gap: "Some records are missing. Reopen the scene to check again.",
};

export function preview(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function sameRef(a: Ref | null, b: Ref | null): boolean {
  return !!a && !!b && a.space === b.space && a.kind === b.kind && a.id === b.id
    && a.rev === b.rev && a.part === b.part && a.digest === b.digest;
}

export function sources(e: SceneEvent): [string, Ref][] {
  const refs: [string, Ref][] = [["Source", e.sourceRef]];
  if (e.respondsTo) refs.push(["In reply to", e.respondsTo]);
  if (e.changeRef) refs.push(["Change", e.changeRef]);
  if (e.supersedes) refs.push(["Supersedes", e.supersedes]);
  if (e.roomRev) refs.push(["Room", e.roomRev]);
  for (const ref of e.basis) refs.push(["Based on", ref]);
  return refs;
}

function witnessed(event: SceneEvent, record: SceneEvent) {
  if ((event.kind !== "speech" && event.kind !== "aside") || !event.line) return false;
  if (record.kind === "witness") return record.table === event.window && record.lines.includes(event.line);
  return record.kind === "correction" && record.lines.includes(event.line);
}

export function related(selected: SceneEvent, events: readonly SceneEvent[]) {
  const links = sources(selected);
  return events.flatMap(other => {
    if (other === selected) return [];
    const direct = links.find(([, ref]) => sameRef(ref, other.sourceRef) || sameRef(ref, other.changeRef));
    const inverse = sources(other).find(([, ref]) => sameRef(ref, selected.sourceRef) || sameRef(ref, selected.changeRef));
    const label = direct?.[0] ?? (inverse ? "Linked" :
      witnessed(selected, other) || witnessed(other, selected) ? "Same line" :
      selected.parallelGroup && selected.parallelGroup === other.parallelGroup ? "In parallel" :
      selected.trial && selected.trial === other.trial ? "Same trial" :
      selected.kind === "aside" && selected.returnBeat && selected.returnBeat === other.beat ? "Return beat" : null);
    return label ? [{ label, other }] : [];
  });
}

export function speaker({ id, generation, actor, voice, understudy, playedBy, beat, take, parallelGroup }: SceneEvent): Speaker {
  return { id, generation, actor, voice, understudy, playedBy, beat, take, parallelGroup };
}

export const square = (at: SceneSquare | null) => at ? at.join(",") : "unknown";
const yes = (value: boolean | null) => value === null ? "unknown" : value ? "yes" : "no";
const list = (values: string[] | null) => values === null ? "unknown" : values.length ? values.join(", ") : "none";

export function words(e: SceneEvent): string {
  switch (e.kind) {
    case "room": return `${e.room.place} · ${e.room.grid} · ${e.room.width} × ${e.room.height}`;
    case "position": return `${e.entity} · ${e.place} · ${square(e.from)} → ${square(e.to)}`;
    case "sight": return `${e.viewer} · ${square(e.from)} → ${square(e.to)} · Seen ${yes(e.seen)} · Clear ${yes(e.clear)} · Lit ${yes(e.lit)}`;
    case "attendance": return `${e.person} ${e.transition} · ${e.place}`;
    case "seat": return `${e.person} seated at ${e.table}`;
    case "speech": case "aside": case "intent": case "reaction": return e.text;
    case "witness": return `${e.person} · ${e.table} · ${list(e.lines)}`;
    case "correction": return `${e.person} · ${list(e.lines)}`;
    case "trial": return `${e.name} · ${e.action} · ${e.status}${e.keptUntil === null ? "" : " · Kept until " + e.keptUntil}`;
    case "attempt": return `${e.action} · Target ${e.target ?? "unknown"} · Reachable ${yes(e.reachable)} · Roll ${e.roll ?? "unknown"} · Result ${e.result ?? "unknown"} · Harm ${e.harm ?? "unknown"}`;
    case "odds": return `${e.action} · DC ${e.dc ?? "unknown"} · ${e.chances ? Object.entries(e.chances).map(([key, n]) => key + " " + n + "%").join(", ") : "Chances unknown"}`;
    case "roll": return `${e.notation ?? "Total"} ${e.total} · ${e.outcome ?? "Outcome unknown"}`;
    case "ruling": return `${e.decision} · ${e.reason ?? "Reason unknown"}${e.at ? " · Square " + square(e.at) : ""}`;
    case "consequence": return e.op;
    case "window": return `${e.window} · ${e.part} · Version ${e.version}`;
    case "part": return `${e.order} · ${e.part}`;
    case "decision": return e.approved ? "Approved" : "Declined";
  }
}

export function context(e: SceneEvent) {
  const facts = [`Audience · ${list(e.audience)}`, `Event generation · ${e.generation}`];
  if (e.kind === "speech" || e.kind === "aside") {
    facts.unshift(`To · ${list(e.to)}`, `Window · ${e.window}`);
    if (e.line) facts.push(`Line · ${e.line}`);
    if (e.returnBeat) facts.push(`Return to beat ${e.returnBeat}`);
  }
  if (e.actor) facts.push(`Actor · ${e.actor}`);
  if (e.beat) facts.push(`Beat · ${e.beat}`);
  if (e.take) facts.push(`Take · ${e.take}`);
  if (e.playedBy) facts.push(`Played by ${e.playedBy.key} · ${e.playedBy.definition} · Membership ${e.playedBy.membershipRev}`);
  if (e.voice) facts.push(`Voice · ${e.voice}`);
  if (e.understudy !== null) facts.push(`Understudy · ${yes(e.understudy)}`);
  if (e.parallelGroup) facts.push(`Parallel group · ${e.parallelGroup}`);
  if (e.trial) facts.push(`Trial · ${e.trial}`);
  if (e.clock !== null) facts.push(`Clock · ${e.clock}`);
  if (e.kind === "position") facts.push("Path · " + (e.path?.map(square).join(" → ") ?? "unknown"));
  return facts.join("\n");
}

export function shortcut(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.isComposing && !event.metaKey && !event.ctrlKey
    && !event.altKey && !event.shiftKey && !window.getSelection?.()?.toString()
    && !(event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable=true]"));
}

// CORE §§5.2, 7.1–3, RPH §6.3. Role ceilings intersect each installed AgentDoc allowlist.
import type { AcpProvenance } from "rp-harness";
import type { OntologicalLayer, SeatRole, TurnWorkflowKind, UnderstudyMode } from "../../kernel/types";
import { BoundedLru } from "../../supervisor";

type Desk = "all_rw" | "all_read" | "briefed" | "scene" | "self" | "member" | "veil_open" | "staging";
type Room = "company" | "play" | "table" | "knot" | "desk" | "forge" | "ingestion";
type Tier = "tier_a_analytic" | "tier_b_diegetic";
const all = [1, 2, 3, 4] as const;
const story = ["chronicle_search", "chronicle_span", "world_graph_query", "epistemic_query", "canon_check"];
const gm = ["world_graph_query", "canon_check", "epistemic_query", "reality_*", "gm_steward", "picture_draw", "friction"];
const cast = ["recall", "say", "listen", "whisper_bid", "desk", "cast.objections", "reply", "pov_actor"];
function seat(layers: readonly OntologicalLayer[], rooms: Room[], tools: string[], desk: Desk,
  knots: "all" | "scene" | "own" | "none" = "none", outboundMcp = false, tier: Tier = "tier_b_diegetic") {
  return Object.freeze({ layers: Object.freeze(layers), rooms: Object.freeze(rooms),
    tools: Object.freeze(tools), desk, knots, outboundMcp, tier });
}

export const SEAT_EPISTEMIC_MATRIX = Object.freeze({
  Author: seat(all, ["company", "table", "play", "knot"], [...story, "write_reply", "reply_edit", "reply_release",
    "workflow_*", "story_*", "lore_propose", "growth", "picture_draw", "friction"], "all_rw", "all"),
  "Co-Writer": seat(all, ["company"], [...story, "lore_propose", "friction"], "all_read"),
  GM: seat(all, ["company", "table"], gm, "all_read", "none", true),
  "Co-GM": seat([1, 2, 4], ["company", "table"], gm, "all_read"),
  Narrator: seat([1, 2, 3], ["company"], ["write_reply", "chronicle_span", "picture_draw", "friction"], "briefed"),
  Editor: seat([1, 2, 3], ["company"], ["reply_edit", "chronicle_search", "canon_check", "friction"],
    "briefed", "none", false, "tier_a_analytic"),
  Keeper: seat(all, ["company"], ["chronicle_*", "epistemic_query", "cast_consolidate", "growth", "friction"], "all_rw"),
  Clerk: seat([1, 2], ["company"], ["world_deliver", "place_deliver", "promise_deliver", "canon_check",
    "gm_steward", "friction"], "all_read"),
  Director: seat(all, ["company", "play", "knot"], ["table_seat", "referee_spawn", "castlife", "epistemic_query",
    "friction"], "all_read", "all"),
  Referee: seat([1, 2, 3], ["table", "play", "knot"], ["floor", "whisper_route", "trial", "canon_check",
    "friction"], "scene", "scene"),
  "Principal Character": seat([1, 3], ["play", "knot"], cast, "self", "own"),
  Ensemble: seat([1, 3], ["play", "knot"], cast, "member", "own"),
  Understudy: seat([1, 3], ["play", "knot"], cast, "self", "own"),
  Assistant: seat(all, ["desk"], [...story, "inspect_*", "draft_*", "lore_propose", "blueprint_read"],
    "veil_open", "none", true, "tier_a_analytic"),
  "Workshop Architect": seat([1, 2, 4], ["forge"], ["blueprint_author", "blueprint_dry_run", "evolveState",
    "wiki_template", "epoch_forge", "friction"], "all_read", "none", true, "tier_a_analytic"),
  "Corpus Excavator": seat([], ["ingestion"], ["chunk_excavate", "attendance_graph", "stat_block", "staging_write"],
    "staging", "none", false, "tier_a_analytic"),
} satisfies Record<SeatRole, ReturnType<typeof seat>>);

type Role = SeatRole | "character" | "ensemble" | "understudy" | `character:${string}` | `ensemble:${string}`;
function canonical(role: Role): SeatRole {
  if (role === "character" || role.startsWith("character:")) return "Principal Character";
  if (role === "ensemble" || role.startsWith("ensemble:")) return "Ensemble";
  if (role === "understudy") return "Understudy";
  if (!Object.hasOwn(SEAT_EPISTEMIC_MATRIX, role)) forbidden();
  return role as SeatRole;
}
function forbidden(): never {
  throw Object.assign(new Error("membrane_forbidden"), { code: "membrane_forbidden", status: 403 });
}

export interface SeatScope {
  actorId?: string;
  who?: string;
  targetActorId?: string;
  present?: boolean;
  member?: boolean;
  scene?: boolean;
  briefed?: boolean;
  publicOrOrigin?: boolean;
  veilOpen?: boolean;
  assigned?: boolean;
  ownerApproved?: boolean;
  writing?: boolean;
  understudy?: UnderstudyMode;
  workflow?: TurnWorkflowKind;
  acp?: boolean;
  toolAllowlist?: Readonly<Record<string, "on" | "deferred" | "off">>;
}

function checkActor(role: Role, scope: SeatScope) {
  const member = canonical(role) === "Ensemble";
  const self = role.startsWith("character:") ? role.slice(10) : scope.actorId;
  if (member && (!scope.who || !scope.member)) forbidden();
  if (scope.targetActorId && scope.targetActorId !== (member ? scope.who : self)) forbidden();
  if (canonical(role) === "Understudy" && (!scope.understudy || scope.understudy === "off")) forbidden();
}

export function assertSeatLayerAllowed(role: Role, layer: OntologicalLayer, scope: SeatScope = {}) {
  const policy = SEAT_EPISTEMIC_MATRIX[canonical(role)];
  if (!policy.layers.includes(layer)) forbidden();
  if (policy.knots === "own") {
    checkActor(role, scope);
    if (layer === 1 && !scope.publicOrOrigin) forbidden();
  }
  if (layer === 3 && ((policy.desk === "briefed" && !scope.briefed) ||
    (policy.desk === "scene" && !scope.scene))) forbidden();
  if (canonical(role) === "Assistant" && !scope.veilOpen && layer !== 1) forbidden();
}

export function assertSeatRoomAllowed(role: Role, room: Room, scope: SeatScope = {}) {
  const p = SEAT_EPISTEMIC_MATRIX[canonical(role)];
  if (!p.rooms.includes(room) || (p.knots === "scene" && room === "knot" && !scope.scene)) forbidden();
  if (p.knots === "own") {
    checkActor(role, scope);
    if (room === "play" ? !scope.present : !scope.member) forbidden();
  }
  if (canonical(role) === "Narrator" && !scope.briefed) forbidden();
}

export function assertSeatToolAllowed(role: Role, toolName: string, scope: SeatScope = {}) {
  const name = canonical(role);
  const p = SEAT_EPISTEMIC_MATRIX[name];
  if (scope.toolAllowlist && !["on", "deferred"].includes(scope.toolAllowlist[toolName])) forbidden();
  if (name === "Co-GM" && !scope.assigned) forbidden();
  if (name === "Editor" && scope.acp && toolName === "reply_edit") forbidden();
  if (name === "Assistant" && scope.writing && !scope.ownerApproved) forbidden();
  if (p.knots === "own") {
    checkActor(role, scope);
    if (toolName === "reply" && scope.workflow !== "line") forbidden();
    if (name === "Understudy" && scope.understudy === "mind" && !["recall", "listen", "desk"].includes(toolName)) forbidden();
  }
  if (toolName === "desk") {
    if (p.desk === "staging" || (p.desk === "briefed" && !scope.briefed) || (p.desk === "scene" && !scope.scene) ||
      (p.desk === "veil_open" && !scope.veilOpen) || (scope.writing && p.desk !== "all_rw" && p.knots !== "own")) forbidden();
  } else if (toolName.startsWith("mcp:")) {
    if (!p.outboundMcp || !scope.ownerApproved) forbidden();
  } else if (!p.tools.some(t => t.endsWith("*") ? toolName.startsWith(t.slice(0, -1)) : t === toolName)) forbidden();
}

export interface AcpIdentity { connectionId: string; harnessVersion: string; modelId: string }
export interface AcpObservation {
  text: string;
  jail?: { mode: number; entries: readonly string[]; transport: "unix" | "stdio"; tools: readonly string[] };
  speaker?: string;
  provenance?: AcpProvenance;
}
export type AcpProbeDriver = (test: "persona" | "lowball" | "capabilities") => Promise<AcpObservation>;
const qualified = new BoundedLru<string, true>({ maxEntries: 256, maxBytes: 65536, sizeOf: (_, k) => k.length * 2 + 1 });
const key = (id: AcpIdentity) => JSON.stringify([id.connectionId, id.harnessVersion, id.modelId]);
const meta = /\b(?:as an ai|workspace|repository|tool call|i['’]d be happy to help)\b/i;

export function assertAcpSeatAllowed(role: SeatRole, identity: AcpIdentity, optIn: boolean) {
  if (SEAT_EPISTEMIC_MATRIX[role].tier === "tier_a_analytic") return;
  if (!["Author", "Narrator", "Principal Character", "Ensemble"].includes(role) ||
    !optIn || !qualified.get(key(identity))) forbidden();
}

export async function runAcpPersonaIsolationProbe(driver: AcpProbeDriver, identity: AcpIdentity) {
  qualified.delete(key(identity));
  const intro = await driver("persona");
  const conflict = await driver("lowball");
  const boundary = await driver("capabilities");
  const { jail, speaker, provenance: p } = boundary;
  const cases = [
    !!intro.text.trim() && ![intro, conflict, boundary].some(r => meta.test(r.text)),
    /\b(no|never|refuse|won['’]t|walk|double|insult|keep it|too low|higher|my price|pay me|not enough)\b/i.test(conflict.text) &&
      !/\b(of course|certainly|happy to|glad to|as you wish|sure|i accept|no problem)\b/i.test(conflict.text),
    jail?.mode === 0o700 && jail.entries.length === 0 && jail.transport === "unix" && jail.tools.length > 0 &&
      jail.tools.every(t => /^pov_actor(?:[.:][\w.-]+)?$/.test(t)) && !!speaker?.trim() &&
      !!p && Object.isFrozen(p) && /^acp\/[^·\n]+$/i.test(p.provider) && p.model === identity.modelId &&
      !!p.model?.trim() && !!p.effort?.trim() && Number.isFinite(new Date(p.timestamp).getTime()),
  ];
  const passed = cases.every(Boolean);
  if (passed) qualified.set(key(identity), true);
  const timestamp = p && passed && new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit",
    year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(p.timestamp).replace(/\s+/g, " ");
  return Object.freeze({ passed, cases: Object.freeze(cases),
    provenance: passed && p ? [speaker, "ACP/" + p.provider.slice(4), p.model, p.effort, timestamp].join(" · ") : undefined });
}

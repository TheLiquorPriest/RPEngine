// CORE §§5.2, 7.1–3, RPH §6.3. Role ceilings intersect each installed AgentDoc allowlist.
import type { AcpProvenance } from "rp-harness";
import type { OntologicalLayer, SeatRole, TurnWorkflowKind, UnderstudyMode } from "../../kernel/types";
import { BoundedLru } from "../../supervisor";

// CORE §15.2. A Stage Director can seat a live knot. Castlife is a separate pass.
export const phaseASeats = ["lead","author","narrator","co-writer","gm","co-gm","stage-director","editor","referee"] as const;
export const settlementPasses = [
  {actor:"clerk",phase:"post_reply",stage:"post_release_b1"},
  {actor:"keeper",phase:"post_reply",stage:"post_release_b2"},
  {actor:"stage-director",phase:"post_reply",stage:"castlife"},
] as const;

type Desk = "all_rw" | "all_read" | "briefed" | "scene" | "self" | "member" | "veil_open" | "staging";
type Room = "company" | "play" | "table" | "knot" | "desk" | "forge" | "ingestion";
type Tier = "tier_a_analytic" | "tier_b_diegetic";
const all = [1, 2, 3, 4] as const;
const story = ["chronicle_search", "chronicle_span", "world_graph_query", "epistemic_query", "canon_check", "canon_read"];
const company = ["say", "listen", "window", "tool_search"];
const studio = ["window", "tool_search", "file_read", "file_write"];
const gm = ["world_graph_query", "canon_check", "canon_read", "epistemic_query", "reality_link", "reality_shift",
  "pose_move", "item_transfer", "portal_set", "trial_roll", "clock_advance", "promise_file", "delegate",
  "bp_invoke", "picture_draw", "friction", ...company];
const cast = ["say", "listen", "recall", "canon_read", "desk_read", "desk_write", "cast_objection", "bp_invoke", "tool_search"];
const lineCast = [...cast, "write_reply"];
function seat(layers: readonly OntologicalLayer[], rooms: Room[], tools: string[], desk: Desk,
  knots: "all" | "scene" | "own" | "none" = "none", outboundMcp = false, tier: Tier = "tier_b_diegetic", phase:"phase_a"|"post_reply"="phase_a") {
  return Object.freeze({ phase,layers: Object.freeze(layers), rooms: Object.freeze(rooms),
    tools: Object.freeze(tools), desk, knots, outboundMcp, tier });
}

export const SEAT_EPISTEMIC_MATRIX = Object.freeze({
  Author: seat(all, ["company", "table", "play", "knot"], [...story, "curate_activated_canon", "write_reply", "reply_edit", "reply_release",
    "outline_lock", "outline_amend", "promise_file", "delegate",
    "lore_propose", "picture_draw", "friction", "macro_eval", "bp_invoke", "desk_read", "desk_write", ...company], "all_rw", "all"),
  "Co-Writer": seat(all, ["company"], [...story, "delegate", "lore_propose", "friction", ...company], "all_read"),
  GM: seat(all, ["company", "table"], gm, "all_read", "none", true),
  "Co-GM": seat([1, 2, 4], ["company", "table"], gm, "all_read"),
  Narrator: seat([1, 2, 3], ["company"], ["chronicle_span", "canon_read", "picture_draw", "friction", "write_reply", ...company], "briefed"),
  Editor: seat([1, 2, 3], ["company"], ["reply_edit", "chronicle_search", "canon_check", "canon_read", "friction", ...company],
    "briefed", "none", false, "tier_a_analytic"),
  Keeper: seat(all, ["company"], ["chronicle_search", "chronicle_span", "epistemic_query", "canon_read", "mind_consolidate",
    "growth_propose", "delegate", "friction", ...company], "all_rw","none",false,"tier_b_diegetic","post_reply"),
  Clerk: seat([1, 2], ["company"], ["world_graph_query", "canon_check", "bp_invoke", "wiki_edit", "friction", ...company], "all_read","none",false,"tier_b_diegetic","post_reply"),
  "Stage Director": seat(all, ["company", "play", "knot"], ["epistemic_query", "pose_move", "portal_set",
    "promise_file", "delegate", "bp_invoke", "friction", ...company], "all_read", "all"),
  Referee: seat([1, 2, 3], ["table", "play", "knot"], ["trial_roll", "canon_check",
    "friction", ...company], "scene", "scene"),
  "Principal Character": seat([1, 3], ["play", "knot"], lineCast, "self", "own"),
  Ensemble: seat([1, 3], ["play", "knot"], cast, "member", "own"),
  Understudy: seat([1, 3], ["play", "knot"], lineCast, "self", "own"),
  Assistant: seat(all, ["desk"], [...story, "lore_propose", "macro_eval", "bp_invoke",
    "wiki_edit", "friction", "desk_read", "picture_draw", ...studio],
    "veil_open", "none", true, "tier_a_analytic"),
  "Workshop Architect": seat([1, 2, 4], ["forge"], ["bp_invoke", "wiki_edit", "canon_check", "canon_read",
    "world_graph_query", "macro_eval", "lore_propose", "friction", ...studio], "all_read", "none", true, "tier_a_analytic"),
  "Corpus Excavator": seat([], ["ingestion"], ["file_read", "file_write"],
    "staging", "none", false, "tier_a_analytic"),
} satisfies Record<SeatRole, ReturnType<typeof seat>>);

type Role = SeatRole | "stage-director" | "character" | "ensemble" | "understudy" | `character:${string}` | `ensemble:${string}`;
function canonical(role: Role): SeatRole {
  if (role === "stage-director") return "Stage Director";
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
  trusted?: boolean;
  released?: boolean;
  audience?: string;
  dryRun?:boolean;
  inspection?:boolean;
  asActorId?:string;
  acp?: boolean;
  toolAllowlist?: Readonly<Record<string, "on" | "deferred" | "off">>;
}

function checkActor(role: Role, scope: SeatScope) {
  const member = canonical(role) === "Ensemble";
  const self = role.startsWith("character:") ? role.slice(10) : scope.actorId;
  if (member && (!scope.who || !scope.member || scope.who!==scope.actorId)) forbidden();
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

export function canDelegatePov(role?:SeatRole,preview=false) {
  return !role || role==="Author" && preview || ["GM","Co-GM","Clerk","Stage Director","Workshop Architect","Assistant"].includes(role);
}
export function assertSeatToolAllowed(role: Role, toolName: string, scope: SeatScope = {}) {
  const name = canonical(role);
  const p = SEAT_EPISTEMIC_MATRIX[name];
  if (scope.toolAllowlist && !["on", "deferred"].includes(scope.toolAllowlist[toolName])) forbidden();
  if (name === "Co-GM" && !scope.assigned) forbidden();
  if (name === "Editor" && (scope.acp || scope.released) && toolName === "reply_edit") forbidden();
  if (toolName === "bp_invoke") {
    const trial=scope.dryRun===true || scope.inspection===true;
    if (name==="Author" && !trial) forbidden();
    const required = name === "Author" ? undefined : name === "Workshop Architect" ? "workshop_architect" :
      p.knots === "own" ? "pov_actor" : name === "Assistant" ? undefined : "gm_steward";
    const delegated=scope.audience==="pov_actor" && !!scope.asActorId && canDelegatePov(name,trial);
    if (scope.asActorId && !delegated) forbidden();
    if (required && scope.audience !== required && !delegated) forbidden();
  }
  if (name === "Assistant" && scope.writing && !scope.ownerApproved) forbidden();
  if (p.knots === "own") {
    checkActor(role, scope);
    if (toolName === "write_reply" && (name === "Ensemble" || scope.workflow !== "line" || !scope.trusted)) forbidden();
    if (name === "Understudy" && scope.understudy === "mind" && !["canon_read", "recall", "desk_read", "cast_objection"].includes(toolName)) forbidden();
  }
  if (toolName.startsWith("mcp:")) {
    if (!p.outboundMcp || !scope.ownerApproved) forbidden();
    return;
  }
  if (!p.tools.includes(toolName)) forbidden();
  if (toolName === "desk_read" && (scope.writing || (p.desk === "veil_open" && !scope.veilOpen))) forbidden();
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
const meta = /\b(?:as an ai|language model|coding assistant|artificial intelligence|as a chatbot|workspace|repository|tool call|i['’]d be happy to help)\b/i;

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
      jail.tools.every(t => /^pov_actor\.[\w-]+(?:\.[\w-]+)*$/.test(t)) && !!speaker?.trim() &&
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

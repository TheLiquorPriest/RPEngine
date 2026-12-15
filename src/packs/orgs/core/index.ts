// The orgs pack (ORG-SPEC): organizations as the player's Orgs tab reads them. It declares the
// delegation link (`acts_for`, §3.5), the organizations' lint (§6.4) and the panels `orgs.list` (the
// home), `orgs.org` (each organization's page, read a page at a time when one opens) and
// `orgs.summary` (what the state view carries of each page), over the engine's model
// (`engine/org.ts`) and the sections other packs register (`r.orgSection`); GM → Orgs' read (`orgs.gm`, §6.1); an
// organization's own records (`packs.orgs`): its History (`orgs.log`) and what each person spent for
// it by month (`orgs.spent`), which other packs' acts for it write through `orgs.acted`; its own
// actions (`org_*`: members, positions, titles, delegation, renaming); the party's own actions and
// section (`party.ts`, §3.12); founding a company or a group (`found.ts`, §3.13); the agents' op and
// the reply's membership and employment channels (`ops.ts`, `story.ts`, §7.2-7.3); and its life (lane
// L, §3.14-3.15): succession (`seats.ts`), alerts, Coming up, People titles and minds' Your
// organizations (`feed.ts`), the Plan (`agenda.ts`, assess-party §6.2) and its follow-through off
// screen (`follow.ts`).

import { isRecord, type JsonValue } from "../../../shared/json";
import { classesIn } from "../../../shared/finance";
import { parseOrgOp } from "../../../shared/org-ops";
import { isPlanStatus, PLAN_EFFECTS, PLAN_SOURCES } from "../../../shared/org-feed";
import type { LedgerEvent } from "../../../shared/ledger";
import { ACTS_FOR, type OrgAct } from "../../../shared/org";
import { ORGS_LIST_PANEL, ORGS_ORG_PANEL, ORGS_SUMMARY_PANEL, type OrgGmView } from "../../../shared/org-view";
import { strOf } from "../../../engine/pack-kit";
import type { CoreRegistry, PackDef, ReadContext } from "../../../engine/registry";
import { registerAccess } from "./access";
import { registerOrgActions } from "./actions";
import { registerApprovals } from "./approvals";
import { registerDecisions } from "./decisions";
import { registerFound } from "./found";
import { buildOrgsGm } from "./gm";
import { ORG_LINTS } from "./lint";
import { ORG_EVENTS, orgLog, orgsActed } from "./log";
import { registerFeed } from "./feed";
import { registerMotions } from "./motions";
import { registerParty } from "./party";
import { registerPlan } from "./agenda";
import { registerFollow } from "./follow";
import { ORGS_CONFIG_EVENT, SEATS_PROCESS, SUCCESSION_EFFECT } from "./seats";
import { registerStory } from "./story";
import { buildOrgList, buildOrgPages, buildOrgSummaries, buildOrgSummary, buildOrgView, orgPageIds } from "./view";
import { registerWind } from "./wind";
import { say } from "../../../shared/lines";

declare module "../../../engine/registry" {
  interface QueryMap {
    /** Every organization for the GM view (`core.gm`, GM → Orgs): its page as the GM sees it, and who holds each power there and why; with `only`, those it names, each built alone. */
    "orgs.gm": (ctx: ReadContext, only?: readonly string[]) => OrgGmView[];
  }
  interface ServiceMap {
    /** What an act for an organization records beside its effects, in their unit: a payment counted toward its payer's month (`orgs.spent`), and its History line (`orgs.log`). */
    "orgs.acted": (ctx: ReadContext, act: OrgAct) => LedgerEvent[];
  }
}

/** Literal forms accepted by the organization controls. A plan keeps a null part and clears it with empty text. */
function gmArg(type: string, key: string, value: JsonValue): boolean {
  const word = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  const list = Array.isArray(value) && value.every(word);
  if (type === PLAN_EFFECTS.order || type === PLAN_EFFECTS.goal) {
    if (key === "to") return value === null || typeof value === "string" || list;
    if (key === "when") return value === null || typeof value === "string" || Number.isFinite(value);
    if (["window", "lead", "goal", "where", "text"].includes(key)) return value === null || typeof value === "string";
  }
  switch (key) {
    case "change": return parseOrgOp(value) !== null;
    case "default": case "no_report": case "remove": case "revocable": case "keep": return typeof value === "boolean";
    case "cash": case "ratio": case "payment": case "month": case "seats": case "cents": case "units": return Number.isFinite(value);
    case "quorum": case "pass": case "days": case "approval_days": return value === "" || value === null || value === "default" || Number.isFinite(value);
    case "vote_by": case "entry": return value === null || typeof value === "string";
    case "until": return typeof value === "string" || (type === "orgs.delegate" && (value === null || Number.isFinite(value)));
    case "names": return list;
    case "keys": return value === null || typeof value === "string" || list;
    case "powers": return (type === "orgs.position" && (value === null || value === "")) || word(value) || list;
    case "status": return isPlanStatus(value);
    case "source": return PLAN_SOURCES.some((source) => source === value);
    case "classes":
      return Array.isArray(value) && value.length > 0 && value.every((c) => isRecord(c) && word(c.id)
        && (c.label === undefined || typeof c.label === "string") && (c.votes === undefined || (typeof c.votes === "number" && Number.isFinite(c.votes) && c.votes >= 0)))
        && classesIn({ share_classes: value }).length === value.length;
    case "said": case "why": case "note": case "purpose": case "title": return typeof value === "string";
    default: return word(value);
  }
}

export const orgsPack: PackDef = {
  id: "orgs",
  label: "Organizations",
  version: 1,
  domain: null,
  requires: ["space", "economy", "relationships"],
  register(core) {
    const r: CoreRegistry = {
      ...core,
      effect: (def) => core.effect(def.gm && !def.gmArg ? { ...def, gmArg: (key, value) => gmArg(def.type, key, value) } : def),
    };
    // Someone acting for an organization (§3.5): the powers they hold by it, their limits, and who granted it; the link's `until` ends it.
    r.relation({
      id: ACTS_FOR,
      label: "Acts for",
      from: "*",
      to: "*",
      cardinality: "many_many",
      symmetric: false,
      fields: {
        powers: { type: "list", label: "Powers", of: "text" },
        payment: { type: "money", label: "Each payment at most", min: 0 },
        month: { type: "money", label: "Each month at most", min: 0 },
        accounts: { type: "list", label: "Only these accounts", of: "ref" },
        by: { type: "ref", label: "Granted by" },
      },
      pack: "orgs",
    });
    for (const rule of ORG_LINTS) r.lint(rule);
    for (const def of ORG_EVENTS) r.event(def);
    r.service("orgs.acted", orgsActed);
    // A History line the GM writes, beside a change made in GM → Orgs or by an agent's org op (§6.1, §7.2), with the people its words name (`names`), as `orgLog` keeps them.
    r.effect({ type: "orgs.note", args: ["org", "text", "by?", "names?"], gm: true, resolve: (a, ctx) => (strOf(a.org) !== "" && strOf(a.text) !== "" ? [orgLog(ctx, strOf(a.org), strOf(a.text), { ...(strOf(a.by) !== "" ? { by: strOf(a.by) } : {}), names: Array.isArray(a.names) ? a.names.filter((n): n is string => typeof n === "string" && n !== "") : [] })] : { code: "bad_args", reason: say("why_a_history_line_needs_an_organization_and") }) });
    r.view({ panel: ORGS_LIST_PANEL, build: (ctx) => buildOrgList(ctx) as unknown as JsonValue });
    // Each organization's page is read when it opens; the state view carries its summary.
    r.view({ panel: ORGS_ORG_PANEL, build: (ctx) => buildOrgPages(ctx) as unknown as JsonValue, items: { ids: (ctx) => orgPageIds(ctx), build: (ctx, _prefs, id) => buildOrgView(ctx, id, ctx.world.pov) as unknown as JsonValue | null }, apart: true });
    r.view({ panel: ORGS_SUMMARY_PANEL, build: (ctx) => buildOrgSummaries(ctx) as unknown as JsonValue, items: { ids: (ctx) => orgPageIds(ctx), build: (ctx, _prefs, id) => buildOrgSummary(ctx, id, ctx.world.pov) as unknown as JsonValue | null } });
    r.query("orgs.gm", (ctx, only) => buildOrgsGm(ctx, only));
    registerOrgActions(r);
    registerParty(r);
    registerFound(r);
    // Entry to places, keys and trespass (ORG-SPEC §3.9), the Premises section and Change entry (lane X).
    registerAccess(r);
    // The agents' organization op (`orgs.op`) and the reply's membership and employment channels (lanes T and R).
    registerStory(r);
    // Succession each slot, this chat's own switch for it, alerts and Coming up, People titles, Your organizations, the Plan and its follow-through off screen (lane L).
    r.event(ORGS_CONFIG_EVENT);
    r.effect(SUCCESSION_EFFECT);
    r.process(SEATS_PROCESS);
    registerFeed(r);
    registerPlan(r);
    registerFollow(r);
    // Winding up and merging companies (Phase 5, lane Z).
    registerWind(r);
    // Motions and requests for approval (ORG-SPEC Phase 5): decisions put to a vote, acts over a limit put to whoever holds the power above.
    registerMotions(r);
    registerApprovals(r);
    registerDecisions(r);
  },
};

export default orgsPack;

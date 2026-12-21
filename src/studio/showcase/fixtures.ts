// Milestone A, UX-SPEC §§1.3 and 4. Invented, viewer-bound data for the Lantern Strait.
// The 516-entry tray is one local stress fixture. Network clients supply paged slices.
import { PALETTES } from "../tokens";
import type {
  Action, Args, HostSlot, NodeOf, ScalarAmount, ViewNode, ViewSpecDocument,
} from "../../blueprints/viewspec";

export const slots = {
  "play.pov.folio": ["Story Folio", "The night watch"],
  "wiki.entity.infobox": ["Wiki", "A mariner’s field guide"],
  "cast.dossier.tab": ["Cast", "The pilot’s craft"],
  "world.atlas.lens": ["Atlas", "Northlight station"],
  "gm.desk.panel": ["GM Desk", "Financial Ledgers"],
  "timeline.receipt.card": ["Timeline", "Two tellings of the crossing"],
} satisfies Record<HostSlot, [string, string]>;

export const speaker = {
  name: "Iona Reed", voice_color_hex: PALETTES.parchment.light["--tone-pos"],
  line: "When the lantern goes dark, count the waves. The seventh will carry us through.",
};
const exact = (value: number, unit = "crowns") => ({ kind: "exact" as const, value, unit });
const silver: ScalarAmount = { kind: "vague", prose: "a handful of silver", band: "modest" };
const empty = (title: string, body: string, primaryAction?: Action): NodeOf<"EmptyNotice"> =>
  ({ type: "EmptyNotice", title, body, primaryAction });
const entryForm: NodeOf<"VerbForm"> = {
  type: "VerbForm", triggerLabel: "Log a payment", title: "Add a payment to the log", verb: "bp.harbor.pay",
  audience: "pov_actor", inputSchemaRef: "payment", previewMode: "dry_run", submitLabel: "Save payment",
  fields: [
    { kind:"entity_query", key:"payee", label:"Recipient", required:true, entityKinds:["person"], placeholder:"Find a crew member" },
    { kind: "amount", key: "sum", unit: "Crowns", min: 0.01, step: 0.01, label: "Payment", required: true },
    { kind: "enum", key: "reason", label: "Purpose", required: true, options: ["Passage", "Supplies", "Wages"] },
    { kind: "number", key: "shares", label: "Crew shares", min: 1, step: 1, required: true },
    { kind: "toggle", key: "advance", label: "Pay in advance" },
  ],
  defaults: { payee: "pilot", sum: exact(12, "Crowns"), reason: "Passage", shares: 2, advance: false },
};

type Ledger = NodeOf<"LedgerTable">;
function review(label: string, verb: string, id: string, variant: NodeOf<"ActionButton">["variant"] = "secondary"): NodeOf<"ActionButton"> {
  return { type: "ActionButton", variant, label, verb, args: { id }, audience: "gm_steward" };
}
const harbors = ["Kestrel Bay", "Northlight", "Glass Hook", "Cinder Quay", "Plover Sound", "Whitecap"];
const tiers = ["Holding", "Subsidiary", "Account", "Wallet card"];
const rows: Ledger["rows"] = Array.from({ length: 516 }, (_, i) => {
  const group = Math.floor(i / 4), depth = i % 4;
  const id = `book-${i}`;
  const harbor = harbors[group % harbors.length];
  const title = [harbor + " Trust", "Chandlery", "Tide dues", "Pilot’s purse"][depth] + " · " + (Math.floor(group / harbors.length) + 1);
  const before = exact((group + 1) * [2140, 450, 68, 12][depth]);
  const after = (i % 7 === 3) ? silver : exact(before.value + 6);
  const edit: NodeOf<"VerbForm"> = {
    type: "VerbForm", triggerLabel: "Edit", title: `Adjust ${title}`, verb: "bp.harbor.edit", audience: "gm_steward",
    inputSchemaRef: "reconcile", defaults: { id, sum: after }, previewMode: "dry_run", submitLabel: "Save adjustment",
    fields: [{ kind: "amount", key: "sum", label: "Proposed balance", unit: "crowns", required: true }],
  };
  const reject = review("Reject", "bp.harbor.reject", id, "danger");
  reject.confirm = { title: `Reject ${title}?`, body: "Keep the earlier balance for this one entry." };
  return {
    id, parentId: depth ? `book-${i - 1}` : undefined, badge: { label: "Pending", tone: "warn" },
    cells: { title, tier: tiers[depth], port: harbor, custodian: i % 2 ? "Orin Vale" : "Iona Reed", due: `${1 + i % 28} Frostfall` },
    diff: { before, after }, actions: [review("Accept", "bp.harbor.accept", id), edit, reject],
  };
});
export const ledger: Ledger = {
  type: "LedgerTable", primaryColumn: "title", secondaryColumn: "tier", rows,
  columns: [
    { key: "title", label: "Name" }, { key: "tier", label: "Kind" }, { key: "port", label: "Port" },
    { key: "custodian", label: "Held by" }, { key: "due", label: "Due" },
  ],
  batchActions: [review("Approve Batch", "bp.harbor.approve", "batch", "primary")],
  pagination: { total: rows.length },
  emptyNotice: empty("No payments to review", "New entries from the ship’s log will appear here."),
};

const floors = ["SB", "F1", "F2", "F3", "F4", "Roof", "Grounds"].map(label => ({ id: label, label }));
const titles = [
  ["Salt store", "Cistern", "Vault"], ["Chart room", "Great hall", "Gallery"], ["Mess", "Galley", "Pantry"],
  ["Workshop", "Library", "Cabin"], ["Lookout", "Lamp room", "Stairs"], ["West walk", "Beacon", "East walk"],
  ["Courtyard", "Garden", "Pier"],
];
const map: NodeOf<"ParcelMap"> = {
  type: "ParcelMap", geometryMode:"metric_grid", floors, activeFloorId: "F1", gridMeta: { scaleMeters: 1, width: 34, height: 18 },
  parcels: floors.flatMap(({ id }, i) => titles[i].map((label, j) => ({
    id: id + j, label, floorId: id, x: 1 + j * 10 + (j === 2 ? 2 : 0), y: 1, width: j === 1 ? 12 : 10, height: 16,
    anchorZone: ["By the west rail", "Beside the bell", "At the arch"][j],
    metrics: { yield: i + j ? `${i + j + 1} crates` : "1 crate", fertility: `${35 + i * 4 + j * 5}%`, suspicion: ["Low", "Guarded", "High"][j] },
  }))),
  portals: floors.flatMap(({ id }) => [
    { id: id + "-west", label: "West arch", x: 11, y: 8, from: id + 0, to: id + 1, traversal: "open" as const, visual: "clear" as const, attenuationDb: 0 },
    { id: id + "-east", label: "East door", x: 23, y: 12, from: id + 1, to: id + 2, traversal: "locked" as const, visual: "opaque" as const, attenuationDb: 28 },
  ]),
  tokens: floors.flatMap(({ id }, i) => [0, 1, 2].map((j) => ({
    id: `${id}-crew-${j}`, label: [
      ["Evan", "Rye", "Fern"], ["Iona", "Orin", "Pip"], ["Lark", "Nell", "Sol"], ["Ada", "Tor", "Bay"],
      ["Moth", "Nia", "Kite"], ["Dove", "Leo", "Ro"], ["Linden", "Ash", "Kit"],
    ][i][j], parcelId: id + j, anchorZone: ["By the west rail", "Beside the bell", "At the arch"][j],
    x: [7, 16, 28][j], y: [9, 8, 12][j], facingDeg: j === 2 ? 180 : 0,
  }))),
  lenses: [{ id: "goods", label: "Yield", metricKey: "yield" }, { id: "soil", label: "Fertility", metricKey: "fertility" },
    { id: "watch", label: "Suspicion", metricKey: "suspicion" }],
  focusOverlay: { tokenId: "F1-crew-0", clearMeters: 3, muffledMeters: 5.8, sightMeters: 8 },
};
const skills: NodeOf<"Constellation"> = {
  type:"Constellation",layout:"sugiyama",
  poolBar:{type:"ProgressBar",label:"Practice budget",current:12,max:16,unit:"hours"},
  domainBadges:[{label:"Pilots’ guild",icon:"✦",tone:"info"}],
  nodes: ["Pilotage", "Read the shoals", "Night sailing", "Sound the deep", "Find a channel", "Steer by starlight"].map((label, i) => ({
    rank:i<2 ? 2 : 0,maxRank:5,domainBadge:{label:i<2 ? "Certified" : i===5 ? "Restricted" : "Training"},
    id: String(i), label, tier: i === 0 ? 0 : i <= 2 ? 1 : 2,
    state: i < 2 ? "active" : i === 5 ? "locked" : "available",
    summary: [
      "Guide a ship through familiar waters.", "Tell the depth of a sandbank by the way the surface breaks.",
      "Pick out the seam between two currents by moonlight.", "Work the lead line in heavy weather.",
      "Trace a safe path between the outer reefs.", "Learn night sailing before navigating without a beacon.",
    ][i],
    verbForm:i<2 ? undefined : {
      type: "VerbForm", triggerLabel: "Learn this skill", title: label, verb: "bp.pilot.learn", audience: "pov_actor",
      inputSchemaRef: "practice", previewMode: "dry_run", submitLabel: "Learn skill",
      fields: [{ kind: "number", key: "hours", label: "Hours of practice", min: 1, max: 12, step: 1, slider: true }],
      defaults: { skill: String(i), hours: 3 },
    },
  })),
  edges: [["0", "1"], ["0", "2"], ["1", "3"], ["1", "4"], ["2","4"],["2", "5"]].map(([from,to],i)=>({from,to,kind:"Prerequisite",
    label:i===4 ? "Supports" : "Requires",polarity:i===4 ? "positive" : "neutral"})),
};
const plates: NodeOf<"FolioCard"> = {
  type: "FolioCard", layout: "grid", emptyNotice: empty("No plates yet", "Add an entry to the field guide to see it here."),
  cards: [
    ["The bell buoy", "A warning in brass", "The smaller of the two bells sounds first. Keep to its left until both fall silent.", "Channel"],
    ["The white sail", "A letter carried on the tide", "Only the harbor pilot may fly an unmarked sail through the strait after dusk.", "Passage"],
    ["The last light", "A promise to the shore", "The keeper leaves the lens uncovered until the last fishing boat has come in.", "Beacon"],
  ].map(([title, flavorCue, body, label], i) => ({
    id: label, title, flavorCue, body, subtitle: `Plate 0${i + 1} · ${label}`, imageMediaId: label,
    metrics: { type: "MetricRow", items: [{ label: "Distance", value: exact([2, 7, 12][i], "miles") }] },
  })),
};

const reefs:NodeOf<"ParcelMap">={
  type:"ParcelMap",geometryMode:"hex_grid",gridMeta:{width:34,height:20,scaleMeters:400},
  hexMeta:{radius:3.6,orientation:"pointy"},tokens:[],portals:[],
  lenses:[{id:"travel",label:"Travel time",metricKey:"cost"}],
  parcels:[[0,0],[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]].map(([q,r],i)=>({
    id:"reef-"+i,q,r,x:0,y:0,width:7.2,height:7.2,label:["Shoal","Ferry","Rocks","Sound","Quay","Cove","Reach"][i],
    anchorZone:i===2 ? "Sharp reefs" : "Open channel",metrics:{cost:(i+1)+" h"},
  })),
};
const crossings:NodeOf<"ParcelMap">={
  type:"ParcelMap",geometryMode:"node_route_map",gridMeta:{width:40,height:22,scaleMeters:1000},
  portals:[],tokens:[],lenses:[],
  parcels:[[2,10],[16,2],[30,11],[16,15]].map(([x,y],i)=>({
    id:"port-"+i,label:harbors[i],x,y,width:8,height:5,anchorZone:"Harbor entrance",
  })),
  routes:[[0,1],[1,2],[2,3],[0,3]].map(([a,b],i)=>({from:"port-"+a,to:"port-"+b,label:i ? "days" : "day",weight:i+1,bidirectional:i!==3})),
};
const board:NodeOf<"BoardView">={
  type:"BoardView",emptyNotice:empty("No leads yet","Clues gathered on the voyage will appear here."),
  columns:["Unexplored","Following","Resolved"].map((label,i)=>({
    id:"stage-"+i,label,count:2,cards:[0,1].map(k=>{
      const n=i*2+k;
      return {id:"clue-"+n,title:["A second bell","A torn sail","The western light","A broken compass","The missing pilot","An empty purse"][n],
        subtitle:harbors[n],badges:[{label:n ? (n+1)+" hours" : "1 hour"}],body:[
          "Two bells sounded beyond the bar even though the northern buoy has been ashore for repairs all winter.",
          "Ask the sailmaker about the patch sewn into the white canvas.",
          "The watch log says the light went out at midnight. Orin remembers seeing it burn until dawn.",
          "Someone put the needle back in upside down.","Iona found his skiff tied to the east ladder.","The crew split the last six crowns.",
        ][n]};
    }),
  })),
};
const matrix:NodeOf<"MatrixGrid">={
  type:"MatrixGrid",rows:harbors.map((label,i)=>({id:"port-"+i,label})),
  columns:["Spring","Summer","Autumn","Winter"].map((label,i)=>({id:"season-"+i,label})),
  cells:harbors.flatMap((_,r)=>[0,1,2,3].map(c=>({rowId:"port-"+r,columnId:"season-"+c,
    value:(r+1)*[3,5,4,2][c]+" crossings",icon:c===3 ? "❄" : undefined}))),
};

export const showcaseDocuments: ViewSpecDocument[] = [
  { hostSlot:"play.pov.folio",workspace:{archetype:"dossier"},readOnlyMode:"strip_with_fallback",
    readOnlyCopy:"Log a payment in Full Studio.",nodes: [
    { type: "MetricRow", items: [
      { label: "Heading", value: "North by east", mobilePriority: true },
      { label: "Wind", value: exact(14, "knots"), mobilePriority: true },
      { label: "In your purse", value: silver, mobilePriority: true },
      { label: "Provisions", value: exact(6, "days"), delta: "−1" },
    ] },
    { type: "ProgressBar", label: "Distance sailed", current: 18, max: 30, unit: "miles", thresholds: [{ at: 24, tone: "warn" }] },
    { type: "BadgeStrip", badges: [
      { label: "Under sail", tone: "pos", icon: "✦" }, { label: "Fog bank ahead", tone: "warn", tooltip: "Visibility drops beyond the bell buoy." },
    ] },
    entryForm,
    { type: "Accordion", summary: "Ship’s log", children: [
      { type: "KeyValueList", entries: [{ label: "Last port", value: "Kestrel Bay" }, { label: "Watch", value: "Second bell" }] },
    ] },
  ] },
  { hostSlot:"wiki.entity.infobox",workspace:{archetype:"board"},readOnlyMode:"strip_with_fallback",nodes:[board,
    {type:"Callout",title:"Seasonal crossings",tone:"info",body:"Compare the number of sailings from each port."},matrix,plates] },
  { hostSlot:"cast.dossier.tab",workspace:{archetype:"constellation"},readOnlyMode:"strip_with_fallback",nodes: [
    { type: "EntityLink", label: "Iona Reed", entityId: "pilot", kindBadge: "Pilot" },
    { type: "KeyValueList", entries: [
      { label: "Oath", value: "Bring the stranded crew home before the first winter storm." },
      { label: "Contact", value: "Orin Vale", entityRef: "keeper", note: "Keeper of the northern light" },
    ] }, skills,
    { type: "CycleDial", label: "Winter tide", segments: 8, filled: 5, currentPhaseLabel: "First frost", nextThresholdLabel: "Three days to spring tide", tone: "info" },
    { type: "CycleDial", label: "Pilots’ guild", segments: 6, filled: 4, currentPhaseLabel: "In good standing", nextThresholdLabel: "Two votes to a charter", tone: "pos" },
    { type: "CycleDial", label: "Harbor watch", segments: 12, filled: 9, currentPhaseLabel: "On alert", nextThresholdLabel: "Three reports until curfew", tone: "warn" },
  ] },
  { hostSlot:"world.atlas.lens",workspace:{archetype:"spatial_overlay"},readOnlyMode:"strip_with_fallback",nodes:[map,
    {type:"Callout",title:"Through the reefs",tone:"info",body:"Read the sailing time for each stretch of water."},reefs,
    {type:"Callout",title:"Coastal routes",tone:"info",body:"Follow the arrows between ports."},crossings] },
  { hostSlot:"gm.desk.panel",workspace:{archetype:"ledger"},readOnlyMode:"strip_with_fallback",nodes: [
    { type: "Callout", title: "Reconcile harbor dues", tone: "info", body: "Review each proposed balance or approve the pending entries together. Estimates stay in the pilot’s own words." },
    ledger,
  ] },
  { hostSlot:"timeline.receipt.card",workspace:{archetype:"timeline"},readOnlyMode:"strip_with_fallback",nodes: [
    { type: "ComparisonSplit", leftLabel: "Take A", rightLabel: "Take B", deltaSummary: "In the second telling, the crew hears the bell in time to turn.",
      left: [{ type: "Callout", tone: "warn", title: "Running aground", body: "A gull rose off the sand ahead. By the time Iona saw its feet, the keel was grinding on the shoal." }],
      right: [{ type: "Callout", tone: "pos", title: "Clear water", body: "The small bell sounded twice. Iona put her shoulder to the tiller and felt the current take the bow." }] },
    { type: "TimelineList", filters: ["Passage", "Accounts"], items: [
      { id: "dawn", storyDate: "3 Frostfall · Dawn", title: "The pilot signs on", body: "Iona agrees to take the north passage.",
        badges: [{ label: "Passage" }], sourceReceiptRef: "dawn" },
      { id: "dusk", storyDate: "3 Frostfall · Dusk", title: "The keeper pays the crew", badges: [{ label: "Accounts" }], sourceReceiptRef: "dusk" },
    ], emptyNotice: empty("No matching events", "Choose All to see the full crossing.") },
    { type: "EmptyNotice", title: "No favorite telling yet", body: "Keep a telling here for your next reading.",
      primaryAction: { type: "ActionButton", label: "Pin Take B", variant: "secondary", verb: "bp.log.pin", audience: "pov_actor" } },
    { type: "ActionButton", label: "Remove the dusk entry", variant: "danger", verb: "bp.log.remove", audience: "pov_actor",
      confirm: { title: "Remove the dusk entry?", body: "Remove one payment note from this timeline." } },
  ] },
];

export function planChange(docs: ViewSpecDocument[], action: Action, args: Args) {
  let summary = "";
  function update(n: ViewNode): ViewNode {
    if (n.type === "Accordion" && action.verb === "bp.harbor.pay") {
      const sum = args.sum;
      if (typeof sum !== "object") throw Error("Choose an amount.");
      const name = args.payee === "pilot" ? "Iona Reed" : "Orin Vale";
      const amount = sum.kind === "exact" ? `${sum.value} crowns` : sum.prose;
      summary = `${name} receives ${amount} for ${String(args.reason).toLowerCase()}${args.advance ? " in advance" : ""} (${args.shares} crew ${args.shares === 1 ? "share" : "shares"}).`;
      return { ...n, children: [...n.children, { type: "Callout", tone: "pos", title: args.advance ? "Advance payment" : "Payment", body: summary }] };
    }
    if (n.type === "Constellation" && action.verb === "bp.pilot.learn") {
      const skill = n.nodes.find(s => s.id === args.skill);
      if (skill?.state !== "available") throw Error("Choose an available skill.");
      const hours=Number(args.hours);
      if (!n.poolBar || n.poolBar.current<hours) throw Error("Choose fewer hours.");
      summary = `${skill.label} becomes active after ${args.hours} ${args.hours === 1 ? "hour" : "hours"} of practice.`;
      return { ...n,poolBar:{...n.poolBar,current:n.poolBar.current-hours}, nodes: n.nodes.map(s => s === skill ? { ...s, state: "active",verbForm:undefined,rank:(s.rank ?? 0)+1,domainBadge:{label:"Certified"} } :
        s.state === "locked" && n.edges.some(e => e.from === skill.id && e.to === s.id) ? { ...s, state: "available",domainBadge:{label:"Training"} } : s) };
    }
    if (n.type === "LedgerTable" && action.audience === "gm_steward") {
      const batch = action.verb === "bp.harbor.approve";
      const edit = action.verb === "bp.harbor.edit";
      const reject = action.verb === "bp.harbor.reject";
      if (!batch && !edit && !reject && action.verb !== "bp.harbor.accept") throw Error("Choose a ledger action.");
      let count = 0;
      const updated = n.rows.map((row): Ledger["rows"][number] => {
        if ((!batch && row.id !== args.id) || (!edit && row.badge?.label !== "Pending")) return row;
        count++;
        if (edit) {
          if (!row.diff || typeof args.sum !== "object") throw Error("Choose an amount.");
          const previous = row.diff.after;
          const before = typeof previous === "object" ? previous.kind === "exact" ? previous.value + " crowns" : previous.prose : previous;
          summary = `${row.cells.title} changes from ${before} to ${args.sum.kind === "vague" ? args.sum.prose : args.sum.value + " crowns"}.`;
          const original = ledger.rows.find(r => r.id === row.id)!;
          return { ...row, diff: { ...row.diff, after: args.sum }, badge: { label: "Pending", tone: "warn" },
            actions: original.actions?.map(a => a.type === "VerbForm" ? { ...a, defaults: args } : a) };
        }
        summary = `${reject ? "Rejected" : "Accepted"} the proposed balance for ${row.cells.title}.`;
        return { ...row, badge: { label: reject ? "Rejected" : "Accepted", tone: reject ? "neg" : "pos" },
          actions: row.actions?.filter(a => a.type === "VerbForm") };
      });
      if (batch && count) summary = `Approved ${count} pending ${count === 1 ? "balance" : "balances"}.`;
      return { ...n, rows: updated, batchActions: updated.some(r => r.badge?.label === "Pending") ? ledger.batchActions : undefined };
    }
    if (n.type === "EmptyNotice" && action.verb === "bp.log.pin") {
      summary = "Pinned Take B to your reading list.";
      return { type: "Callout", tone: "pos", title: "Favorite telling", body: "Take B · Clear water" };
    }
    if (n.type === "TimelineList" && action.verb === "bp.log.remove" && n.items.some(i => i.id === "dusk")) {
      summary = "Removed the dusk payment note.";
      return { ...n, items: n.items.filter(i => i.id !== "dusk") };
    }
    return n;
  }
  const next = docs.map(d => {
    const nodes = d.nodes.map(update).filter(n => !(n.type === "ActionButton" && n.verb === "bp.log.remove" && action.verb === n.verb));
    return nodes.length !== d.nodes.length || nodes.some((n, i) => n !== d.nodes[i]) ? { ...d, nodes } : d;
  });
  if (!summary) throw Error("No matching change.");
  return { summary, next };
}

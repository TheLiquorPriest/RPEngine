// CORE §15.4, API §13.1 and UX §13.3. The board stores only its owner's notes and links.
import { arr, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { definePackV53 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { entity, guestTools, integer, natural, record } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import type { PackV53Meta } from "../v53-domain";
import { investigationSource } from "./domain";

const id = "investigations-mysteries";
const boardAuthority = {
  authorityTargets: [{ arg: "boardId", tableId: "case_boards" }],
  authorityTargetResolvers: [{ arg: "boardId", blueprintId: id, tableId: "case_boards", lookupMode: "record_id" }],
} as const;

export const v53Meta = {
  declarations: {
    artifactArchetypeBindings: [{ archetypes: ["CaseExhibit"], deliveryMode: "advisory_hook", fallbackTableId: "clue_pins" }],
    actorBriefProjectors: [{
      slot: "custom_pressure", customSlotKey: "open_contradiction", label: "Open contradiction", tableId: "working_hypotheses",
      matchMode: "owner", includeStatuses: ["hunch", "working_theory"], excludeStatuses: ["confirmed", "refuted", "archived"],
      textFields: ["contradictionNote", "statement"],
    }],
  },
  verbAuthority: {
    pin_clue_to_caseboard: boardAuthority,
    link_evidence_nodes: boardAuthority,
    log_hypothesis_or_contradiction: boardAuthority,
    archive_solved_lead: {
      authorityTargets: [{ arg: "pinId", tableId: "clue_pins" }],
      authorityTargetResolvers: [{ arg: "pinId", blueprintId: id, tableId: "clue_pins", lookupMode: "record_id" }],
    },
  },
  epistemicLenses: ["personal", "witnessed_only"], hostEngines: ["WorkspaceShell", "GraphCanvas"],
  suiteId: "investigations", workspaceAppId: "caseboard-vows-calendar", mapOverlayProjections: [],
  graphCanvas: { mode: "caseboard", tableId: "clue_pins", edgeTableId: "evidence_edges",
    fromField: "fromPinId", toField: "toPinId", labelField: "label", xField: "posX", yField: "posY" },
  artifactContracts: [{ archetype: "CaseExhibit", tableId: "clue_pins", witnessField: "visibleToEntityIds", sourceField: "sourceRef" }],
  pressureEmitters: [{ emitterId: "open_contradiction", tableId: "working_hypotheses",
    actorField: "ownerEntityId", lens: "personal", templateKey: "open_contradiction", fields: ["contradictionNote"],
    requires: { contradictionNote: { present: true } } }],
  povAuthorityGrants: [],
} as const satisfies PackV53Meta;

const boardFields = { ownerEntityId: text, title: text, focusQuestion: text };
const board = obj({ ...boardFields, boardId: text, status: oneOf(["open","closed"]), nextRow: natural });
const own = { boardId: text, actorEntityId: text };
const parent = { boardId: text, ownerEntityId: text };
const clue = { sourceKind: oneOf(["chronicle_beat","diegetic_artifact","wiki_article","entity","manual"]),
  sourceRef: text, title: text, excerptMd: opt(text), posX: num(), posY: num() };
const pin = obj({ ...parent, ...clue, pinId: text, createdClockMs: opt(integer), status: oneOf(["active","archived"]),
  visibleToEntityIds: arr(text,{minItems:1,maxItems:1}) });
const relation = { fromPinId: text, toPinId: text, label: text,
  relationKind: oneOf(["supports","contradicts","timeline","suspect","alibi","motive"]) };
const edge = obj({ ...parent, ...relation, edgeId: text });
const theory = { statement: text, confidence: oneOf(["hunch","working_theory","confirmed","refuted"]), contradictionNote: opt(text) };
const hypothesis = obj({ ...parent, ...theory, hypothesisId: text });
const refs = [record("boardId","case_boards","cascade"),entity("ownerEntityId")];
const index = { ownerEntityId: "ownerEntityId", parentRecordId: "boardId" };

export const investigationsMysteriesBlueprint = definePackV53({
  ...rules(id,"Investigations","Pin clues, connect accounts and examine your own theories."),
  components: [], guestSource: guestTools + investigationSource,
  tables: [
    defineBlueprintTable({ tableId: "case_boards", schema: board, uniqueBy: "boardId",
      indexMap: { ownerEntityId: "ownerEntityId", statusKey: "status", sortText: "title" },
      refs: [entity("ownerEntityId")], omnibarIndex: { label: "title", subtitle: "focusQuestion" } }),
    defineBlueprintTable({ tableId: "clue_pins", schema: pin, uniqueBy: "pinId",
      indexMap: { ...index, sortText: "title", sortNum: "createdClockMs", statusKey: "status" }, refs, omnibarIndex: { label: "title" } }),
    defineBlueprintTable({ tableId: "evidence_edges", schema: edge, uniqueBy: ["boardId","fromPinId","toPinId","relationKind"],
      indexMap: { ...index, sortText: "label", statusKey: "relationKind" },
      refs: [...refs,record("fromPinId","clue_pins","cascade"),record("toPinId","clue_pins","cascade")],
      omnibarIndex: { label: "label", subtitle: "relationKind" } }),
    defineBlueprintTable({ tableId: "working_hypotheses", schema: hypothesis, uniqueBy: "hypothesisId",
      indexMap: { ...index, sortText: "statement", statusKey: "confidence" }, refs,
      omnibarIndex: { label: "statement", subtitle: "confidence" } }),
  ],
  verbs: [
    verb("pin_clue_to_caseboard","Pin to Caseboard","Place your own excerpt or note on the board.","pov_actor",
      obj({ ...own, ...clue, sourceRef: opt(text), posX: opt(num()), posY: opt(num()), pinId: opt(text) }),pin,"pinClue"),
    verb("link_evidence_nodes","Connect clues","Draw a connection between two open leads on this board.","pov_actor",
      obj({ ...own, ...relation }),edge,"connect"),
    verb("log_hypothesis_or_contradiction","Record a theory","Keep a theory and the facts you think count against it.","pov_actor",
      obj({ ...own, ...theory, hypothesisId: opt(text) }),hypothesis,"logTheory"),
    verb("archive_solved_lead","Archive a lead","Keep a solved lead with its original connections.","pov_actor",
      obj({ ...own, pinId: text }),pin,"archive"),
    verb("create_case_board","Open a case","Open an empty board for a question the investigator has raised.","gm_steward",
      obj({ ...boardFields, boardId: opt(text) }),board,"openBoard"),
  ],
  salienceEmitters: [{ emitterId: "open_contradiction", maxSlotsPerActor: 1 }],
  viewSpecs: packViews(id),
}, v53Meta);

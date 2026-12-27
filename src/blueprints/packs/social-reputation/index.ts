// CORE §§9, 15.3–4 and UX §13.3. Firsthand impressions and heard claims live in the observer's own records.
import { bool, lit, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { entity, guestTools, integer, names, natural } from "../economy-core/authoring";
import { rules, verb } from "../sheets/authoring";
import { recipientBatchGuestHelper, type PackV53Meta } from "../v53-domain";
import { socialSource } from "./domain";

const id = "social-reputation";
const v54 = {
  studioBindings: STUDIO_BINDINGS,
  actorBriefProjectors: [{
    slot: "custom_pressure", customSlotKey: "social_standing", label: "Reputation & standing", tableId: "standing_tracks",
    matchMode: "owner", textFields: ["label", "reputationLabel"],
  }],
} as const;

export const v53Meta = {
  v54,
  declarations: v54,
  verbAuthority: {
    record_personal_impression: {
      authorityTargets: [{ arg: "actorEntityId" }],
      authorityTargetResolvers: [{ arg: "actorEntityId" }],
    },
    trace_known_bridge: { readOnlyInspection: true, authorityTargetResolvers: [{ arg: "actorEntityId" }] },
    flag_rumor_or_press_item: {
      authorityTargets: [{ arg: "recordId", tableId: "rumor_waves" }, { arg: "recordId", tableId: "press_items" }],
      authorityTargetResolvers: [
        { arg: "recordId", blueprintId: id, tableId: "rumor_waves", lookupMode: "record_id" },
        { arg: "recordId", blueprintId: id, tableId: "press_items", lookupMode: "record_id" },
      ],
    },
  },
  epistemicLenses: ["personal", "witnessed_only"], hostEngines: ["WorkspaceShell", "GraphCanvas"],
  suiteId: "reputation", workspaceAppId: "orgs-governance-people", mapOverlayProjections: [],
  graphCanvas: { mode: "network", tableId: "relationship_impressions", fromField: "observerEntityId",
    toField: "targetEntityId", labelField: "trustBand", polarityField: "affectionBand" },
  artifactContracts: [{ archetype: "BroadcastClip", tableId: "press_items", witnessField: "visibleToEntityIds",
    sourceField: "sourceArtifactId" }],
  pressureEmitters: [
    { emitterId: "reputation_change", tableId: "standing_tracks", actorField: "actorEntityId", lens: "personal",
      templateKey: "reputation_change", fields: ["label", "reputationLabel"] },
    { emitterId: "scandal", tableId: "rumor_waves", actorField: "observerEntityId", lens: "witnessed_only",
      templateKey: "scandal", fields: ["headline"], requires: { scandalSubjectEntityId: { equalsField: "observerEntityId" } } },
  ],
  povAuthorityGrants: [],
} as const satisfies PackV53Meta;

const feelings = { targetEntityId: text, targetLabel: text, trustBand: text, affectionBand: text,
  leverageNote: opt(text), privateSummary: text, introducedByEntityId: opt(text) };
const impression = obj({ ...feelings, impressionId: text, observerEntityId: text, updatedClockMs: integer });
const standingFields = { actorEntityId: text, collectiveOrPlaceId: text, label: text, standingScore: integer,
  reputationLabel: text, publiclyKnown: bool() };
const standing = obj({ ...standingFields, trackId: text, useGrants: names });
const claim = { headline: text, claimText: text, status: oneOf(["circulating","disputed","fading"]), heardByEntityIds: names };
const privateFacts = { ...claim, originEntityId: opt(text), veracity: oneOf(["true","distorted","false","unknown"]) };
const delivery = { lens: lit("legal_omniscient"), nextRecipientIndex: natural, hasMore: bool() };
const subject = { scandalSubjectEntityId: opt(text) };
const updated = { updatedClockMs: opt(integer) };
const truth = obj({ ...privateFacts, ...subject, ...updated, ...delivery, rumorId: text });
const personal = { observerEntityId: text, flagged: bool(), flagNote: opt(text) };
const heard = obj({ ...claim, ...personal, ...subject, ...updated, rumorId: text });
const article = { outletLabel: text, headline: text, summary: text, subjectEntityIds: names,
  tone: text, visibleToEntityIds: names, sourceArtifactId: opt(text) };
const publication = { ...article, itemId: text, publishedClockMs: integer };
const press = union([obj({ ...publication, ...personal }),obj({ ...publication, ...delivery })]);
const observer = { ownerEntityId: "observerEntityId" };

export const socialReputationBlueprint = definePackV54({
  ...rules(id,"Relationships and reputation","Keep personal impressions, trace introductions and follow reports."),
  components: [], guestSource: guestTools + recipientBatchGuestHelper + socialSource,
  tables: [
    defineBlueprintTable({ tableId: "relationship_impressions", schema: impression, uniqueBy: ["observerEntityId","targetEntityId"],
      indexMap: { ...observer, targetEntityId: "targetEntityId", sortText: "targetLabel", statusKey: "trustBand", numA: "updatedClockMs" },
      refs: [entity("observerEntityId"),entity("targetEntityId"),entity("introducedByEntityId")],
      omnibarIndex: { label: "targetLabel", subtitle: "trustBand" } }),
    defineBlueprintTable({ tableId: "standing_tracks", schema: standing, uniqueBy: ["actorEntityId","collectiveOrPlaceId","label"],
      indexMap: { ownerEntityId: "actorEntityId", targetEntityId: "collectiveOrPlaceId", sortText: "label",
        numA: "standingScore", tags: "useGrants" }, refs: [entity("actorEntityId"),entity("collectiveOrPlaceId")],
      omnibarIndex: { label: "label", subtitle: "reputationLabel" } }),
    defineBlueprintTable({ tableId: "rumor_waves", schema: union([truth,heard]), uniqueBy: "rumorId",
      indexMap: { ...observer, sortText: "headline", sortNum: "updatedClockMs", statusKey: "status" }, refs: [entity("observerEntityId"),entity("originEntityId")],
      omnibarIndex: { label: "headline", subtitle: "status" } }),
    defineBlueprintTable({ tableId: "press_items", schema: press, uniqueBy: ["observerEntityId","sourceArtifactId"],
      indexMap: { ...observer, sortText: "headline", numA: "publishedClockMs", statusKey: "tone" },
      refs: [entity("observerEntityId")], omnibarIndex: { label: "headline", subtitle: "outletLabel" } }),
  ],
  verbs: [
    verb("record_personal_impression","Note an impression","Keep your own account of a person you know.","pov_actor",
      obj({ ...feelings, actorEntityId: text }),impression,"noteImpression"),
    verb("trace_known_bridge","Trace an introduction","Follow the connection through someone you remember.","pov_actor",
      obj({ actorEntityId: text, targetEntityId: text }),obj({ contact: text, through: text, introduction: text }),"traceBridge"),
    verb("flag_rumor_or_press_item","Flag a report","Mark a claim you heard or an article you saw.","pov_actor",
      obj({ actorEntityId: text, kind: oneOf(["rumor","press"]), recordId: text, flagged: bool(), note: opt(text) }),
      obj({ headline: text, flagged: bool() }),"flagReport"),
    verb("seed_rumor_wave","Start a rumor","Record a claim and who heard it, keeping its origin and truth private.","gm_steward",
      union([obj({ ...privateFacts, ...subject, rumorId: opt(text) }),obj({ rumorId: text })]),truth,"seedRumor"),
    verb("publish_press_item","Publish a report","Place a report in the hands of its readers.","gm_steward",
      union([obj(article),obj({ itemId: text })]),obj({ itemId: text, headline: text, readers: natural, hasMore: bool() }),"publishPress"),
    verb("update_standing_track","Update standing","Record standing and who knows it publicly.","gm_steward",
      obj({ ...standingFields, visibleToEntityIds: opt(names) }),standing,"updateStanding"),
  ],
  salienceEmitters: v53Meta.pressureEmitters.map(({emitterId}) => ({emitterId, maxSlotsPerActor: 2})),
  viewSpecs: packViews(id),
}, v53Meta);

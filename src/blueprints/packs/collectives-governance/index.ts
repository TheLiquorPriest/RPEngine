// CORE §§3.3, 9.3, 16.4, 16.7 and API §14.1. Charters own voting rules.
// Appointments project their powers into the kernel's office relations.
import { arr, bool, int, nullable, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { authorityGrantKindSchema, authorityGrantSchema } from "../../../kernel/types";
import { definePackV54 } from "../../sdk/declarations";
import { defineBlueprintTable, text } from "../../sdk/schema";
import { packViews } from "../views-v3-registry";
import { STUDIO_BINDINGS } from "./views-v3";
import { bps, entity, guestTools, integer, link, names, natural, positive, record, verb } from "../economy-core/authoring";
import { guidanceFragments } from "../sheets/authoring";
import { mapGeometry, mapGuestHelper, OFFICE_AUTHORITY_GRANTS, officeAuthorityGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { governanceViews } from "./views";
import { proceedings } from "./proceedings";

const charterFields = {
  collectiveEntityId:text,orgKind:oneOf(["organization","business","household","faction","trust","government","party",
    "guild","order","council","clan","syndicate"]),
  quorumBps:bps,passThresholdBps:int({minimum:1,maximum:10000}),signatoryThreshold:positive,
  label:text,bylawsSummary:opt(text),voteBasis:opt(oneOf(["members","trustees","shares"])),
  primaryStoreId:link,headquartersPlaceId:link,geometry:opt(mapGeometry),
  parentCollectiveEntityId:link,governanceStructure:opt(text),summary:opt(text),tags:opt(names),
  status:opt(oneOf(["active","suspended","dissolved"])),
};
const charter = obj({...charterFields,charterId:text});
const officeFields = {
  holderEntityId:link,title:text,department:opt(text),validUntilClockMs:opt(num()),
  status:opt(oneOf(["filled","vacant","suspended"])),
};
const newKind = oneOf(OFFICE_AUTHORITY_GRANTS);
const officeGrant = union([authorityGrantKindSchema, newKind, authorityGrantSchema, obj({
  kind:newKind,scopeEntityIds:opt(names),
  capMinorUnits:opt(natural),currency:opt(text),note:opt(text)})]);
const office = obj({collectiveEntityId:text,...officeFields,officeId:text,authorityGrants:arr(officeGrant),holderLabel:text});
const appointment = {
  officeId:opt(text),...officeFields,
  authorityGrants:opt(arr(officeGrant)),spendingLimitMinor:opt(natural),currency:opt(text),canVote:opt(bool()),
};
const collectiveInput = obj({
  ...charterFields,collectiveEntityId:opt(text),charterId:opt(text),label:opt(text),orgKind:opt(charterFields.orgKind),
  quorumBps:opt(bps),passThresholdBps:opt(charterFields.passThresholdBps),signatoryThreshold:opt(positive),
  officers:opt(arr(obj(appointment))),
});
const directiveFields = {officeId:text,title:text,instruction:text,dueClockMs:opt(int()),
  startAtClockMs:opt(integer),endAtClockMs:opt(integer)};
const directiveStatus = opt(oneOf(["scheduled","active","expired","fulfilled","revoked"]));
const directive = obj({...directiveFields,directiveId:text,collectiveEntityId:text,issuerEntityId:text,issuedClockMs:num(),
  status:directiveStatus});
const lawFields = {collectiveEntityId:text,placeId:text,title:text,lawText:text,geometry:opt(mapGeometry)};
const law = obj({...lawFields,lawId:text});
// Store links are optional descriptions of the proposal, never an instruction
// to move funds or a dependency on a mounted economy.
const linkedTransfer = obj({sourceAccountId:text,destAccountId:text,currency:text,amountMinor:positive,memo:opt(text)});
const proposal = {collectiveEntityId:text,proposerEntityId:text,title:text,summary:text,dueClockMs:opt(num()),
  linkedTransfer:opt(linkedTransfer)};
const badge = obj({label:text,icon:text,tone:oneOf(["info","warn","pos","neg"])});
const point = obj({id:text,entityId:opt(text),label:text,summary:text,domainBadge:badge,rank:natural,maxRank:natural});
const edge = obj({from:text,to:text,kind:text,label:text,polarity:oneOf(["positive","negative","neutral"])});
const motion = obj({
  ...proposal,motionId:text,status:oneOf(["open","passed","rejected","tabled"]),votesFor:names,votesAgainst:names,
  needsDecisionActorIds:names,unavailableActorIds:opt(names),decisionLabel:text,groupLabel:text,quorumBps:bps,passThresholdBps:bps,
  electorate:arr(obj({actorEntityId:text,label:text,weight:positive}),{minItems:1}),
  graphNodes:arr(point),graphEdges:arr(edge),voteLabel:text,
});

const collectivesGovernanceV54 = {
  studioBindings: STUDIO_BINDINGS,
  authorityProvider: {
    officeTableId: "offices", holderField: "holderEntityId", collectiveField: "collectiveEntityId",
    grantsField: "authorityGrants", validUntilField: "validUntilClockMs", activeStatuses: ["filled", "active"],
    relationType: "holds_office_in", relationIdPrefix: "office:",
  },
  periodSchedules: [{
    scheduleId: "directive_window", event: "onPeriodTick", cadence: "interval_elapsed", minGranularity: "narrative",
    sourceTableId: "directives", activeStatuses: ["scheduled", "active"], excludedStatuses: ["expired", "fulfilled", "revoked"],
    entitySelector: "owner", startAtField: "startAtClockMs", endAtField: "endAtClockMs",
  }],
  actorBriefProjectors: [{
    slot: "offices", tableId: "offices", matchMode: "owner",
    includeStatuses: ["filled", "active"], excludeStatuses: ["vacant", "suspended", "closed", "archived", "revoked", "expired"],
    textFields: ["obligation", "officeTitle", "title", "label"],
  }],
  competenceContributors: [{
    tableId: "offices", mode: "office_authority", activeStatusKey: "filled", validUntilField: "validUntilClockMs", idField: "officeId", titleField: "title",
  }],
} as const;

export const collectivesGovernanceV53Meta: PackV53Meta = {
  workspaceAppId: "orgs-governance-people", suiteId: "social_institutions",
  v54: collectivesGovernanceV54,
  declarations: collectivesGovernanceV54,
  verbAuthority: {
    issue_office_directive: {
      authorityGrant: "policy_directive",
      authorityTargets: [{ arg: "officeId", tableId: "offices" }],
      authorityTargetResolvers: [{ arg: "officeId", blueprintId: "collectives-governance", tableId: "offices", lookupMode: "record_id" }],
    },
    propose_or_vote_motion: {
      authorityTargets: [{ arg: "actorId" }, { arg: "motionId", tableId: "pending_votes" }],
      authorityTargetResolvers: [
        { arg: "actorId" },
        { arg: "motionId", blueprintId: "collectives-governance", tableId: "pending_votes", lookupMode: "actor_pair" },
      ],
    },
    inspect_charter_and_laws: {
      readOnlyInspection: true,
      authorityTargets: [{ arg: "collectiveEntityId" }],
      authorityTargetResolvers: [{ arg: "collectiveEntityId" }],
    },
  },
  epistemicLenses: ["active_office", "public_territory", "personal"], povAuthorityGrants: OFFICE_AUTHORITY_GRANTS,
  hostEngines: ["WorkspaceShell", "GraphCanvas", "MapCanvas"],
  artifactContracts: [],
  mapOverlayProjections: [
    {layerId:"jurisdiction",label:"Jurisdictions",tableId:"jurisdiction_laws",geometryField:"geometry",
      placeRefField:"placeId",fogPolicy:"public_territory"},
  ],
  pressureEmitters: [
    {emitterId:"office_duty",tableId:"offices",lens:"active_office",templateKey:"office_duty",fields:["title","status","validUntilClockMs"]},
    {emitterId:"office_duty",tableId:"pending_votes",lens:"personal",templateKey:"vote_due",fields:["title","groupLabel"]},
  ],
  graphCanvas:{mode:"hierarchy",tableId:"offices",fromField:"collectiveEntityId",toField:"holderEntityId",labelField:"title"},
};
export { collectivesGovernanceV53Meta as v53Meta };

export const collectivesGovernanceBlueprint = definePackV54({
  id:"collectives-governance",semver:"2.2.0",title:"Collectives & Orgs",dependencies:[],
  description:"Set voting rules, appoint officers and track decisions for a group.",
  defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
  components:[],relations:[],archetypes:[],guidanceFragments:guidanceFragments("collectives-governance"),guestSource:guestTools+officeAuthorityGuestHelper+mapGuestHelper+proceedings,
  evolveState:"evolveGovernance",
  salienceEmitters:[{emitterId:"office_duty",maxSlotsPerActor:2}],
  tables:[
    defineBlueprintTable({tableId:"directives",schema:directive,uniqueBy:"directiveId",
      indexMap:{ownerEntityId:"issuerEntityId",parentRecordId:"officeId",targetEntityId:"collectiveEntityId",
        statusKey:"status",sortText:"title",sortNum:"issuedClockMs",numB:"dueClockMs"},
      refs:[record("officeId","offices"),entity("collectiveEntityId"),entity("issuerEntityId")]}),
    defineBlueprintTable({tableId:"jurisdiction_laws",schema:law,uniqueBy:"lawId",
      indexMap:{ownerEntityId:"collectiveEntityId",placeId:"placeId",sortText:"title"},
      refs:[entity("collectiveEntityId"),entity("placeId")]}),
    defineBlueprintTable({tableId:"charters",schema:charter,uniqueBy:"collectiveEntityId",
      indexMap:{ownerEntityId:"collectiveEntityId",parentRecordId:"parentCollectiveEntityId",statusKey:"status",sortText:"label",sortNum:"quorumBps"},
      refs:[entity("collectiveEntityId"),entity("headquartersPlaceId","set_null"),entity("parentCollectiveEntityId","set_null")],
      omnibarIndex:{label:"label",subtitle:"orgKind"}}),
    defineBlueprintTable({tableId:"offices",schema:office,uniqueBy:"officeId",
      indexMap:{ownerEntityId:"holderEntityId",targetEntityId:"collectiveEntityId",statusKey:"status",sortText:"title"},
      refs:[entity("collectiveEntityId","cascade"),entity("holderEntityId","set_null")],
      omnibarIndex:{label:"title",subtitle:"department"}}),
    defineBlueprintTable({tableId:"motions",schema:motion,uniqueBy:"motionId",audiences:["pov_actor","gm_steward","author_horizon"],
      indexMap:{ownerEntityId:"collectiveEntityId",targetEntityId:"proposerEntityId",sortText:"title",statusKey:"status",
        tags:"needsDecisionActorIds",numB:"dueClockMs"},
      refs:[entity("collectiveEntityId","cascade"),entity("proposerEntityId")],
      omnibarIndex:{label:"title",subtitle:"groupLabel"}}),
    defineBlueprintTable({tableId:"pending_votes",uniqueBy:["motionId","actorEntityId"],
      schema:obj({motionId:text,actorEntityId:text,title:text,summary:text,groupLabel:text,status:oneOf(["open"])}),
      indexMap:{ownerEntityId:"actorEntityId",parentRecordId:"motionId",sortText:"title",statusKey:"status"},
      refs:[entity("actorEntityId","cascade"),record("motionId","motions","cascade")]}),
  ],
  verbs:[
    verb("publishLaw","Publish a law","Record the public law in force at a place.",
      obj({...lawFields,lawId:opt(text)}),law),
    povVerb("issue_office_directive","Issue a directive","Give instructions under your current office.",
      directiveFields,directive),
    verb("upsertDirective","Manage a directive","Set instructions, their effective dates and the status of a directive.",
      obj({...directiveFields,startAtClockMs:opt(nullable(integer)),endAtClockMs:opt(nullable(integer)),
        directiveId:opt(text),officeId:opt(text),title:opt(text),instruction:opt(text),
        collectiveEntityId:opt(text),issuerEntityId:opt(text),issuedClockMs:opt(integer),status:directiveStatus}),directive),
    povVerb("propose_or_vote_motion","Propose or vote","Bring a question to your group or cast your own vote.",
      {collectiveEntityId:text,motionId:opt(text),vote:opt(oneOf(["for","against"])),
        title:opt(text),summary:opt(text),dueClockMs:opt(int())},obj({motionId:text,title:text,status:text,voteLabel:text})),
    povVerb("inspect_charter_and_laws","Read charter and laws","Look up the rules of a group you belong to.",
      {collectiveEntityId:text,cursor:opt(text),q:opt(text)},obj({label:text,bylawsSummary:opt(text),quorumBps:bps,
        passThresholdBps:bps,voteBasis:charterFields.voteBasis,laws:arr(law),nextCursor:link})),
    verb("adoptCharter","Adopt a charter","Choose who votes and the quorum and approval needed.",
      obj({...charterFields,charterId:opt(text)}),charter),
    verb("upsert_collective","Create or edit an organization","Set the charter, parent organization, headquarters and officers together.",
      collectiveInput,charter,true),
    verb("assignOffice","Assign an office","Fill, suspend or vacate an office and update the powers attached to it.",
      obj({collectiveEntityId:text,...appointment}),office),
    verb("proposeMotion","Propose a motion","Open a vote with the current electorate and charter rules.",
      obj({...proposal,dueClockMs:opt(natural),motionId:opt(text),eligibleActorIds:opt(names)}),motion),
    verb("castVote","Cast a vote","Count one eligible vote and update outstanding decisions.",
      obj({motionId:text,actorEntityId:text,vote:oneOf(["for","against"])}),motion),
  ],
  hooks:[
    {hookId:"vacateOffices",event:"onEntityDeath",priority:0,minGranularity:"narrative",
      handlerSource:"async (input, bp) => vacateOffices(input.event.entityId)"},
    {hookId:"directiveWindow",event:"onPeriodTick",scheduleId:"directive_window",priority:25,minGranularity:"narrative",
      hookClass:"transactional",handlerSource:"async (input, bp) => settleDirectives(input.event)"},
  ],
  viewSpecs: [...packViews("collectives-governance"), ...governanceViews],
}, collectivesGovernanceV53Meta);

// CORE §§3.3, 9.3, UX §§4.2, 6.6–6.7. Charters own voting rules.
// Appointments project their powers into the kernel's office relations.
import { arr, bool, int, num, obj, oneOf, opt, union } from "@earendil-works/pi-schema";
import { authorityGrantKindSchema, authorityGrantSchema } from "../../../kernel/types";
import { defineBlueprint, defineBlueprintTable, text } from "../../sdk/schema";
import { bps, entity, guestTools, link, names, natural, positive, record, verb } from "../economy-core/authoring";
import { guidanceFragments } from "../sheets/authoring";
import { governanceViews } from "./views";
import { proceedings } from "./proceedings";

const charterFields = {
  collectiveEntityId:text,orgKind:oneOf(["organization","business","household","faction","trust","government","party"]),
  quorumBps:bps,passThresholdBps:int({minimum:1,maximum:10000}),signatoryThreshold:positive,
  label:text,bylawsSummary:opt(text),voteBasis:opt(oneOf(["members","trustees","shares"])),
  primaryStoreId:link,headquartersPlaceId:link,
  status:opt(oneOf(["active","suspended","dissolved"])),
};
const charter = obj({...charterFields,charterId:text});
const officeFields = {
  collectiveEntityId:text,holderEntityId:link,title:text,department:opt(text),validUntilClockMs:opt(num()),
  status:opt(oneOf(["filled","vacant","suspended"])),
};
const office = obj({...officeFields,officeId:text,authorityGrants:arr(authorityGrantSchema),holderLabel:text});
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

export const collectivesGovernanceBlueprint = defineBlueprint({
  id:"collectives-governance",semver:"2.0.0",title:"Collectives & Orgs",dependencies:[],
  description:"Set voting rules, appoint officers and track decisions for a group.",
  defaultGranularity:"detailed",defaultRuleBindingPolicy:"log_and_reconcile",
  components:[],relations:[],archetypes:[],guidanceFragments:guidanceFragments("collectives-governance"),guestSource:guestTools+proceedings,
  tables:[
    defineBlueprintTable({tableId:"charters",schema:charter,uniqueBy:"collectiveEntityId",
      indexMap:{ownerEntityId:"collectiveEntityId",statusKey:"status",sortText:"label",sortNum:"quorumBps"},
      refs:[entity("collectiveEntityId"),entity("headquartersPlaceId","set_null")],omnibarIndex:{label:"label",subtitle:"orgKind"}}),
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
    verb("adoptCharter","Adopt a charter","Choose who votes and the quorum and approval needed.",
      obj({...charterFields,charterId:opt(text)}),charter),
    verb("assignOffice","Assign an office","Fill, suspend or vacate an office and update the powers attached to it.",
      obj({...officeFields,officeId:opt(text),authorityGrants:opt(arr(union([authorityGrantKindSchema,authorityGrantSchema]))),
        spendingLimitMinor:opt(natural),currency:opt(text),canVote:opt(bool())}),office),
    verb("proposeMotion","Propose a motion","Open a vote with the current electorate and charter rules.",
      obj({...proposal,dueClockMs:opt(natural),motionId:opt(text),eligibleActorIds:opt(names)}),motion),
    verb("castVote","Cast a vote","Count one eligible vote and update outstanding decisions.",
      obj({motionId:text,actorEntityId:text,vote:oneOf(["for","against"])}),motion),
  ],
  hooks:[{hookId:"vacateOffices",event:"onEntityDeath",priority:0,minGranularity:"narrative",
    handlerSource:"async (input, bp) => vacateOffices(input.event.entityId)"}],
  viewSpecs:governanceViews,
});

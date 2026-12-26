// UX §§4.2, 6.6–6.7. Motion cards and voting graphs share one pinned page.
// Vacancies and the desk queue each have their own keyset and search.
import type { NodeOf } from "../../viewspec";
import { workspaceAudiences } from "../sheets/authoring";
import { choice, form, ledger, metrics, numberField, panel, pick, words, type Panel } from "../economy-core/authoring";

const group = pick("collectiveEntityId","Group","collective");
const charter = form("adoptCharter","Adopt a charter",[
  group,words("label","Charter name"),choice("orgKind","Group type",["organization","business","household","faction","trust","government","party"]),
  choice("voteBasis","Voting rights",["members","trustees","shares"]),
  numberField("quorumBps","Quorum (%)",0,true,10000),
  numberField("passThresholdBps","Approval (%)",1,true,10000),
  numberField("signatoryThreshold","Signatures required",1),words("bylawsSummary","Rules",false),
  pick("headquartersPlaceId","Headquarters","place",false),pick("primaryStoreId","Primary account","economy-core:accounts",false),
],{voteBasis:"members"});
const office = form("assignOffice","Assign an office",[
  group,pick("officeId","Existing office","collectives-governance:offices",false),words("title","Office title"),
  words("department","Department",false),pick("holderEntityId","Officer","person",false),
  choice("status","Appointment",["filled","vacant","suspended"]),{kind:"toggle",key:"canVote",label:"May vote"},
  numberField("spendingLimitMinor","Spending limit",0,false),words("currency","Currency",false),
]);
const propose = form("proposeMotion","Propose a motion",[
  group,pick("proposerEntityId","Proposed by","person"),words("title","Motion title"),words("summary","What would change"),
  pick("eligibleActorIds","Voting members","person",false,true),
]);
const vote = form("castVote","Cast a vote",[
  pick("motionId","Motion","collectives-governance:motions"),pick("actorEntityId","Voter","person"),
  choice("vote","Vote",["for","against"]),
]);
const diagram: NodeOf<"Constellation"> = {
  type:"Constellation",layout:"sugiyama",domainBadges:[
    {label:"Open",icon:"◷",tone:"warn"},{label:"Passed",icon:"✓",tone:"pos"},{label:"Rejected",icon:"×",tone:"neg"},
  ],
  nodes:[
    {id:"group",label:"Group",summary:"The charter sets the voting rules.",rank:1,maxRank:3},
    {id:"motion",label:"Motion",summary:"Members decide whether to approve the proposal.",rank:2,maxRank:3},
    {id:"vote",label:"Vote",summary:"Count support against the threshold.",rank:3,maxRank:3},
  ],
  edges:[{from:"group",to:"motion",kind:"deliberation",label:"Considers",polarity:"neutral"},
    {from:"motion",to:"vote",kind:"ballot",label:"Seeks approval",polarity:"positive"}],
};
const motions = ledger({title:"Motion",voteLabel:"Votes",groupLabel:"Group",status:"Status",decisionLabel:"Awaiting decisions from"},
  "No motions here","Propose a motion to open a vote.");
export const governanceViews: Panel[] = [
  panel("governance","Your Organizations & Households","charters",[
    metrics("Groups","Offices to fill","Open votes"),
    ledger({label:"Organization or household",orgKind:"Group type",status:"Status",voteBasis:"Voting rights"},
      "No organizations yet","Groups you belong to appear here with their offices and voting rules."),
    {type:"KeyValueList",entries:[{label:"Charter rules",value:"—"},{label:"Signatures required",value:"—"}]},
    charter,
  ],{
    audiences:workspaceAudiences,
    workspace:{id:"governance",archetype:"ledger",query:"charters",detailQuery:"selected"},
    queries:{
      charters:{tableId:"charters",sortBy:"sortText",limit:25},
      selected:{tableId:"charters",filters:{recordId:"$selectedId"}},
      groups:{tableId:"charters",aggregate:"count"},vacant:{tableId:"offices",aggregate:"count",filters:{statusKey:"vacant"}},
      pending:{tableId:"motions",aggregate:"count",filters:{statusKey:"open"}}},
    $bind:{"Charter rules":"selected.bylawsSummary","Signatures required":"selected.signatoryThreshold"},
    $agg:{"Groups":"groups","Offices to fill":"vacant","Open votes":"pending"},
  }),
  panel("motions","Proposals & Votes","motions",[
    motions,propose,
    {type:"Accordion",summary:"Voting alignment",defaultOpen:false,children:[
      diagram,
      {type:"MatrixGrid",title:"Votes by member",rows:[],columns:[],cells:[],emptyNotice:{type:"EmptyNotice",
        title:"No ballots to compare",body:"Member positions appear when a group opens a vote."}},
    ]},
  ],{audiences:workspaceAudiences,workspace:{id:"motions",archetype:"constellation",query:"motions"},
    queries:{motions:{tableId:"motions",sortBy:"sortText",limit:10},
      charters:{tableId:"charters",sortBy:"sortText",limit:50},
      offices:{tableId:"offices",sortBy:"sortText",limit:50}},
    $bind:{"Constellation.nodes":"motions.graphNodes","Constellation.edges":"motions.graphEdges",
      "Constellation.nodes.group.entityId":"charters.collectiveEntityId","Constellation.nodes.group.label":"charters.label",
      "Constellation.nodes.group.summary":"charters.orgKind","Constellation.nodes.group.badge":"charters.status",
      "Constellation.nodes.person.entityId":"offices.holderEntityId","Constellation.nodes.person.label":"offices.holderLabel",
      "Constellation.nodes.person.summary":"offices.title","Constellation.nodes.person.badge":"offices.status",
      "Constellation.edges.group.person.office.from":"offices.collectiveEntityId","Constellation.edges.group.person.office.to":"offices.holderEntityId",
      "Constellation.edges.group.person.office.label":"offices.title",
      "MatrixGrid.links.ballot":"motions.graphEdges","MatrixGrid.points":"motions.graphNodes"},
  }),
  panel("myDecisions","Needs Your Decision","pending_votes",[
    ledger({title:"Motion",groupLabel:"Group",summary:"What would change"},
      "No votes due","Open proposals that need your vote appear here."),
  ],{hostSlot:"play.pov.folio",audiences:["pov_actor"],readOnlyMode:"strip_with_fallback",
    queries:{entries:{tableId:"pending_votes",sortBy:"sortText",limit:25,filters:{ownerEntityId:"$selectedId",statusKey:"open"}}}}),
  panel("openVotes","Open Votes","pending_votes",[
    ledger({title:"Motion",groupLabel:"Group",summary:"What would change"},
      "No votes due","Open proposals that need your vote appear here."),vote,
  ],{audiences:workspaceAudiences,
    queries:{entries:{tableId:"pending_votes",sortBy:"sortText",limit:25,filters:{statusKey:"open"}}}}),
  panel("offices","Offices & Succession","offices",[
    ledger({title:"Office",holderLabel:"Officer",status:"Appointment"},"No offices here","Assign an officer or record a vacancy."),office],{audiences:workspaceAudiences}),
  panel("charters","Group charters","charters",[
    ledger({label:"Charter",bylawsSummary:"Rules",signatoryThreshold:"Signatures required",status:"Status"},
      "No charters here","Set the rules for a group to start a vote."),charter],{audiences:workspaceAudiences}),
  panel("decisions","Pending Decisions","motions",[
    metrics("Open votes"),motions,vote,
  ],{hostSlot:"gm.desk.panel",queries:{entries:{tableId:"motions",sortBy:"sortText",limit:25,filters:{statusKey:"open"}},
    pending:{tableId:"motions",aggregate:"count",filters:{statusKey:"open"}}},$agg:{"Open votes":"pending"}}),
];

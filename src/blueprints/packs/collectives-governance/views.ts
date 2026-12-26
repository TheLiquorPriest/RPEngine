// UX §§4.2, 4.4, 6.7. Keep the steward’s pending votes on the GM desk.
import { choice, form, ledger, metrics, panel, pick, type Panel } from "../economy-core/authoring";

const vote = form("castVote","Cast a vote",[
  pick("motionId","Motion","collectives-governance:motions"),pick("actorEntityId","Voter","person"),
  choice("vote","Vote",["for","against"]),
]);
const motions = ledger({title:"Motion",voteLabel:"Votes",groupLabel:"Group",status:"Status",decisionLabel:"Awaiting decisions from"},
  "No motions here","Propose a motion to open a vote.");
export const governanceViews: Panel[] = [
  panel("decisions","Pending Decisions","motions",[
    metrics("Open votes"),motions,vote,
  ],{hostSlot:"gm.desk.panel",queries:{entries:{tableId:"motions",sortBy:"sortText",limit:25,filters:{statusKey:"open"}},
    pending:{tableId:"motions",aggregate:"count",filters:{statusKey:"open"}}},$agg:{"Open votes":"pending"}}),
];

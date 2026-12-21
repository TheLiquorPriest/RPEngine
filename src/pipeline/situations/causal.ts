// CORE §6.4, API §3. Compare the original mechanical record before opening a
// writer. A conflicting instruction cannot silently change the locked outcome.
import type { Sql } from "postgres";
import { lineage } from "../../minds/tiers/access";
import { canonRevisions } from "../phase-a/material";
import { takeAt, type TurnRef, type Data } from "../phase-a/store";

type Lock={id:string;kind:string;beatIndex:number;summary:string;entities:string[];after:Data};
const opposites=[
  ["won|win|wins|success|succeeds|passes|passed|hit|hits|succeeded","lost|lose|loses|failure|fails|failed|misses|missed|miss"],
  ["alive|lives|survived|survives|survive|saved","dead|dies|died|kill|killed|death"],
  ["open|opened|unlocked","closed|locked|shut"],
  ["paid|pays|sold|transfers|transferred|gave|handed","unpaid|keeps|kept|retains|retained"],
  ["accepted|agrees|agreed","refused|refuses|rejected"],
].map(pair=>pair.map(s=>new RegExp("\\b(?:"+s+")\\b","i")));
const normalize=(s:string)=>s.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ").toLowerCase();
function contradicts(lock:Lock,change:string) {
  const proposed=normalize(change),facts=normalize(lock.summary+" "+JSON.stringify(lock.after));
  if (/\b(?:reroll|re-roll|undo|reverse|overturn|invalidate|retcon|cancel|erase)\b/.test(proposed) ||
      /\b(?:change|alter|different|replace|flip|remove)\b[^.\n]{0,48}\b(?:outcome|result|roll|verdict|transfer|ownership|winner|custody|price|payment|damage|injury|death|balance)\b/.test(proposed)) return true;
  if (/\b(?:never|did not|didn't|no longer|instead of)\b/.test(proposed) &&
    [...proposed.matchAll(/[a-z]{4,}/g)].some(m=>facts.includes(m[0]))) return true;
  for (const [a,b] of opposites) if (a.test(facts) && b.test(proposed) || b.test(facts) && a.test(proposed)) return true;
  for (const [key,value] of Object.entries(lock.after)) {
    const field=normalize(key);
    if (typeof value==="boolean" && (value ? proposed.includes("not "+field) || proposed.includes(field+" false") :
      proposed.includes(field+" true") || proposed.includes("is "+field))) return true;
    if (typeof value==="number" && proposed.includes(field) && /\d/.test(proposed) &&
      ![...proposed.matchAll(/-?\d+(?:\.\d+)?/g)].some(m=>Number(m[0])===value)) return true;
  }
  return false;
}
export async function preflightSwipe(sql:Sql,ask:TurnRef & {feedback?:string}) {
  const current=await takeAt(sql,ask);
  const first=current.provenance.causalTake && current.provenance.causalTake!==current.take_id ?
    await takeAt(sql,ask,current.provenance.causalTake) : current;
  const locks:Lock[]=[];
  for (;;) {
    const page=await sql<Lock[]>`WITH ${lineage(sql,ask)} SELECT r.receipt_id AS id,r.op_kind AS kind,
      r.beat_index AS "beatIndex",r.worded_summary AS summary,r.target_entity_ids AS entities,r.after_slice AS after
      FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
      WHERE r.literary_turn_seq=${ask.turnSeq} AND (r.take_id=${first.take_id} OR r.take_id IS NULL
        AND r.state_seq>${first.pre_turn_state_seq} AND r.state_seq<=${first.post_turn_state_seq})
      AND r.op_kind NOT IN ('beat','joined','kept_edit','revision_replace','revision_drop','turn:lived')
      AND r.op_kind NOT LIKE 'mind.%' AND (${locks.at(-1)?.id ?? null}::uuid IS NULL OR r.receipt_id>${locks.at(-1)?.id ?? null})
      ORDER BY r.receipt_id LIMIT 100`;
    locks.push(...page);
    if (page.length<100) break;
  }
  if (!locks.length && Object.keys(first.provenance.outcomes ?? {}).length) locks.push({id:first.take_id,kind:"outcome",
    beatIndex:0,summary:"",entities:[],after:first.provenance.outcomes!});
  const fences=(await canonRevisions(sql,ask,[],true)).filter(r=>!r.deleted && r.retcon_fence && !r.retcon_fence.retracted &&
    Number(r.rev)>Number(first.post_turn_state_seq));
  const conflicts:{receiptId:string;beatIndex:number;source:string;slug?:string}[]=[];
  for (const lock of locks) {
    const ref={receiptId:lock.id,beatIndex:lock.beatIndex};
    if (ask.feedback && contradicts(lock,ask.feedback)) conflicts.push({...ref,source:"feedback"});
    for (const {slug,retcon_fence:f} of fences) {
      if (lock.entities.length && f.entityRefs?.length && !lock.entities.some(id=>f.entityRefs.includes(id))) continue;
      const evidence=normalize(lock.summary+" "+JSON.stringify(lock.after));
      if (contradicts(lock,f.canonicalTruth) || f.supersededClaim && evidence.includes(normalize(f.supersededClaim)))
        conflicts.push({...ref,source:"retcon_fence",slug});
    }
  }
  return {compatible:conflicts.length===0,conflicts,locks};
}

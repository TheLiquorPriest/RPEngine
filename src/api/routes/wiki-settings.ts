// API §14.1, CORE §8. The simulator and standing seats resolve the same branch overrides.
import { obj, opt } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { readWikiSettings } from "../../wiki/activation";
import { mutate } from "../../kernel/cow/write";
import type { Delta } from "../../kernel/cow/projections";
import { branch, conflict, empty, invalid, ref, revision, route, seq, write, type Context } from "../server/wire";

const path=branch+"/wiki/settings";
type Image=Record<string,number|null>;
const image=(wikiSettings:Image):Delta & {wikiSettings:Image}=>({wikiSettings});
async function set(tx:TransactionSql,c:Context,patch:Image,expected?:Image) {
  const previous:Image={};
  for (const [name,value] of Object.entries(patch)) {
    const key="wiki."+name;
    const [row]=await tx`select value from rpe_v5.rpe_system_setting where scope='branch' and world_id=${c.w}
      and branch_id=${c.b} and key=${key} limit 1 for update`;
    previous[name]=row?.value ?? null;
    if (expected && previous[name]!==expected[name]) conflict();
    if (value==null) await tx`delete from rpe_v5.rpe_system_setting where scope='branch' and world_id=${c.w} and branch_id=${c.b} and key=${key}`;
    else await tx`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('branch',${c.w},${c.b},${key},to_jsonb(${value}::bigint))
      on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
  }
  return previous;
}
export async function undoWikiSettings(tx:TransactionSql,c:Context,prior:Image,expected:Image) {
  await set(tx,c,prior,expected);
}
export const wikiSettings=[
  route("GET",path,"owner_any_veil",empty,c=>readWikiSettings(c.sql,ref(c))),
  route("PATCH",path,"owner_any_veil",obj({...revision,inlineTokenBudget:opt(seq),scanDepthTurns:opt(seq),maxRecursionPasses:opt(seq)}),
    async(c,{expectedHeadSeq,realityId,...patch})=>{
      if (!Object.keys(patch).length) invalid();
      const result=await mutate(c.sql,await write(c,{expectedHeadSeq,realityId}),"wiki.settings",async tx=>({
        before:image(await set(tx,c,patch)),after:image(patch),wordedSummary:"Changed World Book activation settings"}));
      return {...await readWikiSettings(c.sql,ref(c)),...result};
    }),
];

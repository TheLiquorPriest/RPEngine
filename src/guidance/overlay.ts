// CORE §§1.3, 6.2, 11.1. Assemble only the requested scope on the actor
// plane. RPH keeps its own shipped root but stops reading workspace files
// when an overlay is present, so include RPE's immutable defaults here.
import { realpath } from "node:fs/promises";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool, type HostGuidanceOverlayFile } from "rp-harness";
import type { TransactionSql } from "postgres";
import { defineAsyncOp } from "../supervisor/planes";
import { artifactCut, artifactPage, logicalPath, overrides, resolveParts, safePath, shippedFiles, spellings, type Part } from "./artifacts";
import { companyRole, filePins, pinnedText, pinRole, parseStudio, reminderPath, reminderRoles, seatStudio, studioPath, visibleDocument } from "./studio";
import { guidanceRevision } from "./revision";
import { workflowPath, parseWorkflow } from "./workflows";
import { castText, publicWorld } from "./world";
import { castRole } from "../wiki/search/scope";

export function overlayRevision(revision:string,worldId:string,branchId:string,actorRole?:string) {
  const role=companyRole(actorRole);
  const audience=role ? "company:"+role : castRole(actorRole) ? "cast:"+pinRole(actorRole) : "other:"+(pinRole(actorRole) ?? "");
  // The branch is already world-qualified. Escape delimiters in the world key.
  return [revision,worldId.replaceAll("%","%25").replaceAll(":","%3A"),branchId,audience].join(":");
}

async function readOverlay(tx:TransactionSql,w:string,b:string,signal:AbortSignal) {
  const revision=await guidanceRevision(tx);
  const cut=await artifactCut(tx,w,b);
  const files=new Map<string,Part[]>();
  let after="";
  for (;;) {
    signal.throwIfAborted();
    // Page by logical file, keeping its layers together. The first path
    // always makes progress even for a single oversized migrated document.
    const names=await artifactPage(tx,w,cut,after);
    if (!names.length) break;
    const rows: (Part & {path:string})[]=await tx`
      with candidates as materialized (${overrides(tx,w,cut,names)}),
      sized as (select path,sum(octet_length(content)) as bytes from candidates
        group by path order by path limit 64),
      batch as (select path,sum(bytes) over(order by path) as total,row_number() over(order by path) as n from sized)
      select path,layer,content,off,mode from candidates join batch using(path)
      where total<=4194304 or n=1 order by path limit 192`;
    for (const row of rows) {
      if (!safePath(row.path)) throw new TypeError("Invalid guidance path");
      const parts=files.get(row.path) ?? [];
      parts.push(row);
      files.set(row.path,parts);
    }
    // A page containing only tombstones must still advance.
    after=rows.at(-1)?.path ?? names.at(-1)!;
  }
  return {revision,files,pins:await filePins(tx,w,b)};
}

export const guidanceOverlayOp = defineAsyncOp({
  name:"guidance.overlay",moduleUrl:import.meta.url,plane:"worker-actor",timeoutMs:30000,
  maxInputBytes:65536,memoryBudgetMiB:128,
  inputSchema:obj({connectionUrl:str(),root:str(),worldId:str(),branchId:str(),actorRole:opt(str())}),
  async fn({signal},{connectionUrl,root,worldId,branchId,actorRole}) {
    const defaults=await shippedFiles(await realpath(root));
    await using sql=createPostgresPool(connectionUrl,{max:1});
    const snapshot=await sql.begin("isolation level repeatable read read only",
      tx=>readOverlay(tx,worldId,branchId,signal));
    const tree=new Map<string,Part>();
    for (const {path,content} of defaults) {
      const key=logicalPath(path);
      if (key===path || !tree.has(key)) tree.set(key,{content,layer:"shipped",off:false,mode:"replace"});
    }
    for (const [path,parts] of snapshot.files) {
      const base=tree.get(path)?.content;
      const part=resolveParts(path,parts,base)!;
      // A fully composed RPE file replaces the harness base. A pure chain
      // of suffixes with no RPE base can still inherit a shipped RPH file.
      const inherit=base===undefined && !/(^|\/)world\.md$/i.test(path) && parts.every(p=>!p.off && p.mode==="append");
      tree.set(path,{...part,mode:inherit ? "append" : "replace"});
    }
    const role=companyRole(actorRole);
    const studio=tree.get(studioPath);
    const config=role && studio && !studio.off ? parseStudio(studio.content) : {slots:[]};
    const reminder=config.closingCraftReminder?.enabled===false ? [] : reminderRoles(config);
    const closing=tree.get(reminderPath);
    const craft=config.slots.find(slot=>slot.slot==="POST_HISTORY_CRAFT");
    if (craft && (!closing || closing.layer==="shipped")) tree.set(reminderPath,{content:craft.content,layer:studio!.layer,off:!!closing?.off,mode:"replace"});
    else if (craft && closing) craft.content=closing.content;
    const target=pinRole(actorRole) ?? "";
    const additions:string[]=[];
    const files:Record<string,HostGuidanceOverlayFile>=Object.create(null);
    if (!role) files[studioPath]={content:"",off:true,mode:"replace"};
    for (const [path,part] of tree) {
      if (!part.off && workflowPath(path)) parseWorkflow(part.content,path.slice(10,-3));
      const roles=snapshot.pins.get(path);
      // Cast sees its own role and mechanical tool declaration. Global
      // prompts, company rules, and pinned Studio text cannot enter by alias.
      const cast=castRole(actorRole);
      const allowed=!cast || !path.endsWith(".md") || path===".agents/"+target+"/system-prompt.md";
      const visible=allowed && !part.off && visibleDocument(path,role,reminder) && (!roles?.length || roles.includes(target));
      if (visible && !cast && roles?.length) {
        const text=pinnedText(path,part.content,target);
        if (text) additions.push(text);
      }
      // Never return previous drafts. Private notes and role-restricted
      // blocks must also be absent from the serialized Studio document.
      const content=!visible ? "" : cast && path.endsWith(".md") ? castText(part.content) : !role && (roles?.length || /(^|\/)world\.md$/i.test(path)) ? publicWorld(part.content) :
        path===studioPath ? JSON.stringify(seatStudio(config,actorRole,closing?.off ? null : closing?.content)) : part.content;
      for (const name of spellings(path)) files[name]={content,off:!visible,mode:visible ? part.mode : "replace"};
    }
    const prompt=files[".agents/"+target+"/system-prompt.md"];
    if (prompt && !prompt.off && additions.length) files[".agents/"+target+"/system-prompt.md"]={...prompt,content:[prompt.content,...additions].join("\n\n")};
    return {revision:overlayRevision(snapshot.revision,worldId,branchId,actorRole),files};
  },
});

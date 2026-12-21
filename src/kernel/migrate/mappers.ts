// CORE §§2, 5, 9.2 and 13.1. Visit parents before children. Use the selected
// revision and head projection of each reality, never an arbitrary cache row.
import { cast } from "./cast";
import { prepareHead } from "./snapshots";
import { chronicle, completeChronicle, prepareProse } from "./chronicle";
import { oldTurns, type LumiverseReader } from "./lumiverse-reader";
import { speakerColors } from "./legacy-compiler/lumiverse";
import { storyDesk } from "./legacy-compiler/story";
import { component, packEntity } from "./packs";
import { entity, floorPlan, legacyKind, packOnly, portal, relation } from "./spatial";
import { jsonOrText, parse, put, receipt, rows, unref, uuid, type Doc, type Scope, type Tx } from "./staging";

async function catalog(tx: Tx,lumi?:LumiverseReader) {
  await tx`CREATE TEMP TABLE v4_world(id text PRIMARY KEY,meta jsonb) ON COMMIT DROP`;
  await tx`CREATE TEMP TABLE v4_branch(id text PRIMARY KEY,parent text,world text,doc jsonb,target text UNIQUE) ON COMMIT DROP`;
  const [source] = await tx`SELECT count(*) AS n FROM v4_input WHERE t IN ('world','world_file','world_part','chat','branch')`;
  await tx`INSERT INTO v4_world SELECT DISTINCT ON (w) w,meta FROM (
    SELECT coalesce(d->>'id',d->>'world_id') w,d meta,0 priority FROM v4_input WHERE t='world'
    UNION ALL SELECT d->>'world',CASE WHEN d->>'file'='index.json' THEN (d->>'bytes')::jsonb ELSE '{}'::jsonb END,
      CASE WHEN d->>'file'='index.json' THEN 1 ELSE 2 END FROM v4_input WHERE t IN ('world_part','world_file')
    ) worlds ORDER BY w,priority LIMIT ${source.n}`;
  await tx`INSERT INTO v4_branch(id,parent,world,doc)
    SELECT coalesce(d->>'id',d->>'branch_id'),coalesce(d->>'source_chat',d->>'parent_branch_id',d->>'parent'),
      coalesce(d->>'world',d->>'world_id'),d FROM v4_input WHERE t IN ('chat','branch') LIMIT ${source.n}`;
  await tx`INSERT INTO v4_world SELECT DISTINCT world,'{}'::jsonb FROM v4_branch WHERE world IS NOT NULL LIMIT ${source.n} ON CONFLICT DO NOTHING`;
  await tx`INSERT INTO v4_branch(id,world,doc) SELECT id||':main',id,'{}' FROM v4_world w
    WHERE NOT EXISTS (SELECT 1 FROM v4_branch b WHERE b.world=w.id LIMIT 1) LIMIT ${source.n}`;
  if (!(await tx`SELECT 1 FROM v4_branch LIMIT 1`).length) throw new Error("No migratable worlds or chats");
  if (lumi) {
    await tx`create temp table lumi_fork(id text primary key,parent text,doc jsonb) on commit drop`;
    for (const fork of lumi.forks()) {
      await tx`insert into lumi_fork values(${fork.id},${fork.parent},${tx.json({lumiChat:fork.source,lumiActive:fork.active,
        name:fork.name,source_message:fork.at,branchAt:fork.at})}) on conflict do nothing`;
    }
    await tx`with recursive related(id) as (
      select id from v4_branch union select f.id from lumi_fork f join related r on f.parent=r.id
    ) insert into v4_branch(id,parent,doc)
      select f.id,f.parent,f.doc from lumi_fork f join related r on f.parent=r.id
      where f.id<>f.parent and not exists (
        select 1 from v4_branch existing where existing.id=f.id and existing.parent is null
      )
      on conflict(id) do update set parent=excluded.parent,doc=excluded.doc||v4_branch.doc`;
  }
  await tx`CREATE INDEX ON v4_branch(id) WHERE target IS NULL`;
}

async function worldDoc(tx: Tx, id: string, revision: string | undefined, meta: Doc) {
  const file = revision ? "rev/"+revision+".json" : "draft.json";
  const [part] = await tx`SELECT d->>'bytes' AS body FROM v4_input WHERE t IN ('world_part','world_file')
    AND d->>'world'=${id} AND d->>'file'=${file} ORDER BY (t='world_part') DESC LIMIT 1`;
  const raw = parse(part?.body ?? meta.doc_json ?? meta.doc ?? meta);
  return raw.doc ?? raw;
}

// A checkpoint carries the same immutable directory as the CoW reader: capped
// slices for non-entity domains and the winning revision keys with resolved places.
async function checkpoint(c: Scope) {
  const {tx} = c, id = uuid("checkpoint",c.world,c.branch,c.seq);
  await tx`WITH RECURSIVE path AS (
      SELECT branch_id,parent_branch_id,fork_turn_seq,head_seq cap,0 depth FROM pg_temp.rpe_branch
        WHERE world_id=${c.world} AND branch_id=${c.branch}
      UNION ALL SELECT b.branch_id,b.parent_branch_id,b.fork_turn_seq,least(p.cap,p.fork_turn_seq),p.depth+1
        FROM path p JOIN pg_temp.rpe_branch b ON b.branch_id=p.parent_branch_id AND b.world_id=${c.world}
    ), visible AS (
      SELECT DISTINCT ON (e.reality_id,e.entity_id) e.* FROM path p JOIN pg_temp.rpe_kernel_head_ptr e USING(branch_id)
        WHERE e.state_seq<=p.cap AND NOT e.deleted ORDER BY e.reality_id,e.entity_id,p.depth
    ), places AS (
      SELECT reality_id,entity_id,place_id FROM visible WHERE parent_entity_id IS NULL
      UNION ALL SELECT e.reality_id,e.entity_id,p.place_id FROM places p JOIN visible e
        ON p.entity_id=e.parent_entity_id AND p.reality_id=e.reality_id
    ), doc AS (SELECT jsonb_build_object('keys',coalesce((SELECT jsonb_agg(jsonb_build_array(
      branch_id,e.reality_id,e.entity_id,state_seq,receipt_id,coalesce(p.place_id,e.place_id),kind,
      standing,canonical_name,human_handle,parent_entity_id) ORDER BY e.reality_id,e.entity_id)
      FROM visible e LEFT JOIN places p USING(reality_id,entity_id)),'[]'::jsonb),
      'slices',(SELECT jsonb_agg(jsonb_build_object('branchId',branch_id,'fromStateSeq',coalesce(fork_turn_seq,0),
      'maxStateSeq',cap) ORDER BY depth DESC) FROM path WHERE coalesce(fork_turn_seq,0)<=cap)) AS payload)
    INSERT INTO pg_temp.rpe_branch_snapshot(snapshot_id,world_id,branch_id,at_state_seq,at_turn_seq,payload_jsonb,byte_size,created_at)
      SELECT ${id},${c.world},${c.branch},${c.seq},${c.turn ?? c.seq},payload,octet_length(payload::text),${c.created} FROM doc LIMIT 1`;
  await tx`UPDATE pg_temp.rpe_branch SET ancestry='[]',base_snapshot_id=${id}
    WHERE branch_id=${c.branch} AND world_id=${c.world}`;
}

function entries(group: Doc | undefined): [string,Doc][] {
  return Array.isArray(group) ? group.map(v => [v.id,v]) : Object.entries(group ?? {});
}

async function domain(c: Scope, doc: Doc, current: Doc) {
  const {tx} = c;
  const packs = {...doc.packs,...current.packs};
  const pov=current.pov ?? doc.pov;
  const balances: Doc = Object.assign(Object.create(null),doc.accounts,current.accounts);
  const seen = new Set<string>();
  const at = tx`b=${c.sourceBranch} AND rid=${c.reality} AND (d->>'node' IS NULL OR d->>'node'=${c.node})`;
  async function project(id: string, value: Doc) {
    const base = doc.entities?.[id] ?? doc.places?.[id] ?? {};
    const where = packs.space?.where?.[id] ?? {};
    if (value.kind==null && value.col_kind==="quest") value={...value,kind:"quest"};
    if (packOnly.test(legacyKind(value))) {
      await packEntity(c,id,value,balances[id]);
      delete balances[id];
      c.sample();
      return;
    }
    const card=value.kind==="person" && value.name==="Narrator" && (value.scenario || value.dummy || value.is_narrator);
    if (card) {
      await receipt(c,"v4.card",id,{card:value});
      return;
    }
    await entity(c,id,{...value,...(typeof pov==="string" && unref(pov)===id && {pov:true})},where,base);
    await packEntity(c,id,value,balances[id]);
    delete balances[id];
    c.sample();
  }
  for await (const {d} of rows(tx,tx`${at} AND t IN ('store_proj_entity','entity')`,c.sample)) {
    const id = unref(d.id ?? d.entity_id);
    const {doc_json,search_text,provenance,...header} = d;
    if (!seen.has(id)) await project(id,{...header,...parse(doc_json ?? {}),provenance:parse(provenance)});
    seen.add(id);
  }
  for (const [id,d] of entries({...doc.places,...current.places})) if (!seen.has(id)) { await project(id,{...d,kind:d.kind ?? "place"}); seen.add(id); }
  for (const [id,d] of entries({...doc.entities,...current.entities})) if (!seen.has(id)) await project(id,d);
  for (const [id,value] of Object.entries(balances)) await packEntity(c,id,{kind:"account",bareBalance:true},value as number);
  for await (const {d} of rows(tx,tx`${at} AND t='store_proj_relation'`,c.sample)) {
    const edge=parse(d.doc_json ?? d);
    await relation(c,d.id ?? d.relation_id,d.from_id ?? d.from_entity_id ?? edge.from,d.to_id ?? d.to_entity_id ?? edge.to,
      d.kind ?? d.relation_type ?? edge.type,edge);
  }
  for (const [pack,data] of Object.entries(packs)) {
    await component(c,pack,"pack",c.world,data as Doc);
  }
  for await (const {t,d} of rows(tx,tx`${at} AND (t='pack_record' OR t LIKE 'economy!_%' ESCAPE '!')`,c.sample)) {
    const pack = d.pack ?? d.blueprint_id ?? "economy", kind = d.kind ?? d.component_id ?? t.slice(8);
    const id = d.id ?? d.record_id ?? d.entity_id, data = parse(d.data_json ?? d.doc_json ?? d);
    if (pack==="economy") await packEntity(c,id,{...data,kind,pack});
    else await component(c,pack,kind,id,data);
  }
  for await (const {d} of rows(tx,tx`${at} AND t='portal'`,c.sample)) {
    await portal(c,d.id ?? d.portal_id,d.from_place_id ?? d.from,d.to_place_id ?? d.to,parse(d.doc_json ?? d));
  }
  for (const [id,map] of entries({...doc.maps,...current.maps})) {
    await floorPlan(c,id,map);
    c.sample();
  }
  for await (const {d} of rows(tx,tx`${at} AND t='floor_plan'`,c.sample)) await floorPlan(c,d.id,parse(d.doc_json ?? d));
  const routes=(group:Doc)=>Object.fromEntries(entries(group).map(([id,rt])=>[id ?? uuid(rt.from,rt.to),rt]));
  for (const [id,rt] of entries({...routes(doc.routes),...routes(current.routes)})) {
    if (!rt.from || !rt.to) continue;
    const from=unref(rt.from),to=unref(rt.to);
    if (from===to || (await tx`select from pg_temp.rpe_portal where branch_id=${c.branch} and not deleted
      and from_reality_id=${c.reality} and to_reality_id=${c.reality}
      and ((from_place_id=${from} and to_place_id=${to}) or (from_place_id=${to} and to_place_id=${from})) limit 1`).length) continue;
    await portal(c,"route:"+c.reality+":"+id,from,to,{...rt,traversal:rt.locked ? "locked":rt.closed ? "closed":"open",
      bidirectional:rt.bidirectional!==false});
  }
  for await (const {d,n} of rows(tx,tx`${at} AND t='store_proj_due' AND coalesce(d->>'phase','')<>'elapsed'`,c.sample))
    await storyDesk(c,"due",d.due_id ?? d.id ?? d.item_id ?? n,{...d,...parse(d.doc_json ?? {})});
  for await (const {d} of rows(tx,tx`${at} AND t='store_proj_story'`,c.sample)) {
    const story = parse(d.doc_json ?? d);
    const rid = await storyDesk(c,d.kind ?? story.kind,d.item_id ?? d.id,story);
    if (d.kind!=="beat") continue;
    const f = story.fields ?? story;
    // Story desk summaries also use the beat kind. Only reply prose belongs on a take.
    if (typeof f.prose !== "string" || f.prose.length === 0) continue;
    const [take] = await tx`SELECT turn_seq,active_take_id FROM pg_temp.rpe_chronicle_turn
      WHERE branch_id=${c.branch} AND turn_seq<=${f.turnSeq ?? c.seq} ORDER BY turn_seq DESC LIMIT 1`;
    if (!take) continue;
    const [idx] = await tx`SELECT coalesce(max(beat_index),-1)+1 AS n FROM pg_temp.rpe_chronicle_beat
      WHERE branch_id=${c.branch} AND turn_seq=${take.turn_seq} AND take_id=${take.active_take_id}`;
    await put(tx,"chronicle_beat",{world_id:c.world,branch_id:c.branch,turn_seq:take.turn_seq,take_id:take.active_take_id,
      beat_index:idx.n,part_name:d.item_id,reality_id:c.reality,place_id:f.place,world_clock_ms:c.clock,
      prose_literal:f.prose,speaker_spans:f.speakerSpans ?? [],receipt_ids:[rid]});
  }
}

async function realities(c: Scope, revision: string | undefined, doc: Doc) {
  const {tx} = c;
  const at = tx`b=${c.sourceBranch} AND (d->>'node' IS NULL OR d->>'node'=${c.node})`;
  let presence:Doc = {};
  let cursor = "";
  for (;;) {
    const ids = await tx`SELECT DISTINCT id FROM (SELECT 'r1' AS id UNION ALL
      SELECT CASE WHEN t='reality' THEN coalesce(d->>'id',rid) ELSE rid END
      FROM v4_input WHERE ${at}) r WHERE id>${cursor} ORDER BY id LIMIT 250`;
    if (!ids.length) return presence;
    for (const {id} of ids) {
      cursor = id;
      const [mark] = await tx`SELECT d FROM v4_input WHERE ${at} AND t IN ('store_proj_mark','reality')
        AND CASE WHEN t='reality' THEN coalesce(d->>'id',rid) ELSE rid END=${id}
        ORDER BY (t='store_proj_mark') DESC LIMIT 1`;
      const context = jsonOrText(mark?.d.context ?? {}), ref = context.reality?.world;
      const clock = mark?.d.clock_epoch_ms ?? Number(mark?.d.clock ?? context.world?.clock ?? 0)*60000;
      const source = ref?.id ?? c.world;
      const rev = ref?.revision ?? mark?.d.revision ?? revision;
      await put(tx,"reality",{world_id:c.world,branch_id:c.branch,reality_id:id,
        label:context.reality?.name ?? mark?.d.name ?? (id==="r1" ? "Main timeline" : id),
        source_kind:source ? "world_revision":"blank_pocket",
        source_world_id:source,source_revision_id:rev,clock_epoch_ms:clock,active_scene:id===c.reality});
      if (id===c.reality) c.clock = clock;
      const base = id==="r1" && source===c.world && rev===revision ? doc :
        ref || rev ? await worldDoc(tx,source,rev,{}) : {};
      const [parent] = await tx`SELECT parent_branch_id FROM pg_temp.rpe_branch WHERE world_id=${c.world}
        AND branch_id=${c.branch} LIMIT 1`;
      // A bare fork inherits the frozen parent. Reapplying authored defaults
      // would erase a parent's measured positions and posted account balances.
      const defaults=parent.parent_branch_id && !mark ? {} : base;
      if (id===c.reality) presence=context.world?.packs?.minds?.presence ?? defaults.packs?.minds?.presence ?? {};
      await domain({...c,reality:id,clock},defaults,context.world ?? {});
    }
  }
}

export async function mapV4(tx: Tx, sample: () => void, lumi?: LumiverseReader) {
  await catalog(tx,lumi);
  await prepareProse(tx);
  for (;;) {
    const [row] = await tx`SELECT b.*,p.branch_id parent_id,p.world_id,p.head_seq,p.lineage_path,p.ancestry,p.fork_turn_seq,p.base_snapshot_id
      FROM v4_branch b LEFT JOIN v4_branch parent ON parent.id=b.parent
      LEFT JOIN pg_temp.rpe_branch p ON p.branch_id=parent.target
      WHERE b.target IS NULL AND (b.parent IS NULL OR p.branch_id IS NOT NULL) ORDER BY b.id LIMIT 1`;
    if (!row) break;
    // API ch. 2. The wire uses a short label but every durable branch key
    // starts with its world. Keep the original chat id for v4 lookups only.
    const d = row.doc, world = row.world ?? row.world_id ?? uuid("world",row.id);
    const branch = row.id.startsWith(world+":") ? row.id : world+":"+row.id;
    if (row.parent && row.world_id!==world) throw new Error("Cross-world branch parent");
    const [w] = await tx`SELECT meta FROM v4_world WHERE id=${world} LIMIT 1`;
    const meta = w?.meta ?? {}, revision = d.revision ?? meta.head;
    const doc = await worldDoc(tx,world,revision,meta);
    const title = meta.name ?? meta.title ?? doc.name ?? d.name ?? row.world ?? row.world_id ?? "chat:"+row.id;
    const created = Number(d.created ?? meta.created ?? 0), profile = {master:0.5};
    if (!(await tx`SELECT 1 FROM pg_temp.rpe_world WHERE world_id=${world} LIMIT 1`).length) {
      await put(tx,"world",{world_id:world,title,forged_sovereignty:profile,default_sovereignty:profile,
        created_at:created,updated_at:created});
      await put(tx,"world_opening",{world_id:world,opening_id:"default",label:title,mode_preset:"solo_play",
        prose_template:doc.opening?.prose ?? meta.prose_template ?? "",initial_place_id:doc.opening?.place});
    }
    const savedPath = jsonOrText(d.path);
    const path: Doc[] = Array.isArray(savedPath) ? savedPath : [];
    const [inherited] = await tx`SELECT max((d->>'depth')::bigint+1) AS seq FROM v4_input WHERE t='turn'
      AND ((b=${row.parent} AND d->>'message'=${d.source_message ?? null}) OR
        (b<>${row.id} AND d->>'id'=ANY(${path.map(p => p.turn).filter(Boolean)}::text[])))`;
    let numericAt=Number(d.branchAt);
    if (lumi && row.parent && d.branchAt!=null && !Number.isFinite(numericAt)) {
      let seq=0;
      for (const message of lumi.messages(row.parent)) {
        if (!message.user && message.index>0) seq++;
        if (message.id===d.branchAt) { numericAt=seq*2;break; }
        sample();
      }
    }
    const fork = row.parent ? Number(d.fork_turn_seq ?? inherited.seq ??
      (Number.isSafeInteger(numericAt) ? Math.min(Number(row.head_seq),Math.ceil(numericAt/2)) : row.head_seq)) : null;
    if (fork!==null && fork>Number(row.head_seq)) throw new Error("Invalid fork cutoff");
    const chat = lumi?.chat(d.lumiChat ?? row.id);
    const [turns] = await tx`SELECT max(coalesce((d->>'turn_seq')::bigint,(d->>'seq')::bigint,(d->>'depth')::bigint+1)) AS seq,
      max((d->>'created')::bigint) AS latest
      FROM v4_input WHERE t='turn' AND b=${row.id}`;
    const seq = Math.max(fork ?? 0,Number(d.head_seq ?? 0),Number(turns.seq ?? 0));
    const node = d.head ?? "~";
    await prepareHead(tx,row.id,node,sample);
    const [scene] = await tx`SELECT rid FROM v4_input WHERE t='store_proj_mark' AND b=${row.id}
      AND d->>'node'=${node} AND d->>'scene' IN ('1','true') LIMIT 1`;
    const reality = scene?.rid ?? d.active_reality_id ?? "r1";
    const c: Scope = {tx,sample,world,sourceBranch:row.id,branch,seq,node,reality,clock:0,created,chatId:d.lumiChat,active:d.lumiActive,fork:fork ?? 0};
    const lineage = (row.lineage_path ? row.lineage_path+"." : "")+"b"+Buffer.from(branch).toString("hex");
    const ancestry = row.parent ? [...row.ancestry,{branchId:row.parent_id,fromStateSeq:Number(row.fork_turn_seq ?? 0),maxStateSeq:fork}]
      .filter(s => s.fromStateSeq<=fork!).map(s => ({...s,maxStateSeq:Math.min(s.maxStateSeq,fork!)})) : [];
    await put(tx,"branch",{world_id:world,branch_id:branch,parent_branch_id:row.parent_id,fork_turn_seq:fork,fork_state_seq:fork,head_turn_seq:seq,
      context_horizon_turn_seq:d.context_horizon_turn_seq ?? chat?.metadata?.context_horizon_turn_seq ?? 0,
      lineage_path:lineage,ancestry,base_snapshot_id:row.base_snapshot_id,disposition:d.deleted ? "archived":"live",
      label:chat?.name ?? d.label ?? d.name ?? row.id,head_seq:seq,active_reality_id:reality,sovereignty_profile:profile,
      rph_session_id:d.rph_session_id ?? uuid("session",world,row.id),created_at:created,
      updated_at:Math.max(created,Number(turns.latest ?? 0),chat?.updatedAt ?? 0)});
    // v4 files carry no seat grants. Preserve the filename in the owner's
    // gallery on each root. Forks inherit the attachment at the opening cut.
    if (!row.parent) for await (const {d:file} of rows(tx,tx`t IN ('world_file','world_part')
      AND d->>'world'=${world} AND d->>'byte_size' IS NOT NULL`,sample)) {
      const id = uuid("media",world,branch,file.file,file.sha256);
      await tx`INSERT INTO pg_temp.rpe_media_binding
        (binding_id,world_id,branch_id,media_sha256,target_kind,target_id,membrane_visibility,state_seq)
        VALUES(${id},${world},${branch},${file.sha256},'chat_attachment',${file.file},'{}',0)
        ON CONFLICT DO NOTHING`;
    }
    await chronicle(c,path);
    const presence=await realities(c,revision,doc);
    await tx`WITH RECURSIVE located AS (
      SELECT entity_id,reality_id,place_id FROM pg_temp.rpe_kernel_head_ptr
        WHERE branch_id=${c.branch} AND parent_entity_id IS NULL AND place_id IS NOT NULL
      UNION ALL SELECT e.entity_id,e.reality_id,p.place_id FROM located p JOIN pg_temp.rpe_kernel_head_ptr e
        ON e.parent_entity_id=p.entity_id AND e.reality_id=p.reality_id WHERE e.branch_id=${c.branch}
    ) UPDATE pg_temp.rpe_kernel_head_ptr e SET place_id=p.place_id FROM located p
      WHERE e.branch_id=${c.branch} AND e.reality_id=p.reality_id AND e.entity_id=p.entity_id
      AND e.parent_entity_id IS NOT NULL AND e.place_id IS DISTINCT FROM p.place_id`;
    await tx`TRUNCATE v4_origin`;
    await placeMarks(tx,row.id,"candidate");
    await cast(c,presence);
    await speakerColors(c,chat ? lumi:undefined,chat ?? {});
    await completeChronicle(c,"pg_temp",lumi,typeof doc.pov==="string" ? unref(doc.pov) : undefined);
    await tx`update pg_temp.rpe_branch set head_seq=greatest(head_seq,${c.seq}),head_turn_seq=greatest(head_turn_seq,${c.seq})
      where branch_id=${c.branch}`;
    if (ancestry.length>8 || (row.base_snapshot_id && (await tx`SELECT 1 FROM pg_temp.rpe_branch_snapshot
      WHERE snapshot_id=${row.base_snapshot_id} AND at_turn_seq>${fork} LIMIT 1`).length)) await checkpoint(c);
    await tx`UPDATE v4_branch SET target=${branch} WHERE id=${row.id}`;
    sample();
  }
  if ((await tx`SELECT 1 FROM v4_branch WHERE target IS NULL LIMIT 1`).length) throw new Error("Missing or cyclic branch parent");
}

// v4's elapsed projection records the starting POV place for each turn.
// Restrict the read to the scene, since pocket realities have separate marks.
async function placeMarks(tx: Tx, chat: string, source: "candidate"|"public") {
  const marks = source==="candidate"
    ? tx`d->>'span' AS span FROM v4_input WHERE t='store_proj_mark' AND b=${chat} AND d->>'scene' IN ('true','1')`
    : tx`span FROM public.store_proj_mark WHERE chat=${chat} AND scene::text IN ('1','true')`;
  await tx`WITH marks AS (SELECT ${marks}), spans AS (
      SELECT CASE WHEN pg_input_is_valid(span,'jsonb') THEN span::jsonb END AS d FROM marks WHERE span IS NOT NULL)
    INSERT INTO v4_origin(id,place) SELECT d->>'turn',min(d->>'place') FROM spans
      WHERE d->>'turn' IS NOT NULL AND jsonb_typeof(d->'place')='string'
      GROUP BY d->>'turn' HAVING count(DISTINCT d->>'place')=1
    ON CONFLICT(id) DO UPDATE SET place=coalesce(v4_origin.place,excluded.place)`;
}

// A boot repair owns only legacy turns. Reuse their IDs and receipts so that
// subsequent v5 turns, bookmarks, revisions and the branch head stay intact.
export async function repairBranches(tx: Tx, dataDir: string, lumi: LumiverseReader, sample: () => void) {
  const [source] = await tx`SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.turn')
      AND attname='chat' LIMIT 1) AS turns,
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.store_proj_mark')
      AND attname='span' LIMIT 1) AS spans,
    to_regclass('public.world_part') IS NOT NULL AS parts,to_regclass('public.world') IS NOT NULL AS worlds,
    to_regclass('public.chat') IS NOT NULL AS chats,to_regclass('public.store_proj_turn') IS NOT NULL AS projected`;
  using sqlite = source.turns ? undefined : await oldTurns(dataDir);
  await prepareProse(tx);
  let world = "", branch = "";
  for (;;) {
    const [b] = await tx`SELECT world_id,branch_id,created_at,head_seq,active_reality_id FROM rpe_v5.rpe_branch b
      WHERE (world_id,branch_id)>(${world},${branch}) AND (label IN (split_part(branch_id,':',2),branch_id)
        OR EXISTS (SELECT 1 FROM rpe_v5.rpe_chronicle_take k LEFT JOIN rpe_v5.rpe_chronicle_beat r
          USING(world_id,branch_id,turn_seq,take_id)
          WHERE k.world_id=b.world_id AND k.branch_id=b.branch_id AND k.provenance->>'message' IS NOT NULL
            AND (r.take_id IS NULL OR r.prose_literal='') LIMIT 1))
      ORDER BY world_id,branch_id LIMIT 1 FOR UPDATE`;
    if (!b) break;
    sample();
    world = b.world_id;
    branch = b.branch_id;
    let sourceBranch = branch.startsWith(world+":") ? branch.slice(world.length+1) : branch;
    let chat = lumi.chat(sourceBranch);
    if (!chat && sourceBranch!==branch) {
      sourceBranch = branch;
      chat = lumi.chat(sourceBranch);
    }
    if (!chat) continue;
    await tx`TRUNCATE v4_origin`;
    const [head] = source.chats ? await tx`SELECT to_jsonb(c)->>'head' AS node,to_jsonb(c)->>'revision' AS revision
      FROM public.chat c WHERE id=${sourceBranch} LIMIT 1` : [];
    if (source.turns) {
      const chosen = source.chats ? tx`SELECT value->>'turn' AS id FROM public.chat c
        CROSS JOIN LATERAL (SELECT to_jsonb(c)->>'path' AS path) saved
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN pg_input_is_valid(saved.path,'jsonb')
          THEN CASE WHEN jsonb_typeof(saved.path::jsonb)='array' THEN saved.path::jsonb END END) WHERE c.id=${sourceBranch}`
        : tx`SELECT null::text AS id WHERE false`;
      await tx`WITH chosen AS (${chosen}) INSERT INTO v4_origin SELECT l.id,d->>'intent',
          coalesce(d->>'player_input_raw',CASE WHEN d->>'kind'='user' THEN d->>'text' END),
          d->>'active' IN ('1','true') OR d->>'active_take_id' IS NOT NULL OR d->>'node'=${head?.node ?? null}
          OR l.id IN (SELECT id FROM chosen)
          ${source.projected ? tx`OR EXISTS (SELECT 1 FROM public.store_proj_turn p
            WHERE p.chat=${sourceBranch} AND p.turn=l.id LIMIT 1)` : tx``},
          coalesce(d->>'place_id',d->>'placeId',d->>'place')
        FROM public.turn l CROSS JOIN LATERAL (SELECT to_jsonb(l) AS d) doc
        WHERE l.chat=${sourceBranch} ON CONFLICT DO NOTHING`;
    } else if (sqlite) {
      for (const t of sqlite.read(sourceBranch)) {
        await tx`INSERT INTO v4_origin VALUES (${t.id},${t.intent},${t.player ?? null},${t.selected},${t.place}) ON CONFLICT DO NOTHING`;
        sample();
      }
    }
    if (source.spans) await placeMarks(tx,sourceBranch,"public");
    await tx`UPDATE rpe_v5.rpe_chronicle_take k SET provenance=jsonb_strip_nulls(jsonb_build_object(
        'authorIntent',o.intent,'v4PlayerInput',nullif(btrim(o.player),'') IS NOT NULL,'v4Selected',o.selected)) || k.provenance
      FROM v4_origin o WHERE k.world_id=${world} AND k.branch_id=${branch}
        AND coalesce(k.provenance->>'legacyId',k.take_id)=o.id`;
    await tx`UPDATE rpe_v5.rpe_branch SET label=coalesce(${chat.name ?? null},label),
      updated_at=greatest(created_at,${chat.updatedAt},
        (SELECT max(created_at) FROM rpe_v5.rpe_chronicle_turn WHERE world_id=${world} AND branch_id=${branch}),
        (SELECT max(created_at) FROM rpe_v5.rpe_chronicle_take WHERE world_id=${world} AND branch_id=${branch}
          AND provenance->>'source' IS DISTINCT FROM 'lumiverse_swipe'))
      WHERE world_id=${world} AND branch_id=${branch}`;
    const [doc] = source.parts ? await tx`SELECT convert_from(bytes,'UTF8')::jsonb->>'pov' AS pov
      FROM public.world_part WHERE world=${world} AND file=${head?.revision ? "rev/"+head.revision+".json" : "draft.json"} LIMIT 1`
      : source.worlds ? await tx`SELECT (to_jsonb(w)->>'doc_json')::jsonb->>'pov' AS pov
        FROM public.world w WHERE to_jsonb(w)->>'id'=${world} LIMIT 1` : [];
    await completeChronicle({tx,sample,world,branch,sourceBranch,seq:Number(b.head_seq),node:"",clock:0,
      reality:b.active_reality_id,created:Number(b.created_at)},"rpe_v5",lumi,doc?.pov && unref(doc.pov));
  }
  await sqlite?.verify();
}

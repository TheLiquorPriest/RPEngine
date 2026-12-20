// CORE 2 and 13.1. Older stores can have an exact head snapshot instead of
// maintained projection tables. Read its entity runs one at a time. Never replay
// a change through the frozen engine or substitute an earlier node's state.
import { parse, rows, type Doc, type Tx } from "./staging";
import { json } from "../cow/read";

async function validateMarks(tx: Tx, b: string, node: string) {
  let cursor = "", seen = 0;
  const [fold] = await tx`SELECT d->>'mark' AS mark FROM v4_input WHERE t='fold_mark' AND b=${b} LIMIT 1`;
  for (;;) {
    const marks = await tx`SELECT rid,d->>'source_mark' AS stamp,d->>'entity_count' AS entities,
      d->>'relation_count' AS relations,d->>'cast_count' AS actors,d->>'story_count' AS stories,
      d->>'due_count' AS dues FROM v4_input WHERE b=${b} AND t='store_proj_mark' AND d->>'node'=${node}
      AND rid>${cursor} ORDER BY rid LIMIT 250`;
    if (!marks.length) return seen;
    seen += marks.length;
    for (const m of marks) {
      cursor = m.rid;
      if (fold && m.stamp!=null && fold.mark!==m.stamp) throw new Error("Stale v4 projection source mark");
      for (const [name,expected] of [["entity",m.entities],["relation",m.relations],["cast",m.actors],
        ["story",m.stories],["due",m.dues]]) {
        if (expected==null) continue;
        // v4 stored elapsed rows alongside slot and next, but omitted them from due_count.
        const [count] = await tx`SELECT count(*) AS n FROM v4_input WHERE t=${"store_proj_"+name}
          AND b=${b} AND rid=${m.rid} AND d->>'node'=${node}
          ${name==="due" ? tx`AND coalesce(d->>'phase','') <> 'elapsed'` : tx``}`;
        if (Number(count.n)!==Number(expected)) throw new Error("Incomplete v4 "+name+" projection");
      }
    }
  }
}

export async function prepareHead(tx: Tx, b: string, node: string, sample: () => void) {
  if (await validateMarks(tx,b,node)) return;
  const [snapshot] = await tx`SELECT n FROM v4_input WHERE t='snapshot' AND d->>'node'=${node}
    AND d->>'kind' IN ('base','cache') ORDER BY (d->>'created')::bigint DESC LIMIT 1`;
  if (!snapshot) {
    if ((await tx`SELECT 1 FROM v4_input WHERE t='store_proj_mark' AND b=${b} LIMIT 1`).length) {
      throw new Error("Stale v4 projection node");
    }
    return;
  }
  async function project(t: string, rid: string, d: Doc) {
    await tx`INSERT INTO v4_input(t,d) VALUES(${t},${json(tx,{...d,chat:b,node,reality:rid})})`;
  }
  for await (const {d} of rows(tx,tx`n=${snapshot.n}`,sample)) {
    const manifest = parse(d.state), parts = manifest.parts;
    async function part(key: string): Promise<string> {
      if (parts[key]) for await (const item of rows(tx,tx`t='snapshot_part' AND d->>'hash'=${parts[key]}`,sample)) {
        const body = item.d.body;
        if (Bun.hash(body).toString(36)+"."+body.length!==parts[key]) throw new Error("Snapshot part checksum mismatch");
        return body;
      }
      throw new Error("Missing v4 snapshot part");
    }
    const state = parts ? parse(await part("s")) : manifest.state;
    const active = state.reality?.id ?? "r1";
    const others = parts ? state.others ?? [] : Object.keys(state.others ?? {});
    for (const rid of [active,...others]) {
      const prefix = rid===active ? "" : "r:"+rid+"/";
      const slice = rid===active ? state : parts ? parse(await part(prefix+"s")) : state.others[rid];
      const world = parts ? parse(await part(prefix+"w")) : slice.world;
      if (parts) {
        for (let i=0; i<world.entities; i++) {
          const group = parse("{"+await part(prefix+"e"+i)+"}");
          for (const [id,doc] of Object.entries(group)) {
            await project("store_proj_entity",rid,{id:"entity:"+id,doc_json:doc});
          }
        }
        world.entities = {};
        const packs: Doc = Object.create(null);
        for (const id of world.packs) packs[id] = parse(await part(prefix+"p:"+id));
        world.packs = packs;
      }
      await project("store_proj_mark",rid,{scene:rid===active,clock:world.clock,revision:world.revision,
        context:{world,reality:slice.reality}});
    }
    for (const area of ["cast","story"]) {
      const data = parts ? (state.areas?.includes(area) ? parse(await part("a:"+area)) : undefined) : state.areas?.[area];
      for (const [id,value] of Object.entries(data?.items ?? {}) as [string,Doc][]) {
        const record = area==="cast" ? {character_id:id} : {item_id:id,kind:value.part};
        await project("store_proj_"+area,active,{...record,doc_json:value});
      }
    }
  }
}

// CORE §15.1 and UX §13.2. Store one stable light ink per actor. Its paired
// dark projection is selected by the canvas, never by mutating a seat.
import type { TransactionSql } from "postgres";
import catalog from "../../../data-src/themes/cast-inks.json";

function sample(L:number,C:number,h:number) {
  const a=C*Math.cos(h*Math.PI/180),b=C*Math.sin(h*Math.PI/180);
  const l=(L+0.3963377774*a+0.2158037573*b)**3;
  const m=(L-0.1055613458*a-0.0638541728*b)**3;
  const s=(L-0.0894841775*a-1.291485548*b)**3;
  const rgb=[4.0767416621*l-3.3077115913*m+0.2309699292*s,
    -1.2684380046*l+2.6097574011*m-0.3413193965*s,-0.0041960863*l-0.7034186147*m+1.707614701*s];
  if (rgb.some(c=>c<0 || c>1)) return;
  return "#"+rgb.map(c=>Math.round(255*(c<=0.0031308?12.92*c:1.055*c**(1/2.4)-0.055)).toString(16).padStart(2,"0")).join("");
}

function lab(hex:string) {
  const [r,g,b]=[1,3,5].map(i=>{
    const c=parseInt(hex.slice(i,i+2),16)/255;
    return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
  });
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,
    .0259040371*l+.7827717662*m-.808675766*s];
}

const pairs=new Map(catalog.swatches.map(s=>[s.light,s.dark]));
function projection(value:string) {
  let hex=value.trim().toUpperCase();
  if (!/^#[\dA-F]{6}$/.test(hex)) {
    const parts=/^OKLCH\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([-\d.]+)(?:DEG)?\s*\)$/.exec(hex);
    if (!parts) return;
    const L=Number(parts[1])/(parts[2]?100:1),C=Number(parts[3]),h=Number(parts[4]);
    if (!(L>=0 && L<=1 && C>=0 && C<=.5 && Number.isFinite(h))) return;
    let lo=0,hi=C;
    for (let i=0;i<18;i++) {
      const mid=(hi+lo)/2;
      if (sample(L,mid,h)) lo=mid;
      else hi=mid;
    }
    hex=(sample(L,lo,h) ?? (L>.5?"#FFFFFF":"#000000")).toUpperCase();
  }
  return {light:lab(hex),dark:lab(pairs.get(hex) ?? hex)};
}
type Pair=NonNullable<ReturnType<typeof projection>>;
function delta(a:number[],b:number[]) {
  return 100*Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
}
function distance(a:Pair,b:Pair) {
  return Math.min(delta(a.light,b.light),delta(a.dark,b.dark));
}
export function castColorDistance(a:string,b:string) {
  const x=projection(a),y=projection(b);
  return x && y ? distance(x,y) : undefined;
}

function palette() {
  // Golden-angle maximin samples are validated on quantized sRGB against all
  // eight surfaces in the catalog build. Preserve existing picks.
  const used:Pair[]=[],values=catalog.swatches.map(({light})=>({hex:light,ink:projection(light)!,distance:Infinity}));
  function reserve(hex:string) {
    const ink=projection(hex);
    if (!ink) return;
    used.push(ink);
    for (const c of values) c.distance=Math.min(c.distance,distance(ink,c.ink));
  }
  let expanded=false;
  return {reserve,next() {
    const core=values.slice(0,11).filter(c=>c.distance>=15);
    if (!expanded && !values.some(c=>c.distance>0)) {
      expanded=true;
      for (let i=0;i<360;i++) {
        const h=(276+137.508*i)%360;
        if (h>=6 && h<=40 || h>=51 && h<=99 || h>=131 && h<=172) continue;
        for (const L of [.46,.36,.25,.52]) for (const C of [.19,.11,.06]) {
          const hex=sample(L,C,h);
          if (!hex) continue;
          const ink=projection(hex)!;
          values.push({hex,ink,distance:used.reduce((d,x)=>Math.min(d,distance(ink,x)),Infinity)});
        }
      }
    }
    const best=(core.length ? core : values).reduce((a,b)=>a.distance>=b.distance?a:b);
    const delta=best.distance,threshold=used.length<11 ? 15 : 6.2;
    reserve(best.hex);
    return {hex:best.hex,delta,threshold};
  }};
}

export async function allocateCastColors(tx:TransactionSql,worldId?:string) {
  // Never shadow a frozen parent self with a new empty configuration on a fork.
  const added=await tx`INSERT INTO rpe_v5.rpe_cast_seat_config(world_id,branch_id,actor_id,state_seq,seat_tier)
    SELECT h.world_id,h.branch_id,h.entity_id,min(h.state_seq),'extra' FROM rpe_v5.rpe_kernel_head_ptr h
    JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
    WHERE ${worldId!=null ? tx`h.world_id=${worldId} AND` : tx``} h.kind='person' AND NOT h.deleted AND NOT EXISTS (
      SELECT FROM rpe_v5.rpe_cast_seat_config s WHERE s.world_id=h.world_id AND s.actor_id=h.entity_id
      AND (s.branch_id=h.branch_id OR EXISTS (SELECT FROM jsonb_array_elements(b.ancestry) a
        WHERE s.branch_id=a->>'branchId' AND s.state_seq<=(a->>'maxStateSeq')::bigint)))
    GROUP BY h.world_id,h.branch_id,h.entity_id ON CONFLICT DO NOTHING`;
  let colorsAssigned=0,colorCollisions=0,after="";
  for (;;) {
    const [world]=await tx`SELECT world_id FROM rpe_v5.rpe_cast_seat_config WHERE world_id>${after} ${worldId!=null ? tx`AND world_id=${worldId}`:tx``}
      AND NOT deleted AND nullif(trim(speaker_color_oklch),'') IS NULL ORDER BY world_id LIMIT 1`;
    if (!world) break;
    after=world.world_id;
    const colors=palette(),existing=new Map<string,string>();
    let prior="",shade="";
    for (;;) {
      const page=await tx`SELECT DISTINCT actor_id,speaker_color_oklch color FROM rpe_v5.rpe_cast_seat_config
        WHERE world_id=${after} AND NOT deleted AND nullif(trim(speaker_color_oklch),'') IS NOT NULL
        AND (actor_id,speaker_color_oklch)>(${prior},${shade}) ORDER BY actor_id,color LIMIT 200`;
      if (!page.length) break;
      for (const row of page) {
        prior=row.actor_id;
        shade=row.color;
        existing.set(prior,shade);
        colors.reserve(shade);
      }
    }
    for (;;) {
      const rows=await tx`WITH latest AS (
        SELECT DISTINCT ON (branch_id,actor_id) branch_id,actor_id,seat_tier,deleted
        FROM rpe_v5.rpe_cast_seat_config WHERE world_id=${after} ORDER BY branch_id,actor_id,state_seq DESC
      ), focus AS MATERIALIZED (
        SELECT b.branch_id,b.active_reality_id,coalesce(p.place_id,(
          SELECT z.place_id FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_beat z USING(world_id,branch_id,turn_seq)
          WHERE t.world_id=b.world_id AND t.branch_id=b.branch_id AND z.take_id=t.active_take_id
            AND z.reality_id=b.active_reality_id AND z.place_id IS NOT NULL ORDER BY t.turn_seq DESC,z.beat_index DESC LIMIT 1)) here
        FROM rpe_v5.rpe_branch b LEFT JOIN rpe_v5.rpe_kernel_head_ptr p ON p.world_id=b.world_id AND p.branch_id=b.branch_id
          AND p.reality_id=b.active_reality_id AND p.entity_id=coalesce(b.active_pov_entity_id,b.scene_focalizer_actor_id) AND NOT p.deleted
        WHERE b.world_id=${after} AND b.disposition<>'discarded'
      ), speech AS (
        SELECT span->>'speakerEntityId' actor,count(DISTINCT (z.branch_id,z.turn_seq)) turns
        FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_beat z USING(world_id,branch_id,turn_seq)
        JOIN focus f ON f.branch_id=z.branch_id CROSS JOIN LATERAL jsonb_array_elements(z.speaker_spans) span
        WHERE t.world_id=${after} AND t.active_take_id=z.take_id GROUP BY span->>'speakerEntityId'
      ), priority AS (
        SELECT s.actor_id,bool_or(s.seat_tier='principal') principal,
          bool_or(e.state_json->>'presence' IS DISTINCT FROM 'away' AND h.standing NOT IN ('retired','archived')
            AND CASE WHEN f.here IS NULL THEN e.state_json->>'presence' IN ('present','on_stage') ELSE h.place_id=f.here END) on_stage,
          min(CASE s.seat_tier WHEN 'principal' THEN 0 WHEN 'ensemble_member' THEN 1 WHEN 'extra' THEN 2 ELSE 3 END) tier
        FROM latest s JOIN focus f USING(branch_id)
        LEFT JOIN rpe_v5.rpe_kernel_head_ptr h ON h.world_id=${after} AND h.branch_id=f.branch_id
          AND h.reality_id=f.active_reality_id AND h.entity_id=s.actor_id AND NOT h.deleted
        LEFT JOIN rpe_v5.rpe_entity_rev e ON (e.world_id,e.branch_id,e.reality_id,e.entity_id,e.state_seq)=
          (h.world_id,h.branch_id,h.reality_id,h.entity_id,h.state_seq)
        WHERE NOT s.deleted GROUP BY s.actor_id
      )
      SELECT u.actor_id FROM (SELECT DISTINCT actor_id FROM rpe_v5.rpe_cast_seat_config WHERE world_id=${after}
        AND NOT deleted AND nullif(trim(speaker_color_oklch),'') IS NULL) u
      LEFT JOIN priority p USING(actor_id) LEFT JOIN speech ON speech.actor=u.actor_id
      ORDER BY coalesce(p.principal,false) DESC,coalesce(p.on_stage,false) DESC,coalesce(speech.turns,0) DESC,
        p.tier,md5(u.actor_id) LIMIT 200`;
      if (!rows.length) break;
      const entries=rows.map(r=>{
        const actor=r.actor_id;
        const saved=existing.get(actor);
        if (saved) return {actor,color:saved};
        const {hex,delta,threshold}=colors.next();
        // An arbitrarily large cast can exhaust any finite gamut. Preserve
        // user choices and report exhaustion instead of suppressing a person.
        if (delta<threshold) colorCollisions++;
        return {actor,color:hex};
      });
      colorsAssigned+=(await tx`UPDATE rpe_v5.rpe_cast_seat_config s SET speaker_color_oklch=a.color
        FROM jsonb_to_recordset(${tx.json(entries)}) a(actor text,color text)
        WHERE s.world_id=${after} AND s.actor_id=a.actor AND NOT s.deleted AND nullif(trim(speaker_color_oklch),'') IS NULL`).count;
    }
  }
  return {seatsAdded:added.count,colorsAssigned,colorCollisions};
}

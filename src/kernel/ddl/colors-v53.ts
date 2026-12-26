// CORE §15.1 and UX §13.2. Allocate world identities in OKLCH. Measure CIE76
// distance on the actual quantized sRGB samples stored for palette clamping.
import type { TransactionSql } from "postgres";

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
  function f(t:number) {return t>216/24389?Math.cbrt(t):t*841/108+4/29;}
  const x=f((.4124564*r+.3575761*g+.1804375*b)/.95047);
  const y=f(.2126729*r+.7151522*g+.072175*b);
  const z=f((.0193339*r+.119192*g+.9503041*b)/1.08883);
  return [116*y-16,500*(x-y),200*(y-z)];
}

function palette() {
  const samples=new Map<string,{hex:string;lab:number[];distance:number}>();
  for (let i=0;i<720;i++) {
    const h=(i*137.508+255)%360;
    if (h>=10 && h<=36 || h>=55 && h<=95 || h>=135 && h<=165) continue;
    for (const L of [.65,.5,.8,.35,.9,.23,.425,.725,.575]) for (const C of [.28,.22,.18,.14,.10,.065,.035]) {
      const hex=sample(L,C,h);
      if (hex && !samples.has(hex)) samples.set(hex,{hex,lab:lab(hex),distance:Infinity});
    }
  }
  const values=[...samples.values()];
  function reserve(hex:string) {
    const [l,a,b]=lab(hex);
    for (const c of values) c.distance=Math.min(c.distance,(c.lab[0]-l)**2+(c.lab[1]-a)**2+(c.lab[2]-b)**2);
  }
  return {reserve,next() {
    const best=values.reduce((a,b)=>a.distance>=b.distance?a:b);
    const delta=Math.sqrt(best.distance);
    reserve(best.hex);
    return {hex:best.hex,delta};
  }};
}

export async function allocateCastColors(tx:TransactionSql) {
  // Never shadow a frozen parent self with a new empty configuration on a fork.
  const added=await tx`INSERT INTO rpe_v5.rpe_cast_seat_config(world_id,branch_id,actor_id,state_seq,seat_tier)
    SELECT h.world_id,h.branch_id,h.entity_id,min(h.state_seq),'extra' FROM rpe_v5.rpe_kernel_head_ptr h
    JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
    WHERE h.kind='person' AND NOT h.deleted AND NOT EXISTS (
      SELECT FROM rpe_v5.rpe_cast_seat_config s WHERE s.world_id=h.world_id AND s.actor_id=h.entity_id
      AND (s.branch_id=h.branch_id OR EXISTS (SELECT FROM jsonb_array_elements(b.ancestry) a
        WHERE s.branch_id=a->>'branchId' AND s.state_seq<=(a->>'maxStateSeq')::bigint)))
    GROUP BY h.world_id,h.branch_id,h.entity_id ON CONFLICT DO NOTHING`;
  let colorsAssigned=0,colorCollisions=0,after="";
  for (;;) {
    const [world]=await tx`SELECT world_id FROM rpe_v5.rpe_cast_seat_config WHERE world_id>${after}
      AND NOT deleted AND nullif(trim(speaker_color_oklch),'') IS NULL ORDER BY world_id LIMIT 1`;
    if (!world) break;
    after=world.world_id;
    const colors=palette(),existing=new Map<string,string>();
    let prior="",shade="";
    for (;;) {
      const page=await tx`SELECT DISTINCT actor_id,speaker_color_oklch color FROM rpe_v5.rpe_cast_seat_config
        WHERE world_id=${after} AND NOT deleted AND speaker_color_oklch ~ '^#[a-fA-F0-9]{6}$'
        AND (actor_id,speaker_color_oklch)>(${prior},${shade}) ORDER BY actor_id,color LIMIT 200`;
      if (!page.length) break;
      for (const row of page) {
        prior=row.actor_id;
        shade=row.color;
        existing.set(prior,shade);
        colors.reserve(shade);
      }
    }
    let actor="";
    for (;;) {
      const rows=await tx`SELECT DISTINCT actor_id FROM rpe_v5.rpe_cast_seat_config WHERE world_id=${after}
        AND NOT deleted AND actor_id>${actor} AND nullif(trim(speaker_color_oklch),'') IS NULL ORDER BY actor_id LIMIT 200`;
      if (!rows.length) break;
      const entries=rows.map(r=>{
        actor=r.actor_id;
        const saved=existing.get(actor);
        if (saved) return {actor,color:saved};
        const {hex,delta}=colors.next();
        // An arbitrarily large cast can exhaust any finite gamut. Preserve
        // user choices and report exhaustion instead of suppressing a person.
        if (delta<15) colorCollisions++;
        return {actor,color:hex};
      });
      colorsAssigned+=(await tx`UPDATE rpe_v5.rpe_cast_seat_config s SET speaker_color_oklch=a.color
        FROM jsonb_to_recordset(${tx.json(entries)}) a(actor text,color text)
        WHERE s.world_id=${after} AND s.actor_id=a.actor AND NOT s.deleted AND nullif(trim(speaker_color_oklch),'') IS NULL`).count;
    }
  }
  return {seatsAdded:added.count,colorsAssigned,colorCollisions};
}

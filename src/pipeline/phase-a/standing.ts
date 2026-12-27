// CORE §§6.1, 7.1. Resolve the installed role at each wake. Missing bindings
// inherit the current default. Explicit null clears superseded Pi overrides.
import { resolve } from "node:path";
import type { Sql } from "postgres";
import type { SessionClient } from "rp-harness";
import { standingActions } from "../seats/actions";
import { SEAT_EPISTEMIC_MATRIX } from "../seats";
import type { Participant } from "../company/workflows";
import type { RphHostOptions } from "../company/orchestrator";
import type { SeatProgress } from "./progress";
import { problem } from "./store";

type Actor = Parameters<SessionClient["ensureActor"]>[0];
export const roles = {"stage-director":"Stage Director","co-writer":"Co-Writer","co-gm":"Co-GM",
  referee:"Referee",clerk:"Clerk",keeper:"Keeper",editor:"Editor",assistant:"Assistant",
  "workshop-architect":"Workshop Architect","corpus-excavator":"Corpus Excavator",author:"Author",narrator:"Narrator",gm:"GM",understudy:"Understudy",
  character:"Principal Character",ensemble:"Ensemble"} as const;
const modes = ["off","minimal","low","medium","high","xhigh","max"] as const;

export function identity(actor:string,person?:Participant):SeatProgress {
  const role=person?.role ?? (actor==="lead" ? "author":actor);
  const displayName=person?.canonicalName ?? roles[role as keyof typeof roles];
  if (!displayName) throw problem("seat_forbidden",403);
  return {seatId:actor,role,displayName,placeId:person?.placeId};
}

export async function resolveSeat(sql:Sql,options:RphHostOptions,actor:string,person?:Participant,lineActorId?:string) {
  const seat=identity(actor,person),role=seat.role as keyof typeof roles;
  const override=options.retryModel;
  const retry=override && (!override.seatId ? override.role===role : override.seatId===actor) ? override : undefined;
  const external=options.external?.bound(actor,role) && (!retry || retry.external);
  const read=options.guidance ?? ((path:string)=>Bun.file(resolve(import.meta.dir,"../../../guidance",path)).text());
  const [rows,agentText,doc]=await Promise.all([
    sql`select a.config,p.id,p.profile->>'modelId' model,p.profile->>'label' label,
      p.profile->>'effort' effort,p.fallback_connection_id,
      d.profile->>'label' default_label,d.profile->>'effort' default_effort,d.fallback_connection_id default_fallback
      from (values (${role}::text)) r(role) left join rpe_v5.rpe_seat_model_override a using(role)
      left join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId'
      left join rpe_v5.rpe_connection d on d.id=${retry?.provider ?? options.model?.provider ?? null} limit 1`,
    read(".agents/"+role+"/agent.yml"),read(".agents/"+role+"/tools.yml"),
  ]);
  const binding=rows[0],config=binding.config;
  const defaults=Bun.YAML.parse(agentText) as {thinkingLevel?:string;sampling?:Actor["sampling"];limits?:Actor["limits"]};
  const spec=Bun.YAML.parse(doc) as {tools?:unknown};
  if (!defaults || !Array.isArray(spec?.tools) || spec.tools.some(t=>typeof t!=="string"))
    throw problem("seat_fault",502);
  const useBinding=!retry && binding.id && (config?.modelId || binding.model);
  const selected=retry ? {provider:retry.provider,modelId:retry.modelId}
    : useBinding ? {provider:binding.id,modelId:config.modelId ?? binding.model} : options.model;
  const effort=config?.effort ?? config?.thinkingLevel ?? (useBinding ? binding.effort:binding.default_effort) ?? defaults.thinkingLevel;
  const thinkingLevel=modes.find(m=>m===effort) ?? null;
  if (effort && !thinkingLevel) throw problem("schema_invalid");
  const permitted=SEAT_EPISTEMIC_MATRIX[roles[role]].tools;
  const lent=(person?.tier==="principal" || person?.tier==="supporting") && person.castLineTrusted && person.entityId===lineActorId &&
    actor==="character:"+lineActorId && (role==="character" || role==="understudy");
  const tools=spec.tools.filter(t=>permitted.includes(t) && (!person || t!=="bp_invoke") &&
    (t!=="write_reply" || role==="author" || role==="narrator" || lent) &&
    (role!=="understudy" || person?.mode!=="off" && (person?.mode!=="mind" ||
      ["canon_read","recall","desk_read","cast_objection"].includes(t))));
  // delegate is RPH's native tool, independent of the host tool catalog.
  if (permitted.includes("delegate") && !tools.includes("delegate")) tools.push("delegate");
  const toolSchema=JSON.stringify({...spec,tools});
  if (tools.includes("tool_search")) {
    const mounted=await standingActions(options,roles[role]);
    for (const name of mounted) {
      if (name==="cast_mind.recall" && tools.includes("recall")) continue;
      if ((name.startsWith("bp.") || name.startsWith("blueprints.")) && !spec.tools.includes("bp_invoke")) continue;
      tools.push(name);
    }
  }
  const info:SeatProgress={...seat,connectionId:selected?.provider,modelId:selected?.modelId,
    connectionName:(useBinding ? binding.label : binding.default_label) ?? selected?.provider,
    fallbackConnectionId:(useBinding ? binding.fallback_connection_id : binding.default_fallback) ?? undefined,
    effort:thinkingLevel ?? undefined};
  const disabled=config?.enabled===false;
  const settings:Actor={id:actor,role,name:info.displayName,standing:true,model:external || disabled ? null : selected ?? null,
    thinkingLevel,sampling:config?.sampling ?? defaults.sampling ?? null,limits:config?.limits ?? defaults.limits ?? null,tools};
  return {actor,role,person,selected,external,info,settings,disabled,
    offline:!external && !selected,tools,toolSchema};
}

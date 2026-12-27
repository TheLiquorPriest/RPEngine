// CORE 9.1–9.3 and 13.1. Keep currency arithmetic integral. Stage the
// immutable revisions before resolving references so input order is irrelevant.
import { json } from "../cow/read";
import { receipt, unref, uuid, type Doc, type Scope, type Tx } from "./staging";
import { entity, legacyKind, organizations, packOnly, relation } from "./spatial";

const names:Record<string,string>={
  economy:"economy-core","gear-rules":"outfits-edc",banking:"economy-modern-banking",orgs:"collectives-governance",
  organizations:"collectives-governance",collectives:"collectives-governance",gear:"outfits-edc",
  outfits:"outfits-edc",space:"travel-tactics",travel:"travel-tactics",calendar:"calendar-culture",
  "calendar-customs":"calendar-culture","vehicles-logistics":"vehicles","weather-forecasts":"weather",
  "character-sheets":"sheets","daily-life":"castlife",sheet:"sheets",vehicle:"vehicles",
};
const types:Record<string,[string,string]>={
  accounts:["economy","accounts"],account:["economy","accounts"],wallet:["economy","accounts"],cash:["economy","accounts"],cash_wallet:["economy","accounts"],
  invoice:["economy","recurring_flows"],orgProfile:["orgs","charters"],orgMembership:["orgs","offices"],
  flow:["economy","recurring_flows"],recurring_flow:["economy","recurring_flows"],job:["banking","payroll_profiles"],
  property:["economy","holdings"],holding:["economy","holdings"],share:["economy","holdings"],lease:["economy","holdings"],
  payment_card:["banking","payment_cards"],card:["banking","payment_cards"],authorized_user:["banking","authorized_users"],
  shares:["economy","holdings"],authorized_user_card:["banking","authorized_users"],
  credit_line:["banking","credit_lines"],loan:["banking","credit_lines"],vehicle:["vehicles","fleet_records"],
  membership:["orgs","offices"],office:["orgs","offices"],garment:["gear","garments"],outfit:["gear","garments"],
  loadout:["gear","edc_loadouts"],item:["gear","edc_loadouts"],container:["gear","edc_loadouts"],sheet:["sheets","character_sheets"],
  obligation:["castlife","obligations"],commitment:["castlife","obligations"],routine:["castlife","routines"],
  route:["space","routes"],weather:["weather","region_weather"],calendar:["calendar","calendars"],
};
const blueprint=(key:string)=>Object.hasOwn(names,key) ? names[key]:key;
const text=(v:any)=>typeof v==="string" && v ? unref(v):undefined;
function cents(value:unknown) {
  if (typeof value==="string" && /^-?\d+$/.test(value)) return BigInt(value);
  if (!Number.isSafeInteger(value)) throw Error("Non-integral or unsafe economy amount");
  return BigInt(value as number);
}
const exact=(n:bigint|string)=>Number.isSafeInteger(Number(n)) ? Number(n):String(n);

function labelFor(status:string) {
  if (status==="frozen_estate") return "Estate frozen";
  return status.charAt(0).toUpperCase()+status.slice(1).replaceAll("_"," ");
}

function payrollStatus(f:Doc) {
  const status=f.status==="retired" ? "retired" : "active";
  return {status,statusLabel:status==="retired" ? "Retired" : "Active"};
}

function accountKind(raw:string) {
  if (raw==="business_checking") return "checking";
  if (raw==="money_market" || raw==="brokerage") return "savings";
  if (raw==="trust" || raw==="escrow") return "trust_escrow";
  // Card and loan balances already carry their sign in v4.
  return ["checking","savings","vault","receivable","payable","trust_escrow","clearing","fx_clearing","contra","system",
    "opening_equity","book"].includes(raw) ? raw:"cash_wallet";
}

function owners(f:Doc) {
  return (Array.isArray(f.owners) ? f.owners : []).flatMap(o=>{
    const party=text(o?.party ?? o?.entityId ?? o?.id ?? o?.owner ?? o?.holder ?? (typeof o==="string" ? o:undefined));
    return party ? [{party,role:String(o?.role ?? "owner").toLowerCase(),share:o?.share}] : [];
  });
}

function interests(f:Doc,ownersList:ReturnType<typeof owners>,secret:boolean) {
  const grants:Doc[]=Array.isArray(f.accessGrants) ? [...f.accessGrants] : [];
  let {heldInTrustForEntityId,trustRevealed}=f;
  for (const {party,role} of ownersList) {
    if (role==="beneficiary") {
      heldInTrustForEntityId ??= party;
      trustRevealed ??= !secret;
      continue;
    }
    const kind=role==="owner" || role==="joint" ? "legal_owner" : role==="custodian" ? "trustee" :
      role==="authorized_user" ? "signatory" : undefined;
    if (kind) grants.push({actorEntityId:party,kind});
  }
  return {heldInTrustForEntityId,trustRevealed:trustRevealed ?? undefined,accessGrants:grants.length ? grants:undefined};
}

// The shipped ledger computes category and available funds from the final
// legal owner, trust beneficiary and signatories, after all redirects resolve.
function describe(table:string,a:Doc) {
  if (a.status==="frozen_estate") a.status="estate_frozen";
  a.status ??= "active";
  a.statusLabel=labelFor(a.status);
  if (table==="recurring_flows" && a.status==="active" && a.paidAhead) a.statusLabel="Paid ahead";
  if (table!=="accounts" && table!=="holdings") return;
  const tags=new Set<string>((a.tags ?? []).filter((tag:string)=>!tag.startsWith("trust_beneficiary:") && !tag.startsWith("interest:")));
  if (a.heldInTrustForEntityId) tags.add("trust_beneficiary:"+a.heldInTrustForEntityId);
  const parties=table==="holdings" ? [a.whoseOf?.legalEntityId,a.whoseOf?.presumedEntityId] : [a.presumedHolderEntityId];
  for (const id of parties) if (id) tags.add("interest:"+id);
  // Distinct v4 parties may redirect to one entity. Keep the explicit grant
  // ahead of an inferred one so its spending limits and share survive.
  const grants=new Map<string,Doc>();
  for (const g of Array.isArray(a.accessGrants) ? a.accessGrants : []) {
    if (!g?.actorEntityId) continue;
    const key=g.actorEntityId+":"+g.kind;
    if (!grants.has(key)) grants.set(key,g);
    if (g.kind!=="bearer_access" && g.kind!=="view_only") tags.add("interest:"+g.actorEntityId);
  }
  if (grants.size) a.accessGrants=[...grants.values()];
  else delete a.accessGrants;
  a.tags=[...tags];
  const trust=a.kind==="trust_escrow" || a.heldInTrustForEntityId || a.holdingKind==="trust_beneficiary";
  if (table==="holdings") {
    const share=(cents(a.valuationMinor ?? 0)*BigInt(a.percentBps ?? a.shareBps ?? 10000)+5000n)/10000n;
    const debt=a.holdingKind==="debt_note";
    a.worthMinor=a.status==="disposed" ? 0:exact(debt ? -share:share);
    a.positionTags=[trust ? "Trust":debt ? "Debt":"Owned"];
    return;
  }
  const amount=cents(a.balanceMinor),vague=a.amountMode==="vague";
  const reserve=a.accountId?.startsWith("economy.") || ["clearing","fx_clearing","contra","system","opening_equity","book"].includes(a.kind);
  if (reserve) {
    a.kind=a.kind==="fx_clearing" || a.accountId?.startsWith("economy.fx_clearing") ? "fx_clearing":"clearing";
    a.ownerEntityId=null;
  }
  const category=vague ? "Estimate":trust ? "Trust":a.collectiveEntityId && a.ownerEntityId!==a.collectiveEntityId
    ? "Managed":a.kind==="payable" ? "Debt":"Asset";
  a.positionTags=reserve ? ["Reserve"]:["Customer account",category];
  a.worthMinor=exact(a.kind==="payable" && amount>0n ? -amount:amount);
  const free=amount-cents(a.holdsMinor ?? 0);
  a.availableMinor=reserve || vague || a.status!=="active" || (a.signatoryThreshold ?? 1)>1 ||
    ["payable","receivable"].includes(a.kind) || free<=0n ? 0:exact(free);
  const digits=String(amount<0n ? -amount:amount).padStart(a.minorUnits+1,"0");
  const formatted=a.minorUnits ? digits.slice(0,-a.minorUnits)+"."+digits.slice(-a.minorUnits) : digits;
  a.balanceLabel=vague && a.vagueProse ? a.vagueProse+" · "+a.currency : (amount<0n ? "−":"")+formatted+" "+a.currency;
}

export async function preparePacks(tx:Tx,catalog?:string) {
  await tx`create temp table v4_catalog(id text primary key,bundle jsonb) on commit drop`;
  if (catalog) await tx`insert into v4_catalog select value->>'id',value from jsonb_array_elements(${catalog}::text::jsonb)`;
  await tx`create temp table v4_money(branch text,reality text,id text,currency text,scale int,amount numeric,posted boolean default false,
    primary key(branch,reality,id)) on commit drop`;
  await tx`create temp table v4_redirect(branch text,reality text,id text,target text,primary key(branch,reality,id)) on commit drop`;
  await tx`create temp table v4_collective(branch text,reality text,label text,id text,primary key(branch,reality,label)) on commit drop`;
}

export async function mount(c:Scope,pack:string) {
  const {tx}=c,id=blueprint(pack);
  await tx`insert into pg_temp.rpe_blueprint_mount
    (world_id,branch_id,blueprint_id,state_seq,literary_turn_seq,semver,granularity,bundle_jsonb,updated_at)
    select ${c.world},${c.branch},p.id,${c.seq},${c.turn ?? c.seq},coalesce(bundle->>'semver','2.0.0'),
      coalesce(bundle->>'defaultGranularity','detailed'),bundle,${c.created}
    from unnest(${id.startsWith("economy-") ? ["economy-core","economy-modern-banking"]:[id]}::text[]) p(id)
    left join v4_catalog using(id) on conflict do nothing`;
}

export async function record(c:Scope,pack:string,table:string,id:string,data:Doc,deleted=false) {
  const {tx}=c,bp=blueprint(pack),rev=uuid(c.world,c.branch,c.reality,bp,table,id,c.seq);
  await mount(c,bp);
  await tx`insert into pg_temp.rpe_blueprint_record_rev(rev_id,world_id,branch_id,reality_id,blueprint_id,table_id,
      record_id,state_seq,literary_turn_seq,data_jsonb,deleted)
    values(${rev},${c.world},${c.branch},${c.reality},${bp},${table},${id},${c.seq},${c.turn ?? c.seq},${json(tx,data)},${deleted})
    on conflict(rev_id) do update set data_jsonb=excluded.data_jsonb,deleted=excluded.deleted`;
}

export async function component(c:Scope,pack:string,kind:string,id:string,data:Doc,posted?:number|string|Doc,replay=false) {
  if (kind==="pack") {
    await mount(c,pack);
    for (const [key,group] of Object.entries(data ?? {})) {
      const one=key.replace(/ies$/,"y").replace(/sses$/,"ss").replace(/([^s])s$/,"$1");
      if (!Object.hasOwn(types,one) && !organizations.test(one) && one!=="org") continue;
      for (const [k,v] of Object.entries(group ?? {}) as [string,any][]) {
        const item=typeof v==="object" && v ? v : {balance:v};
        await component(c,pack,one,String(item.id ?? k),item,undefined,replay);
      }
    }
    return;
  }
  const {tx}=c;
  const f:Doc={...data,...data.fields,...(typeof posted==="object" && posted)};
  if (!replay) {
    const key=JSON.stringify([pack,kind,id]);
    const rid=uuid(c.world,c.branch,c.reality,c.seq,"v4.pack",key);
    if (!(await tx`select from pg_temp.rpe_kernel_receipt where receipt_id=${rid} limit 1`).length)
      await receipt(c,"v4.pack",key,{pack,kind,id,data,posted},[],"v4",0,rid);
  }
  const label=String(f.label ?? f.name ?? f.canonicalName ?? id);
  const ownersList=owners(f);
  const owner=text(f.ownerEntityId ?? f.owner ?? f.owner_id ?? f.holder ?? f.whoseOf?.legalEntityId)
    ?? ownersList.find(o=>o.role==="owner" || o.role==="joint")?.party
    ?? ownersList.find(o=>o.role==="custodian")?.party
    ?? ownersList.find(o=>o.role!=="beneficiary")?.party
    ?? ownersList[0]?.party;
  const currency=String(f.currency ?? f.currency_id ?? "USD"),minorUnits=Number(f.minorUnits ?? f.minorUnitsScale ?? f.minor_units ?? 2);
  const [root,table]=organizations.test(kind) ? ["orgs","charters"] :
    Object.hasOwn(types,kind) ? types[kind] : [pack,kind];
  if (kind==="account" && !replay && posted==null && f.balanceMinor==null && f.balanceCents==null &&
    f.balance_cents==null && f.balance==null && f.opening==null && f.cents==null && f.amount_cents==null &&
    f.principal==null && (await tx`select from v4_money where branch=${c.branch} and reality=${c.reality} and id=${id} limit 1`).length) return;
  const status=f.status ?? "active",common={label,status,statusLabel:labelFor(status),ownerEntityId:owner};
  let value:Doc={...f,...common};
  if (table==="accounts") {
    const [prior]=!replay && posted==null ? await tx`select amount from v4_money
      where branch=${c.branch} and reality=${c.reality} and id=${id} and posted limit 1`:[];
    const raw=(typeof posted!=="object" ? posted:undefined) ?? prior?.amount ?? data.balanceCents ?? f.balanceMinor ?? f.balanceCents ?? f.balance_cents ??
      f.balance ?? f.cents ?? f.amount_cents ?? f.opening ?? f.principal ?? 0;
    const amount=cents(raw);
    if (!Number.isInteger(minorUnits) || minorUnits<0 || minorUnits>100) throw Error("Invalid currency scale");
    const rawKind=String(f.accountKind ?? f.account_type ?? f.product ?? f.type ?? f.kind ?? "").toLowerCase();
    value={...common,accountId:id,currency,minorUnits,amountMode:f.amountMode ?? "exact",ownerEntityId:owner ?? null,
      kind:f.bareBalance && (amount<0n || !owner) ? "clearing":accountKind(rawKind),
      ...interests(f,ownersList,data.secret===true || f.secret===true),
      balanceMinor:exact(amount),tags:f.tags ?? []};
    for (const k of ["collectiveEntityId","presumedHolderEntityId","bearerItemEntityId",
      "vagueProse","vagueBand","holdsMinor","signatoryThreshold","rollingDailyCapMinorUnits","successionRequired"]) if (f[k]!=null) value[k]=f[k];
    if (!replay) await tx`insert into v4_money values(${c.branch},${c.reality},${id},${currency},${minorUnits},${String(amount)},${posted!=null})
      on conflict(branch,reality,id) do update set amount=excluded.amount,currency=excluded.currency,scale=excluded.scale,posted=v4_money.posted or excluded.posted`;
  } else if (table==="charters") {
    if (kind==="orgProfile") id=text(f.collectiveEntityId ?? f.org ?? f.entityId) ?? id;
    const [match]=await tx`select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${id} limit 1`;
    if (!match && !(await tx`select from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
      and entity_id=${id} limit 1`).length) await entity(c,id,{...data,name:label,kind:kind==="orgProfile" ? "collective":kind});
    const [alias]=await tx`select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${id} limit 1`;
    id=alias?.target ?? id;
    value={charterId:id,collectiveEntityId:id,label,orgKind:f.orgKind ?? (kind==="family" ? "household" :
      ["business","trust","faction","party"].includes(kind) ? kind:"organization"),quorumBps:f.quorumBps ?? 5000,passThresholdBps:f.passThresholdBps ?? 5001,
      signatoryThreshold:f.signatoryThreshold ?? 1,voteBasis:f.voteBasis ?? "members",status};
    for (const [k,m] of Object.entries(f.memberships ?? f.members ?? {}) as [string,any][]) {
      const actor=text(m?.actorEntityId ?? m?.entityId ?? m?.member ?? (typeof m==="string" ? m:k));
      if (actor) await component(c,"orgs","membership",id+":"+actor,{...m,actorEntityId:actor,collectiveEntityId:id});
    }
  } else if (table==="offices") {
    const actor=text(f.holderEntityId ?? f.actorEntityId ?? f.member ?? f.person ?? f.actor),org=text(f.collectiveEntityId ?? f.org ?? f.organization);
    const authorityGrants=f.authorityGrants ?? f.grants ?? [];
    value={...value,officeId:id,holderEntityId:actor,collectiveEntityId:org,authorityGrants,
      title:f.title ?? f.role ?? label,holderLabel:f.holderLabel ?? actor ?? label,
      status:f.status==="suspended" ? "suspended":actor ? "filled":"vacant"};
    if (actor && org) await relation(c,"office:"+id,actor,org,"holds_office_in",value);
  } else if (table==="recurring_flows") {
    value={...value,flowId:id,...(kind==="invoice" && {flowKind:"invoice",cadence:"one_off"}),payerEntityId:text(f.payerEntityId ?? f.payer ?? f.from),payeeEntityId:text(f.payeeEntityId ?? f.payee ?? f.to),
      sourceAccountId:text(f.sourceAccountId ?? f.source_account ?? f.from_account),destAccountId:text(f.destAccountId ?? f.dest_account ?? f.to_account),
      currency,minorUnits,amountMinor:f.amountMinor ?? f.amount_cents ?? f.amount,scheduleId:f.scheduleId ?? f.schedule ?? id,
      paidMinor:f.paidMinor ?? f.paid ?? 0,arrearsMinor:f.arrearsMinor ?? 0};
  } else if (table==="holdings") {
    // A lot's cost is the total paid in minor units, regardless of quantity.
    const lotsMinor=Array.isArray(f.lots) ? f.lots.reduce((sum,lot)=>{
      const cost=Number(lot?.cost);
      return Number.isSafeInteger(cost) ? sum+cost : sum;
    },0) : 0;
    const worth=f.valuationMinor ?? f.value ?? f.purchase_price ?? lotsMinor;
    const basis=f.costBasisMinorUnits ?? f.purchase_price ?? (lotsMinor || undefined);
    value={...value,holdingId:id,holderEntityId:text(f.holderEntityId) ?? owner,assetEntityId:text(f.assetEntityId ?? f.asset) ??
      (kind==="property" ? id:undefined),assetLabel:label,holdingKind:f.holdingKind ?? (kind==="property" || kind==="lease" ? kind:"equity"),
      ...interests(f,ownersList,data.secret===true || f.secret===true),account:text(f.account),
      currency,minorUnits,valuationMinor:worth,costBasisMinorUnits:Number.isSafeInteger(basis) && basis>=0 ? basis:undefined};
    if (kind==="property") {
      const share=Number(ownersList.find(o=>o.party===owner)?.share);
      if (share>0 && share<=100) value.shareBps=f.shareBps ?? Math.round(share*100);
    }
  } else if (table==="payment_cards") {
    const cardStatus=String(f.status ?? f.state ?? "active");
    value={...value,cardId:id,accountId:text(f.accountId ?? f.account),status:cardStatus,statusLabel:labelFor(cardStatus),
      holderEntityId:text(f.holderEntityId ?? f.cardholder) ?? owner,network:f.network ?? f.issuer,
      last4:f.last4 ?? f.last_four ?? f.number?.slice(-4),dailySpendLimitMinorUnits:f.daily_purchase_limit,
      dailyAtmLimitMinorUnits:f.daily_atm_limit};
  } else if (table==="authorized_users") value={...value,authId:id,cardId:text(f.cardId ?? f.card),
    actorEntityId:text(f.actorEntityId ?? f.actor) ?? owner,spentMinor:f.spentMinor ?? f.spent ?? 0};
  else if (table==="fleet_records") value={...value,vehicleEntityId:id,vehicleRecordId:id,
    placeId:text(f.placeId ?? f.place),vehicleClass:f.vehicleClass ?? f.type ?? label,propulsion:f.propulsion ?? f.engine,
    fuelPct:f.fuelPct ?? f.fuel_pct,conditionPct:f.conditionPct ?? f.condition_pct,
    passengerSeatCount:f.passengerSeatCount ?? f.seats,cargoCapacityKg:f.cargoCapacityKg ?? f.cargo_kg,
    placeLabel:f.placeLabel ?? f.place ?? f.placeId,status:f.status ?? "parked",seized:!!f.seized};
  else if (table==="payroll_profiles") {
    const basis=f.payBasis ?? f.pay_basis ?? f.cadence ?? f.schedule;
    value={...value,...payrollStatus(f),profileId:id,employeeEntityId:text(f.employeeEntityId ?? f.workerEntityId ?? f.employee ?? f.worker) ?? owner,
      employerEntityId:text(f.employerEntityId ?? f.employer ?? f.business),payBasis:basis,basisLabel:basis,
      withholdingBps:f.withholdingBps ?? f.withholding_bps,employerMatchBps:f.employerMatchBps ?? f.match_bps,
      tipsPerHourMinorUnits:f.tipsPerHourMinorUnits ?? f.tips_per_hour};
  }
  else if (table==="credit_lines") value={...value,lineId:id,accountId:text(f.accountId ?? f.account)};
  else if (table==="edc_loadouts") {
    const items=f.itemEntityIds ?? f.items ?? [id];
    value={...value,loadoutId:id,title:f.title ?? label,itemEntityIds:items,maxCarryGrams:f.maxCarryGrams ?? f.capacity_g,
      currentCarryGrams:f.currentCarryGrams ?? f.weight_g,isActive:!!(f.isActive ?? f.equipped),
      selection:f.selection ?? label,itemLabel:f.itemLabel ?? label};
  }
  else if (table==="garments") value={...value,garmentId:id,itemEntityId:id};
  await record(c,root,table,id,value);
}

export async function packEntity(c:Scope,id:string,d:Doc,posted?:number|string) {
  const raw=legacyKind(d);
  const kind=posted!=null ? "account":packOnly.test(raw) || organizations.test(raw) ? raw.toLowerCase():raw || "account";
  if (Object.hasOwn(types,kind) || organizations.test(kind) || d.pack)
    await component(c,d.pack ?? kind,kind,id,d,posted);
}

export async function checkMoney(tx: Tx) {
  const [row]=await tx`with target as (
    select distinct on (branch_id,reality_id,record_id) branch_id branch,reality_id reality,record_id id,
      data_jsonb->>'currency' currency,(data_jsonb->>'minorUnits')::int scale,(data_jsonb->>'balanceMinor')::numeric amount
    from pg_temp.rpe_blueprint_record_rev where blueprint_id='economy-core' and table_id='accounts' and not deleted
    order by branch_id,reality_id,record_id,state_seq desc)
    select count(*)::int n,coalesce(sum(a.amount),0)::text source,coalesce(sum(b.amount),0)::text target,
      count(*) filter(where a.amount is distinct from b.amount)::int drift
    from v4_money a full join target b using(branch,reality,id,currency,scale)`;
  if (row.drift || row.source!==row.target) throw Error("Economy cent checksum mismatch");
  return {economyAccounts:row.n,totalCentsSource:exact(row.source),totalCentsTarget:exact(row.target),centDrift:0};
}

export async function resolvePackReferences(tx:Tx) {
  await tx`with links as (
    select v.rev_id,jsonb_object_agg(k,coalesce(a.target,ref)) fields
    from pg_temp.rpe_blueprint_record_rev v cross join lateral
      jsonb_each_text(case when jsonb_typeof(v.data_jsonb)='object' then v.data_jsonb else '{}' end) e(k,val)
    cross join lateral (select regexp_replace(val,'^(entity|place|quest):','') ref) x
    left join v4_redirect a on a.branch=v.branch_id and a.reality=v.reality_id and a.id=x.ref
    where k like '%EntityId' and jsonb_typeof(v.data_jsonb->k)='string' and val<>coalesce(a.target,ref) group by v.rev_id
  ) update pg_temp.rpe_blueprint_record_rev v set data_jsonb=v.data_jsonb||l.fields from links l where v.rev_id=l.rev_id`;
  await tx`with links as (
    select v.rev_id,jsonb_agg(case when jsonb_typeof(g.item->'actorEntityId')='string'
      then jsonb_set(g.item,'{actorEntityId}',to_jsonb(coalesce(a.target,x.ref))) else g.item end order by g.n) grants
    from pg_temp.rpe_blueprint_record_rev v cross join lateral jsonb_array_elements(
      case when jsonb_typeof(v.data_jsonb->'accessGrants')='array' then v.data_jsonb->'accessGrants' else '[]' end
    ) with ordinality g(item,n)
    cross join lateral (select regexp_replace(g.item->>'actorEntityId','^(entity|place|quest):','') ref) x
    left join v4_redirect a on a.branch=v.branch_id and a.reality=v.reality_id and a.id=x.ref
    group by v.rev_id
  ) update pg_temp.rpe_blueprint_record_rev v set data_jsonb=jsonb_set(v.data_jsonb,'{accessGrants}',l.grants)
    from links l where v.rev_id=l.rev_id and v.data_jsonb->'accessGrants' is distinct from l.grants`;
  await tx`update pg_temp.rpe_blueprint_record_rev v set data_jsonb=jsonb_set(v.data_jsonb,'{collectiveEntityId}',v.data_jsonb->'ownerEntityId')
    from pg_temp.rpe_kernel_head_ptr h where v.blueprint_id='economy-core' and v.table_id='accounts' and not v.deleted
      and v.data_jsonb->>'collectiveEntityId' is null and h.branch_id=v.branch_id and h.reality_id=v.reality_id
      and h.entity_id=v.data_jsonb->>'ownerEntityId' and h.kind='collective' and not h.deleted`;
  // The temporary account link is only needed until the brokerage's resolved
  // owner and grants have been copied into holdings without a direct holder.
  await tx`with accounts as (
    select distinct on (branch_id,reality_id,record_id) branch_id,reality_id,record_id,
      data_jsonb->>'ownerEntityId' owner_id,data_jsonb->'accessGrants' grants
    from pg_temp.rpe_blueprint_record_rev where blueprint_id='economy-core' and table_id='accounts' and not deleted
    order by branch_id,reality_id,record_id,state_seq desc
  ) update pg_temp.rpe_blueprint_record_rev h set data_jsonb=h.data_jsonb
      ||jsonb_build_object('holderEntityId',a.owner_id,'ownerEntityId',a.owner_id)
      ||case when h.data_jsonb#>'{accessGrants,0}' is null and a.grants->0 is not null
        then jsonb_build_object('accessGrants',a.grants) else '{}'::jsonb end
    from accounts a where h.blueprint_id='economy-core' and h.table_id='holdings' and not h.deleted
      and h.data_jsonb->>'holderEntityId' is null and a.owner_id is not null
      and h.branch_id=a.branch_id and h.reality_id=a.reality_id and h.data_jsonb->>'account'=a.record_id`;
}

export async function projectRecords(tx:Tx,sample:()=>void) {
  // Project the shipped table index and reference declarations received on
  // the startup IPC payload, without importing Blueprint runtime into kernel.
  let last="00000000-0000-0000-0000-000000000000";
  const catalog=new Map<string,Doc>();
  for (const r of await tx`select id,bundle->'tables' as specs from v4_catalog limit 100`)
    for (const table of r.specs) catalog.set(r.id+":"+table.tableId,table);
  for (;;) {
    const [r]=await tx`select * from pg_temp.rpe_blueprint_record_rev where rev_id>${last} order by rev_id limit 1`;
    if (!r) break;
    last=r.rev_id;
    const d=r.data_jsonb, spec=catalog.get(r.blueprint_id+":"+r.table_id);
    // Native revisions restored from v50 bypass component().
    if (!r.deleted && r.blueprint_id==="economy-modern-banking" && r.table_id==="payroll_profiles")
      Object.assign(d,payrollStatus(d));
    if (!r.deleted && r.blueprint_id==="economy-modern-banking" && r.table_id==="payment_cards" && d.status)
      d.statusLabel ??= labelFor(d.status);
    if (!r.deleted && r.blueprint_id==="economy-core" &&
        ["accounts","recurring_flows","holdings","property_assets","leases"].includes(r.table_id)) describe(r.table_id,d);
    if (spec?.schema?.additionalProperties===false) {
      // Keep v4-only fields in the lossless receipt, outside the closed v2 document.
      for (const key of Object.keys(d)) if (!Object.hasOwn(spec.schema.properties,key)) delete d[key];
    }
    const m=spec?.indexMap ?? {ownerEntityId:"ownerEntityId",sortText:"label",sortNum:"balanceMinor",statusKey:"status"};
    const get=(path?:string)=>path ? path.split(".").reduce((v,k)=>v?.[k],d):undefined;
    const refs:Doc[]=[];
    for (const ref of spec?.refs ?? Object.keys(d).filter(k=>k.endsWith("EntityId")).map(field=>({field,targetKind:"entity",onDelete:"restrict"}))) {
      let toId=get(ref.field);
      if (typeof toId!=="string" || !toId) continue;
      const kernel=ref.targetKind==="entity",bp=ref.targetBlueprintId ?? r.blueprint_id;
      const [alias]=await tx`select target from v4_redirect where branch=${r.branch_id} and reality=${r.reality_id} and id=${toId} limit 1`;
      if (kernel && alias) {
        toId=alias.target;
        const path=ref.field.split("."),key=path.pop();
        path.reduce((v:Doc,k:string)=>v[k],d)[key]=toId;
      }
      const found=kernel ? await tx`select from pg_temp.rpe_kernel_head_ptr where branch_id=${r.branch_id}
        and reality_id=${r.reality_id} and entity_id=${toId} and not deleted limit 1` :
        await tx`select from pg_temp.rpe_blueprint_record_rev where branch_id=${r.branch_id} and reality_id=${r.reality_id}
          and blueprint_id=${bp} and table_id=${ref.targetTableId} and record_id=${toId} and not deleted limit 1`;
      if (found.length) refs.push({fieldName:ref.field,toNs:kernel ? "kernel_entity":bp+":"+ref.targetTableId,toId,onDelete:ref.onDelete});
    }
    const parts=[spec?.uniqueBy ?? []].flat().map(get);
    const unique=!parts.length || parts.some(v=>v==null) ? null : parts.length===1 && typeof parts[0]==="string" ? parts[0]:JSON.stringify(parts);
    const number=(v:any)=>Number.isSafeInteger(Number(v)) && v!=null ? v:null;
    const tags=[...new Set([get(m.tags),get(spec?.omnibarIndex?.tags)].flat().filter(v=>typeof v==="string"))];
    await tx`update pg_temp.rpe_blueprint_record_rev set data_jsonb=${json(tx,d)},refs_jsonb=${json(tx,refs)},
      owner_entity_id=${get(m.ownerEntityId) ?? null},target_entity_id=${get(m.targetEntityId) ?? null},
      parent_record_id=${get(m.parentRecordId) ?? null},place_id=${get(m.placeId) ?? null},status_key=${get(m.statusKey) ?? null},
      text_a=${get(m.sortText ?? m.textA) ?? get(spec?.omnibarIndex?.label) ?? null},unique_key=${unique},
      num_a=${number(get(m.sortNum ?? m.numA))},num_b=${number(get(m.numB))},tags=${tags}::text[] where rev_id=${last}`;
    sample();
  }
  await tx`insert into pg_temp.rpe_blueprint_head_ptr
    select distinct on (branch_id,reality_id,blueprint_id,table_id,record_id)
      world_id,branch_id,reality_id,blueprint_id,table_id,record_id,rev_id,state_seq,deleted,
      owner_entity_id,target_entity_id,parent_record_id,place_id,status_key,num_a,num_b,text_a,tags,unique_key
    from pg_temp.rpe_blueprint_record_rev order by branch_id,reality_id,blueprint_id,table_id,record_id,state_seq desc`;
  await tx`insert into pg_temp.rpe_blueprint_ref_edge
    select h.world_id,h.branch_id,h.reality_id,h.blueprint_id,h.table_id,h.record_id,
      e->>'fieldName',e->>'toNs',e->>'toId',e->>'onDelete',h.rev_id,h.state_seq,false
    from pg_temp.rpe_blueprint_head_ptr h join pg_temp.rpe_blueprint_record_rev v using(rev_id)
    cross join lateral jsonb_array_elements(v.refs_jsonb) e where not h.deleted`;
}

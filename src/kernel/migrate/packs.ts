// CORE §§5 and 13.1. No decimal currency conversions: both posted balances and
// contractual amounts are already expressed in minor units.
import { put, scope, type Doc, type Scope, type Tx } from "./staging";

const economy = /^(account|wallet|cash|cash_wallet|payment_card|authorized_user|authorized_user_card|card|credit_line|loan|note|flow|recurring_flow|holding|share|shares|trust|llc|llp|subsidiary|business|job|property|lease|invoice)$/i;
const aliases: Record<string,string> = { space:"travel-tactics", gear:"gear-rules",
  calendar:"calendar-culture",organizations:"orgs",org:"orgs",vehicle:"vehicles",sheet:"sheets" };

export async function component(c: Scope, pack: string, componentId: string, entityId: string, data: Doc) {
  const blueprint = Object.hasOwn(aliases,pack) ? aliases[pack] : pack;
  const {tx} = c;
  await tx`INSERT INTO pg_temp.rpe_blueprint_mount
    (world_id,branch_id,blueprint_id,turn_seq,semver,granularity,updated_at)
    VALUES(${c.world},${c.branch},${blueprint},${c.seq},'1.0.0','detailed',${c.created})
    ON CONFLICT DO NOTHING`;
  await put(tx,"blueprint_component",{...scope(c),blueprint_id:blueprint,component_id:componentId,
    entity_id:entityId,semver:"1.0.0",data_jsonb:data});
}

function cents(value: unknown) {
  if (typeof value==="string" && /^-?\d+$/.test(value)) return BigInt(value);
  if (!Number.isSafeInteger(value)) throw new Error("Non-integral or unsafe economy amount");
  return BigInt(value as number);
}
const moneyField = /^(opening|limit|min_floor|payment|overdraft_limit|autopay_cents|daily_purchase_limit|daily_atm_limit|amount_cents|amount_min|amount_max|rate|tips_per_hour|value|purchase_price|insurance|cents|paid|late_fee|cost|balance|principal|.*[cC]ents)$/;
function checkAmounts(value: Doc) {
  for (const [key,v] of Object.entries(value)) {
    if (v != null && typeof v==="object") checkAmounts(v);
    else if (v!=null && moneyField.test(key) && (typeof v==="number" || /^-?\d+(\.\d+)?$/.test(v))) cents(v);
  }
}

export async function packEntity(c: Scope, id: string, d: Doc, posted?: number | string) {
  const kind = d.kind==="organization" ? "collective" : d.kind ?? "account", f = d.fields ?? d;
  if (economy.test(kind) || posted != null || d.pack==="economy") {
    checkAmounts(f);
    const raw = posted ?? f.balanceCents ?? f.balance_cents ?? f.balance ?? f.cents ?? f.amount_cents ?? f.opening ?? f.principal;
    const amount = raw == null ? undefined : cents(raw);
    const value = amount == null ? undefined : typeof raw==="string" ? amount.toString() : Number(amount);
    await c.tx`INSERT INTO v4_money(branch,reality,kind,id,amount)
      VALUES(${c.branch},${c.reality},${kind},${id},${amount?.toString() ?? null}::numeric)`;
    await component(c,"economy",kind,id,{...d,balanceCents:value});
  } else if (d.pack || Object.hasOwn(aliases,kind) || kind==="collective") {
    await component(c,d.pack ?? (kind==="collective" ? "orgs" : kind),kind,id,d);
  }
}

export async function checkMoney(tx: Tx) {
  const [row] = await tx`WITH target AS (
      SELECT branch_id AS branch,reality_id AS reality,component_id AS kind,entity_id AS id,
        (data_jsonb->>'balanceCents')::numeric AS amount FROM rpe_v5.rpe_blueprint_component
        WHERE blueprint_id='economy' AND component_id<>'pack'
    ) SELECT count(*) FILTER (WHERE a.kind IN ('account','wallet','cash','cash_wallet'))::int AS accounts,
      coalesce(sum(a.amount),0)::text AS source,coalesce(sum(b.amount),0)::text AS target,
      count(*) FILTER(WHERE a.id IS NULL OR b.id IS NULL OR a.amount IS DISTINCT FROM b.amount)::int AS drift
      FROM v4_money a FULL JOIN target b USING(branch,reality,kind,id)`;
  const delta = BigInt(row.target)-BigInt(row.source);
  if (row.drift || delta!==0n) throw new Error("Economy cent checksum mismatch");
  const exact = (s: string) => Number.isSafeInteger(Number(s)) ? Number(s) : s;
  return {economyAccounts:Number(row.accounts),totalCentsSource:exact(row.source),totalCentsTarget:exact(row.target),centDrift:0};
}

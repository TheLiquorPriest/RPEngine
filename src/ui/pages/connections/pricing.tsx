// Pricing display and user price-override inputs for the Connections page (RPE 4.97 (d)).

import type { ConnectionShown, ModelCost, ModelLimitsEntry } from "../../../shared/api";
import { Button } from "../../../frontend/components";

type ModelFigureSource = ModelCost["from"];

const RATE_FIELDS = ["costInput", "costOutput", "costCacheRead", "costCacheWrite"] as const;

export const PRICE_FROM_WORDS: Readonly<Record<ModelFigureSource, string>> = {
  user: "yours",
  pi: "built-in catalogue",
  earlier: "earlier pi catalogue",
  connection: "as its server reported",
};

/** Formats a USD-per-million-token rate cleanly without rounding sub-cent prices to $0. */
export function rateWords(usdPerMillion: number): string {
  if (!Number.isFinite(usdPerMillion)) return "—";
  if (usdPerMillion === 0) return "$0";
  const fixed = usdPerMillion >= 1 ? usdPerMillion.toFixed(4) : usdPerMillion.toFixed(6);
  return `$${fixed.replace(/\.?0+$/, "")}`;
}

/** Human-readable summary of a model's token prices and provenance (`ModelFigureSource`). */
export function priceWords(cost: ModelCost | null | undefined, problem: string | null = null): string {
  if (problem !== null) return "Price: could not be read";
  if (cost === null || cost === undefined) return "Price: not known (unpriced)";
  const parts = [
    `input ${rateWords(cost.input)}/M`,
    `output ${rateWords(cost.output)}/M`,
    `cache read ${rateWords(cost.cacheRead)}/M`,
    `cache write ${rateWords(cost.cacheWrite)}/M`,
  ];
  return `Price: ${parts.join(", ")} (${PRICE_FROM_WORDS[cost.from]})`;
}

export interface PriceFieldValues {
  costInput: string;
  costOutput: string;
  costCacheRead: string;
  costCacheWrite: string;
}

/** Initial text values for the user's price-override fields on `model`. */
export function priceFieldsFor(was: ConnectionShown | null, model: string): PriceFieldValues {
  const cost = model === "" ? undefined : was?.limits?.[model]?.cost;
  return {
    costInput: cost?.input === undefined ? "" : String(cost.input),
    costOutput: cost?.output === undefined ? "" : String(cost.output),
    costCacheRead: cost?.cacheRead === undefined ? "" : String(cost.cacheRead),
    costCacheWrite: cost?.cacheWrite === undefined ? "" : String(cost.cacheWrite),
  };
}

/** Parses price-override fields from the Connections form; returns `undefined` when all four are empty (clearing any user override). */
export function priceOverrideOf(field: ReadonlyMap<string, string>): ModelLimitsEntry["cost"] | undefined {
  const read = (name: (typeof RATE_FIELDS)[number]): number | undefined => {
    const raw = (field.get(name) ?? "").trim();
    if (raw === "") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const input = read("costInput");
  const output = read("costOutput");
  const cacheRead = read("costCacheRead");
  const cacheWrite = read("costCacheWrite");
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  return {
    input: input ?? 0,
    output: output ?? 0,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  };
}

/** Displays a connection's active model pricing and provenance on its card or test result. */
export function PriceShown(props: { id?: string; cost: ModelCost | null | undefined; problem?: string | null }) {
  return (
    <p class="rpe-meta" data-price={props.id}>
      {`${priceWords(props.cost, props.problem ?? null)}.`}
    </p>
  );
}

/** Form controls letting the user enter or clear per-million-token price overrides saved into `limits[model].cost`. */
export function PriceFields(props: { start: PriceFieldValues; activeCost: ModelCost | null | undefined }) {
  const { start, activeCost } = props;
  const clearAll = (event: Event): void => {
    const form = (event.currentTarget as HTMLButtonElement | null)?.form;
    if (form == null) return;
    for (const name of RATE_FIELDS) {
      const el = form.elements.namedItem(name) as HTMLInputElement | null | undefined;
      if (el != null) el.value = "";
    }
  };
  const hasStart = start.costInput !== "" || start.costOutput !== "" || start.costCacheRead !== "" || start.costCacheWrite !== "";
  return (
    <div class="lre-stack" data-price-fields>
      <div class="lre-inline rpe-wrap">
        <span class="label">Price overrides ($ per 1M tokens)</span>
        <Button size="sm" variant="ghost" onClick={clearAll}>
          Clear price override
        </Button>
      </div>
      {activeCost != null && !hasStart ? (
        <span class="lre-field-help">{`Currently using ${PRICE_FROM_WORDS[activeCost.from]}: input ${rateWords(activeCost.input)}/M, output ${rateWords(activeCost.output)}/M, cache read ${rateWords(activeCost.cacheRead)}/M, cache write ${rateWords(activeCost.cacheWrite)}/M.`}</span>
      ) : (
        <span class="lre-field-help">Dollars per million tokens for its model. Leave all empty to use the catalogue or server price.</span>
      )}
      <label class="lre-field">
        <span class="label">Input price ($/M)</span>
        <input name="costInput" class="lre-input" type="number" step="any" min="0" inputMode="decimal" defaultValue={start.costInput} autoComplete="off" />
      </label>
      <label class="lre-field">
        <span class="label">Output price ($/M)</span>
        <input name="costOutput" class="lre-input" type="number" step="any" min="0" inputMode="decimal" defaultValue={start.costOutput} autoComplete="off" />
      </label>
      <label class="lre-field">
        <span class="label">Cache read price ($/M)</span>
        <input name="costCacheRead" class="lre-input" type="number" step="any" min="0" inputMode="decimal" defaultValue={start.costCacheRead} autoComplete="off" />
      </label>
      <label class="lre-field">
        <span class="label">Cache write price ($/M)</span>
        <input name="costCacheWrite" class="lre-input" type="number" step="any" min="0" inputMode="decimal" defaultValue={start.costCacheWrite} autoComplete="off" />
      </label>
    </div>
  );
}

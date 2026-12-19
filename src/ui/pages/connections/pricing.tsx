// Pricing display and user price-override inputs for the Connections page (RPE 4.97 (d)).

import type { ConnectionShown, ModelCost, ModelLimits, ModelLimitsEntry } from "../../../shared/api";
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
  if (input === undefined || output === undefined) return undefined;
  return {
    input,
    output,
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

const RATES = ["input", "output", "cacheRead", "cacheWrite"] as const;
const labels = ["Input", "Output", "Cache read", "Cache write"];
const MEDIA = ["pictures", "audio", "video"] as const;
type Field = (typeof RATE_FIELDS)[number] | (typeof MEDIA)[number] | "contextWindow" | "maxTokens";
// Empty text is an edit in progress. Null explicitly restores inheritance.
export type Changes = Partial<Record<Field, string | null>>;

/** Inherited values stay visible but never become saved overrides. A price
 * requires both base rates. Cache rates can independently inherit. */
export function connectionFields(form: HTMLFormElement) {
  const data = new FormData(form);
  const pricing = RATE_FIELDS.some(name => form.querySelector(`[name="${name}"][data-override]`));
  for (const el of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-inherited]")) {
    if (pricing && (el.name === "costInput" || el.name === "costOutput")) continue;
    data.delete(el.name);
  }
  return data;
}

export function LimitFields({ active, start, edits, update }: {
  active?: ModelLimits | null;
  start: Record<Field, string>;
  edits: Changes;
  update(changes: Changes): void;
}) {
  const own = { ...start, ...edits };
  const price = active?.cost;
  const pricing = RATE_FIELDS.some(key => !!own[key]);
  const binding = (name: Field, fallback: string) => ({
    name, class: "lre-input",
    ...(own[name] ? { "data-override": true } : { "data-inherited": true }),
    value: edits[name] === "" ? "" : own[name] || fallback,
    onInput: (event: Event) => {
      const field = event.currentTarget as HTMLInputElement | HTMLSelectElement;
      update({ [name]: field.tagName === "SELECT" && !field.value ? null : field.value });
    },
    onBlur: (event: Event) => {
      if (!(event.currentTarget as HTMLInputElement).value && edits[name] === "") update({ [name]: null });
    },
  });
  const source = (name: Field, from?: ModelFigureSource) => {
    if (own[name]) return "yours";
    if (from === "user") return "Default on save";
    if (from) return PRICE_FROM_WORDS[from];
    if (active?.asked.some(key => key === name)) return "Unknown — please enter";
    return "Use default";
  };
  const reset = (name: Field) => own[name] && (
    <Button size="sm" variant="ghost" onClick={() => update({ [name]: null })}>Use default</Button>
  );
  return (
    <>
      {(["contextWindow", "maxTokens"] as const).map(name => {
        const limit = active?.[name];
        return (
          <div key={name} class="lre-field">
            <label class="lre-field">
              <span class="label">{name === "contextWindow" ? "Context window" : "Longest reply"} · tokens</span>
              <input {...binding(name, limit && limit.from !== "user" ? String(limit.tokens) : "")}
                min={1} type="number" inputMode="numeric" autoComplete="off" />
            </label>
            <div class="lre-inline"><span class="lre-field-help">{source(name, limit?.from)}</span>{reset(name)}</div>
          </div>
        );
      })}
      {MEDIA.map(name => {
        const value = active?.[name];
        const fallback = !value || value.from === "user" ? "" : value.takes ? "yes" : "no";
        return (
          <div key={name} class="lre-field">
            <label class="lre-field">
              <span class="label">Takes {name}</span>
              <select {...binding(name, fallback)}>
                <option value="">Use default</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
            <div class="lre-inline"><span class="lre-field-help">{source(name, value?.from)}</span>{reset(name)}</div>
          </div>
        );
      })}
      <div class="lre-stack" data-price-fields>
        <div class="lre-inline rpe-wrap">
          <span class="label">Price per million tokens</span>
          {pricing && <Button size="sm" variant="ghost" onClick={() => update({ costInput: null, costOutput: null, costCacheRead: null, costCacheWrite: null })}>Clear price override</Button>}
        </div>
        {RATE_FIELDS.map((name, i) => {
          const rate = RATES[i]!;
          const amount = price && (price.from !== "user" || !start[name]) ? String(price[rate]) : "";
          return (
            <label key={name} class="lre-field">
              <span class="label">{labels[i]} price ($/M)</span>
              <input {...binding(name, amount)} type="number" required={pricing && i < 2} step="any" min="0" inputMode="decimal" autoComplete="off" />
              <span class="lre-field-help">{amount && !own[name] && price?.from === "user" ? "Inherited" : source(name, price?.from)}</span>
            </label>
          );
        })}
      </div>
    </>
  );
}

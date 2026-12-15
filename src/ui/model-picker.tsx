// Reusable model picker and effort selector shared across every UI surface that names a model:
// renders a loaded models dropdown (`<select data-model-select>`), an explicit "Load models" button
// (`<button data-load-models>`), and a manual typed `<input>` side by side so the user can always
// either pick from the connection's offered models or type any custom model id directly.
//
// Models loaded during the session are cached in memory per connection/draft signature and purpose,
// and clicking "Load models" invalidates that entry and fetches fresh models from RPE.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ConnectionAuth, ConnectionModelsAsk, Effort } from "../shared/api";
import type { RpeClient } from "./client";
import { errorWords } from "./words";

/** Purpose of a model list request. */
export type ModelPurpose = "chat" | "picture" | "classifier" | "embedding";

/** Draft connection parameters for previewing models before a connection is saved. */
export interface ModelDraft {
  provider: string;
  connection?: string | null;
  auth?: ConnectionAuth;
  baseUrl?: string | null;
  api?: string | null;
  key?: string | null;
}

/** One model offered by a connection or provider draft, with effort and reply limits when known. */
export interface ModelPickerModel {
  id: string;
  name: string;
  efforts?: readonly Effort[];
  maxReply?: number;
  maxReplySource?: "override" | "provider" | "catalog";
}

/** Minimal RPE client surface needed by `<ModelPicker>`. */
export type ModelPickerClient = Pick<RpeClient, "call">;

/** Custom fetcher callback alternative to `client` (useful for tests or custom sources). */
export type ModelPickerFetcher = (request: {
  connection: string | null;
  draft: ModelDraft | null;
  of: ModelPurpose;
  includeKey: boolean;
}) => Promise<readonly ModelPickerModel[]>;

/** All thinking efforts in RPE's canonical order (no hard caps: every effort stays selectable). */
export const ALL_EFFORTS: readonly Effort[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Per-session in-memory cache of loaded models keyed by connection/draft signature and purpose. */
let cacheGeneration = 0;
const modelCache = new Map<string, readonly ModelPickerModel[]>();

/** Invalidate old listings and pending cache writes after a connection change or session reset. */
export function clearModelPickerCache(): void {
  cacheGeneration++;
  modelCache.clear();
}

function cacheKeyFor(connection: string | null, draft: ModelDraft | null, of: ModelPurpose): string | null {
  if (draft !== null && draft.provider.trim() !== "") {
    return `draft:${draft.provider.trim()}|${draft.connection ?? ""}|${draft.auth ?? ""}|${draft.baseUrl ?? ""}|${draft.api ?? ""}|${of}`;
  }
  if (connection !== null && connection.trim() !== "") {
    return `conn:${connection.trim()}|${of}`;
  }
  return null;
}

function dedupeModels(models: readonly ModelPickerModel[]): ModelPickerModel[] {
  const seen = new Set<string>();
  const out: ModelPickerModel[] = [];
  for (const m of models) {
    if (m.id === "" || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

/** Formats one option label in the model dropdown. */
export function modelOptionLabel(model: ModelPickerModel): string {
  return model.name !== "" && model.name !== model.id ? `${model.name} (${model.id})` : model.id;
}

/** Formats an effort option label, annotating levels the selected model did not list without blocking them. */
export function effortOptionLabel(effort: Effort, supported?: readonly Effort[] | null): string {
  if (supported === undefined || supported === null || supported.length === 0) return effort;
  return supported.includes(effort) ? effort : `${effort} (not listed for this model)`;
}

/** Subtle helper line listing the efforts a picked model reports; null when none are reported. */
export function effortHintWords(supported?: readonly Effort[] | null): string | null {
  if (supported === undefined || supported === null || supported.length === 0) return null;
  return `Supported by model: ${supported.join(", ")}.`;
}

/** Looks up the supported efforts for a model id from a loaded model list. */
export function effortsForModel(models: readonly ModelPickerModel[], modelId: string): readonly Effort[] | null {
  const trimmed = modelId.trim();
  if (trimmed === "") return null;
  const found = models.find((m) => m.id === trimmed);
  return found?.efforts !== undefined && found.efforts.length > 0 ? found.efforts : null;
}

export interface EffortSelectProps {
  name?: string;
  id?: string;
  /** Controlled value; omit with `defaultValue` for uncontrolled forms. */
  value?: string;
  defaultValue?: string;
  /** Label for the empty `""` option; omitted when `extraPrefixOptions` is supplied without `emptyLabel`. */
  emptyLabel?: string;
  /** Options placed before the efforts (e.g. `as it is`). */
  extraPrefixOptions?: readonly { value: string; label: string }[];
  /** Options placed after the efforts (e.g. `connection's own`, `back`). */
  extraSuffixOptions?: readonly { value: string; label: string }[];
  /** Prefix prepended to each effort's option value (e.g. `"set:"`). */
  valuePrefix?: string;
  /** Efforts reported by the selected model: annotates unlisted ones without blocking selection. */
  supported?: readonly Effort[] | null;
  disabled?: boolean;
  ariaLabel?: string;
  class?: string;
  onChange?: (value: string) => void;
}

/** Accessible `<select>` offering all `ALL_EFFORTS` plus an optional supported-efforts hint. */
export function EffortSelect(props: EffortSelectProps) {
  const prefix = props.valuePrefix ?? "";
  const controlled = props.value !== undefined;
  const current = controlled ? props.value : (props.defaultValue ?? "");
  const hint = effortHintWords(props.supported);
  return (
    <div class="rpe-effort-select">
      <select
        name={props.name}
        id={props.id}
        class={props.class ?? "lre-input"}
        aria-label={props.ariaLabel}
        disabled={props.disabled}
        {...(controlled ? { value: props.value } : {})}
        onChange={props.onChange === undefined ? undefined : (event) => props.onChange?.((event.currentTarget as HTMLSelectElement).value)}
      >
        {props.extraPrefixOptions?.map((opt) => (
          <option key={`pre:${opt.value}`} value={opt.value} selected={!controlled ? current === opt.value : undefined}>
            {opt.label}
          </option>
        ))}
        {props.emptyLabel === undefined ? null : (
          <option value="" selected={!controlled ? current === "" : undefined}>
            {props.emptyLabel}
          </option>
        )}
        {ALL_EFFORTS.map((effort) => {
          const val = `${prefix}${effort}`;
          return (
            <option key={effort} value={val} selected={!controlled ? current === val : undefined}>
              {effortOptionLabel(effort, props.supported)}
            </option>
          );
        })}
        {props.extraSuffixOptions?.map((opt) => (
          <option key={`suf:${opt.value}`} value={opt.value} selected={!controlled ? current === opt.value : undefined}>
            {opt.label}
          </option>
        ))}
      </select>
      {hint === null ? null : (
        <span class="rpe-meta" data-effort-hint>
          {hint}
        </span>
      )}
    </div>
  );
}

export interface ModelPickerProps {
  /** RPE API client used to fetch models from `/api/v1/connections/:id/models` or `POST /api/v1/connections/models`. */
  client?: ModelPickerClient;
  /** Optional custom fetcher callback instead of `client`. */
  fetchModels?: ModelPickerFetcher;
  /** Connection id, connection name, `"default"`, or `""`/`null` when unset. */
  connection?: string | null;
  /** When true, an empty/null `connection` resolves to `"default"`. */
  useDefaultWhenEmpty?: boolean;
  /** Draft provider/connection config (for unsaved or edited connection forms). */
  draft?: ModelDraft | null;
  /** An edit to a field sent only on explicit reload invalidates any previous preview. */
  draftRevision?: number;
  optionLabel?: (model: ModelPickerModel) => string;
  /** Optional live draft reader invoked when the user clicks "Load models" (e.g. reading live form fields). */
  readDraft?: (trigger: HTMLButtonElement | null) => ModelDraft | null;
  /** Model purpose (`"chat"`, `"picture"`, `"classifier"`, `"embedding"`). Defaults to `"chat"`. */
  of?: ModelPurpose;
  /** Controlled input value; omit and pass `defaultValue` for uncontrolled forms. */
  value?: string;
  /** Initial value when uncontrolled. */
  defaultValue?: string;
  /** Input `name` attribute (placed directly on the text `<input>` for `FormData` compatibility). */
  name?: string;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  ariaLabel?: string;
  inputClass?: string;
  /** Fired whenever the user types or picks a model from the dropdown. */
  onInput?: (value: string, picked?: ModelPickerModel, target?: HTMLInputElement | null) => void;
  /** Optional keydown handler forwarded to the text `<input>` (e.g. Enter/Escape in Settings). */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Fired whenever a model list finishes loading (or is resolved from cache). */
  onModelsLoaded?: (models: readonly ModelPickerModel[]) => void;
  /** Fallback models shown when no models have been loaded from the server yet. */
  fallbackModels?: readonly ModelPickerModel[];
}

function resolveConnection(connection: string | null | undefined, useDefaultWhenEmpty: boolean): string | null {
  const trimmed = (connection ?? "").trim();
  if (trimmed !== "") return trimmed;
  return useDefaultWhenEmpty ? "default" : null;
}

async function defaultFetch(
  client: ModelPickerClient,
  request: { connection: string | null; draft: ModelDraft | null; of: ModelPurpose; includeKey: boolean },
): Promise<readonly ModelPickerModel[]> {
  if (request.draft !== null && request.draft.provider.trim() !== "") {
    const body: ConnectionModelsAsk = {
      provider: request.draft.provider.trim(),
      ...(request.draft.connection === undefined ? {} : { connection: request.draft.connection }),
      ...(request.draft.auth === undefined ? {} : { auth: request.draft.auth }),
      ...(request.draft.baseUrl === undefined ? {} : { baseUrl: request.draft.baseUrl }),
      ...(request.draft.api === undefined ? {} : { api: request.draft.api }),
      ...(request.includeKey && request.draft.key !== undefined ? { key: request.draft.key } : {}),
      of: request.of,
    };
    const reply = await client.call("POST /api/v1/connections/models", {}, { body });
    return reply.models;
  }
  if (request.connection === null || request.connection.trim() === "") return [];
  const reply = await client.call(
    "GET /api/v1/connections/:id/models",
    { id: request.connection.trim() },
    { query: { of: request.of } },
  );
  return reply.models;
}

/** Pure, hook-free rendering of `<ModelPicker>` used when neither `client` nor `fetchModels` is supplied (also safe under stateless `expand()` tests). */
function ModelPickerStatic(props: ModelPickerProps) {
  const models = dedupeModels(props.fallbackModels ?? []);
  const controlled = props.value !== undefined;
  const current = controlled ? (props.value ?? "") : (props.defaultValue ?? "");
  const trimmed = current.trim();
  const inList = trimmed !== "" && models.some((m) => m.id === trimmed);
  const selectValue = inList ? trimmed : "";
  const emptyOptionText = trimmed !== "" && !inList ? "Custom typed model" : "Pick a loaded model…";
  return (
    <div class="rpe-model-picker" data-model-picker>
      <div class="rpe-model-picker-row">
        <select
          class="lre-input rpe-model-select"
          data-model-select
          aria-label={props.ariaLabel ? `${props.ariaLabel} choices` : "Loaded models"}
          value={selectValue}
          disabled={props.disabled || models.length === 0}
          onChange={(event) => {
            const next = (event.currentTarget as HTMLSelectElement).value;
            if (next === "") return;
            const picked = models.find((m) => m.id === next);
            props.onInput?.(next, picked, null);
          }}
        >
          <option value="">{emptyOptionText}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {(props.optionLabel ?? modelOptionLabel)(m)}
            </option>
          ))}
        </select>
        <button type="button" class="lre-btn ghost sm" data-load-models disabled>
          Load models
        </button>
      </div>
      <input
        name={props.name}
        id={props.id}
        class={props.inputClass ?? "lre-input"}
        {...(controlled ? { value: props.value } : { defaultValue: props.defaultValue ?? "" })}
        placeholder={props.placeholder}
        disabled={props.disabled}
        required={props.required}
        aria-label={props.ariaLabel}
        autoComplete="off"
        spellcheck={false}
        onKeyDown={props.onKeyDown}
        onInput={(event) => {
          const target = event.currentTarget as HTMLInputElement;
          const next = target.value;
          const picked = models.find((m) => m.id === next.trim());
          props.onInput?.(next, picked, target);
        }}
      />
    </div>
  );
}

/** Interactive `<ModelPicker>` backed by `client` or `fetchModels` with per-session caching and manual refresh. */
function ModelPickerLive(props: ModelPickerProps) {
  const of: ModelPurpose = props.of ?? "chat";
  const resolvedConnection = resolveConnection(props.connection, props.useDefaultWhenEmpty === true);
  const draft = props.draft ?? null;
  const draftSig =
    draft !== null && draft.provider.trim() !== ""
      ? `${draft.provider.trim()}|${draft.connection ?? ""}|${draft.auth ?? ""}|${draft.baseUrl ?? ""}|${draft.api ?? ""}`
      : "";
  const canLoad = draftSig !== "" || resolvedConnection !== null;

  const [models, setModels] = useState<readonly ModelPickerModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncontrolledValue, setUncontrolledValue] = useState(props.defaultValue ?? "");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const reqIdRef = useRef(0);
  const onModelsLoadedRef = useRef(props.onModelsLoaded);
  onModelsLoadedRef.current = props.onModelsLoaded;
  const clientRef = useRef(props.client);
  clientRef.current = props.client;
  const fetchRef = useRef(props.fetchModels);
  fetchRef.current = props.fetchModels;

  const runLoad = (opts: { force: boolean; includeKey: boolean; liveDraft: ModelDraft | null }): void => {
    const activeDraft = opts.liveDraft ?? draft;
    const key = cacheKeyFor(resolvedConnection, activeDraft, of);
    if (key === null) {
      setModels([]);
      setLoaded(false);
      setLoading(false);
      setError(null);
      return;
    }
    if (opts.force) modelCache.delete(key);
    const generation = cacheGeneration;
    const cached = !opts.force ? modelCache.get(key) : undefined;
    if (cached !== undefined) {
      setModels(cached);
      setLoaded(true);
      setLoading(false);
      setError(null);
      onModelsLoadedRef.current?.(cached);
      return;
    }
    const fetcher: ModelPickerFetcher | null =
      fetchRef.current !== undefined
        ? fetchRef.current
        : clientRef.current !== undefined
          ? (req) => defaultFetch(clientRef.current!, req)
          : null;
    if (fetcher === null) return;
    const reqId = ++reqIdRef.current;
    if (opts.force && activeDraft) {
      setModels([]);
      setLoaded(false);
      onModelsLoadedRef.current?.([]);
    }
    setLoading(true);
    setError(null);
    fetcher({
      connection: activeDraft !== null && activeDraft.provider.trim() !== "" ? null : resolvedConnection,
      draft: activeDraft !== null && activeDraft.provider.trim() !== "" ? activeDraft : null,
      of,
      includeKey: opts.includeKey,
    }).then(
      (listed) => {
        if (reqId !== reqIdRef.current) return;
        const clean = dedupeModels(listed);
        if (generation === cacheGeneration && !activeDraft?.key) modelCache.set(key, clean);
        setModels(clean);
        setLoaded(true);
        setLoading(false);
        setError(null);
        onModelsLoadedRef.current?.(clean);
      },
      (err: unknown) => {
        if (reqId !== reqIdRef.current) return;
        setLoading(false);
        setLoaded(false);
        setError(errorWords(err));
      },
    );
  };

  // A changed target cannot keep another model list, even if the new request fails.
  // After editing a private draft field, wait for an explicit reload with the live form.
  useEffect(() => {
    setModels([]);
    setLoaded(false);
    setLoading(false);
    setError(null);
    onModelsLoadedRef.current?.([]);
    if (canLoad && !props.draftRevision) runLoad({ force: false, includeKey: false, liveDraft: null });
    return () => {
      reqIdRef.current += 1;
    };
  }, [resolvedConnection, draftSig, of, canLoad, props.draftRevision]);

  const displayedModels = models.length > 0 ? models : dedupeModels(props.fallbackModels ?? []);
  const controlled = props.value !== undefined;
  const currentValue = controlled ? (props.value ?? "") : uncontrolledValue;
  const trimmedValue = currentValue.trim();
  const inList = trimmedValue !== "" && displayedModels.some((m) => m.id === trimmedValue);
  const selectValue = inList ? trimmedValue : "";
  const emptyOptionText = trimmedValue !== "" && !inList ? "Custom typed model" : "Pick a loaded model…";

  return (
    <div class="rpe-model-picker" data-model-picker>
      <div class="rpe-model-picker-row">
        <select
          class="lre-input rpe-model-select"
          data-model-select
          aria-label={props.ariaLabel ? `${props.ariaLabel} choices` : "Loaded models"}
          value={selectValue}
          disabled={props.disabled || (loading && displayedModels.length === 0) || displayedModels.length === 0}
          onChange={(event) => {
            const next = (event.currentTarget as HTMLSelectElement).value;
            if (next === "") return;
            const picked = displayedModels.find((m) => m.id === next);
            if (!controlled) {
              setUncontrolledValue(next);
              if (inputRef.current !== null) inputRef.current.value = next;
            }
            props.onInput?.(next, picked, inputRef.current);
          }}
        >
          <option value="">{emptyOptionText}</option>
          {displayedModels.map((m) => (
            <option key={m.id} value={m.id}>
              {(props.optionLabel ?? modelOptionLabel)(m)}
            </option>
          ))}
        </select>
        <button
          type="button"
          class="lre-btn ghost sm"
          data-load-models
          disabled={props.disabled || loading || !canLoad}
          aria-busy={loading ? "true" : undefined}
          onClick={(event) => {
            const btn = event.currentTarget as HTMLButtonElement;
            const liveDraft = props.readDraft?.(btn) ?? draft;
            runLoad({ force: true, includeKey: true, liveDraft });
          }}
        >
          {loading ? "Loading…" : loaded ? "Reload models" : "Load models"}
        </button>
      </div>
      <input
        ref={inputRef}
        name={props.name}
        id={props.id}
        class={props.inputClass ?? "lre-input"}
        {...(controlled ? { value: props.value } : { defaultValue: props.defaultValue ?? "" })}
        placeholder={props.placeholder}
        disabled={props.disabled}
        required={props.required}
        aria-label={props.ariaLabel}
        autoComplete="off"
        spellcheck={false}
        onKeyDown={props.onKeyDown}
        onInput={(event) => {
          const target = event.currentTarget as HTMLInputElement;
          const next = target.value;
          if (!controlled) setUncontrolledValue(next);
          const picked = displayedModels.find((m) => m.id === next.trim());
          props.onInput?.(next, picked, target);
        }}
      />
      {error !== null ? (
        <span class="rpe-meta lre-neg" data-model-error>
          {error}
        </span>
      ) : loaded ? (
        <span class="rpe-meta" data-model-count>
          {models.length === 0
            ? "No models listed for this connection. Type a model id above."
            : `${models.length} ${models.length === 1 ? "model" : "models"} loaded.`}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Reusable model picker: renders a loaded-models dropdown, a "Load models" button, and a manual
 * typed `<input>` so the user can always pick from the connection's models or type any custom id.
 */
export function ModelPicker(props: ModelPickerProps) {
  if (props.client === undefined && props.fetchModels === undefined) {
    return <ModelPickerStatic {...props} />;
  }
  return <ModelPickerLive {...props} />;
}

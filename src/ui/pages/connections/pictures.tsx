// Connections page — Pictures connection & model selection (`4.107(a)`): lets the user pick which
// drawing-capable connection (`ProviderOffer.draws`) and image model (`models(..., "picture")`, or
// a custom model id with optional `pictures.api`) RPH draws pictures on, or leave it unset so nothing
// draws, and test picture drawing with clear `DrawFailure` wording.

import { useEffect, useState } from "preact/hooks";
import type { ConnectionShown, ModelChoice, ProviderOffer } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { errorWords } from "../../words";

/** Connections whose provider supports drawing pictures (`ProviderOffer.draws`). */
export function drawingConnections(connections: readonly ConnectionShown[], providers: readonly ProviderOffer[]): ConnectionShown[] {
  const draws = new Set(providers.filter((p) => p.draws).map((p) => p.id));
  return connections.filter((c) => draws.has(c.provider));
}

/** Matches a `pictures.connection` setting (id or name) against the user's connections. */
export function findPictureConnection(connections: readonly ConnectionShown[], settingValue: string): ConnectionShown | undefined {
  if (settingValue === "") return undefined;
  return connections.find((c) => c.id === settingValue) ?? connections.find((c) => c.name === settingValue);
}

const CUSTOM_MODEL = "__custom__";

export function PicturesSection(props: { connections: readonly ConnectionShown[]; providers: readonly ProviderOffer[] }) {
  const app = useApp();
  const settingsRead = useRead(() => app.client.call("GET /api/v1/settings", {}), []);
  const drawable = drawingConnections(props.connections, props.providers);

  const rawConn = settingsRead.value?.settings.find((s) => s.key === "pictures.connection")?.value;
  const rawModel = settingsRead.value?.settings.find((s) => s.key === "pictures.model")?.value;
  const rawApi = settingsRead.value?.settings.find((s) => s.key === "pictures.api")?.value;

  const savedConnection = typeof rawConn === "string" ? rawConn : "";
  const savedModel = typeof rawModel === "string" ? rawModel : "";
  const savedApi = typeof rawApi === "string" ? rawApi : "";

  const [connDraft, setConnDraft] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const [customMode, setCustomMode] = useState<boolean>(false);
  const [apiDraft, setApiDraft] = useState<string | null>(null);
  const [models, setModels] = useState<readonly ModelChoice[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const selectedConnValue = connDraft ?? savedConnection;
  const matchedConn = findPictureConnection(props.connections, selectedConnValue);
  const matchedCanDraw = matchedConn !== undefined && drawable.some((c) => c.id === matchedConn.id);

  const selectedModel = modelDraft ?? savedModel;
  const selectedApi = apiDraft ?? savedApi;

  useEffect(() => {
    if (matchedConn === undefined) {
      setModels([]);
      setModelsLoaded(false);
      setModelsError(null);
      return;
    }
    let alive = true;
    setModelsLoading(true);
    setModelsError(null);
    app.client
      .call("GET /api/v1/connections/:id/models", { id: matchedConn.id }, { query: { of: "picture" } })
      .then(
        (reply) => {
          if (!alive) return;
          setModelsLoading(false);
          setModelsLoaded(true);
          setModels(reply.models);
        },
        (error: unknown) => {
          if (!alive) return;
          setModelsLoading(false);
          setModelsLoaded(false);
          setModels([]);
          setModelsError(errorWords(error));
        },
      );
    return () => {
      alive = false;
    };
  }, [app.client, matchedConn?.id, reloadTick]);

  const isCatalogModel = selectedModel !== "" && models.some((m) => m.id === selectedModel);
  const showingCustomInput = customMode || (selectedModel !== "" && !isCatalogModel && !modelsLoading);

  const writeSetting = async (key: string, value: string | null) => {
    await app.client.call("PUT /api/v1/settings", {}, { body: { level: "global", chat: null, key, value, none: value === null } });
  };

  const save = (): void => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const nextConn = selectedConnValue.trim();
    const nextModel = nextConn === "" ? "" : selectedModel.trim();
    const nextApi = nextConn === "" ? "" : selectedApi.trim();
    Promise.resolve()
      .then(async () => {
        await writeSetting("pictures.connection", nextConn === "" ? null : nextConn);
        await writeSetting("pictures.model", nextModel === "" ? null : nextModel);
        await writeSetting("pictures.api", nextApi === "" ? null : nextApi);
        setConnDraft(null);
        setModelDraft(null);
        setApiDraft(null);
        setCustomMode(false);
        setTestResult(null);
        setSaid(
          nextConn === "" || nextModel === ""
            ? "Pictures are off: no connection and model are set, so nothing draws."
            : `Saved: pictures draw on ${nextConn} with ${nextModel}.`,
        );
        settingsRead.again();
      })
      .catch((error: unknown) => {
        setProblem(errorWords(error));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const clear = (): void => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSaid(null);
    Promise.resolve()
      .then(async () => {
        await writeSetting("pictures.connection", null);
        await writeSetting("pictures.model", null);
        await writeSetting("pictures.api", null);
        setConnDraft("");
        setModelDraft("");
        setApiDraft("");
        setCustomMode(false);
        setTestResult(null);
        setSaid("Pictures are off: nothing draws until you choose a connection and model.");
        settingsRead.again();
      })
      .catch((error: unknown) => {
        setProblem(errorWords(error));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const runTest = (): void => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    app.client.call("POST /api/v1/connections/pictures/test", {}, { body: {} }).then(
      (res) => {
        setTesting(false);
        if (res.ok) {
          setTestResult({ ok: true, text: `Drew ${res.count === 1 ? "1 picture" : `${res.count} pictures`} on ${res.connection} · ${res.model}.` });
        } else {
          setTestResult({ ok: false, text: res.error });
        }
      },
      (error: unknown) => {
        setTesting(false);
        setTestResult({ ok: false, text: errorWords(error) });
      },
    );
  };

  const activeReady = savedConnection !== "" && savedModel !== "";

  return (
    <Section id="pictures" title="Pictures">
      <p class="rpe-line">Which connection and image model draw pictures. Left as none, nothing draws.</p>
      {settingsRead.problem === null ? null : <p class="rpe-line">{settingsRead.problem}</p>}
      <p class="rpe-line" data-pictures-state>
        <Badge tone={activeReady ? "pos" : undefined}>{activeReady ? "on" : "none"}</Badge>{" "}
        {activeReady ? (
          <span>
            <code>{savedConnection}</code> · <code>{savedModel}</code>
          </span>
        ) : (
          <span class="rpe-meta">No picture model is active.</span>
        )}
      </p>
      {selectedConnValue !== "" && matchedConn === undefined ? (
        <p class="rpe-meta" data-pictures-missing>
          The connection "{selectedConnValue}" is not among your connections.
        </p>
      ) : selectedConnValue !== "" && !matchedCanDraw ? (
        <p class="rpe-meta" data-pictures-unsupported>
          The connection "{matchedConn?.name ?? selectedConnValue}" uses a provider whose list offers no image models.
        </p>
      ) : null}
      <label class="lre-field" data-pictures-connection>
        <span class="label">Connection for pictures</span>
        <select
          class="lre-input"
          value={matchedConn?.name ?? selectedConnValue}
          onChange={(e) => {
            const next = (e.currentTarget as HTMLSelectElement).value;
            setConnDraft(next);
            if (next === "") {
              setModelDraft("");
              setCustomMode(false);
            }
          }}
        >
          <option value="">None (nothing draws)</option>
          {drawable.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name} ({c.provider})
            </option>
          ))}
          {selectedConnValue !== "" && !drawable.some((c) => c.name === selectedConnValue || c.id === selectedConnValue) ? (
            <option value={selectedConnValue}>{selectedConnValue}</option>
          ) : null}
        </select>
        {drawable.length === 0 ? <span class="rpe-meta">None of your connections belong to a provider that draws pictures yet.</span> : null}
      </label>

      {selectedConnValue === "" ? null : (
        <>
          <div class="lre-field" data-pictures-model-select>
            <span class="label">Model for pictures</span>
            <div class="rpe-model-picker-row">
              <select
                class="lre-input rpe-model-select"
                data-model-select
                aria-label="Model for pictures"
                value={showingCustomInput ? CUSTOM_MODEL : selectedModel}
                disabled={modelsLoading && models.length === 0}
                onChange={(e) => {
                  const next = (e.currentTarget as HTMLSelectElement).value;
                  if (next === CUSTOM_MODEL) {
                    setCustomMode(true);
                    if (isCatalogModel) setModelDraft("");
                  } else {
                    setCustomMode(false);
                    setModelDraft(next);
                  }
                }}
              >
                <option value="">None (nothing draws)</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                  </option>
                ))}
                <option value={CUSTOM_MODEL}>Other model id…</option>
              </select>
              <button
                type="button"
                class="lre-btn ghost sm"
                data-load-models
                disabled={modelsLoading || matchedConn === undefined}
                aria-busy={modelsLoading ? "true" : undefined}
                onClick={() => setReloadTick((n) => n + 1)}
              >
                {modelsLoading ? "Loading…" : modelsLoaded ? "Reload models" : "Load models"}
              </button>
            </div>
            {modelsLoading ? <span class="rpe-meta">Reading image models…</span> : null}
            {modelsError === null ? null : <span class="rpe-meta lre-neg">{modelsError}</span>}
          </div>

          <label class="lre-field" data-pictures-custom-model>
            <span class="label">Image model id (or type a custom model)</span>
            <input
              class="lre-input"
              value={selectedModel}
              spellcheck={false}
              autoComplete="off"
              placeholder="Pick above or type a model id"
              onInput={(e) => {
                const next = (e.currentTarget as HTMLInputElement).value;
                setModelDraft(next);
                setCustomMode(next.trim() !== "" && !models.some((m) => m.id === next.trim()));
              }}
            />
          </label>

          {showingCustomInput ? (
            <label class="lre-field" data-pictures-api>
              <span class="label">Image API for a newer model (optional)</span>
              <input
                class="lre-input"
                value={selectedApi}
                spellcheck={false}
                placeholder="Leave blank if the model is in pi's catalogue"
                onInput={(e) => setApiDraft((e.currentTarget as HTMLInputElement).value)}
              />
              <span class="rpe-meta">For a model not in pi's list, set the image API name its provider speaks.</span>
            </label>
          ) : null}
        </>
      )}

      <div class="lre-inline rpe-wrap">
        <Button busy={busy} onClick={save}>
          Save
        </Button>
        {savedConnection === "" && savedModel === "" ? null : (
          <Button variant="ghost" busy={busy} onClick={clear}>
            Switch pictures off
          </Button>
        )}
        {activeReady ? (
          <Button variant="ghost" busy={testing} onClick={runTest}>
            Test picture
          </Button>
        ) : null}
      </div>

      {testResult === null ? null : (
        <p class={testResult.ok ? "rpe-line" : "lre-neg rpe-line"} data-pictures-test>
          {testResult.text}
        </p>
      )}
      {said === null ? null : (
        <p class="rpe-line" data-said>
          {said}
        </p>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not saved">
          <span data-problem>{problem}</span>
        </Banner>
      )}
    </Section>
  );
}

// UX §§9.10, 12.1, API §11.8 and CONTRACT §4. Keep provider secrets write-only and let Pi describe each model.
import { useEffect, useState } from "preact/hooks";
import { AcpPanel } from "./AcpPanel";
import { SignInRequired, StudioError } from "../workshop/http";
import { Action, branch, Choice, StoryPicker, count, Dialog, effort, id, PageButtons, Problem, query, ReadStatus, stamp, title, useAction, useGet, usePages,
  words, type SectionProps, type StudioClient } from "./controls";

const kinds = { api_key: "API Key", oauth: "Step-Based OAuth Sign-In", openai_compatible: "Local OpenAI-Compatible",
  bedrock: "Bedrock", antigravity_acp: "Antigravity (Local Connected App)" };
const prices = { input: "Input", output: "Output", cacheRead: "Cache Read", cacheWrite: "Cache Write" };
type Kind = keyof typeof kinds;
type Prices = Partial<Record<keyof typeof prices, number>>;
const rates = Object.keys(prices) as (keyof Prices)[];
type Report = { checkedAt: number; cases: { id: number; label: string; reason?: string; passed: boolean }[] };
export type Connection = {
  id: string; kind: Kind; label: string; provider: string; modelId?: string; baseUrl?: string; binaryPath?: string;
  fallbackConnectionId?: string; replyFormat: string; audioMode: string; pricing?: Prices; prices?: Record<string, Prices>;
  maxConcurrentAcpPrompts?: number; acpStatus?: string; acpProbe?: Report; fingerprint?: string;
};
export type Model = {
  modelId: string; name: string; efforts: string[]; source: "catalog" | "provider" | "override"; pricing: Prices;
  limits: { contextWindow?: number; maxOutputTokens?: number; supportsImages: boolean; supportsAudio: boolean; supportsVideo: boolean };
};
export type ModelList = { models: Model[]; liveUnavailable: boolean; nextCursor: string | null };
export const connectionName = (c: Connection) => words(c.label, "Saved connection");
export const connectionPath = (c: Connection) => "/connections/" + id(c.id);
export const isApp = (c: Connection) => c.kind === "antigravity_acp";
type CardProps = { client: StudioClient; item: Connection; all: Connection[]; refresh(): void };
type Auth = { url?: string; instructions?: string; userCode?: string; verificationUri?: string };
type Status = {
  flowId: string; stepId: string; authorization?: Auth;
  step: Auth & { type: string; prompt?: { type: string; message: string; options?: { id: string; label: string }[] } };
};

function SignIn({ client, item, close }: CardProps & { close(): void }) {
  const path = connectionPath(item) + "/signin";
  const [flow, show] = useState<Status>();
  const [pollError, fail] = useState<unknown>();
  const [answer, write] = useState("");
  const read = useGet<Status>(client, path);
  const submit = useAction();
  const status = flow ?? read.data;
  const step = status?.step;
  const auth = status?.authorization ?? step;
  const link = auth?.url ?? auth?.verificationUri;
  const prompt = step?.prompt;
  useEffect(() => {
    if (!step || pollError || submit.busy || !["waiting", "authorize_url", "device_code"].includes(step.type)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void client.get<Status>(path, controller.signal).then(next => {
        if (!controller.signal.aborted) show(next);
      }).catch(error => { if (!controller.signal.aborted) fail(error); });
    }, 1600);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [status, submit.busy, client, path, pollError]);
  return <Dialog title={"Sign in · " + connectionName(item)} close={close} busy={submit.busy}>
    {pollError ? <ReadStatus error={pollError} label="Sign-in" refresh={() => fail(undefined)} /> :
      !step ? <ReadStatus {...read} label="Sign-in" /> : <div class="stack">
      {step.type === "complete" && <p role="status">Signed in</p>}
      {step.type === "failed" && <p>Sign-in ended. Start again to reconnect.</p>}
      {step.type === "waiting" && <p role="status">Waiting for the provider…</p>}
      {link && /^https?:\/\//i.test(link) && <a href={link} rel="noreferrer" target="_blank">Open sign-in page ↗</a>}
      {auth?.instructions && <p>{words(auth.instructions, "Follow your provider’s instructions.")}</p>}
      {auth?.userCode && <p>Enter this code · <strong>{auth.userCode}</strong></p>}
      {prompt && (prompt.options ? <Choice label={words(prompt.message, "Choose an option")} value={answer}
        onChange={write} options={[["", "Choose"], ...prompt.options.map(o => [o.id, words(o.label, "Option")] as const)]} />
        : <label>{words(prompt.message, "Enter code")}<input value={answer} type="password"
          autoComplete="off" onInput={e => write(e.currentTarget.value)} /></label>)}
      <button class="primary" disabled={submit.busy || (!!prompt && !answer)} onClick={() => submit.run(async () => {
        const next = prompt ? await client.write<Status>(path + "/finish",
          { flowId: status!.flowId, stepId: status!.stepId, value: answer }) : await client.write<Status>(path + "/start", {});
        write("");
        show(next);
      })}>{prompt ? "Continue" : step.type === "idle" ? "Start sign-in" : "Restart sign-in"}</button>
      <Problem error={submit.error} />
    </div>}
  </Dialog>;
}

function Edit({ client, item, app, close, refresh }: SectionProps & {
  item?: Connection; app: boolean; close(): void; refresh(): void;
}) {
  const [kind, choose] = useState<Kind>(item?.kind ?? (app ? "antigravity_acp" : "api_key"));
  const action = useAction();
  return <Dialog title={item ? "Edit connection" : app ? "Connect Antigravity" : "Add provider"} busy={action.busy} close={close}>
    <form class="stack" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const get = (key: string) => String(form.get(key) ?? "").trim() || undefined;
      void action.run(async () => {
        const env = Object.fromEntries([...form].filter(([k,v]) => k.startsWith("env.") && v).map(([k,v]) => [k.slice(4),v]));
        const body = { ...!item && { kind, provider: get("provider") }, label: get("label"), baseUrl: get("baseUrl"),
          apiKey: get("key"), binaryPath: get("binaryPath"), env: Object.keys(env).length ? env : undefined };
        await client.write(item ? connectionPath(item) : "/connections", body, undefined, item ? "PATCH" : "POST");
        refresh();
        close();
      });
    }}>
      <label>Name<input name="label" required defaultValue={item?.label} /></label>
      {!item && !app && <Choice<Kind> label="Sign-in method" value={kind} onChange={choose}
        options={(Object.keys(kinds) as Kind[]).filter(k => k !== "antigravity_acp").map(k => [k,kinds[k]])} />}
      <fieldset key={kind} class="stack">
        {!item && (kind === "api_key" || kind === "oauth") &&
          <label>Pi provider name<input name="provider" required autoCapitalize="none" placeholder="openai" /></label>}
        {kind === "openai_compatible" &&
          <label>Local server URL<input type="url" name="baseUrl" defaultValue={item?.baseUrl} required /></label>}
        {kind === "oauth" && <small>Save the connection, then select Sign in.</small>}
        {(kind === "api_key" || kind === "openai_compatible") && <label>API key{kind === "openai_compatible" && " (optional)"}
          <input name="key" type="password" required={!item && kind === "api_key"} autoComplete="new-password" /></label>}
        {kind === "api_key" && <label>Cloudflare account (optional)<input name="env.CLOUDFLARE_ACCOUNT_ID" /></label>}
        {kind === "bedrock" && <>
          <label>Region<input name="env.AWS_REGION" required={!item} /></label>
          <label>Access key<input type="password" name="env.AWS_ACCESS_KEY_ID" autoComplete="off" /></label>
          <label>Secret key<input type="password" name="env.AWS_SECRET_ACCESS_KEY" autoComplete="new-password" /></label>
          <label>Session token<input type="password" name="env.AWS_SESSION_TOKEN" autoComplete="off" /></label>
        </>}
        {app && <label>Local application path (optional)<input name="binaryPath" defaultValue={item?.binaryPath} /></label>}
        <small>{app ? "Save, approve this app on the server and sign in to discover models." :
          "Save this connection, then choose a model in Model discovery."}</small>
      </fieldset>
      <button class="primary" type="submit" disabled={action.busy}>Save connection</button>
      <Problem error={action.error} />
    </form>
  </Dialog>;
}

function Discovery({ client, item, refresh }: CardProps) {
  const pages = usePages();
  const list = useGet<ModelList>(client, connectionPath(item) + "/models" + query({ cursor: pages.cursor }));
  const [choice, select] = useState(item.modelId);
  const [typed, change] = useState("");
  const save = useAction();
  if (!list.data) return <ReadStatus {...list} label="Models" />;
  const models = list.data.models;
  const model = models.find(m => m.modelId === choice) ?? models[0];
  const own = model && (item.prices?.[model.modelId] ?? (model.modelId === item.modelId ? item.pricing : undefined));
  return <div class="stack sys-line">
    <div class="row"><h4>Model discovery</h4><button onClick={() => { pages.reset(); list.refresh(); }}>Refresh models</button></div>
    <PageButtons {...pages} next={list.data.nextCursor} move={cursor => { change(""); select(undefined); pages.move(cursor); }} />
    {list.data.liveUnavailable && <p>Couldn’t reach the provider. Showing known models.</p>}
    {model ? <>
      <label>Search this page<input type="search" value={typed} onInput={e => change(e.currentTarget.value)} /></label>
      <Choice label="Model" value={model.modelId} onChange={select} options={models
        .filter(m => m === model || (m.name + " " + m.modelId).toLowerCase().includes(typed.toLowerCase()))
        .map(m => [m.modelId, words(m.name, "Provider model")])} />
      <div class="row">
        <span class="pill">{({ provider: "Provider", catalog: "Pi Catalog", override: "Your Override" })[model.source]}</span>
        {model.limits.contextWindow && <small>{count(model.limits.contextWindow)} context tokens</small>}
        {model.limits.maxOutputTokens && <small>{count(model.limits.maxOutputTokens)} output tokens</small>}
        {model.limits.supportsImages && <span class="pill">Images</span>}
        {model.limits.supportsAudio && <span class="pill">Audio</span>}
        {model.limits.supportsVideo && <span class="pill">Video</span>}
      </div>
      <p>Effort · {model.efforts.map(effort).join(" · ") || "Unavailable"}</p>
      {isApp(item) ? <Action primary disabled={model.modelId === item.modelId} perform={async () => {
        await client.write(connectionPath(item), { modelId: model.modelId }, undefined, "PATCH");
        refresh();
      }}>{model.modelId === item.modelId ? "Default model" : "Use as default model"}</Action> :
      <form key={model.modelId} class="stack" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const fields = rates.filter(k => form.get(k) !== "");
        const overrides = { ...item.prices };
        if (fields.length) overrides[model.modelId] = Object.fromEntries(fields.map(k => [k, Number(form.get(k))]));
        else delete overrides[model.modelId];
        void save.run(async () => {
          await client.write(connectionPath(item), { modelId: model.modelId, prices: overrides }, undefined, "PATCH");
          refresh();
        });
      }}>
        <small>Price per million tokens in US dollars. Leave a rate blank to inherit the provider or catalog price.</small>
        <div class="sys-grid">{rates.map(key => <label key={key}>{prices[key]}
          <input type="number" step="any" min={0} name={key} defaultValue={own?.[key]}
            placeholder={String(model.pricing[key] ?? "Unknown")} /></label>)}</div>
        <button class="primary" disabled={save.busy}>Use model and rates</button>
        <Problem error={save.error} />
      </form>}
    </> : <p>No models found. Check sign-in and refresh the model list.</p>}
  </div>;
}

function Direct(props: CardProps) {
  const { client, item, refresh } = props;
  const [login, sign] = useState(false);
  const [format, choose] = useState(item.replyFormat);
  const [audio, set] = useState(item.audioMode);
  const [test, report] = useState<string>();
  const path = connectionPath(item);
  return <>
    {item.kind === "oauth" && <button onClick={() => sign(true)}>Sign in</button>}
    {login && <SignIn {...props} close={() => sign(false)} />}
    <div class="sys-grid">
      <Choice label="Reply Format" value={format} onChange={choose}
        options={[["streaming_tags", "Streaming Tags"], ["two_step", "Two-Step"]]} />
      <Choice label="Audio" value={audio} onChange={set} options={[["default","Default (sent)"],["sent","Sent"],["off","Off"]]} />
    </div>
    <div class="row">
      <Action disabled={format === item.replyFormat && audio === item.audioMode} perform={async () => {
        await client.write(path, { replyFormat: format, audioMode: audio }, undefined, "PATCH");
        refresh();
      }}>Save preferences</Action>
      <Action disabled={!item.modelId} perform={async () => {
        const result = await client.write<{ streamingTags: boolean }>(path + "/test-format", {});
        report(result.streamingTags ? "Streaming Tags supported" : "Two-Step recommended");
      }}>Test Format</Action>
      {test && <p role="status">{test}</p>}
    </div>
  </>;
}

function Fallback({ client, item, choices, refresh }: CardProps & { choices: Connection[] }) {
  const [selected, choose] = useState(item.fallbackConnectionId ?? "");
  return <div class="row">
    <Choice label="Fallback Connection" value={selected} onChange={choose}
      options={[["", "None"], ...choices.map(c => [c.id, connectionName(c)] as const)]} />
    <Action disabled={selected === (item.fallbackConnectionId ?? "")} perform={async () => {
      await client.write(connectionPath(item) + "/d61-fallback", { fallbackConnectionId: selected || undefined });
      refresh();
    }}>Save fallback</Action>
  </div>;
}

function Isolation({ item, client }: CardProps) {
  const [result, set] = useState(item.acpProbe);
  const approved = item.acpStatus === "approved";
  return <>
    <p data-tone={approved ? "pos" : "warn"}>{approved ? "Server approved" : "Approval Required (rpe allow)"}</p>
    {!approved && <details><summary>Technical IDs</summary><code>rpe allow acp-local-app {item.fingerprint}</code></details>}
    <div class="row">
      <span class="pill" data-tone={approved ? "pos" : "warn"}>Tier A · {approved ? "Approved" : "Awaiting approval"}</span>
      <span class="pill">Tier B · {approved && result?.cases.length === 3 && result.cases.every(row => row.passed) ?
        "Isolation passed" : result ? "Check isolation" : "Probe required"}</span>
    </div>
    <p>Test persona isolation before assigning story roles.</p>
    <Action disabled={!approved || !item.modelId} perform={async () => {
      set(undefined);
      set(await client.write<Report>(connectionPath(item) + "/acp-probe", {}));
    }}>Run 3-Case Persona-Isolation Probe</Action>
    {result && <div class="stack" role="status">
      <small>Checked {stamp(result.checkedAt)}</small>
      {result.cases.map(row => <div class="row" key={row.id}>
        <span class="pill" data-tone={row.passed ? "pos" : "neg"}>{row.passed ? "Pass" : "Fail"}</span>
        <strong>{words(row.label, "Case " + row.id)}</strong>{row.reason && <small>{words(row.reason,"Check this case again.")}</small>}
      </div>)}
    </div>}
  </>;
}

function Card(props: CardProps) {
  const { item, client, refresh } = props;
  const [edit, set] = useState(false);
  const [open, show] = useState(false);
  const [account, changed] = useState(0);
  const approved = !isApp(item) || item.acpStatus === "approved";
  return <article class="sys-card stack">
    <div class="row"><h3>{connectionName(item)}</h3><small>{isApp(item) ? "Local app" : kinds[item.kind]}</small>
      <span>{words(item.modelId ?? "", "Choose a model")}</span></div>
    {isApp(item) ? <AcpPanel client={client} path={connectionPath(item)} item={item} refresh={refresh}
      signedIn={() => { changed(n => n + 1); show(true); }} /> : <Direct {...props} />}
    <div class="row">
      <button aria-expanded={open} disabled={!approved} onClick={() => show(!open)}>
        {open ? "Close models" : "Model discovery"}
      </button>
    </div>
    {open && <Discovery key={account} {...props} />}
    <Fallback {...props} choices={props.all.filter(c => c.id !== item.id && c.modelId)} />
    {isApp(item) && <Isolation {...props} />}
    <div class="row">
      <Action done="Connected" disabled={!approved || !item.modelId}
        perform={() => client.write(connectionPath(item) + "/test", {})}>Test Connection</Action>
      <button onClick={() => set(true)}>Edit</button>
      <Action confirm={"Remove “" + connectionName(item) + "”?"} perform={async () => {
        await client.write(connectionPath(item), {}, undefined, "DELETE");
        refresh();
      }}>Remove</Action>
    </div>
    {edit && <Edit {...props} app={isApp(item)} close={() => set(false)} />}
  </article>;
}

export function ConnectionsSection({ client, story, baseUrl }: SectionProps) {
  const list = useGet<Connection[]>(client, "/connections");
  const [app, set] = useState<boolean>();
  const all = list.data;
  const cards = (local: boolean) => all?.filter(c => isApp(c) === local).map(item =>
    <Card key={item.id} {...{ client, item, all: all!, refresh: list.refresh }} />);
  return <>
    <div class="row"><h2>Direct Model Providers</h2><button class="primary" onClick={() => set(false)}>Add provider</button></div>
    {all ? cards(false) : <ReadStatus {...list} label="Connections" />}
    <section class="callout stack">
      <div class="row"><h2>Antigravity (Local Connected App)</h2><span class="pill">ACP</span></div>
      <p>Sign in through your browser. Antigravity keeps each connection in an isolated profile on the server.</p>
      <p><strong>Role Fit</strong> · Studio and analysis roles can use the app right away. Story roles require passing all three isolation checks.</p>
      {cards(true)}
      <button onClick={() => set(true)}>Connect local app</button>
    </section>
    <ServiceTools {...{ client, story, baseUrl }} />
    {app !== undefined && <Edit {...{ client, app, refresh: list.refresh }} close={() => set(undefined)} />}
  </>;
}

function AudioPreview({ audio }: { audio: Blob }) {
  const [url, show] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(audio);
    show(src);
    return () => URL.revokeObjectURL(src);
  }, [audio]);
  return <audio aria-label="Synthesized speech" controls src={url} />;
}

function ServiceTools({ client, story, baseUrl = "" }: SectionProps) {
  const [target, pick] = useState(story);
  const [open, show] = useState(false);
  const [question, ask] = useState("");
  const [text, write] = useState("");
  const [voice, select] = useState("");
  const [prompt, edit] = useState("");
  const [turn, choose] = useState("");
  const [picture, set] = useState<string>();
  const [spoken, hear] = useState<{ cached: boolean; audio: Blob }>();
  const [search, results] = useState<{ items: { url: string; title: string; snippet: string }[]; provenance: { retrievedAt: number } }>();
  const media = (hash: string) => baseUrl.replace(/\/+$/, "") + "/api/v1" + branch(target!) + "/media/" + id(hash);
  return <>
    <details class="sys-card">
      <summary>Web Search Provider</summary>
      <div class="stack">
        <p>Search sends your query to the configured service. It needs server approval (rpe allow).</p>
        <label>Search terms<input type="search" value={question} onInput={e => ask(e.currentTarget.value)} /></label>
        <Action disabled={!question.trim()} perform={async () => {
          results(undefined);
          results(await client.write<NonNullable<typeof search>>("/connections/web/search", { query: question }));
        }}>Search the web</Action>
        {search && <small>{search.items.length} results · {stamp(search.provenance.retrievedAt)}</small>}
        {search?.items.map(row => <article><a href={row.url} target="_blank" rel="noreferrer">{words(row.title,"Open result")}</a>
          <p>{words(row.snippet,"")}</p></article>)}
      </div>
    </details>
    <details class="sys-card" onToggle={e => show(e.currentTarget.open)}>
      <summary>Image Generation (ImageModel)</summary>
      <div class="stack">
        <p>The configured image model will save a picture in the chosen story.</p>
        {open && <StoryPicker story={target} client={client} choose={v => { pick(v); set(undefined); }} />}
        <label>Story turn<input type="number" value={turn} min={1} onInput={e => choose(e.currentTarget.value)} /></label>
        <label>Description<textarea value={prompt} maxLength={512} onInput={e => edit(e.currentTarget.value)} /></label>
        {target && <Action disabled={!prompt.trim() || !Number.isInteger(+turn) || +turn < 1} perform={async () => {
          const result = await client.write<{ mediaSha256: string }>(branch(target) + "/pictures", { targetId: turn, prompt });
          set(result.mediaSha256);
        }}>Generate &amp; save picture</Action>}
        {picture && target && <img alt="Generated story picture" src={media(picture)} />}
      </div>
    </details>
    <details class="sys-card"><summary>Voice / TTS Provider</summary>
      <div class="stack">
        <label>Voice (optional)<input value={voice} onInput={e => select(e.currentTarget.value)} /></label>
        <label>Text to read aloud<textarea rows={3} value={text} onInput={e => write(e.currentTarget.value)} /></label>
        <Action disabled={!text.trim()} perform={async () => {
          hear(undefined);
          const { csrfToken } = await client.get<{ csrfToken: string }>("/auth/session");
          if (!csrfToken) throw new SignInRequired();
          const response = await fetch(baseUrl.replace(/\/+$/, "") + "/api/v1/connections/tts/synthesize", {
            method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-rpe-csrf": csrfToken },
            body: JSON.stringify({ text, voice: voice || undefined }),
          });
          if (response.status === 401 || response.status === 403) throw new SignInRequired();
          const type = response.headers.get("content-type") ?? "";
          if (!response.ok || !type.startsWith("audio/")) {
            const error = type.includes("json") && (await response.json()).error;
            if (error?.message) throw new StudioError(error);
            throw Error("Speech unavailable");
          }
          const audio = new Blob([await response.arrayBuffer()], { type });
          hear({ cached: response.headers.get("x-cache") === "hit", audio });
        }}>Synthesize speech</Action>
        {spoken && <AudioPreview audio={spoken.audio} />}
        {spoken && <p role="status">{spoken.cached ? "Reused saved audio." : "Saved audio to the media vault."}</p>}
      </div>
    </details>
  </>;
}

// UX §§1–4, 10–12 and API §12.3. A read-only folio and an explicit
// question composer share one paired scene and one transport indicator.
import { useRef, useState } from "preact/hooks";
import { validateViewSpec, type MountScope } from "../../blueprints/viewspec";
import { ViewSpecRenderer, type ViewHost } from "../components";
import { auditHumanCopy, placeTitle, useMode } from "../tokens";
import { type HudFeed, useFeed } from "./client";
import { parsePairing, playLink, type Answer, type Snapshot } from "./proxy";

function human(value: string | undefined, fallback = "") {
  return value && !value.includes("{{") && !auditHumanCopy(value).length ? value : fallback;
}
function heading(value?: string | null) {
  const label = human(value?.trim());
  return /^r\d+$/.test(label) ? "" : label;
}
export function settlement(snapshot?: Snapshot) {
  if (!snapshot) return "Connecting…";
  if (!snapshot.live) return "Idle";
  const { phaseB1Status: first, phaseB2Status: second } = snapshot.live;
  if (first === "faulted" || second === "faulted") return "Update needs attention";
  if (first === "pending") return "Updating the scene…";
  if (second === "pending") return "Updating memories…";
  return first === "settled" && second === "settled" ? "Idle" : "Checking updates…";
}
export function StudioLink({ snapshot }: { snapshot: Snapshot }) {
  return <a class="hud-link" href={playLink(snapshot.studioUrl, snapshot.headSeq)}
    target="_blank" rel="noopener noreferrer">Open Full Studio ↗</a>;
}
const scope: MountScope = { hostSlot: "play.pov.folio", audiences: ["pov_actor"] };

// Leave transactional actions in Studio. Validate the original document
// before projecting its read-only nodes, including nested cards and tables.
function readOnly(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map(item => readOnly(item, key)).filter(item => item !== undefined);
  if (value && typeof value === "object") {
    if ("type" in value && (value.type === "ActionButton" || value.type === "VerbForm")) return undefined;
    return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => {
      const item = readOnly(v, key === "cells" ? "value" : k);
      return item === undefined ? [] : [[k, item]];
    }));
  }
  return typeof value === "string" && /^(body|text|value|delta|before|after|flavorCue|note|tooltip|prose|unit|vagueText|deltaSummary|storyDate|filters)$/.test(key)
    ? human(value, "See Studio") : value;
}
function Folio({ snapshot }: { snapshot: Snapshot }) {
  const link = playLink(snapshot.studioUrl, snapshot.headSeq);
  function open() { window.open(link, "_blank", "noopener,noreferrer"); }
  function restricted(): never { throw Error("Open Studio to make changes."); }
  const host: ViewHost = {
    openEntity: open, openReceipt: open, page: open, moveToken: open,
    illustration: () => <StudioLink snapshot={snapshot} />, preview: restricted, commit: restricted,
  };
  const panels = snapshot.folio.flatMap(({ viewSpec }) => {
    const result = validateViewSpec(viewSpec, scope);
    if (!result.ok) return [];
    const document = readOnly(result.value);
    return validateViewSpec(document, scope).ok ? [document] : [];
  });
  return <section class="stack">
    <h2>My Folio</h2>
    {panels.length ? panels.map((document, index) =>
      <ViewSpecRenderer key={index} document={document} host={host} scope={scope} />) :
      <p class="hud-hint">Your character’s cards will appear here as you play.</p>}
  </section>;
}
function Now({ snapshot }: { snapshot: Snapshot }) {
  const { now, cast, quests } = snapshot;
  const names = cast?.items.map(i => human(i.name)).filter(Boolean) ?? [];
  const clock = new Date(now.clockEpochMs);
  const scene = heading(now.label);
  const title = placeTitle(heading(cast?.place), scene === "Main timeline" ? "" : scene)
    || heading(cast?.branchLabel) || heading(cast?.worldTitle) || "Current scene";
  return <div class="hud-body stack">
    <section class="hud-scene stack">
      <div class="hud-line"><span class="eyebrow">Current scene</span>
        <time title="Story time">{clock.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })}</time></div>
      <h1>{title}</h1>
      {!!names.length && <div class="row" aria-label="On stage">
        {names.slice(0, 5).map(name => <span class="hud-pill">{name}</span>)}
        {names.length > 5 && <details><summary>More people ({names.length - 5})</summary>
          <div class="row">{names.slice(5).map(name => <span class="hud-pill">{name}</span>)}</div></details>}
      </div>}
    </section>
    <Folio snapshot={snapshot} />
    <section class="stack"><h2>Quest Journal</h2>
      {quests.length ? <ul>{quests.map(q => <li>{human(q.title, "A new quest")}</li>)}</ul> :
        <p class="hud-hint">Explore your story to discover quests.</p>}</section>
  </div>;
}
function Live({ snapshot }: { snapshot: Snapshot }) {
  const { live } = snapshot;
  const phase = (v: string) => v === "settled" ? "Done" : v === "pending" ? "Pending" : "Needs attention";
  return <section class="hud-body stack">
    <div class="hud-line"><h2>{live ? "Turn " + live.turnSeq : "Your story"}</h2>
      <span class="hud-pill" role="status">{settlement(snapshot)}</span></div>
    {live ? <dl class="stack">
      <div class="hud-line"><dt>Scene updates</dt><dd>{phase(live.phaseB1Status)}</dd></div>
      <div class="hud-line"><dt>Memory updates</dt><dd>{phase(live.phaseB2Status)}</dd></div>
    </dl> : <p>Start a turn in Studio to see updates here.</p>}
    {settlement(snapshot) === "Update needs attention" && <p data-tone="warn">Open Studio to review the interrupted update.</p>}
  </section>;
}
function Assistant({ feed, snapshot }: { feed: HudFeed; snapshot: Snapshot }) {
  const [draft, setDraft] = useState("");
  const [result, setResult] = useState<{ question: string; reply: Answer }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  async function send() {
    if (sending.current || !draft.trim()) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const reply = await feed.ask(draft, snapshot.headSeq, snapshot.studioUrl);
      setResult({ question: draft, reply });
      setDraft("");
    } catch (e) {
      setError(e instanceof Error && e.message === "changed" ? "The scene changed. Refresh before sending again." :
        "I couldn’t get an answer. Try again or open Studio.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const source = result?.reply.provenance;
  return <section class="hud-body stack">
    <h2>Ask about this story</h2>
    <p class="hud-hint">Answers use only what you’ve discovered.</p>
    {result && <article class="hud-reply stack" aria-live="polite">
      <strong>You</strong><p>{result.question}</p><strong>Assistant</strong>
      {source ? <small>{human(source.connection)} · {human(source.model)} · {human(source.effort)} · {new Date(source.time)
        .toLocaleString("en-US", { month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" })}</small>
        : <small>From your story records</small>}
      {source?.thinking && <details><summary>Thoughts</summary>{human(source.thinking)}</details>}
      <p>{human(result.reply.answer, "Open Studio to review this answer.")}</p>
    </article>}
    <form class="stack" onSubmit={e => { e.preventDefault(); void send(); }}>
      <label>Your question<textarea rows={3} placeholder="Who’s here with me?" value={draft}
        readOnly={busy} onInput={e => setDraft(e.currentTarget.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button class="primary" disabled={busy || !draft.trim()}>{busy ? "Asking…" : "Send"}</button>
    </form>
  </section>;
}
function Pair({ feed, rejected }: { feed: HudFeed; rejected?: boolean }) {
  const [error, setError] = useState(rejected ? "Pairing failed. Check the link, character and key, then try again." : "");
  return <form class="hud-body stack" onSubmit={e => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? "").trim();
    try {
      const input = parsePairing(get("address"), get("character"), get("key"));
      form.reset();
      void feed.refresh(input);
    } catch { setError("Paste the Play link from Studio and check the pairing details."); }
  }}>
    <h2>Pair your story</h2>
    <p>Open Play in Studio and paste the address here.</p>
    <label>Play link<input type="url" name="address" required /></label>
    <label>Character reference (optional)<input name="character" /></label>
    <label>Pairing key<input type="password" autoComplete="off" name="key" required /></label>
    {error && <p role="alert">{error}</p>}
    <button class="primary">Pair with Studio</button>
  </form>;
}
function Update({ feed }: { feed: HudFeed }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function restart() {
    setBusy(true);
    try {
      const state = await feed.update();
      setNote(state === "by hand" ? "RPE was started by hand — run rpe-restart to switch builds" :
        state === "waiting" ? "RPE will restart when the current work finishes." :
        state === "restarting" ? "RPE is restarting…" : "The update isn’t ready yet. Try again shortly.");
    } catch { setNote("Couldn’t confirm the restart. Check RPE and try again."); }
    finally { setBusy(false); }
  }
  return <section class="hud-body stack">
    <article class="hud-reply stack">
      <h2>Finish updating RPE</h2>
      <p>The new Story Companion is installed. Restart RPE to finish switching onto this build.</p>
      <button class="primary" disabled={busy} onClick={() => void restart()}>Update now</button>
      {note && <p role="status">{note}</p>}
    </article>
  </section>;
}
export interface HudProps { feed: HudFeed; visible?: boolean }
export function HudApp({ feed, visible }: HudProps) {
  const { snapshot, status, rejected } = useFeed(feed, visible);
  const [tab, select] = useState("Now");
  const cast = snapshot?.cast;
  const title = heading(cast?.worldTitle) || heading(snapshot?.now.label) || "Story Companion";
  const branch = heading(cast?.branchLabel) || "Story";
  return <main class="hud" data-voice={cast?.voice ?? "parchment"} data-mode={useMode()}>
    <header class="hud-line">
      <strong title={title + " · " + branch}>{title}{snapshot && " · " + branch}</strong>
      <span role="img" aria-label={status === "direct" ? "Connected" : status === "offline" ? "Offline" : "Connecting"}
        class={"hud-road " + status} />
      {snapshot && <StudioLink snapshot={snapshot} />}
    </header>
    {status === "offline" && <div class="hud-line hud-hint" role="status">Reconnecting…
      <button onClick={() => void feed.refresh()}>Refresh</button></div>}
    {snapshot ? <>
      <nav aria-label="Story Companion">{["Now", "Live", "Assistant"].map(name =>
        <button aria-pressed={name === tab} onClick={() => select(name)}>{name}</button>)}</nav>
      <div hidden={tab !== "Now"}><Now snapshot={snapshot} /></div>
      <div hidden={tab !== "Live"}><Live snapshot={snapshot} /></div>
      <div hidden={tab !== "Assistant"}><Assistant key={snapshot.studioUrl.split("?")[0]} feed={feed} snapshot={snapshot} /></div>
      <footer class="hud-line"><small>Spoiler-safe view</small><button class="ghost" onClick={() => void feed.refresh()}>Refresh</button></footer>
    </> : status === "skew" ? <Update feed={feed} /> : status === "pair" ? <Pair feed={feed} rejected={rejected} /> :
      <div class="hud-loading stack" aria-busy="true" aria-label="Connecting"><i /><i /><i /></div>}
  </main>;
}

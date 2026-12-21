// UX §§7.1, 7.3, 10–12 and API §9. Only the explicit start/resume verbs
// authorize excavation. The table observes durable jobs independently of the
// long terminal request, so pause and cancel never queue behind excavation.
import { createContext } from "preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArchitectChat } from "./SculptingChat";
import type { KeysetPageReply } from "../../kernel/types";
import { enc, home, query, worldPath, type StudioScope } from "../wiki/reader";
import { explain, studioRequests, words } from "./http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "./state";
import { useMobile } from "./StoryTree";

export const WorkshopIntakeFiles = createContext<readonly File[]>([]);
const domains = {
  rules_mechanics: "Rules & Mechanics", world_locations: "World & Locations",
  cast_minds_secrets: "Cast Minds & Secrets", timeline_story: "Timeline & Story-So-Far",
  open_threads_conflicts: "Open Threads & Contradictions",
};
const authorities = {
  authoritative_canon: "Authoritative Canon", story_transcript: "Story-in-Progress Transcript",
  unreliable_testimony: "In-Character / Unreliable Testimony", rules_mechanics: "Rules & Character Stats",
};
const formats = {
  novels: "Novel or Markdown", chat_jsonl: "Chat archive", character_card_v2_v3: "Character card · V2 / V3",
  lumiverse_world_book: "World book", stat_sheet_csv_json: "Stats table", rpe_v4_db: "Earlier RPE database",
};
const artifacts = { speakerColor: "Speaker Colors", promptSlot: "Wiki Collections", fields: "Blueprint/Scene Fields",
  secret: "Secret blocks", openings: "Alternate greetings" };
const kinds = { person: "Character", scene: "Scene", claim: "Claim", field: "Field", place: "Location",
  mechanics: "Rules", wiki: "Article", thread: "Thread", unknown: "Protected Mystery", mind: "Character mind", opening: "Opening" };
type Source = { kind: keyof typeof formats; authority: keyof typeof authorities; file?: File; text?: string };
type Domain = keyof typeof domains;
type Depth = "express" | "balanced" | "exhaustive";
type Http = ReturnType<typeof studioRequests>;
type Scope = StudioScope & { focusId?: string };
interface Candidate {
  candidateId: string; category: Domain; actorId?: string; kind: keyof typeof kinds; payload: Record<string, unknown>;
  citation: { chapterOrMsg: string; byteRange: number[]; pointer?: string }; authority: Source["authority"];
  conflictSeverity: string; decision: string; confidence: number; causalDependentsCount: number;
}
interface Tray {
  category: Domain; count: number; pendingCount: number; reviewDepth: Depth; conflictCount: number;
  categoryApprovalLocked: boolean; topExceptions: Candidate[]; items: Candidate[]; nextCursor: string | null;
}
interface Table { trays: Tray[]; status: string; jobId: string }
type Budget = { epoch?: boolean; fullCast?: boolean; chunkCount: number; detectedPrincipals: number; estimatedTokens: number;
  estimatedCostUsdBand: [number, number]; detectedArtifacts: (keyof typeof artifacts)[] };
interface Job {
  jobId: string; branchId: string; preflight: Budget; status: string; stage: number; checkpoint: number;
  spendCapUsd?: number; spentUsd: number; pauseReason?: string; asOfTurnSeq: number; createdAt: number; updatedAt: number;
  readinessScorecard?: { worldReady: boolean; castMindsGrounded: { grounded: number; total: number };
    rulesMapped: number; conflictsResolved: boolean };
}
const pending = (c: Candidate) => c.decision === "pending";
function conflicts(t: Tray) {
  const claims = [...t.topExceptions, ...t.items.filter(c => c.conflictSeverity !== "none")];
  return [...new Map(claims.filter(pending).map(c => [c.candidateId, c])).values()];
}
const locks = (t: Tray) => Math.max(t.conflictCount, conflicts(t).length, Number(t.categoryApprovalLocked));
function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([key, label]) => <option value={key}>{label}</option>);
}
function format(name: string): Source["kind"] {
  if (/\.jsonl$/i.test(name)) return "chat_jsonl";
  if (/\.png$/i.test(name)) return "character_card_v2_v3";
  if (/\.csv$/i.test(name)) return "stat_sheet_csv_json";
  if (/\.(sqlite|db)$/i.test(name)) return "rpe_v4_db";
  return "novels";
}
async function upload(http: Http, path: string, { file, text, ...meta }: Source) {
  if (!file) return { ...meta, content: text };
  const binary = /\.(png|epub|db|sqlite)$/i.test(file.name);
  // Keep each request below the route budget, even for escaped UTF-8 text.
  const size = 36 * 1024;
  let uploadId: string | undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts = Math.ceil(file.size / size);
  for (let part = 0; part < parts; ++part) {
    const bytes = new Uint8Array(await file.slice(part * size, (part + 1) * size).arrayBuffer());
    const content = binary ? btoa(String.fromCharCode(...bytes)) : decoder.decode(bytes, { stream: part + 1 < parts });
    const reply: { uploadId: string } = await http.write(path + "/jobs", { upload: { uploadId, part, content } });
    uploadId = reply.uploadId;
  }
  return { ...meta, name: file.name, encoding: binary ? "base64" : "utf8", uploadId, parts };
}

function Intake({ scope, http, path, sources, set, open }: {
  scope: Scope; http: Http; path: string; sources: Source[]; set(list: Source[]): void; open(id: string): void;
}) {
  const stage = useAction();
  const [mode, setMode] = useState("person_card");
  const hasCards = sources.some(s => s.kind === "character_card_v2_v3");
  const pages = usePages();
  const jobs = useRead(signal => http.get<KeysetPageReply<Job>>(path + "/jobs" +
    query({ limit: 20, cursor: pages.cursor }), signal), [path, pages.cursor]);
  function add(files: FileList | null) {
    if (!files || stage.busy) return;
    set([...sources, ...Array.from(files, file => ({ file, kind: format(file.name), authority: "authoritative_canon" as const }))]);
  }
  function replace(i: number, delta: Partial<Source>) { set(sources.map((s, j) => i === j ? { ...s, ...delta } : s)); }
  return <section class="stack">
    <label class="stack intake-drop" onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault(); add(e.dataTransfer?.files ?? null);
    }}>
      <strong>Stage 1 · From Anything · Drop or choose sources · $0</strong>
      <small>Novels, Markdown, chat archives, character cards, world books, stats or an earlier database</small>
      <input disabled={stage.busy} type="file" multiple onChange={e => { add(e.currentTarget.files); e.currentTarget.value = ""; }} />
    </label>
    <div class="row"><small>Automatic conversions</small>
      {Object.values(artifacts).map(label => <span class="pill">{label}</span>)}</div>
    {sources.map((s, i) => <fieldset class="workshop-sheet stack" disabled={stage.busy}>
      <strong>{words(s.file?.name ?? s.text ?? "", "Source " + (i + 1))}</strong>
      <div class="row">
        <label>Format <select value={s.kind} onChange={e => replace(i, { kind: e.currentTarget.value as Source["kind"] })}>
          {options(formats)}</select></label>
        <label>Authority <select value={s.authority} onChange={e =>
          replace(i, { authority: e.currentTarget.value as Source["authority"] })}>{options(authorities)}</select></label>
        <button onClick={() => set(sources.filter((_, j) => j !== i))}>Remove</button>
      </div>
    </fieldset>)}
    {hasCards && <fieldset class="workshop-sheet stack" disabled={stage.busy}>
      <legend>Import cards as</legend>
      {[["person_card","Person Card"],["scenario_world_card","Scenario / World Card"]].map(([id,name]) =>
        <label class="row"><input type="radio" name="card-mode" checked={mode === id} onChange={() => setMode(id)} />{name}</label>)}
      <small>Scenario cards supply world notes, writing samples and opening scenes without adding a person.</small>
    </fieldset>}
    <button class="primary" disabled={!sources.length || stage.busy} onClick={() => void stage.run(async () => {
      const prepared = [];
      for (const source of sources) prepared.push(await upload(http, path, source));
      const job = await http.write<Job>(path + "/jobs", { branchId: scope.branchId, sources: prepared, cardImportMode: hasCards ? mode : undefined });
      set([]); open(job.jobId);
    })}>{stage.busy ? "Preparing sources…" : "Review Scope & Budget"}</button>
    {stage.error && <p role="alert">{explain(stage.error)}</p>}
    <h3>Return to an intake</h3>
    {!jobs.data ? <ReadStatus {...jobs} label="Previous jobs" /> : <>
      {jobs.data.items.filter(j => j.branchId === scope.branchId && !j.preflight.epoch && !j.preflight.fullCast).map(j =>
        <button onClick={() => open(j.jobId)}>{new Date(j.createdAt).toLocaleString()} · {words(j.status, "Intake")}
          {" · "}{j.preflight.chunkCount} chunks</button>)}
      {!jobs.data.items.some(j => j.branchId === scope.branchId && !j.preflight.epoch && !j.preflight.fullCast) && <p>No intakes for this branch on this page.</p>}
      <PageButtons {...pages} next={jobs.data.nextCursor} />
    </>}
  </section>;
}

type Actor = { id: string; name: string };
interface ReviewActions {
  held: Set<Domain>; isHeld(id: string): boolean; toggle(c: Candidate): void;
  actors: Actor[]; scenes: Candidate[]; busy: boolean; reviewing: boolean;
  send(path: string, body: object): void;
}
const fields = { name: "Name", text: "Text", title: "Title", label: "Label", subject: "Subject", value: "Value",
  markdownTemplate: "Article", proseTemplate: "Opening", dossier: "Dossier" };
function CandidateCard({ c, review }: { c: Candidate; review: ReviewActions }) {
  const { payload, citation } = c;
  const [editing, edit] = useState(false);
  const held = review.isHeld(c.candidateId);
  const [changes, change] = useState<Record<string, string>>({});
  const [target, choose] = useState(c.actorId);
  const [scene, pick] = useState<string>();
  const memories: { sceneId: string; subjectiveText: string }[] = Array.isArray(payload.tier2) ? payload.tier2 : [];
  const category = kinds[c.kind];
  const editable = Object.entries(fields).filter(([k]) => typeof payload[k] === "string" &&
    (c.kind !== "claim" || k === "text"));
  const witnesses = (s: Candidate) => Array.isArray(s.payload.witnesses) ? s.payload.witnesses : [];
  const actors: Actor[] = c.kind === "scene" ? witnesses(c).map((id: string, index: number) =>
    review.actors.find(a => a.id === id) ?? { id, name: "Witness " + (index + 1) }) : review.actors;
  const scenes = (c.kind === "scene" ? [c] : review.scenes.filter(s => witnesses(s).includes(c.actorId)))
    .map(s => ({ id: s.candidateId, name: words(s.citation.chapterOrMsg, "Scene") }));
  for (const m of memories) if (!scenes.some(s => s.id === m.sceneId)) {
    scenes.push({ id: m.sceneId, name: words(m.subjectiveText, "Memory").slice(0, 75) });
  }
  const actor = target ?? (actors.length === 1 ? actors[0].id : undefined);
  const adjudicate = (action: string, extra = {}) =>
    review.send("/candidates/" + enc(c.candidateId) + "/adjudicate", { action, ...extra });
  const testimony = ["claim", "scene"].includes(c.kind) && !!payload.text && c.conflictSeverity !== "none";
  return <article class="stack proposal">
    <div class="row"><strong>{category} · {authorities[c.authority]}</strong>
      {c.conflictSeverity !== "none" && pending(c) && <span class="pill" data-tone="warn">{words(c.conflictSeverity, "Conflict")}</span>}
      {!pending(c) && <span class="pill">{c.decision === "keep_as_layer3_testimony" ? "Character testimony" :
        c.decision === "reject" ? "Rejected" : "Accepted"}</span>}
    </div>
    {editable.map(([key, title]) => editing ?
      <label class="stack">{title}<textarea value={changes[key] ?? String(payload[key])}
        onInput={e => change({ ...changes, [key]: e.currentTarget.value })} /></label> :
      <p>{words(String(payload[key]), "Review the cited passage.")}</p>)}
    {c.kind === "mind" && <p>{review.actors.find(a => a.id === c.actorId)?.name ?? "Character"}
      {" · "}{memories.length} memories</p>}
    {memories.map(m => <blockquote>{words(m.subjectiveText, "Private memory")}</blockquote>)}
    {c.kind === "field" && <p>{words(String(payload.key), "Proposed field")} · {words(String(payload.scope), "Field")}
      {payload.value != null && typeof payload.value !== "string" && " · " + words(String(payload.value), "Value")}</p>}
    {c.kind === "mechanics" && !!payload.traits && typeof payload.traits === "object" &&
      <div class="row">{Object.entries(payload.traits).map(([name, value]) =>
        <span class="pill">{words(name, "Trait")} · {words(String(value), "Mapped")}</span>)}</div>}
    <details><summary>Source § → Fact · {words(citation.chapterOrMsg, "Passage")}</summary>
      <p>Bytes {citation.byteRange.join("–")} · {Math.round(c.confidence * 100)}% confidence · {c.causalDependentsCount} dependent facts</p>
    </details>
    {review.reviewing && <fieldset class="row" disabled={review.busy}>
      {(testimony || c.kind === "scene") && actors.length > 0 && <label>Character <select value={actor ?? ""}
        onChange={e => choose(e.currentTarget.value)}>
        <option value="" disabled>Choose a character</option>
        {target && !actors.some(a => a.id === target) && <option value={target}>Original speaker</option>}
        {actors.map(a => <option value={a.id}>{a.name}</option>)}
      </select></label>}
      {pending(c) && (editing ? <>
        <button disabled={!Object.keys(changes).length} onClick={() => adjudicate("edit", { editedPayload: changes })}>Save edit</button>
        <button onClick={() => { edit(false); change({}); }}>Undo edit</button>
      </> : <>
        <button onClick={() => adjudicate("accept")}>Accept</button>
        {!!editable.length && <button onClick={() => edit(true)}>Edit</button>}
        <button aria-pressed={held} onClick={() => review.toggle(c)}>{held ? "Return to review" : "Hold"}</button>
        <button onClick={() => adjudicate("reject")}>Reject</button>
        {testimony && <button disabled={!actor} onClick={() =>
          adjudicate("keep_as_layer3_testimony", { targetActorId: actor })}>Keep as Character’s Testimony</button>}
      </>)}
      {["scene", "person", "mind"].includes(c.kind) && scenes.length > 0 && <>
        {scenes.length > 1 && <select aria-label="Scene" value={scene ?? scenes[0].id} onChange={e => pick(e.currentTarget.value)}>
          {scenes.map(s => <option value={s.id}>{s.name}</option>)}</select>}
        <button disabled={!actor} onClick={() => review.send("/relive-scene",
          { sceneId: scene ?? scenes[0].id, actorId: actor })}>Relive Scene</button>
      </>}
    </fieldset>}
  </article>;
}

// Refresh only while a terminal action is in flight or the durable run is active.
// Visibility, generation and AbortSignal fence late snapshots. Keep usable data
// on screen across a connection interruption, and wait for explicit retry.
export function useLive<T>(load: (signal: AbortSignal) => Promise<T>, key: string, active: (v: T) => boolean, visiblePanel = true) {
  const [token, increment] = useState(0);
  const [result, save] = useState<{ key: string; token: number; data?: T; error?: unknown }>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    async function fetchOnce() {
      clearTimeout(timer);
      request?.abort();
      if (document.hidden || !visiblePanel) return;
      request = new AbortController();
      const signal = request.signal;
      try {
        const data = await load(signal);
        if (signal.aborted) return;
        save({ key, token, data });
        if (active(data)) timer = setTimeout(() => void fetchOnce(), 1500);
      } catch (error) {
        if (!signal.aborted) save(old => ({ key, token, error, data: old?.key === key ? old.data : undefined }));
      }
    }
    const visible = () => void fetchOnce();
    visible();
    document.addEventListener("visibilitychange", visible);
    return () => { clearTimeout(timer); request?.abort(); document.removeEventListener("visibilitychange", visible); };
  }, [key, token, visiblePanel]);
  return { ...(result?.key === key ? result : {}), refreshing: result?.token !== token, refresh: () => increment(i => i + 1) };
}

function Proposals({ tray, review, path, http, depth }: {
  tray: Tray; review: ReviewActions; path: string; http: Http; depth?: Depth;
}) {
  const pages = usePages();
  const [expanded, expand] = useState(tray.reviewDepth === "exhaustive");
  const read = useRead(async signal => {
    if (!pages.cursor && (tray.items.length || !tray.count || tray.topExceptions.length)) return tray;
    return (await http.get<Table>(path + "/trays" + query({ reviewDepth: depth, category: tray.category,
      cursor: pages.cursor }), signal)).trays[0];
  }, [tray, pages.cursor, depth]);
  const count = locks(tray);
  const page = pages.cursor || (!tray.items.length && tray.count && !tray.topExceptions.length) ? read.data : tray;
  const locked = !!count || !page || !!locks(page);
  const clean = page?.items.filter(c => !pending(c) || c.conflictSeverity === "none") ?? [];
  const express = tray.reviewDepth === "express";
  return <section class="workshop-sheet stack">
    <div class="row">
      <button class="tray-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "▾ " : "▸ "}{domains[tray.category]} · {tray.count}</button>
      {!!count && <span class="pill" data-tone="warn">⚠ {count} {count === 1 ? "conflict" : "conflicts"}</span>}
      <small>{tray.pendingCount} to review</small>
    </div>
    {expanded && (!page ? <ReadStatus {...read} label="Proposals" /> : <>
      {pages.cursor && conflicts(page).map(c => <CandidateCard key={c.candidateId} c={c} review={review} />)}
      {clean.map(c => <CandidateCard key={c.candidateId} c={c} review={review} />)}
      {!tray.count && <p>No proposals in this tray yet.</p>}
      <PageButtons {...pages} next={page.nextCursor} />
    </>)}
    <div class="row">
      {express && tray.pendingCount > 0 && <small>Accept remaining · {tray.pendingCount} in this category</small>}
      <button disabled={!review.reviewing || review.busy || locked || !tray.pendingCount || review.held.has(tray.category)}
        onClick={() => review.send("/approve-category", { category: tray.category })}>Approve Category</button>
      {locked && <small>Resolve each conflict first.</small>}
      {review.held.has(tray.category) && <small>Return held items to review first.</small>}
    </div>
  </section>;
}

function Draft({ scope, http, path, badge, visible }: {
  scope: Scope; http: Http; path: string; badge(n: number): void; visible: boolean;
}) {
  const [depth, setDepth] = useState<Depth>();
  const [cap, limit] = useState<string>();
  const [held, hold] = useState(new Map<string, Domain>());
  const [receipt, set] = useState("");
  const [revision, advance] = useState(0);
  const control = useAction(), terminal = useAction();
  const streaming = useRef(false);
  const exceptions = useRef<HTMLDivElement>(null);
  const read = useLive(async signal => {
    const [job, table] = await Promise.all([http.get<Job>(path, signal),
      http.get<Table>(path + "/trays" + query({ reviewDepth: depth }), signal)]);
    if (job.preflight.epoch || job.preflight.fullCast || job.jobId !== table.jobId || job.branchId !== scope.branchId || Object.keys(domains).some(k =>
      !table.trays.some(t => t.category === k))) throw Error("Incomplete intake");
    return { job, table };
  }, path + (depth ?? ""), v => streaming.current || v.job.status === "running" || v.table.status !== v.job.status, visible);
  const trays = read.data?.table.trays ?? [];
  const total = trays.reduce((sum, t) => sum + t.count, 0);
  useEffect(() => badge(total), [total]);
  if (!read.data) return <ReadStatus {...read} label="Drafting Table" />;
  const { job, table } = read.data;
  const budget = job.preflight;
  const reviewing = job.status === "review" && table.status === "review" && !read.error;
  const unresolved = trays.reduce((sum, t) => sum + locks(t), 0);
  const remaining = trays.reduce((sum, t) => sum + t.pendingCount, 0);
  const cast = trays.find(t => t.category === "cast_minds_secrets")!;
  const beats = trays.find(t => t.category === "timeline_story")!;
  const score = job.readinessScorecard;
  const dollars = cap ?? String(job.spendCapUsd ?? "");
  const resume = job.status === "paused" || (job.status === "running" && Date.now() - job.updatedAt > 30000);
  function launch() {
    void terminal.run(async () => {
      streaming.current = true;
      read.refresh();
      try { await http.write(path + (resume ? "/resume" : "/start"), { spendCapUsd: dollars ? Number(dollars) : undefined }); }
      finally { streaming.current = false; read.refresh(); }
    });
  }
  const review: ReviewActions = {
    actors: [...cast.items, ...cast.topExceptions].flatMap(c => c.kind === "person" && c.actorId ?
      [{ id: c.actorId, name: words(String(c.payload.name), "Character") }] : []),
    scenes: [...beats.items, ...beats.topExceptions].filter(c => c.kind === "scene"),
    busy: control.busy || read.refreshing || !!read.error, reviewing, held: new Set(held.values()),
    isHeld: id => held.has(id),
    toggle(c) {
      const next = new Map(held);
      if (!next.delete(c.candidateId)) next.set(c.candidateId, c.category);
      hold(next);
    },
    send(suffix, body) {
      void control.run(async () => {
        set("");
        try {
          const result = await http.write<{ rehearsalId?: string; candidateId?: string }>(path + suffix, body);
          if (result.rehearsalId) scope.onNavigate(home(scope) + "/workshop/rehearsal/" + enc(result.rehearsalId));
          if (result.candidateId) hold(prev => { const next = new Map(prev); next.delete(result.candidateId!); return next; });
          if (suffix === "/relive-scene") set("Scene relived. Review the updated character mind.");
          advance(n => n + 1);
        } finally { read.refresh(); }
      });
    },
  };
  return <div class="stack">
    {read.error && <ReadStatus {...read} label="Live updates" />}
    {(control.error || terminal.error) && <p role="alert">{explain(control.error ?? terminal.error)}</p>}
    {receipt && <p role="status">{receipt}</p>}
    {unresolved > 0 && <>
      <div class="row contradiction" role="alert" data-tone="warn">
        <strong>⚠ {unresolved} unresolved {unresolved === 1 ? "conflict" : "conflicts"} · Resolve before approving locked categories</strong>
        <button onClick={() => {
          exceptions.current?.focus({ preventScroll: true });
          exceptions.current?.scrollIntoView({ block: "start" });
        }}>Jump to conflict</button>
      </div>
      <div class="stack draft-conflicts" tabIndex={-1} ref={exceptions}>
        {trays.flatMap(t => conflicts(t).map(c => <CandidateCard key={c.candidateId} c={c} review={review} />))}
      </div>
    </>}
    <section class="stack workshop-sheet">
      <h3>Pre-Flight Scope & Budget</h3>
      <p>{budget.chunkCount} chunks · {budget.detectedPrincipals} principals · {budget.estimatedTokens.toLocaleString()} estimated tokens
        {" · "}<span class="budget-band">{budget.estimatedCostUsdBand.map(cost => "$" + cost.toLocaleString("en-US", { maximumFractionDigits: 6 })).join(" – ")}</span></p>
      {budget.detectedArtifacts.length > 0 && <div class="row">Converted
        {budget.detectedArtifacts.map(key => <span class="pill">{artifacts[key]}</span>)}</div>}
      <p role="status">Stage {job.stage} · {job.status === "running" ? "Excavating " + job.checkpoint + "/" +
        budget.chunkCount : words(job.status, "Draft")} · {total} staged · ${job.spentUsd} spent
        {job.pauseReason && " · " + words(job.pauseReason, "Paused")}</p>
      <div class="row">
        {(job.status === "preflight" || resume) && <>
          <label>Spend cap in USD · optional <input type="number" min={job.spentUsd} step="any" value={dollars}
            onInput={e => limit(e.currentTarget.value)} /></label>
          <button class="primary" disabled={terminal.busy || review.busy || !!dollars && Number(dollars) < job.spentUsd}
            onClick={launch}>{resume ? "Resume" : "Start Excavation"}</button>
        </>}
        {job.status === "running" && <button disabled={control.busy} onClick={() => review.send("/pause", {})}>Pause</button>}
        {!["committed", "cancelled"].includes(job.status) &&
          <button disabled={control.busy} onClick={() => review.send("/cancel", {})}>Cancel</button>}
        <button onClick={read.refresh}>Refresh</button>
      </div>
    </section>
    <div class="row" role="group" aria-label="Review Depth"><strong>Review Depth</strong>
      {(["express", "balanced", "exhaustive"] as const).map(key => <button aria-pressed={(depth ?? "balanced") === key}
        onClick={() => setDepth(key)}>{key[0].toUpperCase() + key.slice(1)}</button>)}</div>
    {(Object.keys(domains) as Domain[]).map(key =>
      <Proposals key={key + revision + depth} path={path} http={http} depth={depth}
        tray={trays.find(t => t.category === key)!} review={review} />)}
    <section class="workshop-sheet stack">
      <h3>Readiness Scorecard</h3>
      <p>{score ? (score.worldReady ? "World Ready" : "World needs more material") : remaining + " proposals awaiting review"}</p>
      <p>Cast Minds Grounded · {score ? score.castMindsGrounded.grounded + "/" + score.castMindsGrounded.total :
        cast.count + (cast.count === 1 ? " cast proposal" : " cast proposals")} · Rules Mapped · {score?.rulesMapped ?? "Checked at commit"}</p>
      <p>{unresolved ? unresolved + " open conflicts" : "Conflicts Resolved"}</p>
      <div class="row">
        <button disabled={!reviewing || review.busy || !beats.count} onClick={() =>
          review.send("/rehearse-first-beat", { branchId: scope.branchId })}>Rehearse First Beat</button>
        <button class="primary" disabled={!reviewing || review.busy || !!remaining || !!unresolved || !total}
          onClick={() => review.send("/commit", { expectedHeadSeq: job.asOfTurnSeq })}>
          {score ? "Committed to Canon" : "Commit to Canon"}</button>
      </div>
    </section>
  </div>;
}

export function IngestionDraftingTable(scope: Scope) {
  const http = useMemo(() => studioRequests(""), [scope.worldId]);
  const path = worldPath(scope) + "/import";
  const mobile = useMobile();
  const [pane, tab] = useState(1);
  const [width, size] = useState(38);
  const files = useContext(WorkshopIntakeFiles);
  const [sources, set] = useState<Source[]>(() => scope.focusId ? [] : files.map(file =>
    ({ file, kind: format(file.name), authority: "authoritative_canon" })));
  const [text, write] = useState("");
  const [jobId, select] = useState(scope.focusId);
  const [count, badge] = useState(0);
  function open(id?: string) {
    select(id); tab(1); badge(0);
    scope.onNavigate(home(scope) + "/workshop/import" + (id ? "/" + enc(id) : ""));
  }
  return <section class="stack workshop-page">
    {mobile && <div class="row segments">
      <button aria-pressed={!pane} onClick={() => tab(0)}>Sculpt Chat</button>
      <button aria-pressed={!!pane} onClick={() => tab(1)}>Workspace ({jobId ? count : sources.length})</button>
    </div>}
    <div class="draft-workspace" style={{ "--chat-width": width + "%" }}>
      <section class="stack workshop-sheet sculpting-column" hidden={mobile && !!pane}>
        <h2>Sculpting Chat</h2>
        {!mobile && <label>Chat width <input type="range" min="35" max="42" value={width}
          onInput={e => size(Number(e.currentTarget.value))} /></label>}
        {(!mobile || !pane) && <ArchitectChat scope={scope} />}
        {sources.filter(s => s.text).map(s => <blockquote class="take-prose">{words(s.text!, "Draft source")}</blockquote>)}
        <label class="stack">Describe a scene, character or rule
          <textarea rows={5} value={text} onInput={e => write(e.currentTarget.value)} />
        </label>
        <button disabled={!text.trim()} onClick={() => {
          set([...sources, { kind: "novels", text, authority: "authoritative_canon" }]); write("");
          if (jobId) open(); else tab(1);
        }}>Send to Drafting Table</button>
        <small>Each note becomes a source for review. Only a commit changes canon.</small>
      </section>
      <section class="stack" hidden={mobile && !pane}>
        <div class="row"><h2>Import World · From Anything</h2>{jobId && <button onClick={() => open()}>New intake</button>}</div>
        {jobId ? <Draft key={jobId} http={http} scope={scope} path={path + "/jobs/" + enc(jobId)} badge={badge} visible={!mobile || !!pane} /> :
          <Intake {...{ scope, http, path, sources, set }} open={open} />}
      </section>
    </div>
  </section>;
}

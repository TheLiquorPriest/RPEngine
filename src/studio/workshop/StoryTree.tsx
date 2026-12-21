// UX §§7.2, 10–12 and API ch. 2. Draw the parent edges in the bounded branch
// window. Missing parents stay reachable as roots, even across page boundaries.
import { useEffect, useMemo, useState } from "preact/hooks";
import { Dialog } from "../components";
import { branchPath, enc, home, query, worldPath, type StudioScope } from "../wiki/reader";
import { collectionPage, type CollectionPage, explain, studioRequests, words } from "./http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "./state";
import type { KeysetPageReply } from "../../kernel/types";
import type { Blueprint } from "./client";

export interface Branch {
  branchId: string; parentBranchId: string | null; label: string; headSeq: number; headTurnSeq:number; forkStateSeq?:number|null; pinned: boolean;
  disposition: "live" | "rehearsal" | "archived"; forkTurnSeq: number | null; chapterMilestone?: string;
}
export type BranchDiff = Partial<Record<"entity" | "mind" | "turn" | "blueprint", number>>;
const domains = { entity: "World records", mind: "Memories & beliefs", turn: "Turns", blueprint: "Rule changes" } as const;
export function DeltaStrip({ diff }: { diff: BranchDiff }) {
  return <dl class="cause-strip" aria-label="Causal Delta Strip">
    {(Object.keys(domains) as (keyof BranchDiff)[]).map(key =>
      <div><dt>{domains[key]}</dt><dd>{diff[key] ?? 0}</dd></div>)}
  </dl>;
}
export function useMobile() {
  const [mobile, set] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => set(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  return mobile;
}
type Http = ReturnType<typeof studioRequests>;
const name = (b: Branch) => words(b.label, "Untitled branch");

function Comparison({ left, right, path, http, close }: {
  left: Branch; right: Branch; path: string; http: Http; close(): void;
}) {
  const diff = useRead(signal => http.get<BranchDiff>(path + "/compare" +
    query({ left: left.branchId, right: right.branchId }), signal), [left, right]);
  return <Dialog title="Compare Two Branches" close={close} drawer>
    <div class="stack branch-compare">
      <h3>{name(left)} · Turn #{left.headTurnSeq ?? "—"}</h3>
      <h3>{name(right)} · Turn #{right.headTurnSeq ?? "—"}</h3>
      <p>How many records differ between these branches?</p>
      {diff.data ? <DeltaStrip diff={diff.data} /> : <ReadStatus {...diff} label="Branch differences" />}
    </div>
  </Dialog>;
}

interface Pack { moduleId: string; label: string; enabled: boolean; estimatedTokens: number }
function CreatePack({ base, http, done, close }: { base: string; http: Http; done(): void; close(): void }) {
  const [gravity, setGravity] = useState("0.5");
  const pages = usePages();
  const shelves = useRead(async signal => collectionPage(await http.get<CollectionPage<{ title: string; collectionId: string }>>(
    base + "/wiki/collections"+query({limit:50,cursor:pages.cursor}), signal)), [base,pages.cursor]);
  const rulePages = usePages();
  const [selectedRule, selectRule] = useState<Pick<Blueprint, "blueprintId" | "title">>();
  const rules = useRead(signal => http.get<KeysetPageReply<Blueprint>>(
    base + "/blueprints" + query({ limit: 50, cursor: rulePages.cursor }), signal), [base, rulePages.cursor]);
  const choices = rules.data?.items ?? [];
  const offPage = selectedRule && !choices.some(b => b.blueprintId === selectedRule.blueprintId);
  const save = useAction();
  return <Dialog title="New Branch Conversion Pack" close={close} busy={save.busy}>
    <PageButtons {...pages} next={shelves.data?.nextCursor ?? null}/>
    {!shelves.data ? <ReadStatus {...shelves} label="Collections" /> :
      !shelves.data.items.length ? <p>Create a Wiki collection first so the pack has a source.</p> :
      <form class="stack" onSubmit={e => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const blueprint = selectedRule?.blueprintId;
        void save.run(async () => {
          await http.write(base + "/branch-modules", {
            collectionId: f.get("collection"), label: f.get("label"), toneOverlay: { tone: f.get("tone") },
            blueprintActivation: blueprint ? { [blueprint]: true } : undefined,
            sovereigntyPreset: { master: Number(gravity) },
          });
          done();
        });
      }}>
        <label class="stack">Pack name<input name="label" required /></label>
        <label class="stack">Wiki collection<select name="collection" required>
          {shelves.data.items.map(c => <option value={c.collectionId}>{words(c.title, "Collection")}</option>)}
        </select></label>
        <label class="stack">Tone & guidance<textarea name="tone" required /></label>
        <label class="stack">Activate a Blueprint<select name="rule" value={selectedRule?.blueprintId ?? ""}
          disabled={!rules.data || save.busy} onChange={e => {
            const rule = choices.find(b => b.blueprintId === e.currentTarget.value);
            selectRule(rule && { blueprintId: rule.blueprintId, title: rule.title });
          }}>
          <option value="">No change</option>
          {offPage && <option value={selectedRule.blueprintId}>{words(selectedRule.title, "World rule")}</option>}
          {choices.map(b => <option key={b.blueprintId} value={b.blueprintId}>{words(b.title, "World rule")}</option>)}
        </select></label>
        {rules.data ? <PageButtons {...rulePages} next={rules.data.nextCursor} /> : <ReadStatus {...rules} label="Blueprints" />}
        <label class="stack">Sovereignty preset<select name="gravity" value={gravity} onChange={e => setGravity(e.currentTarget.value)}>
          <option value="0">Cold World</option><option value="0.5">Plausible Drama</option><option value="1">Story First</option>
        </select></label>
        {save.error && <p role="alert">{explain(save.error)}</p>}
        <button class="primary" disabled={save.busy}>Create Pack</button>
      </form>}
  </Dialog>;
}

function Modules({ base, http, branch, refresh }: { base: string; http: Http; branch: Branch; refresh(): void }) {
  const pages = usePages();
  const [create, adding] = useState(false);
  const [selection, select] = useState(new Map<string, boolean>());
  const shelf = useRead(signal => http.get<CollectionPage<Pack>>(base + "/branch-modules" +
    query({ limit: 100, cursor: pages.cursor }), signal), [base, pages.cursor]);
  const update = useAction();
  const page = shelf.data && collectionPage(shelf.data);
  const packs = page?.items;
  const enabled = (p: Pack) => selection.get(p.moduleId) ?? p.enabled;
  const pending = packs?.filter(p => p.enabled !== enabled(p)) ?? [];
  function reload() { select(new Map()); refresh(); shelf.refresh(); }
  return <section class="stack workshop-sheet">
    <h3>Branch Modules · {name(branch)}</h3>
    <span class="pill" data-tone="info">Spoiler-Safe — Hidden From Cast Until Perceived</span>
    <p>Each pack changes its collection, tone, rules and sovereignty together on this branch.</p>
    {!packs ? <ReadStatus {...shelf} label="Conversion packs" /> : !packs.length ?
      <p class="empty">Create a pack to try a different tone or set of rules here.</p> :
      <>
        <div class="row">
          <strong>{packs.reduce((sum, p) => sum + (enabled(p) ? p.estimatedTokens : 0), 0)} estimated tokens on this page</strong>
          {[true, false].map(on => <button disabled={update.busy} onClick={() =>
            select(new Map(packs.map(p => [p.moduleId, on])))}>{on ? "Enable all" : "Disable all"}</button>)}
        </div>
        {packs.map(p => <label class="row" key={p.moduleId}>
          <input type="checkbox" checked={enabled(p)} disabled={update.busy} onChange={() =>
            select(new Map(selection).set(p.moduleId, !enabled(p)))} />
          {words(p.label, "Conversion pack")} · {p.estimatedTokens} tokens
        </label>)}
        <button class="primary" disabled={!pending.length || update.busy} onClick={() => void update.run(async () => {
          // Each PATCH is one atomic pack. Bind the next change to the preceding receipt.
          let expectedHeadSeq = branch.headSeq;
          try {
            for (const pack of pending) {
              const next = await http.write<{ headSeq: number }>(base + "/branch-modules/" + enc(pack.moduleId),
                { enabled: enabled(pack), expectedHeadSeq }, undefined, "PATCH");
              expectedHeadSeq = next.headSeq;
            }
          } catch (e) {
            select(new Map()); shelf.refresh(); throw e;
          }
          reload();
        })}>Apply {pending.length} pack changes</button>
      </>}
    {update.error && <p role="alert">{explain(update.error)} <button onClick={reload}>Refresh branch</button></p>}
    <div class="row">
      <button disabled={update.busy} onClick={() => adding(true)}>New Branch Conversion Pack</button>
      {!pending.length && <PageButtons {...pages} next={page?.nextCursor ?? null} />}
    </div>
    {create && <CreatePack base={base} http={http} done={() => { adding(false); reload(); }} close={() => adding(false)} />}
  </section>;
}

function treeRows(branches: Branch[], search: string, folded: Set<string>) {
  const byParent = new Map<string, Branch[]>(), ids = new Set(branches.map(b => b.branchId));
  for (const b of branches) {
    const parent = b.parentBranchId && ids.has(b.parentBranchId) ? b.parentBranchId : "";
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent)!.push(b);
  }
  const rows: { b: Branch; depth: number; more: boolean; parent: number; match: boolean }[] = [];
  function visit(id: string, depth: number, parent: number) {
    for (const b of byParent.get(id) ?? []) {
      const match = (name(b) + " " + (b.chapterMilestone ?? "")).toLowerCase().includes(search);
      const index = rows.length;
      rows.push({ b, depth, more: byParent.has(b.branchId), parent, match });
      if (search || !folded.has(b.branchId)) visit(b.branchId, depth + 1, index);
      if (!match && index + 1 === rows.length) rows.pop();
    }
  }
  visit("", 0, -1);
  return rows;
}

export function StoryTree(scope: StudioScope & { focusId?: string }) {
  const mobile = useMobile();
  const http = useMemo(() => studioRequests(""), [scope.worldId]);
  const path = worldPath(scope) + "/branches";
  const pages = usePages();
  const list = useRead(signal => http.get<CollectionPage<Branch>>(path + query({ limit: 50, cursor: pages.cursor }), signal), [path, pages.cursor]);
  const [search, find] = useState("");
  const [selected, select] = useState(scope.focusId ?? scope.branchId);
  const [folded, fold] = useState(new Set<string>());
  const [modal, show] = useState<"compare" | "fork" | "archive">();
  const [second, choose] = useState(scope.branchId);
  const [notice, report] = useState("");
  const update = useAction();
  if (!list.data) return <ReadStatus {...list} label="Story Tree" />;
  const {items:branches,nextCursor} = collectionPage(list.data);
  const rows = treeRows(branches, search.trim().toLowerCase(), folded);
  const current = branches.find(b => b.branchId === selected) ?? branches[0];
  if (!current) return <div class="empty stack"><p>No branches on this page.</p><PageButtons {...pages} next={nextCursor} /></div>;
  const other = branches.find(b => b.branchId === second && b !== current) ?? branches.find(b => b !== current);
  const base = branchPath(scope, current.branchId);
  function change(body: object) {
    void update.run(async () => {
      await http.write(base, body, undefined, "PATCH");
      show(undefined);
      list.refresh();
    });
  }
  const step = 76;
  const inset = (depth: number) => Math.min(depth * (mobile ? 16 : 30), mobile ? 80 : 240);
  return <section class="stack workshop-page">
    <div class="row">
      <h2>{mobile ? "Branch Ancestry List" : "Story Tree"}</h2>
      <input type="search" value={search} aria-label="Search branches" placeholder="Find a branch"
        onInput={e => find(e.currentTarget.value)} />
      <small>{rows.filter(row => row.match).length} of {branches.length} branches</small>
    </div>
    {notice && <p role="status">{notice}</p>}
    <div class="lineage-layout">
      <div class="stack">
        <div class="family-tree" aria-label={mobile ? "Branch Ancestry List" : "Branch graph"}>
          {!mobile && <svg width="280" height={rows.length * step} aria-hidden="true">
            {rows.map(({ parent, depth }, i) => {
              const x = inset(depth) + 18, y = (i + .5) * step;
              return <g>
                {parent >= 0 && <path d={"M" + (inset(depth - 1) + 18) + " " + ((parent + .5) * step) +
                  " V" + (y - 14) + " Q" + (inset(depth - 1) + 18) + " " + y + " " + x + " " + y} />}
                <circle cx={x} cy={y} r={6} />
              </g>;
            })}
          </svg>}
          {rows.map(({ b, depth, more, match }) => <div key={b.branchId} class="tree-node"
            style={{ paddingInlineStart: inset(depth) + (mobile ? !more || search ? 20 : 0 : 34) + "px", minHeight: step + "px" }}>
            {more && !search && <button aria-label={"Expand or collapse " + name(b)} aria-expanded={!folded.has(b.branchId)}
              onClick={() => {
                const next = new Set(folded);
                if (!next.delete(b.branchId)) next.add(b.branchId);
                fold(next);
              }}>{folded.has(b.branchId) ? "▸" : "▾"}</button>}
            <button class="branch-name" aria-pressed={current === b} data-match={String(match)} onClick={() => select(b.branchId)}>
              <strong>{b.pinned && "★ "}{name(b)}{b.branchId === scope.branchId && " · Current"}</strong>
              <span>{b.disposition === "rehearsal" ? "Rehearsal · " : b.disposition === "archived" ? "Archived · " : ""}
                {b.forkTurnSeq != null ? "Fork " + b.forkTurnSeq + " → " : ""}Turn #{b.headTurnSeq ?? "—"}
                {b.chapterMilestone && " · " + words(b.chapterMilestone, "Chapter")}</span>
            </button>
          </div>)}
          {!rows.length && <p class="empty">No matches. Try a chapter title or clear your search.</p>}
        </div>
        <PageButtons {...pages} next={nextCursor} />
      </div>
      <aside class="stack workshop-sheet">
        <small class="eyebrow">Selected branch</small>
        <h3>{name(current)}</h3>
        <p>Turn #{current.headTurnSeq ?? "—"} {current.chapterMilestone && "· " + words(current.chapterMilestone, "Chapter")}</p>
        {current.disposition === "rehearsal" ? <button onClick={() => scope.onNavigate(
          home(scope, current.parentBranchId!) + "/workshop/rehearsal/" + enc(current.branchId))}>Review Rehearsal</button> :
          <div class="row">
            <button aria-pressed={current.pinned} disabled={update.busy} onClick={() => change({ pinned: !current.pinned })}>
              {current.pinned ? "Unpin Branch" : "Star / Pin Branch"}</button>
            {current.disposition === "live" && <>
              <button onClick={() => scope.onNavigate(home(scope, current.branchId) + "/play")}>Open Branch</button>
              <button onClick={() => show("fork")}>Fork Branch</button>
            </>}
            {current.disposition === "archived" ? <button disabled={update.busy} onClick={() => change({ archived: false })}>
              Restore Branch</button> : current.branchId !== "main" &&
              <button class="danger" onClick={() => show("archive")}>Archive Experiment</button>}
          </div>}
        {other && <>
          <label class="stack">Compare with<select value={other.branchId} onChange={e => choose(e.currentTarget.value)}>
            {branches.filter(b => b !== current).map(b => <option value={b.branchId}>{name(b)}</option>)}
          </select></label>
          <button onClick={() => show("compare")}>Compare Two Branches</button>
        </>}
        {!modal && update.error && <p role="alert">{explain(update.error)}</p>}
      </aside>
    </div>
    {current.disposition === "live" && <Modules base={base} key={base} branch={current} http={http} refresh={list.refresh} />}
    {modal === "compare" && other && <Comparison {...{ path, http }} left={current} right={other} close={() => show(undefined)} />}
    {(modal === "fork" || modal === "archive") && <Dialog busy={update.busy}
      title={(modal === "fork" ? "Fork " : "Archive ") + name(current) + " (" + current.headTurnSeq + " turns)?"}
      close={() => show(undefined)}>
      {update.error && <p role="alert">{explain(update.error)}</p>}
      {modal === "archive" ? <button class="danger" disabled={update.busy} onClick={() => change({ archived: true })}>
        Confirm Archive</button> : <form class="stack" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void update.run(async () => {
          const fork = await http.write<Branch>(path, {
            parentBranchId: current.branchId, label: data.get("label"), forkTurnSeq: Number(data.get("turn")),
          });
          report("Created " + name(fork));
          find(""); fold(new Set()); select(fork.branchId); show(undefined); list.refresh();
        });
      }}>
        <label>Branch name <input name="label" required /></label>
        <label>Fork from turn <input name="turn" required type="number" min={0} max={current.headTurnSeq} value={current.headTurnSeq} /></label>
        <button class="primary" disabled={update.busy}>Create Branch</button>
      </form>}
    </Dialog>}
  </section>;
}

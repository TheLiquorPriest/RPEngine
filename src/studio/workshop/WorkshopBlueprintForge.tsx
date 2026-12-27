// UX-SPEC §§4.3 and 7.4. A single review replaces the workbench until the user
// returns to the draft or finishes with the receipt. Each branch client owns its drafts.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Dialog } from "../components";
import type { Blueprint, BlueprintDraft, ConfigChange, EvolutionPreview, ForgeHost, WorkshopForgeClient } from "./client";
import { BlueprintRoster, BlueprintControls, BlueprintUpdate } from "./BlueprintRoster";
import { beginDraft, BlueprintWorkbench, MountedView, StudioBindingsPreview } from "./BlueprintWorkbench";
import { DryRunSandbox } from "./DryRunSandbox";
import { FrictionSeedPanel } from "./FrictionSeedPanel";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { RuleAmendmentPreview } from "./RuleAmendmentPreview";
import { explain, words } from "./http";
import { PageButtons, ReadStatus, useAction, usePages, useRead, useRevision } from "./state";

const depths = ["Writer", "How this rule works", "View Blueprint Code"] as const;
type Depth = typeof depths[number];
type Review = { draft: BlueprintDraft; preview: EvolutionPreview };
type Upgrade = { state: "pending" } | { state: "done"; message: string } | { state: "failed"; error: unknown };
export interface WorkshopBlueprintForgeProps {
  client: WorkshopForgeClient;
  host: ForgeHost;
  initialBlueprintId?: string;
}

function Writer({ rule, host, instructions, onDraft }: {
  rule: Blueprint; host: ForgeHost; instructions: Map<string, string>; onDraft(draft: BlueprintDraft): void;
}) {
  const [text, write] = useState(() => instructions.get(rule.blueprintId) ?? "");
  const ask = useAction();
  return <form class="stack" onSubmit={e => {
    e.preventDefault();
    if (!text.trim()) return;
    void ask.run(async () => {
      const draft = await host.describeChange(rule, text.trim());
      if (draft.blueprintId !== rule.blueprintId) throw Error("Draft selection changed");
      onDraft(draft);
    });
  }}>
    <h3>Blueprint Architect</h3>
    <div class="forge-ask">
      <label>Describe a change to this rule…
        <textarea rows={2} required value={text} disabled={ask.busy} onInput={e => {
          instructions.set(rule.blueprintId, e.currentTarget.value);
          write(e.currentTarget.value);
        }} />
      </label>
      <button class="primary" disabled={ask.busy || !text.trim()} type="submit">
        {ask.busy ? "Preparing draft…" : "Draft change"}
      </button>
    </div>
    {ask.error && <p role="alert">{explain(ask.error)}</p>}
  </form>;
}

export function WorkshopBlueprintForge(props: WorkshopBlueprintForgeProps) {
  return <BranchForge key={useRevision(props.client)} {...props} />;
}

function BranchForge({ client, host, initialBlueprintId }: WorkshopBlueprintForgeProps) {
  const pages = usePages();
  const list = useRead(signal => client.listBlueprints(pages.cursor, signal), [client, pages.cursor]);
  const [selected, select] = useState(initialBlueprintId);
  // Source bundles can fill the response budget before the last mounted
  // rule. Follow the server's cursors only for an explicit target.
  const [seeking, seek] = useState(initialBlueprintId);
  const looking = seeking && list.data && !list.data.items.some(r => r.blueprintId === seeking);
  useEffect(() => {
    if (!seeking || !list.data) return;
    if (looking && list.data.nextCursor) pages.move(list.data.nextCursor);
    else seek(undefined);
  }, [list.data, seeking]);
  const [roster, toggle] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const resize = () => toggle(desktop.matches);
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
  const [depth, choose] = useState<Depth>("Writer");
  const [notes, showNotes] = useState(false);
  const [review, setReview] = useState<Review>();
  const [saved, store] = useState(new Map<string, Blueprint>());
  function setSaved(value: Blueprint) {
    store(previous => new Map(previous).set(value.blueprintId, value));
  }
  // Keep local rules that don't exist on the server yet when changing pages.
  function clearCache() {
    store(previous => new Map([...previous].filter(([id, item]) => !item.mounted && location.current.editors.has(id))));
  }
  // A roster refresh temporarily unmounts the writer. Keep unsent text with the branch's drafts.
  const instructions = useRef(new Map<string, string>());
  const [editors, setEditors] = useState(new Map<string, ReturnType<typeof beginDraft>>());
  const [pending, setPending] = useState<{ rule: Blueprint; draft: BlueprintDraft }>();
  const [upgrade, setUpgrade] = useState<Upgrade>();
  const upgrading = upgrade?.state === "pending";
  const [updating, setUpdating] = useState(false);
  const [failure, setFailure] = useState<{ id: string; error: unknown }>();
  const saving = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const entries = list.data?.items.map(item => {
    const cached = saved.get(item.blueprintId);
    return cached && (cached.mounted || !item.mounted) ? cached : item;
  });
  if (entries) for (const item of saved.values()) {
    if (!entries.some(row => row.blueprintId === item.blueprintId)) entries.push(item);
  }
  const upgradeCount = list.data?.upgradeAvailableCount ?? 0;
  const hasUpdates = upgradeCount > 0 || entries?.some(entry => entry.mounted && entry.upgradeAvailable === true);
  const find = (id: string) => entries?.find(item => item.blueprintId === id) ?? saved.get(id);
  const rule = selected ? find(selected) : entries?.[0];
  const editor = useMemo(() => rule && depth === "View Blueprint Code"
    ? editors.get(rule.blueprintId) ?? beginDraft(rule) : undefined, [rule, depth, editors]);
  const location = useRef({ notes, rule, depth, editors, review });
  location.current = { notes, rule, depth, editors, review };
  // A settings write can also upgrade a mount. Serialize both paths before caching a response.
  async function save(change: () => Promise<void>) {
    if (saving.current) throw Error("A change is still in progress");
    saving.current = true;
    setUpdating(true);
    setFailure(undefined);
    try {
      await change();
    } finally {
      setUpdating(false);
      saving.current = false;
    }
  }
  function update(id: string, change: ConfigChange) {
    return save(async () => setSaved(await client.updateConfig(id, change)));
  }
  function refreshBlueprints(result?: Upgrade) {
    setUpgrade(result);
    clearCache();
    list.refresh();
  }
  function upgradeBuiltIns() {
    if (saving.current) return;
    void save(async () => {
      setUpgrade({ state: "pending" });
      const { upgraded } = await client.upgradeFirstParty();
      const n = upgraded.length;
      refreshBlueprints({ state: "done", message: n === 0 ? "All built-in systems are up to date." :
        `Upgraded ${n} built-in ${n === 1 ? "system" : "systems"}.` });
    }).catch(error => setUpgrade({ state: "failed", error }));
  }

  function focus() {
    requestAnimationFrame(() => {
      panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: "start" });
    });
  }
  function open(target: Blueprint, next: Depth) {
    seek(undefined);
    select(target.blueprintId);
    choose(next);
    showNotes(false);
    if (window.matchMedia("(max-width: 1023px)").matches) toggle(false);
    focus();
  }
  function install(target: Blueprint, draft: BlueprintDraft) {
    setPending(undefined);
    // A draft requested before an upgrade can arrive after the new roster.
    if (!target.mounted) setSaved(target);
    setEditors(previous => new Map(previous).set(target.blueprintId, beginDraft(draft)));
    open(target, "View Blueprint Code");
    if (target.mounted && !find(target.blueprintId)) {
      pages.reset();
      seek(target.blueprintId);
    }
  }
  function receive(target: Blueprint, draft: BlueprintDraft) {
    const current = location.current;
    if (current.editors.has(target.blueprintId) || current.notes !== notes || current.depth !== depth ||
        current.rule !== rule || current.review) setPending({ rule: target, draft });
    else install(target, draft);
  }
  const actions: FaultActions = {
    rules: entries, updating,
    onPause: fault => update(fault.blueprintId, { hook: { hookOrVerb: fault.hookOrVerb, paused: true } }),
    onOpen(id) {
      const target = find(id);
      if (target) {
        setReview(undefined);
        open(target, "View Blueprint Code");
      } else host.openBlueprint(id);
    },
  };
  const common = { client, host, actions };
  const title = rule && words(rule.title, "World rule");
  return <section class="forge stack" aria-label="Blueprint Forge">
    <div class="forge-heading row">
      {(hasUpdates || upgrading) && <div class="row">
        <button class="primary" type="button" disabled={updating} onClick={upgradeBuiltIns}>
          {upgrading ? "Upgrading built-in systems…" : "Upgrade built-in systems"}
        </button>
      </div>}
      {!review && <>
        <button class="forge-list-toggle" aria-expanded={roster} onClick={() => toggle(value => !value)}>Blueprints</button>
        <button aria-pressed={notes} onClick={() => {
          showNotes(!notes);
          if (!notes) toggle(false);
        }}>Friction notes</button>
      </>}
    </div>
    {upgrade?.state === "done" && <p role="status" data-tone="pos">{upgrade.message}</p>}
    {upgrade?.state === "failed" && <div class="stack">
      <ForgeError actions={actions} error={upgrade.error} />
      <div class="row"><button disabled={updating} onClick={() => refreshBlueprints()}>Verify Status</button></div>
    </div>}
    {(notes || review) && !!list.error && <ReadStatus {...list} label="Blueprints" />}
    {pending && !review && <Dialog title={"Open the new draft for " + words(pending.rule.title, "this rule") + "?"}
      close={() => setPending(undefined)}>
      {editors.has(pending.rule.blueprintId) && <p>Your current edits to this rule will be replaced by the new draft.</p>}
      <div class="row">
        <button onClick={() => setPending(undefined)}>Cancel</button>
        {editors.has(pending.rule.blueprintId) ?
          <button class="danger" onClick={() => install(pending.rule, pending.draft)}>Replace draft</button> :
          <button class="primary" onClick={() => install(pending.rule, pending.draft)}>Open draft</button>}
      </div>
    </Dialog>}
    <div class="forge-layout" data-roster={String(!review && roster)}>
      {!review && <aside class="stack forge-library">
        <div class="row"><h3>Blueprints</h3>
          <button class="ghost" disabled={updating} onClick={() => refreshBlueprints()}>Refresh</button>
        </div>
        {!seeking && entries && <BlueprintRoster rules={entries} selected={notes ? undefined : rule?.blueprintId}
          onSelect={item => open(item, "Writer")} />}
        {!seeking && list.data && <PageButtons previous={pages.previous} next={list.data.nextCursor}
          move={cursor => { clearCache(); select(undefined); choose("Writer"); pages.move(cursor); }} />}
      </aside>}
      <section class="stack forge-content" tabIndex={-1} ref={panel}>
        {review ? <RuleAmendmentPreview {...review} client={client} actions={actions} installed={rule}
          onChange={() => {
            store(previous => {
              const next = new Map(previous);
              next.delete(review.draft.blueprintId);
              return next;
            });
            pages.reset();
            seek(review.draft.blueprintId);
            list.refresh();
          }}
          onBack={() => { setReview(undefined); focus(); }} onDone={removed => {
            setEditors(previous => {
              const next = new Map(previous);
              next.delete(review.draft.blueprintId);
              return next;
            });
            if (removed || (!rule && !seeking)) select(undefined);
            setReview(undefined);
            choose("Writer");
            focus();
          }} /> :
          notes ? <FrictionSeedPanel client={client} onDraft={({ rule, draft }) => receive(rule, draft)} /> :
          !list.data || seeking ? <ReadStatus {...list} label="Blueprints" /> :
          !rule && selected ? <div class="empty stack"><p>This rule is unavailable on this page.</p>
            <button onClick={() => { select(undefined); toggle(true); }}>Browse blueprints</button>
          </div> :
          !rule ? <div class="empty stack"><h3>No rules here yet</h3>
            <p>Turn a note from play into a rule for this world.</p>
            <button onClick={() => showNotes(true)}>Review friction notes</button>
          </div> :
          <>
            <div class="row forge-name"><h2>{title}</h2>
              <span class="pill">v{words(rule.semver, "Unknown")}</span>
              <BlueprintUpdate rule={rule} />
              <small>{rule.mounted ? rule.granularity === "off" ? "Off" : "Active" : "Available"}</small>
            </div>
            <p class="forge-summary">{words(rule.summary, "Review how this rule shapes play.")}</p>
            <nav class="forge-depth row" aria-label="Rule detail">
              {depths.map(name => <button aria-pressed={name === depth} onClick={() => choose(name)}>{name}</button>)}
            </nav>
            {depth === "Writer" ? <>
              <Writer key={rule.blueprintId} rule={rule} host={host} instructions={instructions.current}
                onDraft={draft => receive(rule, draft)} />
              <MountedView key={rule.blueprintId} rule={rule} {...common} />
            </> : depth === "How this rule works" ? <>
              <details open class="forge-settings"><summary>Rule settings and approvals</summary>
                <BlueprintControls rule={rule} key={rule.blueprintId} busy={updating} onUpdate={change =>
                  update(rule.blueprintId, change).catch(error => setFailure({ id: rule.blueprintId, error }))} />
              </details>
              {failure?.id === rule.blueprintId && <ForgeError actions={actions} error={failure.error} />}
              <StudioBindingsPreview draft={rule} />
              <DryRunSandbox rule={rule} client={client} key={rule.blueprintId} actions={actions} />
            </> : editor && <BlueprintWorkbench key={rule.blueprintId} rule={rule} {...common}
              editor={editor}
              edit={next => setEditors(previous => new Map(previous).set(rule.blueprintId, next))}
              onReview={(draft, preview) => { setReview({ draft, preview }); focus(); }} />}
          </>}
      </section>
    </div>
  </section>;
}

// UX-SPEC §§4.3 and 7.5. A single review replaces the workbench until the user
// returns to the draft or finishes with the receipt. Each branch client owns its drafts.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Dialog } from "../components";
import type { Blueprint, BlueprintDraft, ConfigChange, EvolutionPreview, ForgeHost, WorkshopForgeClient } from "./client";
import { BlueprintRoster, BlueprintControls } from "./BlueprintRoster";
import { beginDraft, BlueprintWorkbench, MountedView } from "./BlueprintWorkbench";
import { DryRunSandbox } from "./DryRunSandbox";
import { FrictionSeedPanel } from "./FrictionSeedPanel";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { RuleAmendmentPreview } from "./RuleAmendmentPreview";
import { explain, words } from "./http";
import { PageButtons, ReadStatus, useAction, usePages, useRead, useRevision } from "./state";

const depths = ["Writer", "How this rule works", "View Blueprint Code"] as const;
type Depth = typeof depths[number];
type Review = { draft: BlueprintDraft; preview: EvolutionPreview };
export interface WorkshopBlueprintForgeProps {
  client: WorkshopForgeClient;
  host: ForgeHost;
  initialBlueprintId?: string;
}

function Writer({ rule, host, onDraft }: {
  rule: Blueprint; host: ForgeHost; onDraft(draft: BlueprintDraft): void;
}) {
  const [text, write] = useState("");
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
    <div class="forge-ask">
      <label>Describe a change to this rule…
        <textarea rows={2} required value={text} disabled={ask.busy} onInput={e => write(e.currentTarget.value)} />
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
  function setSaved(value?: Blueprint) {
    store(previous => value ? new Map(previous).set(value.blueprintId, value) : new Map());
  }
  const [editors, setEditors] = useState(new Map<string, ReturnType<typeof beginDraft>>());
  const [pending, setPending] = useState<{ rule: Blueprint; draft: BlueprintDraft }>();
  const [updating, setUpdating] = useState(false);
  const [failure, setFailure] = useState<{ id: string; error: unknown }>();
  const saving = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const entries = list.data?.items.map(item => saved.get(item.blueprintId) ?? item);
  const find = (id: string) => saved.get(id) ?? entries?.find(item => item.blueprintId === id);
  const rule = selected ? find(selected) : entries?.[0];
  const editor = useMemo(() => rule && depth === "View Blueprint Code"
    ? editors.get(rule.blueprintId) ?? beginDraft(rule) : undefined, [rule, depth, editors]);
  const location = useRef({ notes, rule, depth, editors, review });
  location.current = { notes, rule, depth, editors, review };
  async function update(id: string, change: ConfigChange) {
    if (saving.current) throw Error("A change is still in progress");
    saving.current = true;
    setUpdating(true);
    setFailure(undefined);
    try {
      setSaved(await client.updateConfig(id, change));
    } finally {
      setUpdating(false);
      saving.current = false;
    }
  }

  function focus() {
    requestAnimationFrame(() => panel.current?.focus());
  }
  function open(target: Blueprint, next: Depth) {
    select(target.blueprintId);
    choose(next);
    showNotes(false);
    if (window.matchMedia("(max-width: 1023px)").matches) toggle(false);
    focus();
  }
  function install(target: Blueprint, draft: BlueprintDraft) {
    setPending(undefined);
    setSaved(target);
    setEditors(previous => new Map(previous).set(target.blueprintId, beginDraft(draft)));
    open(target, "View Blueprint Code");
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
      <div><small class="eyebrow">World Workshop</small><h2>Blueprint Forge</h2></div>
      {!review && <>
        <button class="forge-list-toggle" aria-expanded={roster} onClick={() => toggle(value => !value)}>Blueprints</button>
        <button aria-pressed={notes} onClick={() => {
          showNotes(!notes);
          if (!notes) toggle(false);
        }}>Friction notes</button>
      </>}
    </div>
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
          <button class="ghost" disabled={updating} onClick={() => { setSaved(undefined); list.refresh(); }}>Refresh</button>
        </div>
        {entries && <BlueprintRoster rules={entries} selected={notes ? undefined : rule?.blueprintId}
          onSelect={item => open(item, "Writer")} />}
        {list.data && <PageButtons previous={pages.previous} next={list.data.nextCursor}
          move={cursor => { setSaved(undefined); select(undefined); choose("Writer"); pages.move(cursor); }} />}
      </aside>}
      <section class="stack forge-content" tabIndex={-1} ref={panel}>
        {review ? <RuleAmendmentPreview {...review} client={client} actions={actions}
          onBack={() => { setReview(undefined); focus(); }} onDone={() => {
            setEditors(previous => {
              const next = new Map(previous);
              next.delete(review.draft.blueprintId);
              return next;
            });
            setSaved(undefined);
            setReview(undefined);
            choose("Writer");
            list.refresh();
            focus();
          }} /> :
          notes ? <FrictionSeedPanel client={client} onDraft={({ rule, draft }) => receive(rule, draft)} /> :
          !list.data ? <ReadStatus {...list} label="Blueprints" /> :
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
              <small>{rule.mounted ? "Mounted" : "Available"}</small>
            </div>
            <p class="forge-summary">{words(rule.summary, "Review how this rule shapes play.")}</p>
            <nav class="forge-depth row" aria-label="Rule detail">
              {depths.map(name => <button aria-pressed={name === depth} onClick={() => choose(name)}>{name}</button>)}
            </nav>
            {depth === "Writer" ? <>
              <Writer key={rule.blueprintId} rule={rule} host={host} onDraft={draft => receive(rule, draft)} />
              <MountedView key={rule.blueprintId} rule={rule} {...common} />
            </> : depth === "How this rule works" ? <>
              <BlueprintControls rule={rule} key={rule.blueprintId} busy={updating} onUpdate={change =>
                update(rule.blueprintId, change).catch(error => setFailure({ id: rule.blueprintId, error }))} />
              {failure?.id === rule.blueprintId && <ForgeError actions={actions} error={failure.error} />}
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

// UX §7.5, API chs. 2–3, CORE §10.2. A take is a server fork. Only
// explicitly selected world truths and horizons can leave the discovery dialog.
import { useMemo, useState } from "preact/hooks";
import { Dialog } from "../components";
import { branchPath, enc, home, query, worldPath, type StudioScope } from "../wiki/reader";
import { collectionPage, StudioError, type CollectionPage, studioRequests, explain, words } from "./http";
import { usePages, PageButtons, ReadStatus, useAction, useRead } from "./state";
import { useUnsavedChanges } from "../shell/SheetStack";
import { type EntityChoice } from "../system/controls";
import { DeltaStrip, useMobile, type Branch, type BranchDiff } from "./StoryTree";

type Chronicle = { headSeq: number; headTurnSeq?: number; asOfTurnSeq?: number; items: { turnSeq: number; beats: { proseLiteral: string }[] }[] };
type Settlement = "promote" | "keep-discoveries" | "discard";
const verbs = {
  promote: "Promote Take to Canon",
  "keep-discoveries": "Keep Discoveries, Discard Take",
  discard: "Discard Rehearsal",
};
const buckets = ["World & Character Truths", "Story Horizons"];

const distance = (n: number) => n + (n === 1 ? " turn" : " turns") + " since the fork";
const latest = (c:Chronicle) => c.headTurnSeq ?? c.asOfTurnSeq ?? c.items[0]?.turnSeq ?? 0;
const headConflict = (error:unknown) => error instanceof StudioError && error.error.code==="head_seq_conflict";
const readParent = (http:ReturnType<typeof studioRequests>,scope:StudioScope) =>
  http.get<Chronicle>(branchPath(scope)+"/chronicle?limit=1");

function SettlementDialog({ take, action, finish, close, scope, http, parent, compare }: {
  scope:StudioScope; http:ReturnType<typeof studioRequests>;
  parent:Chronicle; compare():void;
  take: Branch; action: Settlement; finish(data: object): Promise<void>; close(): void;
}) {
  const [checked, check] = useState([true, true]);
  const [notes, edit] = useState(["", ""]);
  const [promote,include]=useState<EntityChoice[]>([]);
  const [index,review]=useState(0);
  const keep = action === "keep-discoveries";
  const save = useAction();
  useUnsavedChanges(false,save.busy);
  const [expectedParentHeadSeq,updateHead]=useState<number|null>(parent.headSeq);
  const [diverged,blockPromotion]=useState(false);
  const stale=action!=="discard" && (expectedParentHeadSeq===null || headConflict(save.error));
  const entries = notes.map((text, i) => checked[i] ? text.split("\n").map(s => s.trim()).filter(Boolean) : []);
  function confirm() {
    return save.run(async ()=>{
      if (action==="discard") return finish({});
      let head=expectedParentHeadSeq;
      if (head===null || stale) {
        updateHead(null);
        const fresh=await readParent(http,scope);
        head=fresh.headSeq;
        updateHead(head);
        // Promotion can only replace the exact parent revision at the fork.
        if (!keep && head!==(take.forkStateSeq ?? parent.headSeq)) {
          blockPromotion(true);
          return;
        }
      }
      await finish({expectedParentHeadSeq:head,...keep && {
        promoteReferencedEntityIds:promote.map(p=>p.entityId),
        layer1Truths: entries[0].map(text => ({ title: text.slice(0, 512), text })),
        layer4Horizons: entries[1].map(text => ({ title: text.slice(0, 512), text })),
      }});
    });
  }
  const conflict=save.error instanceof StudioError && save.error.error.code==="referential_closure_conflict";
  const details=conflict && save.error instanceof StudioError ? save.error.error.details as {unresolved?:string[]} : undefined;
  const links=details?.unresolved ?? [];
  const entities=links.filter(link=>link.startsWith("entity:")).map(link=>link.substring(7));
  const position=Math.min(index,entities.length-1);
  const target=entities[position];
  const record=useRead(signal=>target ? http.get<{displayName:string;kind:string}>(
    branchPath(scope,take.branchId)+"/entities/"+enc(target)+"/quick-inspector",signal) : Promise.resolve(undefined),
    [http,target,take.branchId]);
  return <Dialog title={conflict?"Resolve discovery links":verbs[action]} busy={save.busy} close={diverged ? compare : close}>
    {conflict && <div class="rehearsal-info stack" role="alert">
      <strong>The parent story is missing records these discoveries refer to.</strong>
      <p>Nothing was moved. Your rehearsal and notes are intact. Revise the references below or include the missing records.</p>
      {!!entities.length && <>
        <div class="row">
          <button disabled={position<=0} onClick={()=>review(position-1)}>Previous record</button>
          <span>Record {position+1} of {entities.length}</span>
          <button disabled={position+1>=entities.length} onClick={()=>review(position+1)}>Next record</button>
        </div>
        {record.data ? <div class="row">
          <strong>{words(record.data.displayName,"Referenced record")}</strong>
          <button disabled={promote.some(item=>item.entityId===target)} onClick={()=>include([...promote,{
            entityId:target,canonicalName:record.data!.displayName,kind:record.data!.kind,
          }])}>Include this record in canon</button>
        </div> : <ReadStatus {...record} label="Referenced record"/>}
      </>}
      {links.some(link=>link.startsWith("wiki:")) && <p>Revise the wiki links to name articles in the parent story.</p>}
      {links.some(link=>link.startsWith("relation:")) && <p>Describe the relationship in words or remove its link.</p>}
    </div>}
    {promote.map(item=><div class="row" key={item.entityId}>
      Include in canon · {words(item.canonicalName,"Referenced record")}
      <button disabled={save.busy} onClick={()=>include(promote.filter(p=>p!==item))}>Remove</button>
    </div>)}
    <p>{words(take.label, "Rehearsal")} · {distance(take.headTurnSeq - (take.forkTurnSeq ?? 0))}</p>
    {keep ? <>
      <p>Write one discovery per line. Only the checked groups will carry over.</p>
      {buckets.map((title, i) => <section class="stack" key={title}>
        <label class="row"><input type="checkbox" disabled={save.busy} checked={checked[i]} onChange={() =>
          check(checked.map((on, j) => i === j ? !on : on))} />{title}</label>
        <textarea aria-label={title} rows={3} value={notes[i]} disabled={save.busy || !checked[i]} onInput={e => {
          const value = e.currentTarget.value;
          edit(notes.map((text, j) => i === j ? value : text));
        }} />
      </section>)}
      <p class="rehearsal-info">This will erase the rehearsal’s events and character memories.</p>
    </> : <p>{action === "discard" ? "Discard the take and its discoveries permanently?" :
      "Make the events and memories of Take B part of the parent story?"}</p>}
    {diverged ? <p role="alert">The parent has changed since the fork. Both takes are intact.
      Compare them again or keep selected discoveries without replacing the parent story.</p> :
      stale && <p role="alert">{keep ? "The parent changed. Your notes and selections are intact. Refresh to save them against the latest parent." :
        "Promotion stopped because the story changed. We’ll check the parent again and promote only if it still matches the fork."}</p>}
    {save.error && !conflict && !(stale && headConflict(save.error)) && <p role="alert">{explain(save.error)}</p>}
    <div class="row">{!diverged && <button class="sheet-cancel" disabled={save.busy} onClick={close}>Cancel</button>}
      {diverged ? <button class="primary" onClick={compare}>Refresh comparison</button> :
        <button class="primary" disabled={save.busy || keep && !entries.some(group => group.length)}
          onClick={confirm}>{save.busy ? "Working…" : stale ? "Refresh parent & retry" :
            "Confirm "+(keep ? "Discoveries" : verbs[action])}</button>}
    </div>
  </Dialog>;
}

export function ShowerRehearsalStage(scope: StudioScope & { focusId?: string }) {
  const http = useMemo(() => studioRequests(""), [scope.worldId, scope.branchId]);
  const path = branchPath(scope) + "/rehearsals";
  const route = home(scope) + "/workshop/rehearsal";
  const id = scope.focusId;
  const [choice, show] = useState<Settlement>();
  const [notice, report] = useState("");
  const [pane, switchTo] = useState(1);
  const mobile = useMobile();
  const start = useAction();
  const pages = usePages();
  const [draft,mark]=useState(false);
  const [name,rename]=useState("");
  const [turn,chooseTurn]=useState<string>();
  const [updated,updateParent]=useState<Chronicle>();
  const [drift,flag]=useState(false);
  useUnsavedChanges(draft,start.busy);
  const takePath = path + "/" + enc(id ?? "");
  const read = useRead(async signal => {
    const chronicle = (branch: string) => http.get<Chronicle>(branchPath(scope, branch) + "/chronicle?limit=1", signal);
    const [parent, branches, take, diff] = await Promise.all([
      chronicle(scope.branchId), http.get<CollectionPage<Branch>>(worldPath(scope) + "/branches"+query({limit:50,cursor:pages.cursor}), signal),
      id && chronicle(id), id && http.get<BranchDiff>(takePath + "/diff", signal),
    ]);
    return { parent, branches, take, diff };
  }, [http, id, pages.cursor]);
  if (!read.data) return <ReadStatus {...read} label="Rehearsals" />;
  const { parent, branches, take, diff } = read.data;
  const {items,nextCursor} = collectionPage(branches);
  const navigation = <PageButtons {...pages} next={nextCursor}/>;
  const basis=updated ?? parent;
  const headTurnSeq = latest(basis);
  const stale=drift || headConflict(start.error);
  const open = items.filter(b => b.parentBranchId === scope.branchId && b.disposition === "rehearsal");
  const active = open.find(b => b.branchId === id);
  function navigate(next?: string) {
    scope.onNavigate(route + (next ? "/" + enc(next) : ""));
  }
  if (!id) return <section class="stack workshop-page" data-draft-owner>
    <h2>Shower Rehearsals</h2>
    {notice && <p role="status">{notice}</p>}
    <form class="stack workshop-sheet" onInput={()=>mark(true)} onSubmit={e => {
      e.preventDefault();
      const forkTurnSeq=Number(turn ?? headTurnSeq);
      void start.run(async () => {
        chooseTurn(String(forkTurnSeq));
        if (stale) flag(true);
        const fresh=await readParent(http,scope);
        if (!stale && fresh.headSeq!==basis.headSeq) {
          flag(true);
          return;
        }
        updateParent(fresh);
        flag(false);
        if (forkTurnSeq>latest(fresh)) return;
        // The creation route accepts a turn and label. Check drift before
        // submitting and keep the user's chosen turn through an explicit retry.
        const child = await http.write<{ rehearsalId: string }>(path, {
          forkTurnSeq,label:name.trim() || undefined,
        });
        mark(false);
        navigate(child.rehearsalId);
      });
    }}>
      <p class="rehearsal-info">Pre-flight · One private take, no changes to canon. Only new scenes add work.</p>
      <div class="row">
        <label>Fork from turn <input name="turn" type="number" min={0} max={headTurnSeq} value={turn ?? headTurnSeq}
          onInput={e=>chooseTurn(e.currentTarget.value)} disabled={start.busy} required /></label>
        <input name="label" aria-label="Rehearsal name" placeholder="Name this rehearsal" value={name}
          onInput={e=>rename(e.currentTarget.value)} disabled={start.busy}/>
        <button class="primary" disabled={start.busy}>{start.busy ? "Starting…" : stale ? "Refresh parent & retry" : "Start Rehearsal"}</button>
      </div>
      {stale && <p role="alert">The parent story changed. Refresh to retry with the same turn and name.</p>}
      {turn!=null && Number(turn)>headTurnSeq && <p role="alert">Choose an available turn through Turn #{headTurnSeq}.</p>}
      {start.error && !headConflict(start.error) && <p role="alert">{explain(start.error)}</p>}
    </form>
    {open.length > 0 && <h3>Return to a take</h3>}
    {open.map(b => <button onClick={() => navigate(b.branchId)}>{words(b.label, "Take")} · Forked at Turn #{b.forkTurnSeq}</button>)}
    {navigation}
  </section>;
  if (!active || !diff || !take) return <section class="empty stack">
    This take isn’t on this page. {navigation}<button onClick={() => navigate()}>Browse rehearsals</button>
  </section>;
  const fork = active.forkTurnSeq!;
  const unchanged = active.forkStateSeq != null ? parent.headSeq === active.forkStateSeq : headTurnSeq === active.forkTurnSeq;
  const takeTurn = active.headTurnSeq ?? latest(take);
  const labels = ["Take A", "Take B", "Differences"];
  return <section class="stack rehearsal-stage">
    <div class="rehearsal-ribbon" data-tone="info">Rehearsal Stage · Forked from Turn #{fork.toLocaleString("en-US")} · Canon Untouched</div>
    <div class="row"><h2>{words(active.label, "Rehearsal")}</h2>
      <button onClick={() => scope.onNavigate(home(scope, id) + "/play")}>Play Take B</button>
      <button onClick={read.refresh}>Refresh</button>
    </div>
    <small>Scope · One private branch · {distance(takeTurn - fork)}</small>
    {mobile && <div class="row segments">{labels.map((label, i) =>
      <button aria-pressed={pane === i} onClick={() => switchTo(i)}>{label}</button>)}</div>}
    {(!mobile || pane === 2) && <DeltaStrip diff={diff} />}
    <div class="split">{[parent, take].map((side, i) => (!mobile || i === pane) &&
      <article class="stack workshop-sheet"><h3>{labels[i]} · Turn #{i ? takeTurn : headTurnSeq}</h3>
        {side.items[0]?.beats.length ? side.items[0].beats.map(b => <p class="take-prose">
          {words(b.proseLiteral, "Open the story to read this passage.")}</p>) :
          <p>No scene has been played here. {i ? "Play Take B to explore a different outcome." : "This story is at its opening."}</p>}
      </article>)}</div>
    {!unchanged && <p class="rehearsal-info">The parent story moved on. Keep discoveries to preserve its events.</p>}
    <div class="row">{(Object.keys(verbs) as Settlement[]).map(action =>
      <button class={action === "promote" ? "primary" : ""}
        disabled={action === "promote" && !unchanged} onClick={() => show(action)}>{verbs[action]}</button>)}</div>
    {choice && (choice!=="promote" || unchanged) && <SettlementDialog {...{scope,http,parent}} take={{...active,headTurnSeq:takeTurn}} action={choice}
      close={() => show(undefined)} compare={()=>{show(undefined);read.refresh();}} finish={async payload => {
      await http.write(takePath + "/" + choice, payload);
      report(choice === "promote" ? "Take promoted to canon." :
        choice === "discard" ? "Rehearsal discarded." : "Discoveries saved. The rehearsal was discarded.");
      show(undefined); navigate();
    }} />}
  </section>;
}

// UX §7.5, API chs. 2–3, CORE §10.2. A take is a server fork. Only
// explicitly selected world truths and horizons can leave the discovery dialog.
import { useMemo, useState } from "preact/hooks";
import { Dialog } from "../components";
import { branchPath, enc, home, query, worldPath, type StudioScope } from "../wiki/reader";
import { collectionPage, type CollectionPage, studioRequests, explain, words } from "./http";
import { usePages, PageButtons, ReadStatus, useAction, useRead } from "./state";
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

function SettlementDialog({ take, action, finish, close }: {
  take: Branch; action: Settlement; finish(data: object): Promise<void>; close(): void;
}) {
  const [checked, check] = useState([true, true]);
  const [notes, edit] = useState(["", ""]);
  const keep = action === "keep-discoveries";
  const save = useAction();
  const entries = notes.map((text, i) => checked[i] ? text.split("\n").map(s => s.trim()).filter(Boolean) : []);
  return <Dialog title={verbs[action]} busy={save.busy} close={close}>
    <p>{words(take.label, "Rehearsal")} · {distance(take.headTurnSeq - (take.forkTurnSeq ?? 0))}</p>
    {keep ? <>
      <p>Write one discovery per line. Only the checked groups will carry over.</p>
      {buckets.map((title, i) => <section class="stack" key={title}>
        <label class="row"><input type="checkbox" checked={checked[i]} onChange={() =>
          check(checked.map((on, j) => i === j ? !on : on))} />{title}</label>
        <textarea aria-label={title} rows={3} value={notes[i]} disabled={!checked[i]} onInput={e => {
          const value = e.currentTarget.value;
          edit(notes.map((text, j) => i === j ? value : text));
        }} />
      </section>)}
      <p data-tone="neg">This will erase the rehearsal’s events and character memories.</p>
    </> : <p>{action === "discard" ? "Discard the take and its discoveries permanently?" :
      "Make the events and memories of Take B part of the parent story?"}</p>}
    {save.error && <p role="alert">{explain(save.error)}</p>}
    <div class="row"><button disabled={save.busy} onClick={close}>Cancel</button>
      <button class="danger" disabled={save.busy || keep && !entries.some(group => group.length)}
        onClick={() => void save.run(() => finish(keep ? {
          layer1Truths: entries[0].map(text => ({ title: text.slice(0, 512), text })),
          layer4Horizons: entries[1].map(text => ({ title: text.slice(0, 512), text })),
        } : {}))}>Confirm {keep ? "Discoveries" : verbs[action]}</button>
    </div>
  </Dialog>;
}

export function ShowerRehearsalStage(scope: StudioScope & { focusId?: string }) {
  const http = useMemo(() => studioRequests(""), [scope.worldId, scope.branchId]);
  const path = branchPath(scope) + "/rehearsals";
  const route = home(scope) + "/workshop/rehearsal";
  const [id, select] = useState(scope.focusId);
  const [choice, show] = useState<Settlement>();
  const [notice, report] = useState("");
  const [pane, switchTo] = useState(1);
  const mobile = useMobile();
  const start = useAction();
  const pages = usePages();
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
  const latest = (c:Chronicle) => c.headTurnSeq ?? c.asOfTurnSeq ?? c.items[0]?.turnSeq ?? 0;
  const headTurnSeq = items.find(b=>b.branchId===scope.branchId)?.headTurnSeq ?? latest(parent);
  const open = items.filter(b => b.parentBranchId === scope.branchId && b.disposition === "rehearsal");
  const active = open.find(b => b.branchId === id);
  function navigate(next?: string) {
    select(next);
    scope.onNavigate(route + (next ? "/" + enc(next) : ""));
  }
  if (!id) return <section class="stack workshop-page">
    <h2>Shower Rehearsals</h2>
    {notice && <p role="status">{notice}</p>}
    <form class="stack workshop-sheet" onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void start.run(async () => {
        const child = await http.write<{ rehearsalId: string }>(path, {
          forkTurnSeq: Number(form.get("turn")), label: String(form.get("label")).trim() || undefined,
        });
        navigate(child.rehearsalId);
      });
    }}>
      <p>Pre-flight · One private take, no changes to canon. Only new scenes add work.</p>
      <div class="row">
        <label>Fork from turn <input name="turn" type="number" min={0} max={headTurnSeq} value={headTurnSeq} required /></label>
        <input name="label" aria-label="Rehearsal name" placeholder="Name this rehearsal" />
        <button class="primary" disabled={start.busy}>Start Rehearsal</button>
      </div>
      {start.error && <p role="alert">{explain(start.error)}</p>}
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
    <div class="rehearsal-ribbon">Rehearsal Stage · Forked from Turn #{fork.toLocaleString("en-US")} · Canon Untouched</div>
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
    {!unchanged && <p data-tone="warn">The parent story moved on. Keep discoveries to preserve its events.</p>}
    <div class="row">{(Object.keys(verbs) as Settlement[]).map(action =>
      <button class={action === "discard" ? "danger" : action === "promote" ? "primary" : ""}
        disabled={action === "promote" && !unchanged} onClick={() => show(action)}>{verbs[action]}</button>)}</div>
    {choice && (choice!=="promote" || unchanged) && <SettlementDialog take={{...active,headTurnSeq:takeTurn}} action={choice} close={() => show(undefined)} finish={async payload => {
      const body = choice === "discard" ? payload : { ...payload, expectedParentHeadSeq: parent.headSeq };
      await http.write(takePath + "/" + choice, body);
      report(choice === "promote" ? "Take promoted to canon." :
        choice === "discard" ? "Rehearsal discarded." : "Discoveries saved. The rehearsal was discarded.");
      show(undefined); navigate();
    }} />}
  </section>;
}

// UX §§1.3, 7.5, 9.15 and 10. One persistent header and branch-bound Workshop clients.
import { useEffect, useMemo, useState } from "preact/hooks";
import { ShowcaseApp } from "../showcase/ShowcaseApp";
import "../workshop/workshop.css";
import { createHttpUpgradeClient, UpgradeCard, type BookSelection } from "../upgrade";
import { ReadStatus, useRead } from "../workshop/state";
import { SignInRequired, studioRequests, words } from "../workshop/http";

import "./shell.css";

const route=()=>location.hash.split("?")[0];
const enc=encodeURIComponent;
const forgePath=(w:string,b:string)=>"#/w/"+enc(w)+"/b/"+enc(b)+"/workshop/blueprints";
type World = { worldId: string; title: string };
type Branch = { label: string; branchId: string; parentBranchId?: string | null; disposition: string };
function Forge(props:{w:string;b:string;bpId?:string}) {
  const [page,set]=useState<typeof import("./forge").Forge>();
  const [failed,fail]=useState(false);
  useEffect(()=>{
    void import("./forge").then(m=>set(()=>m.Forge),()=>fail(true));
  },[]);
  const Editor=page;
  return Editor ? <Editor {...props} /> : failed ? <p role="alert">Couldn’t open the Workshop. Reload to try again.</p>
    : <ReadStatus label="Workshop" refresh={()=>location.reload()} />;
}
function Upgrade() {
  const [status,set]=useState<string>();
  const [destinations, offer] = useState<World[]>([]);
  const [selection,attach]=useState<BookSelection>();
  const [targets,list]=useState<{worldId:string;title:string}[]>([]);
  const [books,select]=useState<BookSelection["books"]>([]);
  const [message,warn]=useState("");
  async function choose(files:FileList) {
    warn("");
    try {
      const available=await studioRequests("").get<typeof targets>("/worlds");
      if (!available.length) return warn("Create a world before importing a book.");
      const books:BookSelection["books"][number][]=[];
      for (const file of files) {
        const raw=JSON.parse(await file.text());
        for (const data of Array.isArray(raw) ? raw : [raw?.world_book ?? raw]) {
          if (!data?.entries || typeof data.entries!=="object" || !(data.id!=null || data.name)) throw Error();
          const id=String(data.id ?? data.name);
          if (books.some(b=>b.id===id)) return warn("Choose books with distinct names or identifiers.");
          books.push({id,title:String(data.name ?? data.title ?? file.name),data});
        }
      }
      if (!books.length) throw Error();
      select(books);
      list(available);
    } catch {warn("Couldn’t open these books. Check the files and your connection.");}
  }
  const client=useMemo(()=>{
    const http=createHttpUpgradeClient("",selection);
    return {...http,async getReport(signal?:AbortSignal) {
      const report=await http.getReport(signal);
      if ("status" in report && report.status==="not_run") {
        set("There’s no previous database to review yet.");
        throw Error("No upgrade report");
      }
      if (!selection && report.lorebooks.length) {
        const worlds = await studioRequests("").get<World[]>("/worlds", signal);
        if (!signal?.aborted) offer(worlds);
      }
      return report;
    }};
  },[selection]);
  if (status) return <article class="upgrade-card stack"><h2>Upgrade</h2><p>{status}</p></article>;
  return <>
    <UpgradeCard key={selection?.worldId ?? ""} client={client} destinations={selection ? undefined : destinations} />
    <section class="upgrade-card stack">
      <h3>World books</h3>
      {selection ? <p>Selected world · {words(targets.find(t=>t.worldId===selection.worldId)!.title,"Untitled world")}</p> :
        <label class="stack">Attach exported world books
          <input type="file" accept=".json,application/json" multiple onChange={e=>{
            const files=e.currentTarget.files;
            if (files?.length) void choose(files);
          }} />
        </label>}
      {message && <p role="alert">{message}</p>}
      {!selection && !!books.length && <label class="stack">Choose the world to receive these books
        <select value="" onChange={e=>attach({worldId:e.currentTarget.value,books})}>
          <option value="" disabled>Choose a world</option>
          {targets.map(t=><option value={t.worldId}>{words(t.title,"Untitled world")}</option>)}
        </select>
      </label>}
      {selection && <button onClick={()=>{attach(undefined);select([]);}}>Change selection</button>}
    </section>
  </>;
}
function SignIn({done}:{done:()=>void}) {
  const [error,set]=useState("");
  return <form class="upgrade-card stack" onSubmit={async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    try {
      const result=await fetch("/api/v1/auth/signin",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({key:new FormData(form).get("key")})});
      if (result.ok) { form.reset(); done(); return; }
      if (result.status === 401 || result.status === 403) return set("Check your owner key and try again.");
    } catch { /* Keep the form available for retry. */ }
    set("Couldn’t reach Studio. Check your connection and try again.");
  }}>
    <h2>Sign in to Studio</h2>
    <label>Owner key <input required type="password" name="key" autoComplete="current-password" /></label>
    <button class="primary">Sign in</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function chooseBranch(w: string, b: string) {
  location.hash = forgePath(w, b) + "?" + (location.hash.split("?")[1] ?? "");
}

function PrimaryBranch({ world, back }: { world: World; back(): void }) {
  const branches = useRead(signal => studioRequests("").get<Branch[]>(
    "/worlds/" + enc(world.worldId) + "/branches", signal), [world.worldId]);
  const live = branches.data?.filter(row => row.disposition === "live");
  const roots = live?.filter(row => !row.parentBranchId);
  const primary = roots?.length === 1 ? roots[0].branchId : undefined;
  useEffect(() => {
    if (primary) chooseBranch(world.worldId, primary);
  }, [world.worldId, primary]);
  if (!live || primary) return <ReadStatus label="Branches" {...branches} />;
  return <>
    <h2>{words(world.title, "Story branches")}</h2>
    {live.length ? live.map(b => <button onClick={() => chooseBranch(world.worldId, b.branchId)}>
      {words(b.label, "Open branch")}</button>) : <p>This world has no active branches.</p>}
    <button onClick={back}>Choose another world</button>
  </>;
}

function WorldPicker({ worlds }: { worlds: World[] }) {
  const [world, select] = useState<World>();
  return <section class="upgrade-card stack">
    {world ? <PrimaryBranch world={world} back={() => select(undefined)} /> : <>
      <h2>Choose a world</h2>
      {worlds.map(w => <button onClick={() => select(w)}>{words(w.title, "Untitled world")}</button>)}
      {!worlds.length && <p>Create a world to start working with its rules.</p>}
    </>}
  </section>;
}

export function Studio() {
  const [path,navigate]=useState(route);
  const [last,remember]=useState("#/workshop");
  const match=/^#\/w\/([^/]+)\/b\/([^/]+)\/workshop\/blueprints(?:\/([^/]+))?\/?$/.exec(path);
  const upgrade=path==="#/system/upgrade" || path==="#/upgrade";
  const pick=path==="#/workshop" || path==="#/workshop/forge";
  const section=upgrade ? "Upgrade" : pick || match ? "Blueprint Forge" : "Showcase";
  useEffect(()=>{
    const change=()=>navigate(route());
    addEventListener("hashchange",change);
    return ()=>removeEventListener("hashchange",change);
  },[]);
  useEffect(()=>{
    document.title=section+" · RPE Studio";
    window.scrollTo(0,0);
    if (match) remember(path);
  },[path]);
  const session = useRead(async signal => {
    if (section === "Showcase") return;
    const http = studioRequests("");
    const viewer = await http.get<{principalKind:string}>("/auth/session", signal);
    const restricted = viewer.principalKind !== "owner";
    const worlds = pick && !restricted ? await http.get<World[]>("/worlds", signal) : [];
    return { restricted, worlds };
  }, [path]);
  function editor(parts: RegExpExecArray) {
    try {
      return <Forge key={path} w={decodeURIComponent(parts[1])} b={decodeURIComponent(parts[2])}
        bpId={parts[3] && decodeURIComponent(parts[3])} />;
    } catch {
      return <p role="alert">This Workshop link is incomplete. Choose a world to continue.</p>;
    }
  }
  return <ShowcaseApp section={section} forgePath={last} restricted={session.data?.restricted}>
    {section==="Showcase" ? null : <main class="wrap">
      {session.error instanceof SignInRequired ? <SignIn done={session.refresh} /> :
        !session.data ? <ReadStatus {...session} label={pick ? "Worlds" : "Studio"} /> :
        session.data.restricted ? <p>This page is available to the owner.</p> : upgrade ? <Upgrade /> :
        match ? editor(match) : <WorldPicker worlds={session.data.worlds} />}
    </main>}
  </ShowcaseApp>;
}

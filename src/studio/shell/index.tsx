// UX §§1.3, 7.5, 9.15 and 10. One persistent header and branch-bound Workshop clients.
import { useEffect, useMemo, useState } from "preact/hooks";
import { ShowcaseApp } from "../showcase/ShowcaseApp";
import "../workshop/workshop.css";
import { createHttpUpgradeClient, UpgradeCard, type BookSelection } from "../upgrade";
import { studioRequests, words } from "../workshop/http";

import "./shell.css";

const route=()=>location.hash.split("?")[0];
const enc=encodeURIComponent;
const forgePath=(w:string,b:string)=>"#/w/"+enc(w)+"/b/"+enc(b)+"/workshop/blueprints";
function Forge(props:{w:string;b:string}) {
  const [page,set]=useState<typeof import("./forge").Forge>();
  const [failed,fail]=useState(false);
  useEffect(()=>{
    void import("./forge").then(m=>set(()=>m.Forge),()=>fail(true));
  },[]);
  const Editor=page;
  return Editor ? <Editor {...props} /> : failed ? <p role="alert">Couldn’t open the Workshop. Reload to try again.</p>
    : <p role="status">Opening Workshop…</p>;
}
function Upgrade() {
  const [status,set]=useState<string>();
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
      return report;
    }};
  },[selection]);
  if (status) return <article class="upgrade-card stack"><h2>Upgrade</h2><p>{status}</p></article>;
  return <>
    <UpgradeCard key={selection?.worldId ?? ""} client={client} />
    <section class="upgrade-card stack">
      <h3>World books</h3>
      {selection ? <p>Selected world · {words(targets.find(t=>t.worldId===selection.worldId)!.title,"Untitled world")}</p> :
        <label class="stack">Attach exported world books (JSON)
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
  const [error,set]=useState(false);
  return <form class="upgrade-card stack" onSubmit={async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    try {
      const result=await fetch("/api/v1/auth/signin",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({key:new FormData(form).get("key")})});
      if (result.ok) { form.reset(); done(); return; }
    } catch { set(true); }
    set(true);
  }}>
    <h2>Sign in to Studio</h2>
    <label>Owner key <input required type="password" name="key" autoComplete="current-password" /></label>
    <button class="primary">Sign in</button>
    {error && <p role="alert">Check your key and connection.</p>}
  </form>;
}
export function Studio() {
  const [path,navigate]=useState(route),[session,refresh]=useState(0);
  const [status,set]=useState("loading");
  const [last,remember]=useState("#/workshop");
  const [worlds,list]=useState<{worldId:string;title:string}[]>([]);
  const match=/^#\/w\/([^/]+)\/b\/([^/]+)\/workshop\/blueprints$/.exec(path);
  const upgrade=path==="#/system/upgrade",pick=path==="#/workshop";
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
    if (section==="Showcase") return;
    const controller=new AbortController(),signal=controller.signal;
    const http=studioRequests("");
    set("loading");
    void http.get<{principalKind:string}>("/auth/session",signal).then(async viewer=>{
      if (signal.aborted) return;
      if (viewer.principalKind!=="owner") return set("restricted");
      if (pick) list(await http.get("/worlds",signal));
      if (!signal.aborted) set("ready");
    }).catch(()=>{ if (!signal.aborted) set("signin"); });
    return ()=>controller.abort();
  },[path,session]);
  return <ShowcaseApp section={section} forgePath={last} restricted={status==="restricted"}>
    {section==="Showcase" ? null : <main class="wrap">
      {status==="loading" ? <p role="status">Opening Studio…</p> : status==="signin" ? <SignIn done={()=>refresh(session+1)} /> :
        status==="restricted" ? <p>This page is available to the owner.</p> : upgrade ? <Upgrade /> : match ?
        <Forge key={path} w={decodeURIComponent(match[1])} b={decodeURIComponent(match[2])} /> :
        <section class="upgrade-card stack"><h2>Choose a world</h2>
          {worlds.map(w=><button onClick={()=>location.hash=forgePath(w.worldId,"main")+"?"+(location.hash.split("?")[1] ?? "")}>
            {words(w.title,"Untitled world")}</button>)}
          {!worlds.length && <p>Create a world to start working with its rules.</p>}
        </section>}
    </main>}
  </ShowcaseApp>;
}

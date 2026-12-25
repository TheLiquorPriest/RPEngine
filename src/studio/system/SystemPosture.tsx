// UX §§3.2, 9.1–9.15, 10–11 and API §11. Load only the selected System workspace.
import type { RphCatalogClient } from "rp-harness/client";
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import { UpgradeCard, type UpgradeClient, type UpgradeReport } from "../upgrade";
import { collectionPage,type CollectionPage } from "../workshop/http";
import { useRevision } from "../workshop/state";
import { ReadingComfort, readComfort } from "../play/ReadingComfort";
import { readingPath } from "../shell/lens";
import { ConnectionsSection } from "./ConnectionsSection";
import { IntegrationsMcpSection } from "./IntegrationsMcpSection";
import { JobsSection, RulesSection } from "./JobsRulesSection";
import { cacheLayers, SettingsSection, UsageSection, type Usage } from "./SettingsUsageSection";
import { StorageSection, RuntimeSection } from "./StorageRuntimeSection";
import { Action, Choice, count, id, PageButtons, query, stamp, usePages, useWatch, type Page, storyHome, title, words, ReadStatus, StoryPicker, useClient, useGet, useRead, type SectionProps,
  type Story, type StudioClient, type World } from "./controls";

function Upgrade({ client,story, veilOpen }: SectionProps & {veilOpen?:boolean}) {
  const read = useGet<UpgradeReport | { status: "not_run" }>(client, "/upgrade/report");
  const report = read.data;
  const card = useMemo<UpgradeClient | undefined>(() => report && "tables" in report ? {
    getReport: async () => report,
    triageBooks: request => client.write("/upgrade/triage-books",request),
    importLorebooks: (lorebookIds, worldId) => client.write("/upgrade/import-lorebooks", { lorebookIds, worldId }),
    crystallizeMinds: () => client.write("/upgrade/crystallize-minds", {}),
  } : undefined, [client, report]);
  if (!report) return <ReadStatus {...read} label="Upgrade report" />;
  if (!card) return <section class="empty">There’s no previous database to review. <a href="#/worlds">Open your library</a></section>;
  if (!veilOpen && "tables" in report) return <section class="sys-card stack">
    <h2>Upgrade report</h2>
    <p>{report.worlds} worlds · {report.branches} branches · {report.turns} turns</p>
    <p>{report.tables.filter(row=>row.verified).length} of {report.tables.length} tables verified</p>
    <p>{report.backupVerified ? "Backup verified" : "Backup verification unconfirmed"}</p>
  </section>;
  return <UpgradeCard story={story} transport={client} client={card} />;
}

function Storage(props: SectionProps & {veilOpen?:boolean}) {
  return <><Upgrade {...props} /><StorageSection {...props} /></>;
}
function Comfort({client,onReadingSaved}: SectionProps & Pick<SystemProps,"onReadingSaved">) {
  const [open, show] = useState(false);
  const read = useGet<{values:Record<string,unknown>}>(client,readingPath);
  if (!read.data) return <ReadStatus {...read} label="Reading preferences" />;
  const reading = readComfort(read.data.values);
  const fonts = { editorial:"var(--font-editorial)",serif:"Georgia, serif",ui:"var(--font-ui)",dyslexia:"OpenDyslexic, Verdana, sans-serif" };
  return <section class="sys-card stack">
    <h2>Reading defaults</h2>
    <p>Play uses the same preferences when you open Aa.</p>
    <div class="row">
      <span class="pill">{title(reading.font)} · {reading.size}px</span>
      <span class="pill">Line height {reading.leading} · {reading.measure}ch</span>
      <span class="pill">Dialogue · {title(reading.ink)}</span>
      <span class="pill">{reading.mode === "world" ? "Follow world" : title(reading.mode)}</span>
    </div>
    <h3>Preview</h3>
    <article class="sys-line" data-mode={reading.mode} style={{fontFamily:fonts[reading.font],
      fontSize:reading.size + "px",lineHeight:reading.leading,maxWidth:reading.measure + "ch"}}>
      A window on the hill still held the last light of the evening. The ferryman stopped winding the rope.
      <blockquote style={{color:reading.ink === "vivid" ? "var(--accent)" : "var(--fg-primary)",
        borderInlineStart:reading.ink === "off" ? "none" : "3px solid var(--accent)",paddingInlineStart:"var(--space-3)"}}>
        “See that? Someone’s waiting for us.”
      </blockquote>
    </article>
    <button class="primary" onClick={() => show(true)}>Edit reading defaults</button>
    {open && <ReadingComfort reading={reading} close={() => show(false)} save={async values => {
      await client.write("/settings/values",{scope:"global",values},undefined,"PUT");
      onReadingSaved?.(values);
      read.refresh();
    }} />}
  </section>;
}
function SafeInbox({client}: SectionProps) {
  type Pending = {requestId:string; createdAt:number; sourceProtocol:string; status:string};
  const pages=usePages();
  const path="/integrations/pending-requests";
  const read=useWatch<CollectionPage<Pending>>(client,path+query({cursor:pages.cursor}),pages.cursor ? false : 5000);
  const inbox=read.data && collectionPage(read.data);
  return <section class="sys-card stack">
    <div class="row"><h2>Pending External Requests</h2><button onClick={read.refresh}>Refresh</button></div>
    {(!inbox || read.error) && <ReadStatus {...read} label="External requests" />}
    {inbox && <>
      {!inbox.items.length && <p>No requests are waiting for approval.</p>}
      {inbox.items.map(row=><div class="row" key={row.requestId}>
        <strong>{words(row.sourceProtocol,"External request")}</strong>
        <span>{stamp(row.createdAt)} · {title(row.status,"Pending")}</span>
        <Action confirm="Deny this request?" perform={async ()=>{
          await client.write(path+"/"+id(row.requestId)+"/deny",{});
          read.refresh();
        }}>Deny</Action>
      </div>)}
      <PageButtons {...pages} next={inbox.nextCursor}/>
    </>}
  </section>;
}

type Totals = Omit<Usage,"seatRole">;
function AggregateUsage({client,story}:SectionProps) {
  const [days,choose]=useState("30");
  const [to,end]=useState(Date.now);
  const pages=usePages();
  const read=useGet<Page<Totals>>(client,"/usage"+query({from:to-Number(days)*86400000,to,
    worldId:story?.worldId,cursor:pages.cursor}));
  const metric=(n?:number|null)=>n==null ? "—" : count(n);
  return <>
    <div class="row"><Choice label="Period" value={days} options={[["1","Last day"],["7","Last 7 days"],
      ["30","Last 30 days"],["90","Last 90 days"]]} onChange={v=>{choose(v);pages.reset();}}/>
      <button onClick={()=>{end(Date.now());pages.reset();}}>Refresh</button></div>
    {!read.data ? <ReadStatus {...read} label="Usage"/> : <>
      {!read.data.items.length && <p>No calls in this period.</p>}
      {read.data.items.map(row=><article class="sys-card stack">
        <h2>{row.day || "Period total"} · {metric(row.calls)} calls</h2>
        <strong>{words(row.modelId,"Model unavailable")}</strong>
        {row.lane==="Tracked in Antigravity" ? <p>Tracked in Antigravity</p> : <>
        <strong>{metric(row.weightedTokens)} weighted tokens</strong>
        <p>Input {metric(row.input)} · Output {metric(row.output)} · Reasoning {metric(row.reasoning)}</p>
        <p>Cache read {metric(row.cacheRead)} · Write {metric(row.cacheWrite)} · Hit rate {row.cacheHitPercent==null ?
          "unavailable" : metric(row.cacheHitPercent)+"%"}</p>
        <h3>Prompt Cache Layers</h3>
        <div class="row">{cacheLayers.map((name,i)=>{
          const rate=row.zoneCacheHitPercent?.[i];
          return <span class="pill">{name} · {rate==null?"—":metric(rate)+"%"}</span>;
        })}</div>
        {row.costUsd!=null && <p>{row.costUsd.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:6})}</p>}
        </>}
      </article>)}
      <PageButtons {...pages} next={read.data.nextCursor}/>
    </>}
  </>;
}

const sections = {
  settings: ["General Settings", SettingsSection],
  connections: ["Connections", ConnectionsSection],
  integrations: ["External Tools (MCP)", IntegrationsMcpSection],
  storage: ["Storage, Backups & Upgrade Report", Storage],
  usage: ["Usage & Cache", UsageSection],
  runtime: ["Runtime, Logs & Updates", RuntimeSection],
  reading: ["Reading Comfort", Comfort],
  rules: ["Rules & Hook Firing Log", RulesSection],
  jobs: ["Jobs & Undo", JobsSection],
} as const;
export type SystemSection = keyof typeof sections;
export const systemSections = (Object.keys(sections) as SystemSection[]).map(key => [key, sections[key][0]] as const);
const aliases = new Map<string,SystemSection>([["upgrade","storage"],["database","storage"],["external-tools","integrations"],
  ["reading-comfort","reading"],["general","settings"]]);
const workshopLinks = new Map([
  ["files","guidance/workflows"],["story-files","guidance/workflows"],
  ["agents","guidance/company"],["agents-profiles","guidance/company"],
  ["prompts","directing/prompt"],["prompt-studio","directing/prompt"],
]);
export interface SystemProps {
  baseUrl?: string; client?: StudioClient; catalog?: RphCatalogClient; worldId?: string; branchId?: string;
  worldTitle?: string; branchLabel?: string; returnTo?: string;
  veilOpen: boolean; onRequestShowrunner?(): void;
  onReadingSaved?(values:Record<string,unknown>):void;
  section?: string; onNavigate?(path: string): void;
}
function hashSection() {
  return location.hash.match(/^#\/(?:w\/[^/]+\/b\/[^/]+\/)?system\/([^/?]+)/)?.[1];
}
function StoryScope({ client, story, choose }: SectionProps & { choose(story?: Story): void }) {
  const [show, set] = useState(false);
  return <details open={show} onToggle={e => set(e.currentTarget.open)}>
    <summary>{story ? "Change story" : "Choose a story"}</summary>
    {show && <StoryPicker client={client} story={story} choose={choose} />}
  </details>;
}
function Return({ client,story,worldTitle,branchLabel,onNavigate,returnTo }: SystemProps & {client:StudioClient;story:Story}) {
  const path = "/worlds/" + id(story.worldId);
  const world = useRead(signal => worldTitle ? Promise.resolve({title:worldTitle}) : client.get<World>(path,signal),
    [client,path,worldTitle]);
  const label = useRead(async signal => branchLabel ?? collectionPage(await client.get<CollectionPage<{branchId:string;label:string}>>(path +
    "/branches",signal)).items.find(b => b.branchId === story.branchId)?.label,[client,path,branchLabel,story.branchId]);
  const href = returnTo?.trim() || storyHome(story) + "/play";
  return <div class="stack sys-back">
    <a href={href} onClick={e => {
      if (!onNavigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      onNavigate(href);
    }}>← Back to {words(world.data?.title ?? "","World")} · {words(label.data ?? "","Branch")}</a>
    {world.error && <ReadStatus {...world} label="World name" />}
    {label.error && <ReadStatus {...label} label="Branch name" />}
  </div>;
}

export function SystemPosture(props: SystemProps) {
  const client = useClient(props);
  const [route, set] = useState(hashSection);
  const {worldId,branchId} = props;
  const [local,change] = useState<Story>();
  const supplied = useMemo(() => worldId && branchId ? {worldId,branchId} : undefined,[worldId,branchId]);
  const story = supplied ?? (props.veilOpen ? local : undefined);
  const selected = props.section ?? route ?? "";
  const active = systemSections.find(([key]) => key === selected)?.[0] ?? aliases.get(selected) ?? "settings";
  const [name, Section] = sections[active];
  const {veilOpen,onRequestShowrunner}=props;
  const sensitive=["rules","jobs"].includes(active);
  const locked=sensitive && !veilOpen;
  const Panel=!veilOpen && active==="integrations" ? SafeInbox : !veilOpen && active==="usage" ? AggregateUsage : Section;
  const details=new Map([["connections","web, image and voice tools"],["integrations","request details, approvals and access grants"],
    ["storage","story imports and world bundles"],["usage","agent breakdowns"],["runtime","turn logs and terminal tasks"]]).get(active);
  const identity = useRevision(client);
  useEffect(() => {
    if (props.onNavigate) return;
    const navigate = () => set(hashSection());
    addEventListener("hashchange", navigate);
    return () => removeEventListener("hashchange", navigate);
  }, [!!props.onNavigate]);
  const base = storyHome(story);
  function open(page: SystemSection) {
    const path = base + "/system/" + page;
    if (props.onNavigate) props.onNavigate(path);
    else location.hash = path;
  }
  const previous = workshopLinks.get(selected);
  useLayoutEffect(()=>{
    if (previous && story) location.replace(base+"/workshop/"+previous);
  },[previous,base]);
  if (previous) return story ? <p role="status">Opening Workshop…</p> :
    <section class="sys-card stack"><h1>Choose a story to open Workshop</h1>
      <StoryPicker client={client} choose={next=>{if(next) location.replace(storyHome(next)+"/workshop/"+previous);}}/>
    </section>;
  return <section class="sys" aria-label="System">
    {story && <Return {...props} client={client} story={story} />}
    <nav aria-label="System sections">
      <h2>System</h2>
      <div class="sys-links">{systemSections.map(([key,label]) => <>
        {key==="settings" && <h3>App &amp; reading</h3>}
        {key==="rules" && <h3>Story diagnostics</h3>}
        <a key={key}
        href={base + "/system/" + key} aria-current={key === active ? "page" : undefined}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open(key);
        }}>{label}</a></>)}</div>
      <div class="sys-select"><Choice label="Section" value={active} options={systemSections} onChange={open} /></div>
    </nav>
    <div class="sys-main stack" data-safe-connections={!veilOpen && active==="connections" ? "" : undefined} key={identity + active + veilOpen}>
      <h1>{name}</h1>
      {veilOpen && !supplied && ["connections","integrations","rules","settings","storage","jobs"].includes(active) &&
        <StoryScope client={client} story={story} choose={change} />}
      {!locked && <Panel key={JSON.stringify(story)} client={client} story={story} veilOpen={veilOpen}
        catalog={props.catalog} baseUrl={props.baseUrl} onReadingSaved={props.onReadingSaved} />}
      {!veilOpen && (locked || details) && <aside class="sys-card stack" data-tone="info">
        <h2>{locked ? "Story details are hidden" : "More in Showrunner"}</h2>
        <p>{locked ? name+" can reveal events your character hasn’t seen." : "Switch perspectives to review "+details+"."}</p>
        <div class="row"><button class="primary" onClick={()=>onRequestShowrunner?.()}>Switch to Showrunner</button></div>
      </aside>}
    </div>
  </section>;
}

// UX §§3.2, 9.1–9.15, 10–11 and API §11. Load only the selected System workspace.
import type { RphCatalogClient } from "rp-harness/client";
import { useEffect, useMemo, useState } from "preact/hooks";
import { UpgradeCard, type UpgradeClient, type UpgradeReport } from "../upgrade";
import { useRevision } from "../workshop/state";
import { ReadingComfort, readComfort } from "../play/ReadingComfort";
import { ConnectionsSection } from "./ConnectionsSection";
import { IntegrationsMcpSection } from "./IntegrationsMcpSection";
import { JobsSection, RulesSection } from "./JobsRulesSection";
import { SettingsSection, UsageSection } from "./SettingsUsageSection";
import { StorageSection, RuntimeSection } from "./StorageRuntimeSection";
import { Choice, id, storyHome, title, words, ReadStatus, StoryPicker, useClient, useGet, useRead, type SectionProps,
  type Story, type StudioClient, type World } from "./controls";

function Upgrade({ client,story }: SectionProps) {
  const read = useGet<UpgradeReport | { status: "not_run" }>(client, "/upgrade/report");
  const report = read.data;
  const worlds = useRead(signal => report && "lorebooks" in report && report.lorebooks.length ?
    client.get<World[]>("/worlds", signal) : Promise.resolve(undefined), [client, report]);
  const card = useMemo<UpgradeClient | undefined>(() => report && "tables" in report ? {
    getReport: async () => report,
    triageBooks: request => client.write("/upgrade/triage-books",request),
    importLorebooks: (lorebookIds, worldId) => client.write("/upgrade/import-lorebooks", { lorebookIds, worldId }),
    crystallizeMinds: () => client.write("/upgrade/crystallize-minds", {}),
  } : undefined, [client, report]);
  if (!report) return <ReadStatus {...read} label="Upgrade report" />;
  if (!card) return <section class="empty">There’s no previous database to review. <a href="#/worlds">Open your library</a></section>;
  return <>
    <UpgradeCard story={story} transport={client} client={card} destinations={worlds.data ?? []} />
    {worlds.error && <ReadStatus {...worlds} label="Worlds" />}
  </>;
}

function Storage(props: SectionProps) {
  return <><Upgrade {...props} /><StorageSection {...props} /></>;
}
function Comfort({client}: SectionProps) {
  const [open, show] = useState(false);
  const read = useGet<{values:Record<string,unknown>}>(client,"/settings/values");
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
      read.refresh();
    }} />}
  </section>;
}
const sections = {
  settings: ["General Settings", SettingsSection],
  connections: ["Connections", ConnectionsSection],
  integrations: ["External Tools (MCP & ACP)", IntegrationsMcpSection],
  rules: ["Rules & Hook Firing Log", RulesSection],
  storage: ["Storage, Backups & Upgrade Report", Storage],
  usage: ["Usage & Cache", UsageSection],
  jobs: ["Jobs & Undo", JobsSection],
  runtime: ["Runtime, Logs & Updates", RuntimeSection],
  reading: ["Reading Comfort", Comfort],
} as const;
export type SystemSection = keyof typeof sections;
export const systemSections = (Object.keys(sections) as SystemSection[]).map(key => [key, sections[key][0]] as const);
const aliases = new Map<string,SystemSection>([["upgrade","storage"],["database","storage"],["external-tools","integrations"],
  ["reading-comfort","reading"],["general","settings"]]);
export interface SystemProps {
  baseUrl?: string; client?: StudioClient; catalog?: RphCatalogClient; worldId?: string; branchId?: string;
  worldTitle?: string; branchLabel?: string;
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
function Return({ client,story,worldTitle,branchLabel,onNavigate }: SystemProps & {client:StudioClient;story:Story}) {
  const path = "/worlds/" + id(story.worldId);
  const world = useRead(signal => worldTitle ? Promise.resolve({title:worldTitle}) : client.get<World>(path,signal),
    [client,path,worldTitle]);
  const label = useRead(async signal => branchLabel ?? (await client.get<{branchId:string;label:string}[]>(path +
    "/branches",signal)).find(b => b.branchId === story.branchId)?.label,[client,path,branchLabel,story.branchId]);
  const href = storyHome(story) + "/play";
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
  const story = supplied ?? local;
  const selected = props.section ?? route ?? "";
  const active = systemSections.find(([key]) => key === selected)?.[0] ?? aliases.get(selected) ?? "settings";
  const [name, Panel] = sections[active];
  const identity = useRevision(client);
  useEffect(() => {
    const navigate = () => set(hashSection());
    addEventListener("hashchange", navigate);
    return () => removeEventListener("hashchange", navigate);
  }, []);
  const base = storyHome(story);
  function open(page: SystemSection) {
    const path = base + "/system/" + page;
    if (props.onNavigate) props.onNavigate(path);
    else location.hash = path;
  }
  const previous = new Map([["files","guidance/files"],["agents","guidance"],["prompts","directing/prompt"]]).get(selected);
  return <section class="sys" aria-label="System">
    {story && <Return {...props} client={client} story={story} />}
    <nav aria-label="System sections">
      <h2>System</h2>
      <div class="sys-links">{systemSections.map(([key,label]) => <a key={key}
        href={base + "/system/" + key} aria-current={key === active ? "page" : undefined}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open(key);
        }}>{label}</a>)}</div>
      <div class="sys-select"><Choice label="Section" value={active} options={systemSections} onChange={open} /></div>
    </nav>
    <div class="sys-main stack" key={identity + active}>
      <h1>{name}</h1>
      {previous && <a href={story ? base + "/workshop/" + previous : "#/worlds"}>Open this editor in Workshop ↗</a>}
      {!supplied && ["connections","integrations","rules","settings","storage","jobs"].includes(active) &&
        <StoryScope client={client} story={story} choose={change} />}
      <Panel key={JSON.stringify(story)} client={client} story={story} catalog={props.catalog} baseUrl={props.baseUrl} />
    </div>
  </section>;
}

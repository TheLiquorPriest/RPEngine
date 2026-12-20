// UX §§3.2, 9.1–9.15, 10–11 and API §11. Load only the selected System workspace.
import type { RphCatalogClient } from "rp-harness/client";
import { useEffect, useMemo, useState } from "preact/hooks";
import { UpgradeCard, type UpgradeClient, type UpgradeReport } from "../upgrade";
import { useRevision } from "../workshop/state";
import { AgentsProfilesSection } from "./AgentsProfilesSection";
import { ConnectionsSection } from "./ConnectionsSection";
import { IntegrationsMcpSection } from "./IntegrationsMcpSection";
import { FilesSection } from "./FilesSection";
import { PromptStudioSection } from "./PromptStudioSection";
import { JobsSection, RulesSection } from "./JobsRulesSection";
import { SettingsSection, UsageSection } from "./SettingsUsageSection";
import { StorageSection, RuntimeSection } from "./StorageRuntimeSection";
import { Choice, ReadStatus, StoryPicker, useClient, useGet, useRead, type SectionProps,
  type Story, type StudioClient, type World } from "./controls";

function Upgrade({ client }: SectionProps) {
  const read = useGet<UpgradeReport | { status: "not_run" }>(client, "/upgrade/report");
  const report = read.data;
  const worlds = useRead(signal => report && "lorebooks" in report && report.lorebooks.length ?
    client.get<World[]>("/worlds", signal) : Promise.resolve(undefined), [client, report]);
  const card = useMemo<UpgradeClient | undefined>(() => report && "tables" in report ? {
    getReport: async () => report,
    importLorebooks: (lorebookIds, worldId) => client.write("/upgrade/import-lorebooks", { lorebookIds, worldId }),
    crystallizeMinds: () => client.write("/upgrade/crystallize-minds", {}),
  } : undefined, [client, report]);
  if (!report) return <ReadStatus {...read} label="Upgrade report" />;
  if (!card) return <section class="empty">There’s no previous database to review. <a href="#/worlds">Open your library</a></section>;
  return <>
    <UpgradeCard client={card} destinations={worlds.data ?? []} />
    {worlds.error && <ReadStatus {...worlds} label="Worlds" />}
  </>;
}

const sections = {
  connections: ["Connections", ConnectionsSection],
  integrations: ["External Tools", IntegrationsMcpSection],
  agents: ["Agents & Profiles", AgentsProfilesSection],
  prompts: ["Prompt Studio", PromptStudioSection],
  files: ["Files", FilesSection],
  jobs: ["Jobs", JobsSection],
  rules: ["Rules", RulesSection],
  settings: ["Settings", SettingsSection],
  usage: ["Usage", UsageSection],
  database: ["Database & Backups", StorageSection],
  runtime: ["Runtime & Updates", RuntimeSection],
  upgrade: ["Upgrade", Upgrade],
} as const;
export type SystemSection = keyof typeof sections;
export const systemSections = (Object.keys(sections) as SystemSection[]).map(key => [key, sections[key][0]] as const);
export interface SystemProps {
  baseUrl?: string; client?: StudioClient; catalog?: RphCatalogClient; worldId?: string; branchId?: string;
  section?: string; onNavigate?(path: string): void;
}
function hashSection() {
  return location.hash.match(/^#\/system\/([^/?]+)/)?.[1];
}
function StoryScope({ client, story, choose, expanded }: SectionProps & { choose(story?: Story): void; expanded: boolean }) {
  const [show, set] = useState(expanded);
  return <details open={show} onToggle={e => set(e.currentTarget.open)}>
    <summary>{story ? "Change story" : "Choose a story"}</summary>
    {show && <StoryPicker client={client} story={story} choose={choose} />}
  </details>;
}

export function SystemPosture(props: SystemProps) {
  const client = useClient(props);
  const [route, set] = useState(hashSection);
  const { worldId, branchId } = props;
  const [story, change] = useState<Story | undefined>(worldId && branchId ? { worldId, branchId } : undefined);
  const selected = props.section ?? route;
  const active = systemSections.find(([key]) => key === selected)?.[0] ?? "connections";
  const [name, Panel] = sections[active];
  const local = ["prompts", "files", "rules", "settings"].includes(active);
  const identity = useRevision(client);
  useEffect(() => {
    const navigate = () => set(hashSection());
    addEventListener("hashchange", navigate);
    return () => removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => change(worldId && branchId ? { worldId, branchId } : undefined), [worldId, branchId]);
  function open(page: SystemSection) {
    const path = "#/system/" + page;
    if (props.onNavigate) props.onNavigate(path);
    else location.hash = path;
  }
  return <section class="sys" aria-label="System">
    <nav aria-label="System sections">
      <h2>System</h2>
      <div class="sys-links">{systemSections.map(([key, label]) => <a key={key}
        href={"#/system/" + key} aria-current={key === active ? "page" : undefined}
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open(key);
        }}>{label}</a>)}</div>
      <div class="sys-select"><Choice label="Section" value={active} options={systemSections} onChange={open} /></div>
    </nav>
    <div class="sys-main stack" key={identity + active}>
      <h1>{name}</h1>
      {local && <StoryScope client={client} story={story} choose={change} expanded={!story && active === "prompts"} />}
      <Panel key={active === "settings" ? active : JSON.stringify(story)} client={client} story={story} catalog={props.catalog} baseUrl={props.baseUrl} />
    </div>
  </section>;
}

// UX §§9.10–9.11 and API §11.8–9. Keep maintenance explicit, preview retention and never replay a write.
import { StudioError } from "../workshop/http";
import type { FlightLogArea } from "../../kernel/log";
import { useEffect, useState } from "preact/hooks";
import { Action, Checks, Choice, count, date, id, PageButtons, Problem, query, ReadStatus, Search, stamp, title,
  storyHome, useAction, useGet, usePages, useRead, useWatch, words, WorldPicker, type Page, type SectionProps } from "./controls";

type Database = {
  healthy: boolean; pgVersion: string; byteSize: number; pgvector: { enabled: boolean; halfvecSupported: boolean };
  categories: { category: string; count: number; oldest: number | null; bytes: number }[];
};
type Preview = { backups: number; sessions: number; bytes: number; dryRun: boolean };
type Backup = { id: string; byteSize: number; createdAt: number };
type Service = { name: string; health: string; heapMiB: number; capMiB?: number };
type Pool = { leases?: { heapMiB: number }[]; workers?: number; maxWorkers?: number;
  tasks?: { id: string; name: string; startMs: number; progress?: number }[] };
export type Resources = {
  "control-main": { heapMiB: number; rssMiB: number; capMiB?: number; activeTasks: number };
  "worker-actor"?: { actors: { heapMiB: number }[]; maxActors: number };
  "worker-terminal"?: Pool;
  "worker-blueprint": Pool & { maxHeapMiB: number; maxFuel: number };
  capMiB?: number; processMemoryCapMiB?: number; services?: Service[];
};
const mib = (value: number) => count(Math.round(value * 10) / 10) + " MiB";
const bytes = (value: number) => value < 1048576 ? count(Math.ceil(value / 1024)) + " KB" : mib(value / 1048576);

function Memory({ sample }: { sample: Resources }) {
  const main = sample["control-main"];
  const actor = sample["worker-actor"];
  const blueprint = sample["worker-blueprint"];
  const terminal = sample["worker-terminal"];
  const sum = (rows?: { heapMiB: number }[]) => rows?.reduce((n,row) => n + row.heapMiB, 0) ?? 0;
  const values = [main.heapMiB, sum(actor?.actors), sum(blueprint.leases), sum(terminal?.leases)];
  const total = values.reduce((a,b) => a + b, 0);
  const labels = ["World Kernel","Active Sessions","Blueprint Sandbox Pool","Terminal Tasks"];
  const processCap=sample.processMemoryCapMiB || main.capMiB;
  const reference=sample.capMiB || processCap || 512;
  const denominator = Math.max(total, reference);
  return <>
    <h3>Memory Budget</h3>
    <div class="row"><strong>{mib(total)} heap used</strong>
      {sample.capMiB ? <span> / {mib(sample.capMiB)} cap</span> : <small>Shared cap unavailable · {mib(reference)} {processCap ? "process cap" : "reference"}</small>}</div>
    <div class="sys-bar" role="img" aria-label={labels.map((label,i) => label + " " + mib(values[i])).join(", ")}>
      {values.map((n,i) => <span key={i} data-plane={i} style={{ width: n / denominator * 100 + "%" }} />)}
    </div>
    <div class="sys-grid">{labels.map((label,i) => <div class="row">
      <i class="sys-dot" data-plane={i} />{label} · {mib(values[i])}</div>)}</div>
    <h3>Bounded Persistent Services</h3>
    {sample.services?.map(service => <div class="row">
      <strong>{title(service.name, "Service")}</strong>
      <span>{title(service.health)} · {mib(service.heapMiB)}{service.capMiB && " / " + mib(service.capMiB)}</span>
    </div>)}
    <div class="sys-grid">
      {actor && <p>Session hosts · {actor.actors.length} / {actor.maxActors}</p>}
      {blueprint.maxWorkers != null && <p>Blueprint workers · {blueprint.workers} / {blueprint.maxWorkers}</p>}
      {terminal && <p>Terminal workers · {terminal.workers} / {terminal.maxWorkers}</p>}
    </div>
    <details><summary>Blueprint Guardrails</summary>
      <p>Each sandbox can use up to {mib(blueprint.maxHeapMiB)} of heap and {count(blueprint.maxFuel)} units of execution per run.</p>
    </details>
  </>;
}

function Runtime({ client, veilOpen }: SectionProps & {veilOpen?:boolean}) {
  const read = useWatch<Resources>(client, "/runtime/resources", 4000);
  const tasks = read.data?.["worker-terminal"]?.tasks;
  if (!read.data) return <ReadStatus {...read} label="Resources" />;
  return <section class="sys-card stack">
    <div class="row"><h2>Runtime &amp; Resources</h2><button onClick={read.refresh}>Refresh</button></div>
    <Problem error={read.error} />
    <Memory sample={read.data} />
    {veilOpen && <><h3>Terminal Tasks</h3>
    {tasks?.length ? tasks.map(task => <div class="row" key={task.id}>
      <strong>{title(task.name.replace(/([a-z])([A-Z])/g, "$1 $2"), "Background task")}</strong>
      <small>Running · {Math.max(0, Math.floor((Date.now() - task.startMs) / 1000))} s</small>
      {task.progress != null && <progress value={task.progress} max={1} />}
      <Action perform={async () => {
        await client.write("/runtime/resources/tasks/" + id(task.id) + "/cancel", {});
        read.refresh();
      }}>Cancel</Action>
    </div>) : <p>No active terminal tasks.</p>}</>}
  </section>;
}

type Log = {
  ts?: number; timestamp: number | string; iso?: string; level: string; area: string; event?: string; message: string;
  turnSeq?: number; jobId?: string; worldId?: string; branchId?: string; takeId?: string; seatId?: string;
  role?: string; connectionName?: string; modelId?: string; effort?: string; tool?: string; toolLabel?: string;
  durationMs?: number; status?: string | number; data?: unknown;
};
const logFilters = [
  ["All", "", ""], ["Turns", "", "turn,seat,draft"], ["Errors", "warn,error", ""], ["Migration", "", "migration"],
] as const;
const levels = new Map([
  ["error", ["✕ Error", "neg"]], ["warn", ["▲ Warn", "warn"]], ["info", ["● Info", "info"]], ["debug", ["○ Debug", "muted"]],
]);
const areaLabels = new Map(Object.entries({
  runtime: "Runtime", migration: "Migration", turn: "Turn", seat: "Character & Role", draft: "Story Draft",
  chord: "Live Sync", http: "Network", update: "Update", store: "Storage", blueprint: "Blueprint",
} satisfies Record<FlightLogArea | "store" | "blueprint", string>));
const areaLabel = (area: string) => areaLabels.get(area) ?? title(area, "Runtime");
const levelOptions = [
  ["", "All levels"], ["warn,error", "Warnings & Errors"], ["error", "Error"],
  ["warn", "Warning"], ["info", "Info"], ["debug", "Debug"],
] as const;
const areaOptions = [
  ["", "All areas"], ["turn,seat,draft", "Turns & Roles"],
  ...["turn", "seat", "draft", "migration", "chord", "http", "runtime", "update"].map(area => [area, areaLabel(area)] as const),
] as const;
const logTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
function LogEntry({ row }: { row: Log }) {
  const [level, tone] = levels.get(row.level.toLowerCase()) ?? ["○ " + title(row.level, "Log"), "muted"];
  const at = new Date(row.ts ?? row.timestamp).getTime();
  const role = row.role || row.seatId;
  const name = role && (/^[a-z][a-z_ -]*$/i.test(role) ? title(role) :
    role.startsWith("character:") ? "Character" : "Role");
  return <article class="sys-line sys-log">
    <div class="row">
      <span class="pill" data-tone={tone}>{level}</span>
      <strong>{areaLabel(row.area)}</strong>
      {row.turnSeq != null && <span class="pill">Turn #{row.turnSeq}</span>}
      {name && <span class="pill">{name}</span>}
      {row.modelId && <span class="pill">{words(row.modelId, "Model")}</span>}
      {row.durationMs != null && <span class="pill">{count(row.durationMs)} ms</span>}
      {row.status != null && <span class="pill">{title(String(row.status), "Status")}</span>}
      {Number.isFinite(at) && <time dateTime={row.iso ?? new Date(at).toISOString()}>{date(at)} {logTime.format(at)}</time>}
    </div>
    <p>{words(row.message, "See details")}</p>
    <details><summary>Technical IDs</summary><pre>{JSON.stringify(row,null,2)}</pre></details>
  </article>;
}
function LogJob({client,selected,choose}:SectionProps & {selected:string;choose(id:string):void}) {
  const pages = usePages();
  const jobs = useGet<Page<{jobId:string;purpose:string;createdAt:number}>>(client,"/jobs" + query({cursor:pages.cursor}));
  if (!jobs.data) return <ReadStatus {...jobs} label="Jobs" />;
  return <div>
    <Choice label="Job" value={selected} onChange={choose} options={[["","All jobs"],
      ...jobs.data.items.map(row => [row.jobId,stamp(row.createdAt) + " · " + words(row.purpose,"Job")] as const)]} />
    <PageButtons {...pages} next={jobs.data.nextCursor} move={v => { choose(""); pages.move(v); }} />
  </div>;
}
function Logs({ client,story,veilOpen }: SectionProps & {veilOpen?:boolean}) {
  const pages = usePages();
  const [filters, change] = useState<Record<string,string>>({worldId:veilOpen ? story?.worldId ?? "" : "",level:"",area:""});
  const [liveTail, follow] = useState(true);
  const [typing, type] = useState(false);
  const read = useWatch<Page<Log>>(client, "/runtime/logs" + query({ ...filters, cursor: pages.cursor, limit: 50 }),
    liveTail && !pages.cursor ? 2000 : false, typing ? 250 : 0);
  const following = liveTail && !pages.cursor && !read.hidden;
  function filter(next: Record<string,string>, input = false) {
    type(input);
    change({ ...filters, ...next });
    pages.reset();
  }
  const repeated = new Map<string,number>();
  return <section class="sys-card sys-logs stack">
    <div class="row"><h2>Structured Logs</h2>
      <button aria-pressed={liveTail} onClick={() => follow(!liveTail)}>Live Tail</button>
      <span class="pill" data-tone={following ? "info" : "muted"}>{following ? "◔ Following (2s)" : "Paused"}</span>
      <button onClick={read.refresh}>Refresh</button>
    </div>
    <div class="row sys-log-chips" role="group" aria-label="Quick filters">
      {logFilters.filter(([, ,area])=>veilOpen || area!=="turn,seat,draft").map(([label,level,area]) => <button key={label}
        aria-pressed={filters.level === level && filters.area === area}
        onClick={() => filter({level,area})}>{label}</button>)}
    </div>
    <div class="sys-grid">
      <Choice label="Level" value={filters.level} options={levelOptions} onChange={level => filter({level})} />
      <Choice label="Area" value={filters.area} options={areaOptions.filter(([value])=>
        veilOpen || !["turn,seat,draft","turn","seat","draft"].includes(value))} onChange={area => filter({area})} />
      {veilOpen && <><Search label="Turn" value={filters.turnSeq ?? ""} change={value => filter({turnSeq: value.replace(/\D/g, "")}, true)} />
      <WorldPicker client={client} value={filters.worldId ?? ""} choose={worldId => filter({worldId})} />
      <LogJob client={client} selected={filters.jobId ?? ""} choose={jobId => filter({jobId})} /></>}
    </div>
    {(!read.data || read.error) && <ReadStatus {...read} label="Logs" />}
    {read.data && <>
      {read.data.items.map(row => {
        const key = JSON.stringify([row.ts ?? row.timestamp,row.event,row.area,row.seatId,row.turnSeq,row.jobId,row.message]);
        const occurrence = repeated.get(key) ?? 0;
        repeated.set(key, occurrence + 1);
        return <LogEntry key={key + occurrence} row={row}/>;
      })}
      {!read.error && !read.data.items.length && <p>No log entries match these filters.</p>}
      <PageButtons {...pages} next={read.data.nextCursor} />
    </>}
  </section>;
}

type Session = { sessionId: string; deviceLabel: string; principalKind: string; lastSeenAt: number };
function Sessions({ client }: SectionProps) {
  const read = useRead(async signal => {
    const [current, list] = await Promise.all([client.get<{ sessionId: string }>("/auth/session",signal),
      client.get<Session[]>("/auth/sessions",signal)]);
    return { current: current.sessionId, list };
  }, [client]);
  if (!read.data) return <ReadStatus label="Web sessions" {...read} />;
  const { current, list } = read.data;
  const others = list.filter(row => row.sessionId !== current && row.principalKind === "owner");
  return <section class="sys-card stack">
    <h2>Web Sessions</h2>
    {list.map(row => <div class="row" key={row.sessionId}>
      <strong>{words(row.deviceLabel, "Browser")}</strong>
      <small>{stamp(row.lastSeenAt)}</small>
      {row.sessionId === current ? <span class="pill">This browser</span> :
        <Action perform={async () => {
          await client.write("/auth/sessions/" + id(row.sessionId), {}, undefined, "DELETE");
          read.refresh();
        }}>Sign out</Action>}
    </div>)}
    <Action disabled={!current || !others.length} confirm="End all other owner sessions shown here?" perform={async () => {
      const results = await Promise.allSettled(others.map(row =>
        client.write("/auth/sessions/" + id(row.sessionId), {}, undefined, "DELETE")));
      if (results.some(result => result.status === "rejected")) throw Error("Some sessions remain active");
      read.refresh();
    }}>Sign out other browsers</Action>
  </section>;
}

type Check = { channel:string;current:string;version:string;needed:number;available:number;updateAvailable:boolean;
  schemaVersion?:number;releaseSeq?:number;restartAllowed?:boolean };
type UpdateStage = {stage:string;channel?:string;version?:string;schemaVersion?:number;releaseSeq?:number;restartAllowed?:boolean};
function RestoreChoice({ client,rollback }: SectionProps & {rollback(id:string):Promise<void>}) {
  const pages = usePages();
  const list = useGet<Page<Backup>>(client,"/backups" + query({cursor:pages.cursor}));
  const [verified,select] = useState<Backup>();
  const [confirmed,confirm] = useState(false);
  return <div class="callout stack" data-tone="warn">
    <strong>A database change requires a matching pre-upgrade .rpe-backup.</strong>
    <p>Choose the backup made before this upgrade. Restoring it replaces later changes.</p>
    {!list.data ? <ReadStatus {...list} label="Backups" /> : <>
      {!list.data.items.length && <p>No saved backups on this page.</p>}
      {list.data.items.map(row => <div class="row" key={row.id}>
        <strong>{stamp(row.createdAt)} · {bytes(row.byteSize)}</strong>
        <Action perform={async () => {
          select(undefined);confirm(false);
          const result = await client.write<{verified:boolean}>("/backups/" + id(row.id) + "/verify",{});
          if (!result.verified) throw Error("Verification failed.");
          select(row);
        }}>Verify and select</Action>
        {verified?.id === row.id && <span class="pill" data-tone="pos">Verified</span>}
      </div>)}
      <PageButtons {...pages} next={list.data.nextCursor} move={cursor => {
        select(undefined);confirm(false);pages.move(cursor);
      }} />
    </>}
    {verified && <>
      <Checks label={"Restore the verified pre-upgrade backup from " + stamp(verified.createdAt)}
        selected={confirmed} change={confirm} />
      <Action disabled={!confirmed} confirm="Roll back and replace the current database with this backup?"
        perform={() => rollback(verified.id)}>Rollback with verified restore</Action>
    </>}
  </div>;
}
function Updates({ client }: SectionProps) {
  const [selected, select] = useState<string>();
  const [check, set] = useState<Check>();
  const [pair, requireBackup] = useState(false);
  const [watch,monitor] = useState(false);
  const action = useAction();
  const status = useWatch<UpdateStage>(client,"/runtime/update/status",action.busy || watch ? 1500 : false);
  const current = status.data;
  const channel = selected ?? current?.channel ?? "alpha";
  const consent = current?.restartAllowed ?? check?.restartAllowed;
  const schemaVersion = current?.schemaVersion ?? check?.schemaVersion;
  const releaseSeq = current?.releaseSeq ?? check?.releaseSeq;
  useEffect(() => {
    if (current && ["healthy","rolled_back","failed","interrupted"].includes(current.stage)) monitor(false);
  },[current]);
  async function rollback(restoreBackupId?:string) {
    try {
      await client.write("/runtime/update/rollback",restoreBackupId ? {restoreBackupId} : {});
      requireBackup(false);
      set(undefined);
      monitor(true);
      status.refresh();
    } catch (error) {
      if (error instanceof StudioError && error.error.code === "schema_rollback_requires_backup" && !restoreBackupId) {
        requireBackup(true);
        return;
      }
      throw error;
    }
  }
  return <section class="sys-card stack">
    <div class="row"><h2>Ed25519 Self-Updater</h2><button onClick={status.refresh}>Refresh status</button></div>
    <fieldset disabled={action.busy} class="stack">
      <div class="row">
        <Choice label="Channel" value={channel} onChange={value => { select(value); set(undefined); }}
          options={[["alpha","Alpha"],["beta","Beta"],["rc","RC"],["stable","Stable"]]} />
        <button onClick={() => action.run(async () => {
          set(undefined);
          set(await client.get<Check>("/runtime/update" + query({ channel })));
        })}>Check for updates</button>
      </div>
      {check && <>
        <p>{words(check.current,"Installed")} → {words(check.version,"New version")} · {bytes(check.needed)} needed · {bytes(check.available)} free</p>
        {!check.updateAvailable && <p>You’re up to date.</p>}
        {check.needed > check.available && <p role="alert">Free more disk space before updating.</p>}
      </>}
      <div class="row">
        <span class="pill">Restart · {consent==null ? "Unavailable" : consent ? "Allowed" : "Approval required"}</span>
        <span class="pill">Schema version · {schemaVersion ?? "Unknown"}</span>
        <span class="pill">Release sequence · {releaseSeq ?? "Unknown"}</span>
      </div>
      {current && <p role="status">Update stage · {title(current.stage)} {words(current.version ?? "", "")}</p>}
      <small>The Legacy Compiler runs before switching releases. The new server then has 30 seconds to report ready.</small>
      {watch && <button onClick={() => monitor(false)}>Stop watching</button>}
      <Problem error={status.error} />
      <div class="row">
        <button class="primary" disabled={!check?.updateAvailable || check.needed > check.available || pair}
          onClick={() => action.run(async () => {
            await client.write("/runtime/update", { action:"apply",channel, expectedVersion: check!.version });
            set(undefined);
            status.refresh();
            monitor(true);
          })}>Apply · Update now</button>
        <Action confirm="Roll back to the previous release?" disabled={pair}
          perform={() => rollback()}>Rollback</Action>
        <Action confirm="Restart when active work has finished?" done="Restart requested" disabled={consent === false}
          perform={() => client.write("/runtime/restart", {})}>Restart</Action>
      </div>
      <small>rpe allow restart-command · {consent == null ? "Consent checked on the server at restart" :
        consent ? "Server approved" : "Server consent required"}</small>
      <Problem error={action.error} />
    </fieldset>
    {pair && <><RestoreChoice client={client} rollback={rollback} />
      <button onClick={() => requireBackup(false)}>Cancel rollback</button></>}
  </section>;
}

export function RuntimeSection(props: SectionProps & {veilOpen?:boolean}) {
  return <>
    <Runtime {...props} />
    <Logs {...props} />
    <Updates {...props} />
    <Sessions {...props} />
  </>;
}

function Retention({ client, story, refresh }: SectionProps & { refresh(): void }) {
  const [preview, set] = useState<Preview & { beforeMs: number; keepBackups: number }>();
  const [result, show] = useState<Preview>();
  const action = useAction();
  return <div class="stack">
    <div class="row sys-retention"><h3>Retention</h3><a href={storyHome(story) + "/system/settings"}>Retention settings</a>
      <button disabled={action.busy} onClick={() => action.run(async () => {
        set(undefined);
        show(undefined);
        const { values } = await client.get<{ values: Record<string, number> }>(
          "/settings/values?keys=retention.days,retention.keepBackups");
        const plan = { beforeMs: Math.max(0, Date.now() - values["retention.days"] * 86400000), keepBackups: values["retention.keepBackups"] };
        const summary = await client.write<Preview>("/storage/tidy", { ...plan, dryRun: true });
        if (!summary.dryRun) throw Error("Expected a preview");
        set({ ...summary, ...plan });
      })}>Tidy now</button>
    </div>
    {preview && <div class="callout stack">
      <strong>Preview · {bytes(preview.bytes)} to clear</strong>
      <p>{preview.sessions} expired sessions · {preview.backups} old backups · Keep at least {preview.keepBackups} backups</p>
      <div class="row">
        <button onClick={() => set(undefined)} disabled={action.busy}>Cancel</button>
        <button class="danger" disabled={action.busy || (!preview.sessions && !preview.backups)} onClick={() => action.run(async () => {
          show(await client.write<Preview>("/storage/tidy", { dryRun: false, beforeMs: preview.beforeMs, keepBackups: preview.keepBackups }));
          set(undefined);
          refresh();
        })}>Prune listed items</button>
      </div>
    </div>}
    {result && <p role="status">Cleared {result.sessions} sessions and {result.backups} backups.</p>}
    <Problem error={action.error} />
  </div>;
}

function Backups({ client, refresh }: SectionProps & { refresh(): void }) {
  const pages = usePages();
  const list = useGet<Page<Backup>>(client, "/backups" + query({ cursor: pages.cursor }));
  return <section class="sys-card stack">
    <div class="row"><h2>Online Backups</h2>
      <Action primary done="Backup created" perform={async () => {
        await client.write("/backups", {});
        pages.reset();
        list.refresh();
        refresh();
      }}>Create .rpe-backup</Action>
    </div>
    <p>Restore checks the archive checksum before replacing the current database.</p>
    {!list.data ? <ReadStatus {...list} label="Backups" /> : <>
      {!list.data.items.length && <p>No saved backups yet.</p>}
      {list.data.items.map(row => {
        const path = "/backups/" + id(row.id);
        return <div class="row sys-line" key={row.id}>
          <strong>{stamp(row.createdAt)}</strong><small>{bytes(row.byteSize)}</small>
          <a download href={"/api/v1" + path + "/download"}>Download .rpe-backup</a>
          <Action done="Checksum verified" perform={async () => {
            const result = await client.write<{ verified: boolean }>(path + "/verify", {});
            if (!result.verified) throw Error("Unverified archive");
          }}>Verify</Action>
          <Action confirm={"Replace the database with the backup from " + stamp(row.createdAt) + "?"}
            done="Restore requested" perform={() => client.write(path + "/restore", {})}>Restore</Action>
        </div>;
      })}
      <PageButtons {...pages} next={list.data.nextCursor} />
    </>}
  </section>;
}

function Bundles({ client, story }: SectionProps) {
  const [world, choose] = useState(story?.worldId ?? "");
  const [include, check] = useState(false);
  const [file, select] = useState<File>();
  const [imported, report] = useState<string>();

  return <section class="sys-card stack">
    <h2>World bundles</h2>
    <WorldPicker client={client} value={world} choose={choose} />
    <Checks label="Include story branches and chronicle" selected={include} change={check} />
    {world && client.worldExportUrl && <a download href={client.worldExportUrl(world, include)}>
      Export .rpe-world</a>}
    {client.importWorld && <><label>Choose a world bundle<input type="file" accept=".rpe-world" onChange={e => {
      select(e.currentTarget.files?.[0]);
      report(undefined);
    }} /></label>
    <Action disabled={!file} perform={async () => {
      const result = await client.importWorld!(file!);
      report(result.title);
      select(undefined);
    }}>Import .rpe-world</Action></>}
    {imported && <p role="status">Imported {words(imported, "world")} · <a href="#/worlds">Open library</a></p>}
  </section>;
}

export function StorageSection(props: SectionProps & {veilOpen?:boolean}) {
  const { client } = props;
  const status = useGet<{ storage: { mode: string } }>(client, "/status");
  const db = useGet<Database>(client, "/storage");
  const data = db.data;
  const [revision, set] = useState(0);
  return <>
    <section class="sys-card stack">
      <h2>Database</h2>
      {data ? <>
        <div class="row">
          <strong>{status.data?.storage.mode === "external" ? "External " : status.data ? "Local " : ""}PostgreSQL</strong>
          <span class="pill" data-tone={data.healthy ? "pos" : "warn"}>{data.healthy ? "Healthy" : "Needs attention"}</span>
          {bytes(data.byteSize)}
        </div>
        <p>{data.pgvector.enabled ? "pgvector is enabled for similarity search." :
          "Without pgvector, search uses words, similar spellings and relationships."}</p>
        <div class="sys-table"><table>
          <thead><tr><th>Category</th><th>Count</th><th>Oldest</th><th>Size</th></tr></thead>
          <tbody>{data.categories.map(row => <tr>
            <td>{title(row.category)}</td><td>{count(row.count)}</td>
            <td>{row.oldest ? date(row.oldest) : "—"}</td><td>{bytes(row.bytes)}</td>
          </tr>)}</tbody>
        </table></div>
      </> : <ReadStatus {...db} label="Database" />}
      <Retention story={props.story} client={client} refresh={() => { db.refresh(); set(n => n + 1); }} />
    </section>
    <Backups key={revision} client={client} refresh={db.refresh} />
    {props.veilOpen && <Bundles {...props} />}
  </>;
}

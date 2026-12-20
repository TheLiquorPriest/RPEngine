// UX §§9.13–9.14 and API §11.10–11. Keep maintenance explicit, preview retention and never replay a write.
import { useState } from "preact/hooks";
import { Action, Checks, Choice, count, date, id, PageButtons, Problem, query, ReadStatus, Search, stamp, title,
  useAction, useGet, usePages, useRead, useWatch, words, WorldPicker, type Page, type SectionProps } from "./controls";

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
  "control-main": { heapMiB: number; rssMiB: number; activeTasks: number };
  "worker-actor"?: { actors: { heapMiB: number }[]; maxActors: number };
  "worker-terminal"?: Pool;
  "worker-blueprint": Pool & { maxHeapMiB: number; maxFuel: number };
  capMiB?: number; services?: Service[];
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
  const denominator = Math.max(total, sample.capMiB ?? 0, 1);
  return <>
    <h3>Memory Budget</h3>
    <div class="row"><strong>{mib(total)} heap used</strong>
      {sample.capMiB ? <span> / {mib(sample.capMiB)} cap</span> : <small>Shared cap unavailable</small>}</div>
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

function Runtime({ client }: SectionProps) {
  const read = useWatch<Resources>(client, "/runtime/resources", 4000);
  const tasks = read.data?.["worker-terminal"]?.tasks;
  if (!read.data) return <ReadStatus {...read} label="Resources" />;
  return <section class="sys-card stack">
    <div class="row"><h2>Runtime &amp; Resources</h2><button onClick={read.refresh}>Refresh</button></div>
    <Problem error={read.error} />
    <Memory sample={read.data} />
    <h3>Terminal Tasks</h3>
    {tasks?.length ? tasks.map(task => <div class="row" key={task.id}>
      <strong>{title(task.name.replace(/([a-z])([A-Z])/g, "$1 $2"), "Background task")}</strong>
      <small>Running · {Math.max(0, Math.floor((Date.now() - task.startMs) / 1000))} s</small>
      {task.progress != null && <progress value={task.progress} max={1} />}
      <Action perform={async () => {
        await client.write("/runtime/resources/tasks/" + id(task.id) + "/cancel", {});
        read.refresh();
      }}>Cancel</Action>
    </div>) : <p>No active terminal tasks.</p>}
  </section>;
}

type Log = { level: string; area: string; message: string; timestamp: number; turnSeq?: number; jobId?: string; worldId?: string };
function Logs({ client }: SectionProps) {
  const pages = usePages();
  const [filters, change] = useState<Record<string,string>>({});
  const read = useGet<Page<Log>>(client, "/runtime/logs" + query({ ...filters, cursor: pages.cursor }), 250);
  return <section class="sys-card stack">
    <div class="row"><h2>Structured Logs</h2><button onClick={read.refresh}>Refresh</button></div>
    <div class="sys-grid">{Object.entries({ level: "Level", area: "Area", worldId: "World", turnSeq: "Turn", jobId: "Job" })
      .map(([key,label]) => <Search key={key} label={label} value={filters[key] ?? ""} change={value => {
        change({ ...filters, [key]: value });
        pages.reset();
      }} />)}</div>
    {read.data ? <>
      {read.data.items.map(row => <article class="sys-line">
        <div class="row"><span class="pill">{title(row.level, "Log")}</span><strong>{title(row.area, "System")}</strong>
          {row.timestamp != null && <small>{stamp(row.timestamp)}</small>}</div>
        <p>{words(row.message, "See details")}</p>
        <details><summary>Technical IDs</summary><pre>{JSON.stringify(row,null,2)}</pre></details>
      </article>)}
      {!read.data.items.length && <p>No matching entries on this page.</p>}
      <PageButtons {...pages} next={read.data.nextCursor} />
    </> : <ReadStatus {...read} label="Logs" />}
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

type Check = { channel: string; current: string; version: string; needed: number; available: number; updateAvailable: boolean };
function Updates({ client }: SectionProps) {
  const [channel, select] = useState("release");
  const [check, set] = useState<Check>();
  const action = useAction();
  const status = useWatch<{ stage: string; version?: string }>(client, "/runtime/update/status", action.busy ? 1500 : false);
  return <section class="sys-card stack">
    <h2>Self-Update &amp; Restart</h2>
    <fieldset disabled={action.busy}>
      <div class="row">
        <Choice label="Channel" value={channel} onChange={value => { select(value); set(undefined); }}
          options={[["alpha","Alpha"],["beta","Beta"],["release","Release"]]} />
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
      {status.data && <p role="status">Update stage · {title(status.data.stage)} {words(status.data.version ?? "", "")}</p>}
      <Problem error={status.error} />
      <div class="row">
        <button class="primary" disabled={!check?.updateAvailable || check.needed > check.available}
          onClick={() => action.run(async () => {
            await client.write("/runtime/update/apply", { channel, expectedVersion: check!.version });
            set(undefined);
            status.refresh();
          })}>Update now</button>
        <Action confirm="Restart when active work has finished?" done="Restart requested"
          perform={() => client.write("/runtime/restart", {})}>Restart</Action>
      </div>
      <Problem error={action.error} />
    </fieldset>
  </section>;
}

export function RuntimeSection(props: SectionProps) {
  return <>
    <Runtime {...props} />
    <Logs {...props} />
    <Updates {...props} />
    <Sessions {...props} />
  </>;
}

function Retention({ client, refresh }: SectionProps & { refresh(): void }) {
  const [preview, set] = useState<Preview & { beforeMs: number; keepBackups: number }>();
  const [result, show] = useState<Preview>();
  const action = useAction();
  return <div class="stack">
    <div class="row"><h3>Retention</h3><a href="#/system/settings">Retention settings</a>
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

export function StorageSection(props: SectionProps) {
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
      <Retention client={client} refresh={() => { db.refresh(); set(n => n + 1); }} />
    </section>
    <Backups key={revision} client={client} refresh={db.refresh} />
    <Bundles {...props} />
  </>;
}

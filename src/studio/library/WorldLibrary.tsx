// UX §§3, 5.4, 9.3, 10–12 and API §§2, 11. Fetch only one shelf and the selected world's branches.
import { useMemo, useRef, useState } from "preact/hooks";
import { Dialog } from "../components";
import { VOICES, PALETTES } from "../tokens";
import { explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { StarterPicker, UpgradeBanner, WorkshopLaunch } from "./FirstRunOnboarding";
import { createHttpLibraryClient, destination, enc, type Branch, type Destination, type Job,
  type LibraryClient, type LibraryProps, type World } from "./client";

type Host = Required<LibraryProps>;
const date = new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });
const pagePath = (path: string, size: number, cursor?: string) =>
  path + "?limit=" + (size + 1) + (cursor ? "&cursor=" + enc(cursor) : "");

function Jobs({ client, onNavigate }: Host) {
  const pages = usePages();
  const jobs = useRead(signal => client.get<{ items: Job[]; nextCursor:string|null }>(
    "/jobs?limit=25"+(pages.cursor?"&cursor="+enc(pages.cursor):""), signal), [client,pages.cursor]);
  const action = useAction();
  if (!jobs.data) return <ReadStatus label="Active jobs" {...jobs} />;
  const active = jobs.data.items.filter(job => ["starting", "active", "running", "queued", "working", "pending"].includes(job.status));
  if (!active.length && !pages.previous && !jobs.data.nextCursor) return null;
  return <aside class="library-jobs row">
    <strong>Active Cross-World Jobs</strong>
    {active.map(job => <div class="row" key={job.jobId}>
      <span>{job.worldTitle && words(job.worldTitle, "World") + " · "}{words(job.title ?? job.purpose ?? "", "Background job")}</span>
      <button disabled={action.busy || job.status==="starting"} onClick={() => void action.run(async () => {
        await client.write("/jobs/" + enc(job.jobId) + "/cancel", {});
        jobs.refresh();
      })}>Cancel</button>
    </div>)}
    {!active.length && <small>No active jobs on this page</small>}
    <PageButtons {...pages} next={jobs.data.nextCursor}/>
    <button class="ghost" onClick={() => onNavigate("#/system/jobs")}>All jobs</button>
    {action.error && <p role="alert">{explain(action.error)}</p>}
  </aside>;
}

function Branches({ world, client, onNavigate }: Host & { world: World }) {
  const pages = usePages();
  const rows = useRead(signal => client.get<Branch[]>(pagePath("/worlds/" + enc(world.worldId) + "/branches", 40, pages.cursor),
    signal), [world.worldId, client, pages.cursor]);
  if (!rows.data) return <ReadStatus {...rows} label="Story branches" />;
  const live = rows.data.slice(0, 40).filter(b => b.disposition === "live");
  return <section class="stack">
    {live.length ? live.map(b => <button key={b.branchId} onClick={() => onNavigate(destination({ worldId: world.worldId, branchId: b.branchId }))}>
      {words(b.label, "Story branch")}{!b.parentBranchId && " · Main story"}
    </button>) : <p>No active stories on this page. Start a branch from an opening scenario.</p>}
    <PageButtons {...pages} next={rows.data.length > 40 ? rows.data[39].branchId : null} />
  </section>;
}

function WorldCard({ world, refresh, ...host }: Host & { world: World; refresh(): void }) {
  const { client, onNavigate } = host;
  const [dialog, set] = useState<"delete" | "open" | "archive">();
  const { busy, run, error } = useAction();
  const title = words(world.title, "Untitled world");
  const base = "/worlds/" + enc(world.worldId);
  const dateEdited = date.format(new Date(world.updatedAt));
  const counts = [world.entityCount, world.placeCount, world.castCount, world.activeBranchCount];
  const shade = PALETTES[world.surfaceVoice].light["--accent"];
  const closed = world.archived;
  return <article class="library-card stack" style={{ "--cover": shade }}>
    <div class="row library-imprint">
      <span><i aria-hidden="true" />{VOICES[world.surfaceVoice]}</span>
      <small>Last Edited {dateEdited}</small>
    </div>
    <h2>{title}</h2>
    {closed && <span class="pill">Archived</span>}
    <dl class="library-counts">{["Entities", "Places", "Cast", "Active Branches"].map((name, i) =>
      <div key={name}><dt>{name}</dt><dd>{counts[i].toLocaleString("en-US")}</dd></div>)}</dl>
    <strong>Opening Scenes ({world.openings.length})</strong>
    {!closed && !!world.openings.length && <div class="stack">
      <div class="row">{world.openings.map(opening => <button key={opening.openingId} disabled={busy}
        onClick={() => void run(async () => {
          const branch = await client.write<Branch>(base + "/branches", {
            parentBranchId: "main", label: opening.label, openingId: opening.openingId,
          });
          const path = { play:"play", table:"stage/campfire", showrun:"play", workshop:"workshop/drafting",
            solo_play: "play", vtt_table: "stage/campfire", book_showrun: "play", world_forge: "workshop/drafting" };
          onNavigate(destination({ worldId: world.worldId, branchId: branch.branchId }, path[opening.modePreset]));
        })}>{words(opening.label, "Start a branch")}</button>)}</div>
    </div>}
    <div class="row library-tools">
      {closed ? <button disabled={busy} onClick={() => void run(async () => {
        await client.write(base, { archived: false }, undefined, "PATCH");
        refresh();
      })}>Restore</button> : <button class="primary" disabled={busy} onClick={() => set("open")}>Open</button>}
      <button disabled={busy} onClick={() => void run(async () => {
        const copy = await client.write<Destination>(base + "/duplicate", {});
        onNavigate(destination(copy));
      })}>Duplicate</button>
      <a href={client.exportWorld(world.worldId)} download>Export (.rpe-world)</a>
      {!closed && <button disabled={busy} onClick={() => set("archive")}>Archive</button>}
      <button disabled={busy} class="danger" onClick={() => set("delete")}>Delete</button>
    </div>
    {dialog === "open" && <Dialog title={"Open “" + title + "”"} close={() => set(undefined)}>
      <Branches {...host} world={world} />
    </Dialog>}
    {(dialog === "archive" || dialog === "delete") && <Dialog busy={busy} close={() => set(undefined)}
      title={(dialog === "delete" ? "Delete" : "Archive") + " “" + title + "”?"}>
      {title !== world.title && <details><summary>Technical IDs</summary><p>{world.title}</p></details>}
      <p>{world.activeBranchCount} {world.activeBranchCount === 1 ? "active branch" : "active branches"}. {dialog === "delete"
        ? "This removes the world and all its stories. This cannot be undone." : "You can restore this world from the library."}</p>
      <div class="row">
        <button disabled={busy} onClick={() => set(undefined)}>Cancel</button>
        <button class={dialog === "delete" ? "danger" : "primary"} disabled={busy} onClick={() => void run(async () => {
          if (dialog === "delete") await client.write(base, { confirmationToken: world.worldId }, undefined, "DELETE");
          else await client.write(base, { archived: true }, undefined, "PATCH");
          set(undefined);
          refresh();
        })}>{dialog === "delete" ? "Delete World" : "Archive World"}</button>
      </div>
      {error && <p role="alert">{explain(error)}</p>}
    </Dialog>}
    {!dialog && error && <p role="alert">{explain(error)}</p>}
  </article>;
}

export function WorldLibrary({ client: supplied, onNavigate }: LibraryProps) {
  const client = useMemo<LibraryClient>(() => supplied ?? createHttpLibraryClient(), [supplied]);
  const host = { client, onNavigate };
  const pages = usePages();
  const worlds = useRead(signal => client.get<World[]>(pagePath("/worlds", 12, pages.cursor), signal), [client, pages.cursor]);
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  return <main class="library wrap stack">
    <UpgradeBanner {...host} />
    <div class="row library-head">
      <h1>World &amp; Story Library</h1>
      <button class="primary" onClick={() => onNavigate("#/start")}>New world</button>
      <input type="file" hidden ref={input} accept=".rpe-world" onChange={e => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (file) void action.run(async () => onNavigate(destination(await client.importWorld(file))));
      }} />
      <button disabled={action.busy} onClick={() => input.current?.click()}>Import (.rpe-world)</button>
    </div>
    {action.error && <p role="alert">{explain(action.error)}</p>}
    <Jobs {...host} />
    {!worlds.data ? <ReadStatus label="Worlds" {...worlds} /> : <>
      {worlds.data.length ? <div class="library-grid">{worlds.data.slice(0, 12).map(world =>
        <WorldCard key={world.worldId} {...host} world={world} refresh={worlds.refresh} />)}</div> :
        <div class="empty stack"><h2>{pages.previous ? "No more worlds" : "Start your first story"}</h2>
          <p>Choose a starter or import a story below.</p></div>}
      <PageButtons {...pages} next={worlds.data.length > 12 ? worlds.data[11].worldId : null} />
    </>}
    <StarterPicker {...host} path="play" />
    <WorkshopLaunch {...host} />
  </main>;
}

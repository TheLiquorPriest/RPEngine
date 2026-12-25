// UX §9.5 and API §11.3. One binding per role, with atomic multi-role and named profile changes.
import { useUnsavedChanges } from "../shell/SheetStack";
import { useState } from "preact/hooks";
import { Action, Checks, Choice, count, Dialog, effort, id, PageButtons, Problem, query, ReadStatus, title,
  useAction, useGet, usePages, words, type Page, type SectionProps, type StudioClient } from "./controls";
import { connectionName, connectionPath, isApp, type Connection, type ModelList } from "./ConnectionsSection";

type Binding = { connectionId: string; modelId: string; effort: string };
export type Agent = Partial<Binding> & {
  role: string; name: string; enabled: boolean; layer: string; tier: string; desk: string;
  promptTokens: number; toolTokens: number; profileId?: string; updateAvailable?: boolean;
  skills?: Record<string, string>; limits?: Record<string, number>; sampling?: Record<string, number>;
};
export const agentName = (a: Agent) => words(a.name, title(a.role, "Company member"));
type Profile = { profileId: string; name: string; bindings: Record<string, Binding> };
type Props = { client: StudioClient; rows: Agent[]; refresh(): void };

function Profiles({ client, rows, refresh }: Props) {
  const [name, set] = useState("");
  useUnsavedChanges(!!name);
  const pages = usePages();
  const read = useGet<Page<Profile>>(client, "/profiles" + query({ cursor: pages.cursor }));
  const ready = rows.length && rows.every(a => a.connectionId && a.modelId && a.effort);
  const bindings = Object.fromEntries(rows.map(({ role, connectionId, modelId, effort }) => [role, { connectionId, modelId, effort }]));
  return <section class="sys-card stack">
    <h2>Named Company Profiles</h2>
    {!read.data ? <ReadStatus {...read} label="Profiles" /> : <>
      {read.data.items.map(row => {
        const path = "/profiles/" + id(row.profileId);
        const active = !!rows.length && rows.every(a => a.profileId === row.profileId);
        return <article key={row.profileId} class="row">
          <strong>{({ "fast-rehearsal":"Fast Rehearsal", "balanced-chapter":"Balanced Chapter",
            "max-literary":"Max Literary" } as Record<string,string>)[row.name] ?? words(row.name, "Company profile")}</strong>
          {active && <span class="pill" data-tone="pos">Active</span>}
          <Action primary={!active} disabled={active} perform={async () => {
            await client.write("/guidance" + path + "/apply", {});
            refresh();
          }}>Apply Profile</Action>
          {!row.profileId.startsWith("guidance:") && <><Action disabled={!ready} confirm="Replace these saved choices with the current company?" perform={async () => {
            await client.write(path, { name: row.name, bindings }, undefined, "PUT");
            read.refresh();
          }}>Replace</Action>
          <Action confirm="Delete this profile?" perform={async () => {
            await client.write(path, {}, undefined, "DELETE");
            read.refresh();
            refresh();
          }}>Delete</Action></>}
        </article>;
      })}
      <PageButtons {...pages} next={read.data.nextCursor} />
      <div class="row">
        <label data-draft-owner>Profile name<input value={name} onInput={e => set(e.currentTarget.value)} /></label>
        <Action disabled={!name.trim() || !ready} perform={async () => {
          await client.write("/profiles", { name: name.trim(), bindings });
          set("");
          pages.reset();
          read.refresh();
        }}>Save current company</Action>
      </div>
      {!ready && <small>Choose a connection, model and effort for every role to save a profile.</small>}
    </>}
  </section>;
}

function Models({ client, connection, first, select }: {
  client: StudioClient; connection: Connection; first: Agent; select(value?: Binding): void;
}) {
  const pages = usePages();
  const read = useGet<ModelList>(client, connectionPath(connection) + "/models" + query({ cursor: pages.cursor }));
  const [modelId, choose] = useState(connection.id === first.connectionId ? first.modelId : connection.modelId);
  const [level, set] = useState("");
  const model = read.data?.models.find(m => m.modelId === modelId);
  if (!read.data) return <ReadStatus {...read} label="Models" />;
  return <>
    <PageButtons {...pages} next={read.data.nextCursor} move={cursor => {
      choose(undefined);
      set("");
      select();
      pages.move(cursor);
    }} />
    <Choice label="Model" value={model?.modelId ?? ""} options={[["", "Choose model"],
      ...read.data.models.map(m => [m.modelId, words(m.name, "Provider model")] as const)]}
      onChange={value => { choose(value); set(""); select(); }} />
    {model && <Choice label="Effort" value={level} onChange={value => {
      set(value);
      select(value ? { connectionId: connection.id, modelId: model.modelId, effort: value } : undefined);
    }} options={[["", "Choose effort"], ...model.efforts.map(v => [v,effort(v)] as const)]} />}
  </>;
}

function Prompt({ client, role }: { client: StudioClient; role: string }) {
  const read = useGet<{ content: string }>(client, "/files/content" + query({ path: ".agents/" + role + "/system-prompt.md", full: true }));
  return read.data ? <pre>{read.data.content}</pre> : <ReadStatus {...read} label="Prompt" />;
}

function Edit({ client, rows, refresh, connections, close }: Props & { connections: Connection[]; close(): void }) {
  const first = rows[0];
  const single = rows.length === 1;
  const [connectionId, choose] = useState(first.connectionId ?? "");
  const [binding, select] = useState<Binding>();
  const [changed, mark] = useState(false);
  const [enabled, toggle] = useState(single && first.enabled);
  const [open, show] = useState(false);
  const [skills, set] = useState(Object.entries(first.skills ?? {}));
  const connection = connections.find(c => c.id === connectionId);
  const save = useAction();
  const numberFields = { limits: { maxTokens: "Output tokens", maxTurns: "Turns" },
    sampling: { temperature: "Temperature", topP: "Top P" } };
  return <Dialog drawer title={single ? agentName(first) : "Edit " + rows.length + " roles"} close={close} busy={save.busy}>
    <form class="fields" onSubmit={e => {
      e.preventDefault();
      if (e.submitter && e.submitter.getAttribute("type") !== "submit") return;
      const form = new FormData(e.currentTarget);
      const edits = (group: "limits" | "sampling") => {
        const values = { ...first[group] };
        for (const name of Object.keys(numberFields[group])) {
          if (form.get(name)) values[name] = Number(form.get(name));
          else delete values[name];
        }
        return values;
      };
      void save.run(async () => {
        await client.write("/agents/" + id(first.role), { ...binding, roles: rows.slice(1).map(a => a.role),
          ...single && { enabled, skills: Object.fromEntries(skills), limits: edits("limits"), sampling: edits("sampling") } },
          undefined, "PATCH");
        refresh();
        close();
      });
    }}>
      <Choice label="Connection" value={connectionId} onChange={value => { choose(value); select(undefined); mark(true); }}
        options={[["", "Choose a connection"], ...connections.map(c => [c.id,connectionName(c)] as const)]} />
      {connection && (isApp(connection) ? <>
        <p>Model and effort follow the local app. Story roles require passing all three isolation checks.</p>
        {connection.modelId && connection.acpStatus === "approved" &&
          <Action done="App model selected" perform={async () => {
            const result = await client.write<{ modelId: string; effort: string }>(connectionPath(connection) + "/test",
              { modelId: connection.modelId });
            select({ connectionId, modelId: result.modelId, effort: result.effort });
          }}>Test and use {title(connection.modelId, "app model")}</Action>}
      </> : <Models key={connection.id} {...{ client, connection, first }} select={value => { select(value); mark(true); }} />)}
      {single && <>
        <Checks label="Enabled" selected={enabled} change={toggle} />
        {(["limits","sampling"] as const).map(group => <fieldset>
          <legend>{title(group)}</legend>
          {Object.entries(numberFields[group]).map(([key,label]) => <label>{label}<input name={key}
            type="number" step={group === "limits" ? 1 : "any"} min={group === "limits" ? 0 : undefined}
            defaultValue={first[group]?.[key]} /></label>)}
        </fieldset>)}
        <fieldset><legend>Skills</legend>
          {skills.map(([name, value], i) => <div class="row">
            <input aria-label="Skill" required value={name} onInput={e => set(skills.with(i,[e.currentTarget.value, value]))} />
            <input aria-label="Skill setting" required value={value} onInput={e => set(skills.with(i,[name,e.currentTarget.value]))} />
            <button type="button" onClick={() => set(skills.filter((_,j) => j !== i))}>Remove</button>
          </div>)}
          <button type="button" onClick={() => set([...skills, ["",""]])}>Add skill</button>
        </fieldset>
        <details onToggle={e => show(e.currentTarget.open)}><summary>Full prompt</summary>
          {open && <Prompt client={client} role={first.role} />}</details>
      </>}
      <button type="submit" class="primary" disabled={save.busy || (!binding && (!single || changed))}>Save roles</button>
      <Problem error={save.error} />
    </form>
  </Dialog>;
}

export function AgentsProfilesSection({ client, story }: SectionProps) {
  const pages = usePages();
  const agents = useGet<Page<Agent>>(client, "/agents"+query({cursor:pages.cursor,limit:200}));
  const connections = useGet<Connection[]>(client, "/connections");
  const [selected, select] = useState<string[]>([]);
  const [editing, open] = useState<Agent[]>([]);
  const [dismissed, dismiss] = useState(false);
  const rows = agents.data?.items;
  if (!rows) return <ReadStatus {...agents} label="Company" />;
  const groups = Map.groupBy(rows, a => {
    const desk = a.desk === "all_rw" ? "Read & Write" : a.desk === "all_read" ? "Read Only" : title(a.desk);
    return title(a.tier) + " · " + desk;
  });
  const updates = rows.filter(a => a.updateAvailable);
  const chosen = rows.filter(a => selected.includes(a.role));
  function toggle(group: Agent[], value: boolean) {
    const keys = group.map(a => a.role);
    select(value ? [...new Set([...selected, ...keys])] : selected.filter(r => !keys.includes(r)));
  }
  function refresh() { select([]); agents.refresh(); }
  return <>
    <Profiles {...{ client, rows, refresh }} />
    {updates.length > 0 && !dismissed && <div class="row callout">
      <a href={story ? "#/w/" + id(story.worldId) + "/b/" + id(story.branchId) + "/workshop/guidance/files" : "#/worlds"}>{updates.length} roles have guidance updates</a>
      <button onClick={() => dismiss(true)}>Dismiss</button>
    </div>}
    {!connections.data && <ReadStatus {...connections} label="Connections" />}
    {chosen.length > 0 && <div class="sys-bulk row">
      <strong>{chosen.length} selected</strong>
      <button onClick={() => open(chosen)}>Edit selected</button>
      <button onClick={() => select([])}>Clear selection</button>
    </div>}
    <div class="row"><h2>Role Roster</h2><small>Connection · Model · Effort</small></div>
    {[...groups].map(([group, members]) => <section class="sys-card stack" key={group}>
      <Checks label={group} selected={members.every(a => selected.includes(a.role))} change={v => toggle(members,v)} />
      {members.map(a => {
        const connection = connections.data?.find(c => c.id === a.connectionId);
        return <div class="sys-line sys-seat" key={a.role}>
          <Checks label={agentName(a)} selected={selected.includes(a.role)} change={v => toggle([a],v)} />
          <div>
            {a.role==="stage-director" && <span class="pill">Roleplay lane #9</span>}
            <strong>{connection ? connectionName(connection) : words(a.connectionId ?? "", "Select connection")} ·
              {" "}{words(a.modelId ?? "", "Choose model")} · {effort(words(a.effort ?? "", "Unspecified"))}</strong>
            <p>{count(a.promptTokens + a.toolTokens)} tokens ({count(a.promptTokens)} prompt · {count(a.toolTokens)} tools)</p>
            <small class="pill">{a.layer === "user_global" ? "Global" : title(a.layer)}{a.updateAvailable && " · Update available"}</small>
          </div>
          <button onClick={() => open([a])}>Edit</button>
        </div>;
      })}
    </section>)}
    <PageButtons {...pages} next={agents.data?.nextCursor ?? null} move={cursor=>{select([]);pages.move(cursor);}}/>
    {editing.length > 0 && <Edit client={client} rows={editing} connections={connections.data ?? []} refresh={refresh} close={() => open([])} />}
  </>;
}

// UX §9.11, API §12.2 and CORE §12. Separate downstream server consent from revocable client grants.
import { useState } from "preact/hooks";
import {collectionPage,type CollectionPage} from "../workshop/http";
import { PageButtons,usePages,query,Action, Choice, Dialog, id, Problem, ReadStatus, stamp, StoryPicker, title, useAction, useGet, useWatch, words,
  type SectionProps, type StudioClient } from "./controls";

const grants = "/integrations/mcp-grants";
const pending = "/integrations/pending-requests";
const servers = "/integrations/mcp-servers";
export type McpGrant = {
  grantId: string; label: string; seatRole: string; writePolicy: string;
  activeSessions?: number; lastSeenAt?: number;
};
type Grant = McpGrant;
type Server = { name: string; target: string; transport: string; approved: boolean; fingerprint: string; toolCount: number };
type Request = {
  requestId: string; sourceLabel: string; wordedPreview: string; worldId: string; branchId: string; branchLabel?: string;
  beforeAfterDiff?: { field: string; fieldLabel?: string; label?: string; before: unknown; after: unknown }[];
};
const policies = [["read_only", "Read-Only"], ["draft_only", "Draft-Only"], ["confirm_writes", "Confirmed Writes"]] as const;
const roles = ["Assistant", "Workshop Architect", "GM", "Co-GM", "Author", "Clerk"];

function Outbound({ client }: SectionProps) {
  const list = useGet<Server[]>(client, servers);
  const [transport, choose] = useState("http");
  const [edit, set] = useState<Server | "new">();
  const action = useAction();
  return <section class="sys-card stack">
    <h2>Outbound External Tools (MCP)</h2>
    <div class="row"><span class="pill">GM / Workshop / Assistant only</span>
      <button onClick={() => { set("new"); choose("http"); }}>Add server</button></div>
    {list.data ? list.data.map(s => <article class="sys-line stack" key={s.name}>
      <div class="row"><h3>{title(s.name, "External server")}</h3><span class="pill">External Tool</span>
        <span data-tone={s.approved ? "pos" : "warn"}>● {s.approved ? "Approved" : "Approval Required (rpe allow)"}</span></div>
      <p>{words(s.target, "Local server")} · {s.toolCount} tools discovered</p>
      <details><summary>Technical IDs</summary><code>rpe allow mcp-command {s.fingerprint}</code></details>
      <div class="row">
        <Action perform={async () => {
          await client.write("/integrations/outbound-mcp/servers/" + id(s.name) + "/approve", { fingerprint: s.fingerprint });
          list.refresh();
        }}>Discover tools</Action>
        <button onClick={() => { set(s); choose(s.transport); }}>Edit</button>
        <Action confirm={"Remove " + title(s.name, "this server") + "?"} perform={async () => {
          await client.write(servers + "/" + id(s.name), {}, undefined, "DELETE");
          list.refresh();
        }}>Remove</Action>
      </div>
    </article>) : <ReadStatus {...list} label="External servers" />}
    {list.data?.length === 0 && <p>Add a server to make its tools available to approved roles.</p>}
    {edit && <Dialog title={edit === "new" ? "Add server" : "Change server address"} close={() => set(undefined)} busy={action.busy}>
      <form class="stack" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const target = form.get("target");
        const args = transport === "stdio" ? String(form.get("args")).split("\n").filter(Boolean) : undefined;
        void action.run(async () => {
          if (edit === "new") await client.write(servers, { transport, target, args, name: form.get("name") });
          else await client.write(servers + "/" + id(edit.name), { target, args }, undefined, "PATCH");
          list.refresh();
          set(undefined);
        });
      }}>
        {edit === "new" && <>
          <label>Server name<input name="name" required pattern="[A-Za-z0-9.\-_]+" /></label>
          <Choice label="Connection" value={transport} options={[["http", "Web address"], ["stdio", "Local command"]]} onChange={choose} />
        </>}
        <label>{transport === "http" ? "Server URL" : "Program"}{transport === "http" ? <input name="target" required type="url" /> : <input name="target" required />}</label>
        {transport === "stdio" && <label>Arguments, one per line<textarea name="args" /></label>}
        <p>Changing the server requires fresh approval on the server machine.</p>
        <button class="primary" disabled={action.busy}>Save server</button>
        <Problem error={action.error} />
      </form>
    </Dialog>}
  </section>;
}

function GrantRow({ client, grant, refresh }: { client: StudioClient; grant: Grant; refresh(): void }) {
  return <div class="sys-line row">
    <strong>{words(grant.label, "External client")}</strong>
    <span>{title(grant.seatRole)} · {policies.find(([value]) => grant.writePolicy === value)?.[1]}</span>
    {grant.activeSessions != null && <span class="pill" data-tone={grant.activeSessions > 0 ? "pos" : undefined}>
      {grant.activeSessions ? grant.activeSessions + (grant.activeSessions === 1 ? " live session" : " live sessions") : "Offline"}</span>}
    {grant.lastSeenAt != null && <small>Last seen {stamp(grant.lastSeenAt)}</small>}
    <Action perform={async () => {
      await client.write(grants + "/" + id(grant.grantId), {}, undefined, "DELETE");
      refresh();
    }}>Revoke</Action>
  </div>;
}

function Pair({ client, story, baseUrl = "", close, refresh, rows, error }: SectionProps & {
  close(): void; refresh(): void; rows?: Grant[]; error?: unknown;
}) {
  const [scope, choose] = useState(story);
  const [seatRole, setRole] = useState("Assistant");
  const [policy, setPolicy] = useState<string>("read_only");
  const [issued, set] = useState<{ grantId: string; token?: string }>();
  const [revoked, mark] = useState(false);
  const action = useAction();
  const active = rows?.find(g => g.grantId === issued?.grantId);
  const step = !issued ? 1 : issued.token ? 2 : 3;
  return <Dialog drawer title="Pair an external client" close={close} busy={action.busy}>
    <div class="fields">
      <small class="eyebrow">Step {step} of 3 · /mcp</small>
      {!issued ? <form class="stack" onSubmit={e => {
        e.preventDefault();
        if (e.submitter && e.submitter.getAttribute("type") !== "submit") return;
        const label = new FormData(e.currentTarget).get("label");
        if (!scope) return;
        void action.run(async () => {
          const result = await client.write<{ grantId: string; token: string }>(grants,
            { ...scope, label, seatRole, writePolicy: policy });
          set(result);
          refresh();
        });
      }}>
        <h3>Choose access</h3>
        <label>Client name<input name="label" required /></label>
        <StoryPicker client={client} story={scope} choose={choose} />
        <Choice label="Company role" value={seatRole} onChange={setRole} options={roles.map(role => [role, role])} />
        <Choice label="Write policy" value={policy} onChange={setPolicy} options={policies} />
        <button type="submit" disabled={!scope || action.busy} class="primary">Create scoped token</button>
        <Problem error={action.error} />
      </form> : issued.token ? <>
        <h3>Copy scoped token &amp; client config</h3>
        <p>Use this only in the chosen client. Once you leave this step the token can’t be copied again.</p>
        <Action done="Token copied" perform={() => navigator.clipboard.writeText(issued.token!)}>Copy Scoped Token</Action>
        <Action done="Client config copied" perform={() => navigator.clipboard.writeText(JSON.stringify({
          mcpServers: { studio: { url: new URL(baseUrl.replace(/\/+$/, "") + "/mcp", location.origin).href, headers: { Authorization: "Bearer " + issued.token } } },
        }, null, 2))}>Copy Client Config</Action>
        <button class="primary" onClick={() => { set({ grantId: issued.grantId }); refresh(); }}>Check session</button>
      </> : <>
        <h3>Live Session Status</h3>
        {revoked ? <p role="status">Access revoked.</p> : error ? <ReadStatus label="Status" error={error} refresh={refresh} /> :
          active ? <><p data-tone="pos">Grant active</p>
            {active.activeSessions == null && <small>Session activity has not been reported.</small>}
            <GrantRow client={client} grant={active} refresh={() => { mark(true); refresh(); }} /></>
            : <><p>Waiting for an active grant.</p><button onClick={refresh}>Refresh</button></>}
      </>}
    </div>
  </Dialog>;
}

function value(v: unknown): string {
  if (v == null) return "None";
  if (Array.isArray(v)) return v.map(value).join(" · ");
  if (typeof v === "object") return Object.entries(v).map(([key, item]) => title(key, "Value") + " · " + value(item)).join("\n");
  return words(String(v), "See technical details");
}

function Review({ client, row, refresh }: { client: StudioClient; row: Request; refresh(): void }) {
  const action = useAction();
  const diffs = row.beforeAfterDiff;
  const branch = row.branchId?.replace(row.worldId + ":", "");
  const label = words(row.branchLabel ?? "", "");
  // Change only the server's turn instruction. Preserve authored text in the proposal and its diff.
  const preview = label && row.wordedPreview === "Send a new turn in " + branch + "." ?
    "Send a new turn in " + label + "." : row.wordedPreview;
  return <article class="sys-line stack">
    <h3>{words(row.sourceLabel, "External client")}</h3>
    <p>{words(preview, "Review this change.")}</p>
    {diffs?.length ? diffs.map(d => <div class="stack">
      <strong>{title(d.label ?? d.fieldLabel ?? d.field, "Change")}</strong>
      <div class="sys-comparison"><p>Before · {value(d.before)}</p><p>After · {value(d.after === row.wordedPreview ? preview : d.after)}</p></div>
    </div>) : <p>The change preview is unavailable. Ask the client for a new request.</p>}
    <details><summary>Technical IDs</summary><pre>{JSON.stringify(diffs, null, 2)}</pre></details>
    <div class="row">{["approve", "deny"].map(choice => <button class={choice === "approve" ? "primary" : ""}
      disabled={action.busy || (choice === "approve" && !diffs?.length)} onClick={() => action.run(async () => {
        await client.write(pending + "/" + id(row.requestId) + "/" + choice, {});
        refresh();
      })}>{title(choice)}</button>)}</div>
    <Problem error={action.error} />
  </article>;
}

export function IntegrationsMcpSection(props: SectionProps) {
  const { client } = props;
  const [pair, show] = useState(false);
  const grantsPage=usePages(),pendingPage=usePages();
  const clients = useWatch<CollectionPage<Grant>>(client, grants+query({cursor:grantsPage.cursor}), 10000);
  const requests = useWatch<CollectionPage<Request>>(client, pending+query({cursor:pendingPage.cursor}), 5000);
  const inbox=requests.data && collectionPage(requests.data),approved=clients.data && collectionPage(clients.data);
  return <>
    <section class="sys-card stack">
      <div class="row"><h2>Pending External Requests</h2><button onClick={requests.refresh}>Refresh</button></div>
      <small>Review the proposed changes before granting a connected tool permission to apply them.</small>
      {inbox ? <>
        {!inbox.items.length && <p>Requests for your approval will appear here.</p>}
        {inbox.items.map(row => <Review key={row.requestId} client={client} row={row} refresh={requests.refresh} />)}
        <PageButtons {...pendingPage} next={inbox.nextCursor}/>
        <Problem error={requests.error} />
      </> : <ReadStatus {...requests} label="Requests" />}
    </section>
    <section class="sys-card stack">
      <h2>Connected External Harnesses</h2>
      <div class="row"><button class="primary" onClick={() => show(true)}>Pair a client · /mcp</button></div>
      {approved ? <>
        {!approved.items.length && <p>Pair a client to give it access to one story.</p>}
        {approved.items.map(grant => <GrantRow key={grant.grantId} client={client} grant={grant} refresh={clients.refresh} />)}
        <PageButtons {...grantsPage} next={approved.nextCursor}/>
        <Problem error={clients.error} />
      </> : <ReadStatus {...clients} label="Clients" />}
    </section>
    <Outbound {...props} />
    {pair && <Pair {...props} rows={approved?.items} refresh={clients.refresh} error={clients.error} close={() => show(false)} />}
  </>;
}

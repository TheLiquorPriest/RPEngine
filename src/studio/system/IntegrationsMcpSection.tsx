// UX §§9.11,13.8, API §§12.2,13.2 and CORE §§12,15. Separate downstream server consent from revocable client grants.
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { SectionTabs } from "../shell/SectionTabs";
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
const policies = [["read_only", "Read Only"], ["draft_only", "Draft Preview Only"], ["confirm_writes", "Confirm Writes"]] as const;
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
    <span>{title(grant.seatRole)}</span>
    <span class="pill mcp-policy">{policies.find(([value]) => grant.writePolicy === value)?.[1]}</span>
    {grant.activeSessions != null && <span class="pill" data-tone={grant.activeSessions > 0 ? "pos" : undefined}>
      {grant.activeSessions ? grant.activeSessions + (grant.activeSessions === 1 ? " live session" : " live sessions") : "Offline"}</span>}
    {grant.lastSeenAt != null && <small>Last seen {stamp(grant.lastSeenAt)}</small>}
    <Action perform={async () => {
      await client.write(grants + "/" + id(grant.grantId), {}, undefined, "DELETE");
      refresh();
    }}>Revoke</Action>
  </div>;
}

type RpcReply = {
  jsonrpc?: string; id?: number;
  result?: { protocolVersion?: string; tools?: { name: string }[]; nextCursor?: string };
  error?: { code?: string | number; message?: string };
};

// Exercise exactly the issued bearer grant, never the Studio owner session.
// Keep the negotiated protocol and session local to this probe.
async function verifyGrant(token: string, signal: AbortSignal) {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    Authorization: "Bearer " + token });
  const options: RequestInit = { headers, credentials: "omit", cache: "no-store", redirect: "error" };
  const endpoint = window.location.origin + "/mcp";
  const version = "2025-11-25";
  let sequence = 0;
  async function rpc(method: string, params: object, notify = false) {
    const id = notify ? undefined : ++sequence;
    const response = await fetch(endpoint, { ...options, method: "POST", signal,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
    if (method === "initialize") {
      const session = response.headers.get("Mcp-Session-Id");
      if (session) headers.set("Mcp-Session-Id", session);
      headers.set("MCP-Protocol-Version", response.headers.get("MCP-Protocol-Version") || version);
    }
    if (notify && response.status === 202) return {};
    const status = "HTTP " + response.status;
    const json = response.headers.get("content-type")?.includes("application/json");
    const reply: RpcReply = json ? await response.json() : {};
    if (reply?.error || !response.ok) {
      const reason = [status, reply?.error?.code, reply?.error?.message].filter(v => v != null).join(" · ");
      throw Error(reason);
    }
    if (reply?.jsonrpc !== "2.0" || notify || reply.id !== id || !reply.result) {
      throw Error(status + " · Invalid " + method + " response");
    }
    return reply.result;
  }
  let count = 0, failed = false;
  try {
    const start = await rpc("initialize", { protocolVersion: version, capabilities: {},
      clientInfo: { name: "RPE Studio", version: "1" } });
    if (!headers.has("Mcp-Session-Id")) throw Error("Missing MCP session ID");
    if (start.protocolVersion !== version) throw Error("Unsupported MCP protocol version");
    headers.set("MCP-Protocol-Version", start.protocolVersion);
    await rpc("notifications/initialized", {}, true);
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await rpc("tools/list", { cursor });
      if (!Array.isArray(page.tools) || page.tools.some(tool => !tool || typeof tool.name !== "string"))
        throw Error("Invalid tool list");
      count += page.tools.length;
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (typeof cursor !== "string" || !cursor || seen.has(cursor)) throw Error("Invalid tool list cursor");
        seen.add(cursor);
      }
    } while (cursor);
    return count;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (headers.has("Mcp-Session-Id")) {
      try {
        const closed = await fetch(endpoint, { ...options, method: "DELETE", signal: AbortSignal.timeout(5000) });
        if (!closed.ok) throw Error("HTTP " + closed.status + " · Couldn’t close the verification session");
      } catch (error) {
        // Preserve the original handshake error if the server also went offline during cleanup.
        if (!failed) throw error;
      }
    }
  }
}

function config(bridge: boolean, token: string) {
  const origin = window.location.origin;
  const rpengine = bridge ? {
    command: "bun", args: ["dist/lumirpengine.js", "mcp"], env: { RPE_URL: origin, RPE_TOKEN: token },
  } : { url: origin + "/mcp", headers: { Authorization: "Bearer " + token } };
  return JSON.stringify({ mcpServers: { rpengine } }, null, 2);
}

function Copy({ label, value, done, transport }: { label: string; value(): string; done: string; transport?: string }) {
  const [status, show] = useState("");
  async function copy() {
    show("");
    try {
      await navigator.clipboard.writeText(value());
      show(done);
    } catch {
      show("Clipboard unavailable. Reveal the token and copy the text manually.");
    }
  }
  return <div class="row">
    <button type="button" aria-label={transport && label + " · " + transport} onClick={copy}>{label}</button>
    <small role="status">{status}</small>
  </div>;
}

function Connect({ token, policy, scope, seatRole }: {
  token: string; policy: string; scope: {world:string;branch:string}; seatRole:string;
}) {
  const panel=useId();
  const [transport,select]=useState(0);
  const bridge=transport===1;
  const [reveal, toggle] = useState(false);
  const [testing, busy] = useState(false);
  const [status, report] = useState("");
  const probe = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    function hide() { if (document.hidden) toggle(false); }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      probe.current?.abort();
      probe.current = undefined;
    };
  }, []);
  async function verify() {
    if (probe.current) return;
    const controller = probe.current = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    busy(true);
    report("Connecting and checking tool access…");
    try {
      const count = await verifyGrant(token, signal);
      signal.throwIfAborted();
      report("Connected · " + count + (count === 1 ? " tool" : " tools"));
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Couldn’t verify this grant.";
      if (probe.current === controller) report(controller.signal.aborted ? "Verification cancelled." :
        reason.replaceAll(token, "••••••").replace(/Bearer\s+\S+/gi, "Bearer ••••••"));
    } finally {
      if (probe.current === controller) {
        probe.current = undefined;
        busy(false);
      }
    }
  }
  return <section class="mcp-connect stack">
    <h3>Connect Your Client</h3>
    <strong>Grant Scope</strong>
    <div class="row"><span class="pill mcp-policy">{scope.world} · {scope.branch} · {seatRole} · {policies.find(([key])=>key===policy)?.[1]}</span></div>
    <strong>Endpoint URL</strong>
    <code style={{overflowWrap:"anywhere"}}>{window.location.origin}/mcp</code>
    <p>The copied configuration includes the secret token, even when hidden. You can only copy it during this step.</p>
    <div class="row">
      <button type="button" aria-pressed={reveal} onClick={() => toggle(!reveal)}>{reveal ? "Hide" : "Reveal"} token</button>
      <Copy label="Copy Scoped Token" value={() => token} done="Token copied" />
    </div>
    <div class="row">
      <button type="button" onClick={() => testing ? probe.current?.abort() : void verify()}>
        {testing ? "Cancel verification" : "Test / Verify Grant"}</button>
      <span role="status">{status}</span>
    </div>
    <h4>Copy Client Config</h4>
    <SectionTabs id={panel} active={transport} select={i=>{toggle(false);select(i);}} label="Copy Client Config"
      titles={["Streamable HTTP","Stdio Bridge (lumirpengine mcp)"]}/>
    <div role="tabpanel" id={panel} aria-labelledby={panel+"-"+transport}><article key={transport} class="stack">
      {bridge && <small>Run Bun from the RPE installation folder.</small>}
      <pre>{config(bridge, reveal ? token : "••••••")}</pre>
      <Copy label="Copy Config" transport={bridge ? "Stdio Bridge" : "Streamable HTTP"} value={() => config(bridge, token)} done={bridge ? "Bridge config copied" : "HTTP config copied"} />
    </article></div>
  </section>;
}

function Pair({ client, story, close, refresh, rows, error }: SectionProps & {
  close(): void; refresh(): void; rows?: Grant[]; error?: unknown;
}) {
  const [scope, choose] = useState(story);
  const [names,nameScope]=useState<{world:string;branch:string}>();
  const [seatRole, setRole] = useState("Assistant");
  const [policy, setPolicy] = useState<string>("read_only");
  const [issued, set] = useState<{ grantId: string; token?: string }>();
  const [revoked, mark] = useState(false);
  const action = useAction();
  const active = rows?.find(g => g.grantId === issued?.grantId);
  const step = !issued ? 1 : issued.token ? 2 : 3;
  return <Dialog drawer title="Pair an external client" close={close} busy={action.busy}>
    <div class="fields mcp-pair">
      <small class="eyebrow">Step {step} of 3 · /mcp</small>
      {!issued ? <form class="stack" onSubmit={e => {
        e.preventDefault();
        if (e.submitter && e.submitter.getAttribute("type") !== "submit") return;
        const label = new FormData(e.currentTarget).get("label");
        if (!scope) return;
        const [world,branch]=e.currentTarget.querySelectorAll<HTMLSelectElement>(".sys-grid select");
        nameScope({world:world?.value===scope.worldId ? world.selectedOptions[0].text : scope.worldId,
          branch:branch?.value===scope.branchId ? branch.selectedOptions[0].text : scope.branchId});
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
        <Connect token={issued.token} policy={policy} seatRole={seatRole} scope={names!} />
        <button class="primary" onClick={() => { set({ grantId: issued.grantId }); refresh(); }}>Finish setup and clear token</button>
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

type ChangeReceipt = {
  receiptId: string; wordedSummary: string; requestId: string;
  undo?: { path: string; method: string; body: Record<string, unknown> };
};

function Saved({ client, saved, dismiss }: { client: StudioClient; saved: ChangeReceipt; dismiss(): void }) {
  const { undo } = saved;
  const [undone, mark] = useState(false);
  return <div class="sys-line stack">
    <p role="status">{undone ? "Undone" : "Approved"} · {words(saved.wordedSummary, "External change")}</p>
    <div class="row">
      {undo && !undone && <Action perform={async () => {
        await client.write(undo.path, undo.body, undefined, undo.method);
        mark(true);
      }}>Undo</Action>}
      <button onClick={dismiss}>Dismiss</button>
    </div>
    <details><summary>Receipt</summary><code>{saved.receiptId}</code></details>
  </div>;
}

function Review({ client, row, refresh, record }: { client: StudioClient; row: Request; refresh(): void; record(r: ChangeReceipt): void }) {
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
        const receipt = await client.write<ChangeReceipt>(pending + "/" + id(row.requestId) + "/" + choice, {});
        if (choice === "approve" && receipt?.receiptId) record(receipt);
        refresh();
      })}>{title(choice)}</button>)}</div>
    <Problem error={action.error} />
  </article>;
}

export function IntegrationsMcpSection(props: SectionProps) {
  const { client } = props;
  const [receipts, setReceipts] = useState<ChangeReceipt[]>([]);
  const [pair, show] = useState(false);
  const grantsPage=usePages(),pendingPage=usePages();
  const clients = useWatch<CollectionPage<Grant>>(client, grants+query({cursor:grantsPage.cursor}), 10000);
  const requests = useWatch<CollectionPage<Request>>(client, pending+query({cursor:pendingPage.cursor}), 5000);
  const inbox=requests.data && collectionPage(requests.data),approved=clients.data && collectionPage(clients.data);
  return <>
    <section class="sys-card stack">
      <div class="row"><h2>Pending External Requests</h2><button onClick={requests.refresh}>Refresh</button></div>
      <small>Review the proposed changes before granting a connected tool permission to apply them.</small>
      {receipts.map(saved => <Saved key={saved.requestId} client={client} saved={saved}
        dismiss={() => setReceipts(all => all.filter(r => r.requestId !== saved.requestId))} />)}
      {inbox ? <>
        {!inbox.items.length && <p>Requests for your approval will appear here.</p>}
        {inbox.items.map(row => <Review key={row.requestId} client={client} row={row} refresh={requests.refresh}
          record={r => setReceipts(all => [r, ...all.filter(old => old.requestId !== r.requestId)])} />)}
        <PageButtons {...pendingPage} next={inbox.nextCursor}/>
        <Problem error={requests.error} />
      </> : <ReadStatus {...requests} label="Requests" />}
    </section>
    <section class="sys-card stack">
      <h2>Connected External Harnesses</h2>
      <div class="row"><button class="primary" onClick={() => { grantsPage.reset(); show(true); }}>Pair a client · /mcp</button></div>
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

// UX §§9.6, 13.8–9, API §§12.2, 13.3 and CORE §15.6. Separate server consent from scoped client grants.
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { SectionTabs } from "../shell/SectionTabs";
import { collectionPage, type CollectionPage } from "../workshop/http";
import { Action, Choice, Dialog, EntityPicker, id, PageButtons, Problem, query, ReadStatus, stamp, StoryPicker,
  title, useAction, useGet, usePages, useWatch, words, type EntityChoice, type SectionProps, type StudioClient } from "./controls";

const grants = "/integrations/mcp-grants";
const pending = "/integrations/pending-requests";
const servers = "/integrations/mcp-servers";
export type McpGrant = {
  grantId: string; label: string; seatRole: string; seatId?: string | null; writePolicy: string;
  activeSessions?: number; lastSeenAt?: number;
};
type Grant = McpGrant;
type Server = { name: string; target: string; transport: string; approved: boolean; fingerprint: string; toolCount: number };
type Request = {
  requestId: string; sourceLabel: string; wordedPreview: string; worldId: string; branchId: string; branchLabel?: string;
  beforeAfterDiff?: { field: string; fieldLabel?: string; label?: string; before: unknown; after: unknown }[];
};
const policies = [
  ["read_only", "Read Only"], ["draft_only", "Draft Preview Only"],
  ["confirm_writes", "Confirm Writes"], ["allow_writes", "Allow Direct Writes"],
] as const;
const stewardRoles = ["Assistant", "Workshop Architect", "GM", "Co-GM", "Author", "Clerk"];
const povRoles = new Set(["Principal Character", "Ensemble", "Understudy"]);
type Access = Pick<Grant, "seatRole" | "writePolicy">;

function accessFor(seatRole: string, writePolicy: string): Access {
  return { seatRole, writePolicy: writePolicy === "allow_writes" && !stewardRoles.includes(seatRole)
    ? "confirm_writes" : writePolicy };
}

function PolicyBadge({ policy }: { policy: string }) {
  const tone = policy === "allow_writes" ? "warn" : policy === "confirm_writes" ? "ok" : undefined;
  return <span class="pill mcp-policy" data-tone={tone}>
    {policies.find(([key]) => key === policy)?.[1] ?? "Unknown policy"}
  </span>;
}

function AccessFields({ access, change, grant }: { access: Access; change(value: Access): void; grant?: Grant }) {
  const { seatRole, writePolicy } = access;
  const steward = stewardRoles.includes(seatRole);
  // Pairing can bind a character. PATCH can only reuse the grant's existing seat.
  const roles = new Set(stewardRoles);
  if (!grant || grant.seatId) for (const role of povRoles) roles.add(role);
  if (grant) roles.add(grant.seatRole);
  return <>
    <Choice label="Company role" value={seatRole} options={[...roles].map(role => [role, title(role)])}
      onChange={role => change(accessFor(role, writePolicy))} />
    <Choice label="Write policy" value={writePolicy} onChange={policy => change(accessFor(seatRole, policy))}
      options={policies.filter(([key]) => steward || key !== "allow_writes")} />
    {writePolicy === "allow_writes" && <p>Applies steward changes directly with full Undo receipts. Agent effort settings and your player character's private mind remain protected.</p>}
    {!steward && <p>Only steward roles can make direct changes from an external client.</p>}
    <PolicyBadge policy={writePolicy} />
  </>;
}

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

function EditGrant({ client, grant, close, save }: {
  client: StudioClient; grant: Grant; close(): void; save(updated: Grant): void;
}) {
  const original = useRef(grant).current;
  const [label, rename] = useState(original.label);
  const [access, change] = useState(() => accessFor(original.seatRole, original.writePolicy));
  const action = useAction();
  const changed = original.label !== grant.label || original.seatRole !== grant.seatRole ||
    original.seatId !== grant.seatId || original.writePolicy !== grant.writePolicy;
  return <Dialog title="Edit client access" close={close} busy={action.busy}>
    <form class="stack mcp-edit" onSubmit={e => {
      e.preventDefault();
      if (changed || !label.trim()) return;
      void action.run(async () => {
        const updated = await client.write<Grant>(grants + "/" + id(grant.grantId),
          { label, ...access }, undefined, "PATCH");
        if (updated.grantId !== grant.grantId) throw Error("Unexpected client.");
        save(updated);
      });
    }}>
      <fieldset class="stack" disabled={action.busy}>
        <label>Client name<input required value={label} onInput={e => rename(e.currentTarget.value)} /></label>
        <AccessFields access={access} change={change} grant={original} />
        <p>Updates access immediately without replacing or disconnecting the client's token.</p>
        {changed && !action.busy && <p role="alert">Client access changed while you were editing. Cancel and reopen to review the latest settings.</p>}
        <div class="row">
          <button class="primary" type="submit" disabled={changed || !label.trim()}>{action.busy ? "Saving…" : "Save changes"}</button>
          <button type="button" onClick={close}>Cancel</button>
        </div>
      </fieldset>
      <Problem error={action.error} />
    </form>
  </Dialog>;
}

function GrantRow({ client, grant: sample, refresh, onRevoke }: {
  client: StudioClient; grant: Grant; refresh(): void; onRevoke?(): void;
}) {
  const [editing, edit] = useState(false);
  const [saved, setSaved] = useState<{ sample: Grant; updated: Grant }>();
  const [revoked, markRevoked] = useState(false);
  const revoke = useAction();
  const grant = saved?.sample === sample ? saved.updated : sample;
  if (revoked) return <p role="status">Access revoked for {words(grant.label, "this client")}.</p>;
  return <div class="sys-line row mcp-grant">
    <strong>{words(grant.label, "External client")}</strong>
    <span>{title(grant.seatRole)}</span>
    <PolicyBadge policy={grant.writePolicy} />
    {grant.activeSessions != null && <span class="pill" data-tone={grant.activeSessions > 0 ? "pos" : undefined}>
      {grant.activeSessions ? grant.activeSessions + (grant.activeSessions === 1 ? " live session" : " live sessions") : "Offline"}</span>}
    {grant.lastSeenAt != null && <small>Last seen {stamp(grant.lastSeenAt)}</small>}
    <div class="row">
      <button type="button" aria-haspopup="dialog" disabled={revoke.busy} onClick={() => edit(true)}>Edit</button>
      <button type="button" disabled={revoke.busy} onClick={() => revoke.run(async () => {
        await client.write(grants + "/" + id(grant.grantId), {}, undefined, "DELETE");
        markRevoked(true);
        onRevoke?.();
        refresh();
      })}>{revoke.busy ? "Revoking…" : "Revoke"}</button>
    </div>
    <Problem error={revoke.error} />
    {editing && <EditGrant client={client} grant={grant} close={() => edit(false)} save={updated => {
      setSaved({ sample, updated: { ...grant, ...updated } });
      refresh();
      edit(false);
    }} />}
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
    command: "lumirpengine", args: ["mcp"], env: { RPE_URL: origin, RPE_TOKEN: token },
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

function Connect({ token, policy, scope, seatRole, character }: {
  token: string; policy: string; scope: {world:string;branch:string}; seatRole:string; character?: EntityChoice;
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
    <div class="row"><span>{scope.world} · {scope.branch} · {title(seatRole)}
      {character && " · " + words(character.canonicalName, "Selected character")}</span><PolicyBadge policy={policy} /></div>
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
      {bridge && <small>Requires the lumirpengine CLI on your PATH.</small>}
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
  const [access, change] = useState(() => accessFor("Assistant", "read_only"));
  const [character, select] = useState<EntityChoice>();
  const needsCharacter = povRoles.has(access.seatRole);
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
        if (!scope || (needsCharacter && !character)) return;
        const [world,branch]=e.currentTarget.querySelectorAll<HTMLSelectElement>(".sys-grid select");
        nameScope({world:world?.value===scope.worldId ? world.selectedOptions[0].text : "Selected world",
          branch:branch?.value===scope.branchId ? branch.selectedOptions[0].text : "Selected story"});
        void action.run(async () => {
          const result = await client.write<{ grantId: string; token: string }>(grants,
            { ...scope, label, ...access, seatId: needsCharacter ? character?.entityId : undefined });
          set(result);
          refresh();
        });
      }}>
        <h3>Choose access</h3>
        <fieldset class="stack" disabled={action.busy}>
          <label>Client name<input name="label" required /></label>
          <StoryPicker client={client} story={scope} choose={next => { choose(next); select(undefined); }} />
          <AccessFields access={access} change={next => {
            if (access.seatRole !== next.seatRole) select(undefined);
            change(next);
          }} />
          {needsCharacter && scope && <EntityPicker client={client} story={scope} kind="person" choose={select}
            label={character ? "Character · " + words(character.canonicalName, "Selected character") : "Choose a character"} />}
          <button type="submit" disabled={!scope || (needsCharacter && !character)} class="primary">
            {action.busy ? "Creating token…" : "Create scoped token"}
          </button>
        </fieldset>
        <Problem error={action.error} />
      </form> : issued.token ? <>
        <Connect token={issued.token} policy={access.writePolicy} seatRole={access.seatRole} scope={names!} character={character} />
        <button class="primary" onClick={() => { set({ grantId: issued.grantId }); refresh(); }}>Finish setup and clear token</button>
      </> : <>
        <h3>Live Session Status</h3>
        {revoked ? <p role="status">Access revoked.</p> : error ? <ReadStatus label="Status" error={error} refresh={refresh} /> :
          active ? <><p data-tone="pos">Grant active</p>
            {active.activeSessions == null && <small>Session activity has not been reported.</small>}
            <GrantRow client={client} grant={active} refresh={refresh} onRevoke={() => mark(true)} /></>
            : <><p>Waiting for an active grant.</p><button onClick={refresh}>Refresh</button></>}
      </>}
    </div>
  </Dialog>;
}

function fieldName(key: string, label?: string) {
  return title(label || key?.replace(/([a-z0-9])([A-Z])/g, "$1 $2"), "Change");
}

function value(v: unknown): string {
  if (v == null) return "None";
  if (Array.isArray(v)) return v.map(value).join(" · ");
  if (typeof v === "object") return Object.entries(v).map(([key, item]) => fieldName(key) + " · " + value(item)).join("\n");
  return words(String(v), "See technical details");
}

type ChangeReceipt = {
  requestId: string; receiptId?: string; wordedSummary?: string;
  undo?: { path: string; method: string; body: Record<string, unknown> };
};
type BatchApproveResult = {
  approvedCount: number; conflictCount: number;
  results: (ChangeReceipt & {
    status: "approved" | "conflict" | "not_found"; headSeq?: number; realityId?: string; message?: string;
  })[];
};

function Saved({ client, saved, dismiss }: { client: StudioClient; saved: ChangeReceipt; dismiss(): void }) {
  const { undo } = saved;
  const [undone, mark] = useState(false);
  return <div class="sys-line stack">
    <p role="status">{undone ? "Undone" : "Approved"} · {words(saved.wordedSummary ?? "", "External change")}</p>
    {!undo && <small>Undo is unavailable for this change.</small>}
    <div class="row">
      {undo && !undone && <Action perform={async () => {
        await client.write(undo.path, undo.body, undefined, undo.method);
        mark(true);
      }}>Undo</Action>}
      <button onClick={dismiss}>Dismiss</button>
    </div>
    {saved.receiptId && <details><summary>Technical IDs</summary><code>Receipt · {saved.receiptId}</code></details>}
  </div>;
}

type Decision = "approve" | "deny";
function Review({ row, checked, toggle, conflict, disabled, decide, working, error }: {
  row: Request; checked: boolean; toggle?(checked: boolean): void; conflict?: string;
  disabled: boolean; decide(choice: Decision): void; working?: Decision; error?: unknown;
}) {
  const diffs = row.beforeAfterDiff;
  const branch = row.branchId?.replace(row.worldId + ":", "");
  const label = words(row.branchLabel ?? "", "");
  // Change only the server's turn instruction. Preserve authored text in the proposal and its diff.
  const preview = label && row.wordedPreview === "Send a new turn in " + branch + "." ?
    "Send a new turn in " + label + "." : row.wordedPreview;
  const client = words(row.sourceLabel, "External client");
  const description = useId();
  // A checkbox change shouldn't reformat the whole page of long guidance diffs.
  const comparison = useMemo(() => diffs?.length ? <>
    {diffs.map(d => <div class="stack">
      <strong>{d.label && d.fieldLabel && d.label !== d.fieldLabel && words(d.label, "Record") + " · "}
        {fieldName(d.field, d.fieldLabel || d.label)}</strong>
      <div class="sys-comparison"><p>Before · {value(d.before)}</p><p>After · {value(d.after === row.wordedPreview ? preview : d.after)}</p></div>
    </div>)}
    <details><summary>Technical IDs</summary><pre>{JSON.stringify(diffs, null, 2)}</pre></details>
  </> : <p>The change preview is unavailable. Ask the client for a new request.</p>, [diffs, preview, row.wordedPreview]);
  return <article class="sys-line stack mcp-request">
    <div class="row">
      <h3>{client}</h3>
      {toggle && !!diffs?.length && <label class="row mcp-select">
        <input type="checkbox" checked={checked} disabled={disabled} aria-label={"Select request from " + client} aria-describedby={description}
          onChange={e => toggle(e.currentTarget.checked)} />Select
      </label>}
    </div>
    {conflict && <aside class="callout" data-tone="warn"><strong>Needs review</strong><p>{conflict}</p></aside>}
    <p id={description}>{words(preview, "Review this change.")}</p>
    {comparison}
    <div class="row">
      <button class="primary" disabled={disabled || !diffs?.length} onClick={() => decide("approve")}>
        {working === "approve" ? "Approving…" : "Approve"}
      </button>
      <button disabled={disabled} onClick={() => decide("deny")}>{working === "deny" ? "Denying…" : "Deny"}</button>
    </div>
    <Problem error={error} />
  </article>;
}

function ConfirmBatch({ client, requestIds, changed, close, complete }: {
  client: StudioClient; requestIds: string[]; changed: boolean; close(): void; complete(result: BatchApproveResult, total: number): void;
}) {
  const action = useAction();
  const n = requestIds.length;
  return <Dialog title="Approve pending changes" close={close} busy={action.busy}>
    <p>{n === 1 ? "Approve 1 pending change? It keeps its own Undo receipt." :
      `Approve ${n} pending changes? Each change keeps its own Undo receipt.`}</p>
    {changed && !action.busy && <p role="alert">The queue changed. Cancel and review your selection again.</p>}
    <div class="row">
      <button class="primary" disabled={changed || action.busy} onClick={() => action.run(async () => {
        complete(await client.write<BatchApproveResult>(pending + "/batch-approve", { requestIds }), n);
      })}>{action.busy ? "Approving…" : `Approve ${n} ${n === 1 ? "change" : "changes"}`}</button>
      <button disabled={action.busy} onClick={close}>Cancel</button>
    </div>
    <Problem error={action.error} />
  </Dialog>;
}

function PendingRequests({ client }: { client: StudioClient }) {
  const pages = usePages();
  const requests = useWatch<CollectionPage<Request>>(client, pending + query({ cursor: pages.cursor, limit: 50 }), 5000);
  const inbox = requests.data && collectionPage(requests.data);
  const [selected, select] = useState(new Set<string>());
  const [confirm, ask] = useState<string[]>();
  const [conflicts, setConflicts] = useState(new Map<string, string>());
  const [report, announce] = useState<{ message: string; partial: boolean }>();
  const [receipts, setReceipts] = useState<ChangeReceipt[]>([]);
  const [decision, setDecision] = useState<{ requestId: string; choice: Decision }>();
  const action = useAction();
  // useWatch retains the previous sample during refresh, including on network failure.
  // Never offer a completed decision again while waiting for that sample to catch up.
  const [resolved, setResolved] = useState(new Set<string>());
  const rows = inbox?.items.filter(row => !resolved.has(row.requestId)) ?? [];
  const eligible = rows.filter(row => row.beforeAfterDiff?.length).map(row => row.requestId);
  const selectedIds = eligible.filter(key => selected.has(key));
  const n = eligible.length, k = selectedIds.length;
  const showBatch = n >= 2;
  const disabled = action.busy || !!confirm;
  useEffect(() => {
    if (!inbox) return;
    const visible = new Set(inbox.items.map(row => row.requestId));
    function retainVisible(old: Set<string>) {
      const kept = [...old].filter(key => visible.has(key));
      return kept.length === old.size ? old : new Set(kept);
    }
    setResolved(retainVisible);
    select(retainVisible);
  }, [requests.data]);

  function finish(done: string[], saved: ChangeReceipt[], messages = new Map<string, string>()) {
    const ids = new Set(done);
    setResolved(old => new Set([...old, ...done]));
    select(old => new Set([...old].filter(key => !ids.has(key))));
    setConflicts(old => {
      const next = new Map([...old, ...messages]);
      for (const key of ids) next.delete(key);
      return next;
    });
    if (saved.length) setReceipts(old => [...saved, ...old.filter(r => !ids.has(r.requestId))]);
    requests.refresh();
  }
  function decide(requestId: string, choice: Decision) {
    void action.run(async () => {
      setDecision({ requestId, choice });
      const receipt = await client.write<ChangeReceipt>(pending + "/" + id(requestId) + "/" + choice, {});
      announce(undefined);
      finish([requestId], choice === "approve" ? [receipt] : []);
    });
  }
  function complete({ approvedCount, conflictCount, results }: BatchApproveResult, total: number) {
    const previews = new Map(rows.map(row => [row.requestId, row.wordedPreview]));
    const saved: ChangeReceipt[] = [];
    const messages = new Map<string, string>();
    for (const item of results) {
      if (item.status === "approved") {
        const { requestId, receiptId, wordedSummary, undo } = item;
        saved.push({ requestId, receiptId, wordedSummary: wordedSummary || previews.get(requestId), undo });
        continue;
      }
      messages.set(item.requestId, words(item.message ?? "", item.status === "not_found"
        ? "This request is no longer pending." : "The change couldn’t be applied. Review the latest values before approving."));
    }
    const partial = conflictCount > 0 || approvedCount !== total;
    const message = total === 1 ? (partial ? "The request wasn’t approved." : "Approved 1 request.") :
      partial ? `Approved ${approvedCount} of ${total} requests.` : `Approved all ${approvedCount} requests.`;
    const followUp = conflictCount === 1 ? " Review the conflict below." :
      conflictCount ? " Review the remaining conflicted items below." : "";
    announce({ message: message + followUp, partial });
    finish(saved.map(r => r.requestId), saved, messages);
    ask(undefined);
  }
  return <section class="sys-card stack mcp-inbox">
    <div class="row"><h2>Pending External Requests</h2><button onClick={requests.refresh}>Refresh</button></div>
    <small>Review the proposed changes before granting a connected tool permission to apply them.</small>
    {report && <div role="status" class="callout" data-tone={report.partial ? "warn" : "pos"}>{report.message}</div>}
    {inbox ? <>
      {!rows.length && <p>Requests for your approval will appear here.</p>}
      {showBatch && <div class="row mcp-batch">
        <button disabled={disabled} onClick={() => select(new Set(eligible))}>Select all on page ({n})</button>
        <button disabled={!k || disabled} onClick={() => select(new Set())}>Clear</button>
        <button class="primary" aria-haspopup="dialog" disabled={!k || disabled} onClick={() => ask(selectedIds)}>
          {k > 0 && k === n ? `Approve All on Page (${n})` : `Approve Selected (${k})`}
        </button>
      </div>}
      {rows.map(row => <Review key={row.requestId} row={row} checked={selected.has(row.requestId)}
        conflict={conflicts.get(row.requestId)} disabled={disabled} toggle={showBatch ? checked => select(old => {
          const next = new Set(old);
          if (checked) next.add(row.requestId);
          else next.delete(row.requestId);
          return next;
        }) : undefined}
        decide={choice => decide(row.requestId, choice)}
        working={action.busy && decision?.requestId === row.requestId ? decision.choice : undefined}
        error={decision?.requestId === row.requestId ? action.error : undefined} />)}
      {!disabled && <PageButtons previous={pages.previous} next={inbox.nextCursor} move={cursor => {
        select(new Set());
        announce(undefined);
        pages.move(cursor);
      }} />}
      <Problem error={requests.error} />
    </> : <ReadStatus {...requests} label="Requests" />}
    {confirm && <ConfirmBatch client={client} requestIds={confirm} changed={confirm.some(key => !eligible.includes(key))}
      close={() => ask(undefined)} complete={complete} />}
    {receipts.map(saved => <Saved key={saved.requestId} client={client} saved={saved}
      dismiss={() => setReceipts(all => all.filter(r => r.requestId !== saved.requestId))} />)}
  </section>;
}

export function IntegrationsMcpSection(props: SectionProps) {
  const { client } = props;
  const [pair, show] = useState(false);
  const grantsPage = usePages();
  const clients = useWatch<CollectionPage<Grant>>(client, grants + query({ cursor: grantsPage.cursor }), 10000);
  const approved = clients.data && collectionPage(clients.data);
  return <>
    <PendingRequests client={client} />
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

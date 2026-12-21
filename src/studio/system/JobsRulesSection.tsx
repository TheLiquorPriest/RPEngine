// UX §§9.7–9.8, API §§11.5–6 and CONTRACT §9. Route approvals to the selected job and undo its changes as a group.
import { FullCast } from "../workshop/FullCast";
import { useState } from "preact/hooks";
import { RphChat, RPH_UI_CSS, useConversationRead } from "rp-harness/ui";
import type { RphCatalogClient } from "rp-harness/client";
import "../assistant/assistant.css";
import { useAssistantLabels } from "../assistant/AssistantDesk";
import { Activity } from "../assistant/Activity";
import { Action, branch, Checks, Choice, Dialog, id, PageButtons, Problem, query, ReadStatus, EntityPicker, type EntityChoice, stamp,
  StoryPicker, StorySearch, title, useAction, useGet, usePages, useWatch, words, type Page, type SectionProps } from "./controls";

type Job = { jobId: string; sessionId: string; purpose: string; createdAt: number; status: string; askFirst: boolean;
  headSeq?: number; receipts?: { wordedSummary: string }[] };
type EditProps = SectionProps & { refresh(): void; close(): void };

function StartJob({ client, story, refresh, close }: EditProps) {
  const [target, choose] = useState(story);
  const [scope, select] = useState(story ? "story" : "general");
  const [ask, check] = useState(true);
  const [purpose, write] = useState("");
  const action = useAction();
  return <Dialog title="Start a Job" close={close} busy={action.busy}>
    <form class="stack" onSubmit={e => {
      e.preventDefault();
      if (e.submitter && e.submitter.getAttribute("type") !== "submit") return;
      void action.run(async () => {
        await client.write("/jobs", { ...scope !== "general" && target, purpose, spoilerScope: scope, askFirst: ask });
        refresh();
        close();
      });
    }}>
      <label>Purpose<textarea required rows={5} value={purpose} onInput={e => write(e.currentTarget.value)} /></label>
      <Choice label="Spoiler Scope" value={scope} onChange={select} options={[
        ["general","General"], ["down","Hide spoilers"], ["story","This Story"], ["open","Full story access"],
      ]} />
      {scope !== "general" && <>
        <StoryPicker story={target} client={client} choose={choose} />
        {target && <StorySearch story={target} client={client} add={text => write(purpose + "\n" + text)} />}
        <small>Select a passage to include it in the request.</small>
      </>}
      <Checks label="Ask First" selected={ask} change={check} />
      <details><summary>Optional Limits</summary>
        <p><a href={target ? "#/w/" + id(target.worldId) + "/b/" + id(target.branchId) +
          "/workshop/guidance" : "#/worlds"}>Edit the Assistant’s limits</a> for jobs using this role.</p>
      </details>
      <button type="submit" class="primary" disabled={action.busy || !purpose.trim() || (scope !== "general" && !target)}>Start job</button>
      <Problem error={action.error} />
    </form>
  </Dialog>;
}

function JobConversation({ catalog, job, client, close }: SectionProps & {
  catalog: RphCatalogClient; job: Job; close(): void;
}) {
  const read = useConversationRead(catalog, job.sessionId);
  const ref = useAssistantLabels(read.client);
  const [undone] = useState(() => new Set<string>());
  return <div class="assistant-drawer"><Dialog drawer title="Job activity & approvals" close={close}>
    <div ref={ref} class="assistant-desk">
      <style>{RPH_UI_CSS}</style>
      {read.client ? <RphChat mode="assistant" speakerName="Assistant" title={words(job.purpose, "Job")}
        client={read.client} slots={{
          renderApprovalPreview: item => <p>{words(String(item.preview?.wordedPreview ?? ""), "Review this request.")}</p>,
          renderToolCard: (entry, session, paired) => <Activity {...{ client, entry, session, paired, undone }} />,
        }} /> : read.error ? <p role="alert">Couldn’t open job activity. Close and try again.</p> :
        <p role="status">Loading activity…</p>}
    </div>
  </Dialog></div>;
}

export function JobsSection({ client, story, catalog }: SectionProps) {
  const pages = usePages();
  const [open, show] = useState(false);
  const [selected, view] = useState<Job>();
  const [message, set] = useState("");
  const list = useWatch<Page<Job>>(client, "/jobs" + query({ cursor: pages.cursor }), pages.previous ? false : 5000);
  return <>
    <div class="row"><h2>Active &amp; Recent Jobs</h2><button class="primary" onClick={() => show(true)}>+ Start a Job</button>
      <button onClick={list.refresh}>Refresh</button></div>
    {message && <p role="status">{message}</p>}
    {list.data ? <>
      {!list.data.items.length && <p>Start a job to see its activity and changes here.</p>}
      {list.data.items.map(job => {
        const path = "/jobs/" + id(job.jobId);
        const active = job.status === "active";
        const command = active ? "cancel" : job.status === "paused" || job.status === "cancelled" ? "resume" :
          job.status === "failed" ? "retry" : undefined;
        return <article key={job.jobId} class="sys-card stack">
          <div class="row"><strong>Assistant</strong><span class="pill">{title(job.status)}</span>
            {job.askFirst && <span class="pill">Ask First</span>}<small>{stamp(job.createdAt)}</small></div>
          <p>{words(job.purpose, "Custom job")}</p>
          {!!job.receipts?.length && <div class="callout"><h3>Change Receipts</h3>
            {job.receipts.map(r => <p>{words(r.wordedSummary,"Story change")}</p>)}</div>}
          <div class="row">
            {command && <Action perform={async () => {
              await client.write(path + "/" + command, {});
              list.refresh();
            }}>{title(command)}</Action>}
            {catalog && <button onClick={() => view(job)}>Activity &amp; approvals</button>}
            {!active && !["undone","starting"].includes(job.status) && <Action perform={async () => {
              const result = await client.write<{ undone: number }>(path + "/undo", { expectedHeadSeq: job.headSeq });
              set("Undid " + result.undone + (result.undone === 1 ? " change." : " changes."));
              list.refresh();
            }}>Undo Job</Action>}
          </div>
        </article>;
      })}
      <Problem error={list.error} />
      <PageButtons {...pages} next={list.data.nextCursor} />
    </> : <ReadStatus {...list} label="Jobs" />}
    {story && <FullCast client={client} story={story} />}
    {open && <StartJob {...{ client, story }} close={() => show(false)} refresh={() => { pages.reset(); list.refresh(); }} />}
    {selected && catalog && <JobConversation client={client} catalog={catalog} job={selected} close={() => view(undefined)} />}
  </>;
}

type Facts = Record<string,unknown>;
type Rule = { ruleId: string; name: string; kind: string; enabled: boolean; priority: number;
  triggerFacts: Facts; needsConsent?: boolean; fingerprint?: string; cascadeLimit?: number };
type Firing = { ruleId: string; turnSeq: number; entityId?: string; triggerFacts: Facts; outcome: string; createdAt: number };

function facts(value: unknown): string {
  if (value && typeof value === "object") return Object.entries(value).map(([k,v]) => title(k) + " · " + facts(v)).join(", ");
  return words(String(value ?? ""), "Not recorded");
}

function RuleCard({ client, story, rule, refresh }: SectionProps & { rule: Rule; refresh(): void }) {
  const [priority, change] = useState(String(rule.priority));
  async function update(fields: object) {
    await client.write("/rules/" + id(rule.ruleId), { ...story, ...fields }, undefined, "PATCH");
    refresh();
  }
  return <div class="sys-line stack">
    <div class="row">
      <h3>{words(rule.name,"Rule")}</h3><span class="pill">{rule.enabled ? "Active" : "Paused"}</span>
      {rule.needsConsent && <span class="pill" data-tone="warn">Needs Server Consent (rpe allow)</span>}
      <Action perform={() => update({ enabled: !rule.enabled })}>{rule.enabled ? "Pause" : "Enable"}</Action>
    </div>
    <details><summary>Trigger facts</summary><p>{facts(rule.triggerFacts) || "No conditions"}</p></details>
    {rule.kind === "blueprint" ? <p>Priority · {rule.priority}</p> : !rule.ruleId.startsWith("file:") && <div class="row">
      <label>Priority<input type="number" value={priority} onInput={e => change(e.currentTarget.value)} /></label>
      <Action disabled={!priority || !Number.isInteger(Number(priority))} perform={() => update({ priority: Number(priority) })}>Save priority</Action>
      {rule.cascadeLimit != null && <span>Up to {rule.cascadeLimit} linked actions</span>}
    </div>}
  </div>;
}

function History({ client, story, rows }: SectionProps & { rows: Rule[] }) {
  const pages = usePages();
  const [ruleId, select] = useState("");
  const [entity, set] = useState<EntityChoice>();
  const [turn, change] = useState("");
  const path = story ? branch(story) + "/firing-log" : "/rules/firing-log";
  const read = useGet<Page<Firing>>(client, path + query({ ruleId, entityId: entity?.entityId, turnSeq: turn, cursor: pages.cursor }), 220);
  return <section class="sys-card stack">
    <h2>Unified Firing Log</h2>
    <div class="sys-grid">
      <Choice label="Rule" value={ruleId} options={[["","All rules"], ...rows.map(r => [r.ruleId,title(r.name)] as const)]}
        onChange={v => { select(v); pages.reset(); }} />
      {story && <div>
        <EntityPicker client={client} story={story} label={entity?.canonicalName ?? "Filter by entity"}
          choose={v => { set(v); pages.reset(); }} />
        {entity && <button onClick={() => { set(undefined);pages.reset(); }}>All entities</button>}
      </div>}
      <label>Turn<input type="number" min={0} value={turn} onInput={e => { change(e.currentTarget.value); pages.reset(); }} /></label>
    </div>
    {read.data ? <>
      {read.data.items.length ? <div class="sys-table"><table>
        <thead><tr><th>Turn</th><th>Rule</th><th>Trigger</th><th>Outcome</th></tr></thead>
        <tbody>{read.data.items.map(r => <tr><td>{r.turnSeq}<br />{stamp(r.createdAt)}</td>
          <td>{words(rows.find(item => item.ruleId === r.ruleId)?.name ?? "", "Rule")}</td>
          <td>{facts(r.triggerFacts)}</td><td>{title(r.outcome)}</td></tr>)}</tbody>
      </table></div> : <p>No matching activity.</p>}
      <PageButtons {...pages} next={read.data.nextCursor} />
    </> : <ReadStatus {...read} label="Activity" />}
  </section>;
}

export function RulesSection({ client, story }: SectionProps) {
  const pages = usePages();
  const list = useGet<Page<Rule>>(client, "/rules" + query({ ...story, cursor: pages.cursor }));
  const rows = list.data?.items;
  return rows ? <>
    {["Guidance Rules","Blueprint Hooks"].map((label,index) => {
      const group = rows.filter(row => (row.kind === "guidance") === !index).sort((a,b) => b.priority - a.priority);
      return <section class="sys-card stack">
        <h2>{label}</h2>
        {group.length ? group.map(rule => <RuleCard key={rule.ruleId} client={client} story={story} rule={rule} refresh={list.refresh} />)
          : <p>None on this page.</p>}
      </section>;
    })}
    <PageButtons {...pages} next={list.data!.nextCursor} />
    <History {...{ client, story, rows }} />
  </> : <ReadStatus {...list} label="Rules" />;
}

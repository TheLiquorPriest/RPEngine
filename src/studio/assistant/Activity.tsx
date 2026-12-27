// UX §§1.2, 9.2, 12.3 and CONTRACT §9.3. Keep every paired step and bind Undo to its original revision.
import type { EntryRecord, SessionSnapshot } from "rp-harness/client";
import { useState } from "preact/hooks";
import { branch, id, Problem, title, useAction, words, type SectionProps } from "../system/controls";
import { capabilityWords, ChangeComparison, type ChangeDiff } from "../system/CapabilityCatalog";
import type { ChangeReceipt as ReceiptData } from "../workshop/client";

type ChangeReceipt = ReceiptData & {
  dryRun?: boolean; beforeAfterDiff?: ChangeDiff[];
  undo?: { path: string; method: string; body: Record<string, unknown> };
};

type ActivityProps = SectionProps & { undone: Set<string> };
type Output = {
  receipt?: ChangeReceipt; receipts?: ChangeReceipt[]; externalTool?: boolean;
  wordedStep?: string; items?: unknown[]; ok?: boolean;
};

function isChange(value: unknown): value is ChangeReceipt {
  if (!value || typeof value !== "object") return false;
  const r = value as ChangeReceipt;
  return !r.dryRun && typeof r.receiptId === "string" && !!r.receiptId && typeof r.realityId === "string" &&
    Number.isSafeInteger(r.headSeq) && typeof r.wordedSummary === "string";
}

function Receipt({ client, story, change, undone, trusted }: ActivityProps & { change: ChangeReceipt; trusted: boolean }) {
  const [complete, set] = useState(undone.has(change.receiptId));
  const action = useAction();
  const diffs = Array.isArray(change.beforeAfterDiff) ? change.beforeAfterDiff.filter(d => d && typeof d === "object") : [];
  const scope = story && branch(story);
  // Only the host's structured receipt can specify a custom inverse. Never follow a URL from tool text.
  const undo = trusted && change.undo;
  const matches = !undo || scope && undo.path?.startsWith(scope + "/");
  return <section class="assistant-change stack" aria-label="Change Receipt">
    <strong>Change Receipt</strong>
    {diffs.length > 0 && <ChangeComparison diffs={diffs} />}
    <p role="status">{complete ? "Undone" : "Approved"} · {capabilityWords(change.wordedSummary, "Updated a story record.")}</p>
    {!complete && (scope && matches ? <button disabled={action.busy} onClick={() => action.run(async () => {
      if (undo) await client.write(undo.path, undo.body, undefined, undo.method);
      else await client.write(scope + "/receipts/" + id(change.receiptId) + "/undo",
        { expectedHeadSeq: change.headSeq, realityId: change.realityId });
      undone.add(change.receiptId);
      set(true);
    })}>{action.busy ? "Undoing…" : "Undo"}</button> : <small>Open the original story to undo this change.</small>)}
    <Problem error={action.error} />
    <details><summary>Technical IDs</summary><pre>{JSON.stringify({ receiptId: change.receiptId,
      realityId: change.realityId, headSeq: change.headSeq, beforeAfterDiff: diffs }, null, 2)}</pre></details>
  </section>;
}

const verbs: Record<string, string> = {
  chronicle_search: "Searched Story & Minds", chronicle_span: "Read story passages",
  world_graph_query: "Checked relationships", epistemic_query: "Checked who knows",
  bp_invoke: "Ran a world rule", canon_check: "Checked the world record", web_search: "Searched the web",
  picture_draw: "Created an illustration", macro_eval: "Evaluated a template",
};

function Step({ name, args, result, active, ...props }: ActivityProps & {
  name: string; args?: unknown; result?: EntryRecord; active: boolean;
}) {
  const [show, set] = useState(false);
  const message = result?.model?.[0];
  const tool = message?.role === "toolResult" ? message : undefined;
  const text = tool?.content.map(part => part.type === "text" ? part.text : "").join("") ?? "";
  let body: Output = {};
  if (text.trimStart().startsWith("{")) {
    try { body = JSON.parse(text); } catch { /* An interrupted tool may have returned partial text. */ }
  }
  const details = tool?.details as Output | undefined;
  const receipts = (output?: Output) => [output?.receipt,
    ...(Array.isArray(output?.receipts) ? output.receipts : [])].filter(isChange);
  const host = details?.externalTool ? [] : receipts(details);
  const unique = new Map([...receipts(body), body, ...host].filter(isChange).map(r => [r.receiptId, r]));
  const failed = tool?.isError || body.ok === false;
  const status = !tool ? (active ? "Running…" : "Interrupted") : failed ? "Failed"
    : Array.isArray(body.items) ? body.items.length + (body.items.length === 1 ? " hit" : " hits") : "Completed";
  const label = verbs[name] ?? (name.includes(".") ? "Tool activity" : title(name, "Tool activity"));
  const summary = capabilityWords(body.wordedStep ?? details?.wordedStep ?? "", label);
  return <div class="assistant-step">
    <details class="tool tool-step" data-rph="tool-step">
      <summary>{(details?.externalTool || body.externalTool) && <span class="pill">External Tool</span>}
        {summary} · {status}</summary>
      <div class="tool-body">
        {text && !text.trimStart().startsWith("{") && <p>{words(text.slice(0, 420), "See the full result below.")}</p>}
        <details onToggle={e => set(e.currentTarget.open)}>
          <summary>Request &amp; raw output · Technical IDs</summary>
          {show && <pre>{JSON.stringify({ tool: name, request: args, output: tool?.content, details }, null, 2)}</pre>}
        </details>
      </div>
    </details>
    {!failed && [...unique.values()].map(change => <Receipt key={change.receiptId} change={change} trusted={host.includes(change)} {...props} />)}
  </div>;
}

export function Activity({ entry, session, paired, ...props }: ActivityProps & {
  entry: EntryRecord; session: SessionSnapshot; paired?: ReadonlyMap<string, EntryRecord>;
}) {
  const message = entry.model?.[0];
  const active = !!(session.view.docs["pi.live"] as { run?: unknown } | undefined)?.run;
  if (message?.role === "toolResult") return <Step name={message.toolName} result={entry} active={false} {...props} />;
  if (message?.role !== "assistant") return null;
  return <div class="tool-steps">{message.content.map(call => call.type === "toolCall" &&
    <Step key={call.id} name={call.name} args={call.arguments} result={paired?.get(call.id)} active={active} {...props} />)}</div>;
}

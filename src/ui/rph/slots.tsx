// 4.1.1 PLAN §2A. RPE owns change wording and undo. The kit owns gate answers.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { EntryRecord, PendingApproval, RphUiSlots } from "rp-harness/client";
import { isRecord } from "../../shared/json";
import type { RpeClient } from "../client";
import { trial, TrialCard } from "../live/trial";
import { cut, errorWords } from "../words";

type Worded = { change: number; op?: string; words?: string | null; with?: number[] };
type Receipt = { changes?: number[]; worded?: Worded[]; summary?: string };
type Client = Pick<RpeClient, "rawJson">;

function changesOf(receipt: Receipt) {
  const rows = new Map<number, Worded>();
  if (Array.isArray(receipt.changes)) for (const change of receipt.changes) rows.set(change, { change });
  if (Array.isArray(receipt.worded)) for (const row of receipt.worded) if (row) rows.set(row.change, row);
  return [...rows.values()].filter(row => Number.isSafeInteger(row.change) && row.change > 0);
}

export function ChangeReceipt({ client, receipt, name }: { client: Client; receipt: Receipt; name: string }) {
  const [busy, setBusy] = useState<number>();
  const [undone, setUndone] = useState(new Set<number>());
  const [problem, setProblem] = useState("");
  const rows = changesOf(receipt);
  const path = (id: number) => "/api/v1/rph/changes/" + id;
  const mark = (ids: number[]) => setUndone(previous => new Set([...previous, ...ids]));
  // Only mounted virtual rows check their current status. Never reissue an
  // undo on loss of its reply, even across a drawer close.
  useEffect(() => {
    const read = new AbortController();
    for (const { change } of rows) {
      void client.rawJson<{ change: number; undone: boolean }>("GET", path(change), undefined, read.signal)
        .then(status => {
          if (!read.signal.aborted && status.change === change && status.undone) mark([change]);
        }).catch(error => { if (!read.signal.aborted) setProblem(errorWords(error)); });
    }
    return () => read.abort();
  }, [client, rows.map(row => row.change).join(",")]);

  async function undo(change: number) {
    if (busy !== undefined) return;
    setBusy(change);
    setProblem("");
    try {
      const result = await client.rawJson<{ undone: number[]; alreadyUndone?: boolean; words?: string }>(
        "POST", path(change) + "/undo", {});
      if (result.alreadyUndone || result.undone.includes(change)) mark([change, ...result.undone]);
      else setProblem(result.words || "The change still stands.");
    } catch (error) {
      setProblem(errorWords(error));
    } finally {
      setBusy(undefined);
    }
  }
  return <section class="rpe-receipt">
    <strong>It changed: {receipt.summary || name}</strong>
    {rows.map(row => <div class="rpe-reversal" key={row.change}>
      <div>{row.words || row.op || name}<small>change #{row.change}
        {row.with?.length ? " · with " + row.with.map(n => "#" + n).join(", ") : ""}</small></div>
      {undone.has(row.change) ? <b role="status">Undone</b> :
        <button disabled={busy !== undefined} onClick={() => undo(row.change)}>
          {busy === row.change ? "Undoing…" : "Undo"}
        </button>}
    </div>)}
    {problem && <p role="alert">{problem}</p>}
  </section>;
}

function summary(args: unknown) {
  if (!isRecord(args)) return typeof args === "string" ? cut(args, 160) : "";
  return Object.entries(args).slice(0, 6).map(([k, v]) =>
    k + " · " + (Array.isArray(v) ? v.length + " items" : isRecord(v) ? Object.keys(v).slice(0, 4).join(", ")
      : cut(String(v), 90))).join("  /  ");
}

function Preview({ item }: { item: PendingApproval }) {
  const args = isRecord(item.args) ? item.args : {};
  const target = ["entity", "character", "path", "chat", "id", "name"].map(key => args[key])
    .find(value => typeof value === "string" || typeof value === "number");
  return <div class="rpe-approval"><b>{item.tool}{target !== undefined && " → " + target}</b>
    <p>{summary(item.args)}</p>
    <details><summary>Full arguments</summary><pre>{JSON.stringify(item.args, null, 2)}</pre></details>
  </div>;
}

// The kit suppresses paired result rows. Return null at the slot boundary
// for ordinary tools so its native call + result rendering still runs.
function cards(client: Client, entry: EntryRecord, name: string) {
  const message = entry.model?.[0];
  const result = message?.role === "toolResult" ? message : undefined;
  const data = result?.details ?? (entry as { details?: unknown }).details ?? entry.data;
  if (!isRecord(data)) return [];
  const receipts = [data.receipt, ...Array.isArray(data.receipts) ? data.receipts : []];
  const cards: ComponentChildren[] = [];
  for (const receipt of receipts) {
    if (!isRecord(receipt) || !(Array.isArray(receipt.changes) || Array.isArray(receipt.worded))) continue;
    if (changesOf(receipt).length) cards.push(<ChangeReceipt key={entry.id + ":" + cards.length}
      receipt={receipt} name={result?.toolName || name} client={client} />);
  }
  const roll = trial(data);
  if (roll) cards.push(<TrialCard key={entry.id + ":trial"} result={roll} />);
  return cards;
}

// EntryRow replaces its entire tool section when the slot returns a card.
// Keep each call paired by id, including siblings that have no receipt.
function toolStepSummary(name: string, args: Record<string, unknown>, result: EntryRecord | undefined, running: boolean) {
  const label = name.replace(/[_.-]+/g, " ").trim().replace(/^./, c => c.toUpperCase());
  const subject = Object.values(args).find((v): v is string => typeof v === "string" && !!v.trim());
  const title = subject ? label + ": " + cut(subject.trim().replace(/\s+/g, " "), 48) : label;
  const message = result?.model?.[0];
  const output = message?.role === "toolResult" ? message : undefined;
  const status = result ? output?.isError ? "Failed" : "Completed" : running ? "Running…" : "Interrupted";
  const tone = output?.isError ? " err" : !result && !running ? " warn" : "";
  const text = output?.content.map(block => block.type === "text" ? block.text : "[Image]").join("\n").trim();
  return { title, status, tone, text, data: result?.data ?? output?.details };
}

export function rpeSlots(client: Client, extra?: ComponentChildren): RphUiSlots<ComponentChildren> {
  return {
    renderToolCard(entry, session, pairedResults) {
      const message = entry.model?.[0];
      const calls = message?.role === "assistant" ? message.content.filter(part => part.type === "toolCall") : [];
      const found = cards(client, entry, calls.map(c => c.name).join(", ") || "Tool");
      for (const call of calls) {
        const result = pairedResults?.get(call.id);
        if (result) found.push(...cards(client, result, call.name));
      }
      if (!found.length) return null;
      if (!calls.length) return found;
      const live = session.view.docs["pi.live"];
      const running = isRecord(live) && !!live.run;
      return <>
        <div class="tool-steps">{calls.map(call => {
          const result = pairedResults?.get(call.id);
          const args = call.arguments ?? {};
          const step = toolStepSummary(call.name, args, result, running);
          return <details class="tool tool-step" key={call.id} data-rph="tool-step">
            <summary>
              <span class="tool-title">{step.title}</span>
              <small class={"tool-status" + step.tone}>{step.status}</small>
            </summary>
            <div class="tool-body">
              {step.text && <div class="tool-result-preview">{step.text}</div>}
              <details class="tool-raw">
                <summary>Request &amp; raw output</summary>
                <pre>{JSON.stringify(args, null, 2)}</pre>
                {result && <pre>{step.text || JSON.stringify(step.data ?? {}, null, 2)}</pre>}
              </details>
            </div>
          </details>;
        })}</div>
        {found}
      </>;
    },
    renderApprovalPreview: item => <Preview item={item} />,
    renderHeaderBadges: () => extra ?? null,
  };
}

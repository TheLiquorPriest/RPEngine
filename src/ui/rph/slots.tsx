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
  for (const change of receipt.changes ?? []) rows.set(change, { change });
  for (const row of receipt.worded ?? []) rows.set(row.change, row);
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

function Tool({ entry, client }: { entry: EntryRecord; client: Client }) {
  const message = entry.model?.[0];
  const result = message?.role === "toolResult" ? message : undefined;
  const calls = message?.role === "assistant" ? message.content.filter(part => part.type === "toolCall") : [];
  const name = result?.toolName ?? (calls.map(call => call.name).join(", ") || "Tool");
  // Pi persists details on the toolResult message. Nested code mode calls
  // contribute a receipt each. Carried entries can hold the details directly.
  const details = (result?.details ?? (entry as { details?: unknown }).details ?? entry.data) as
    { receipt?: Receipt; receipts?: Receipt[]; summary?: string } | undefined;
  const receipts = [details?.receipt, ...(details?.receipts ?? [])].filter((r): r is Receipt => !!r && !!changesOf(r).length);
  if (receipts.length) return <>{receipts.map((receipt, i) =>
    <ChangeReceipt key={i} {...{ receipt, name, client }} />)}</>;
  const roll = trial(details);
  if (roll) return <TrialCard result={roll} />;
  const text = result?.content.find(block => block.type === "text")?.text;
  const words = details?.summary || calls.map(call => summary(call.arguments)).join(" · ")
    || (text && !/^\s*[{[]/.test(text) ? cut(text, 320) : "No recorded changes.");
  return <details class="tool"><summary>{name}{result?.isError ? " · Error" : ""}</summary>{words}</details>;
}

export function rpeSlots(client: Client, chat: string | null, direct: boolean, extra?: ComponentChildren): RphUiSlots<ComponentChildren> {
  return {
    renderToolCard: entry => <Tool key={entry.id} entry={entry} client={client} />,
    renderApprovalPreview: item => <Preview item={item} />,
    renderHeaderBadges: () => <div class="rpe-rph-badges"><span>{chat ? "Chat" : "No chat"}</span>
      <span>{direct ? "Direct" : "Relay"}</span>{extra && <span>{extra}</span>}</div>,
  };
}

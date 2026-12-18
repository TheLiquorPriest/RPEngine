// PLAN §2B. A shared roll card for room speech and Pi tool receipts.
import { isRecord } from "../../shared/json";

type Trial = { roll: string | number; target: number; margin: number; outcome: string; title?: string };

export function trial(value: unknown): Trial | undefined {
  if (!isRecord(value)) return;
  const receipt = isRecord(value.receipt) ? value.receipt : value;
  const record = receipt.trial ?? receipt;
  if (!isRecord(record)) return;
  const { roll, target, margin, outcome, title } = record;
  if ((typeof roll === "number" || typeof roll === "string") && typeof target === "number" &&
      typeof outcome === "string" && typeof margin === "number")
    return { roll, target, margin, outcome, title: typeof title === "string" ? title : undefined };
}

export function TrialCard({ result }: { result: Trial }) {
  return <div class="g-trial">
    <span class="g-die">{result.roll}</span>
    <div><strong>{result.title || "GM trial"} · {result.outcome}</strong>
      <p>Target {result.target} · Margin {result.margin > 0 ? "+" : ""}{result.margin}</p></div>
  </div>;
}

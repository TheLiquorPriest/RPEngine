// UX-SPEC ch. 10 and CORE-LOGIC-SPEC §9.1. Only a confirmed rollback can carry the safety assurance.
import type { BlueprintBudgetFault } from "../../kernel/types";
import type { Blueprint } from "./client";
import { useState } from "preact/hooks";
import { budgetFault, explain, words } from "./http";
import { useAction } from "./state";

export interface FaultActions {
  onPause(fault: BlueprintBudgetFault): Promise<void>;
  onOpen(blueprintId: string): void;
  rules?: readonly Blueprint[];
  updating?: boolean;
}
const limits = {
  host_query_cap: "The rule requested too many records.",
  host_write_cap: "The rule tried to make too many changes.",
  cyclic_reentrancy: "The rule triggered itself before it finished.",
  cpu_fuel: "The rule took too many steps.",
  wasm_memory: "The rule ran out of memory.",
  cascade_budget: "The rule triggered too many other rules.",
  timeout: "The rule took too long to finish.",
};
export function BlueprintFaultCard({ fault, title, actionLabel, onPause, onOpen, rules, updating }: FaultActions & {
  fault: BlueprintBudgetFault; title?: string; actionLabel?: string;
}) {
  const pause = useAction();
  const [paused, setPaused] = useState<BlueprintBudgetFault>();
  const rule = rules?.find(r => r.blueprintId === fault.blueprintId);
  const hook = rule?.hooks.find(item => item.id === fault.hookOrVerb);
  const verb = rule?.verbs.find(item => item.verb === fault.hookOrVerb);
  const name = words(title ?? rule?.title ?? "", "This rule");
  const action = words(actionLabel ?? hook?.label ?? verb?.label ?? "", "Rule action");
  return <aside class="forge-fault callout stack" data-tone="warn" aria-live="polite">
    <h3>{name} stopped at its safety limit</h3>
    <p>{limits[fault.limitKind]} {words(fault.plainRemediation, "Inspect the rule before running it again.")}</p>
    {fault.rollbackConfirmed && <strong>All partial changes were rolled back safely — your scene prose is intact.</strong>}
    <details><summary>Inspect Rule</summary>
      <p>{name} · {action}</p>
      <details><summary>Technical IDs</summary><code>{fault.blueprintId} · {fault.hookOrVerb}</code></details>
    </details>
    <div class="row">
      {(hook?.paused ?? paused === fault) ? <strong>Rule paused. The GM can decide what happens.</strong> :
      <button disabled={pause.busy || updating} onClick={() => pause.run(async () => {
        await onPause(fault);
        setPaused(fault);
      })}>
        {pause.busy ? "Pausing…" : "Pause Faulting Rule & Let GM Adjudicate"}
      </button>}
      <button onClick={() => onOpen(fault.blueprintId)}>Open in Blueprint Forge</button>
    </div>
    {pause.error && <p role="alert">{explain(pause.error)}</p>}
  </aside>;
}

export function ForgeError({ error, actions }: { error: unknown; actions: FaultActions }) {
  const fault = budgetFault(error);
  if (fault) return <BlueprintFaultCard fault={fault} {...actions} />;
  return error ? <p role="alert">{explain(error)}</p> : null;
}

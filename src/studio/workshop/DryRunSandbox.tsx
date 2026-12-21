// UX-SPEC §7.5 and API-SPEC ch. 7. Each scenario runs in a single ephemeral branch.
import { useEffect, useRef, useState } from "preact/hooks";
import { bool, compile, map, num, str, union } from "@earendil-works/pi-schema";
import { ScalarAmountSchema, type Args } from "../../blueprints/viewspec";
import type { Blueprint, BlueprintDraft, SandboxResult, SandboxScenario, WorkshopForgeClient } from "./client";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { DiffRows } from "./RuleAmendmentPreview";
import { words } from "./http";
import { useAction } from "./state";

const argsSchema = compile(map(union([str(), num(), bool(), ScalarAmountSchema])));
function readArgs(value: string): Args | undefined {
  try {
    const args = JSON.parse(value);
    if (argsSchema.check(args)) return args;
  } catch {
    return undefined;
  }
}

type Invocation = { tick: string; verb: string; args: string };
export function DryRunSandbox({ client, rule, draft, actions }: {
  client: WorkshopForgeClient; rule: Blueprint; draft?: BlueprintDraft; actions: FaultActions;
}) {
  const [previewPosture, choose] = useState<SandboxScenario["previewPosture"]>("workshop");
  const [ticks, count] = useState("4");
  const [hours, advance] = useState("24");
  const [calls, setCalls] = useState<Invocation[]>([]);
  const [result, show] = useState<SandboxResult>();
  const test = useAction();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (result || test.error) panel.current?.scrollIntoView({ block: "start" });
  }, [result, test.error]);
  const clockAdvanceMs = Number(hours) * 3_600_000;
  const invocations: SandboxScenario["invocations"][number][] = [];
  for (const call of calls) {
    const args = readArgs(call.args);
    const tick = Number(call.tick);
    if (args && Number.isSafeInteger(tick) && tick > 0 && tick <= Number(ticks)) invocations.push({ tick, verb: call.verb, args });
  }
  const valid = Number.isSafeInteger(Number(ticks)) && Number(ticks) > 0 && hours !== "" &&
    Number.isFinite(clockAdvanceMs) && clockAdvanceMs >= 0 && invocations.length === calls.length;
  function change(index: number, patch: Partial<Invocation>) {
    setCalls(calls.map((call, i) => i === index ? { ...call, ...patch } : call));
    show(undefined);
  }
  const defaults = (verb: string) => JSON.stringify(rule.verbs.find(v => v.verb === verb)?.defaults ?? {}, null, 2);
  return <section ref={panel} class="stack forge-sandbox" aria-label="Test Preview Sandbox">
    <div class="row"><h3>Test Preview Sandbox</h3><span class="pill" data-tone="info">Preview Only · Canon Untouched</span></div>
    <ForgeError actions={actions} error={test.error} />
    {result && <div class="stack" role="status">
      <h4>Test results</h4>
      {result.outcomes.length ? <div class="forge-outcomes"><ol class="spine">{result.outcomes.map(item => <li>
        <strong>Tick {item.tick}</strong><p>{words(item.summary, "Review the change below.")}</p>
      </li>)}</ol></div> : <p class="empty">No events occurred during this test.</p>}
      <DiffRows changes={result.beforeAfterDiff} />
      <details><summary>Technical IDs</summary><code>Simulation seed · {result.seed}</code></details>
    </div>}
    {!result && !test.error && <p>Test {draft ? "this draft" : "this rule"} over several steps. Only the test clock moves.</p>}
    <details open={!result && !test.error}>
      <summary>Simulation settings</summary>
      <form class="stack" onSubmit={e => {
        e.preventDefault();
        if (!valid) return;
        void test.run(async () => {
          show(undefined);
          show(await client.runSandbox(rule.blueprintId, { previewPosture, ticks: Number(ticks), clockAdvanceMs, invocations, draft }));
        });
      }}>
        <fieldset disabled={test.busy}>
          <label>Preview Posture<select value={previewPosture} onChange={e => {
            choose(e.currentTarget.value as SandboxScenario["previewPosture"]); show(undefined);
          }}>
            <option value="player">Player</option><option value="showrunner">Showrunner</option>
            <option value="workshop">Workshop</option>
          </select></label>
          <div class="forge-pair">
            <label>Ticks<input min="1" type="number" required value={ticks} onInput={e => {
              count(e.currentTarget.value);
              show(undefined);
            }} /></label>
            <label>Hours per tick<input min="0" step="any" type="number" required value={hours} onInput={e => {
              advance(e.currentTarget.value);
              show(undefined);
            }} /></label>
          </div>
          {calls.map((call, i) => <section class="forge-paper stack">
            <div class="forge-pair">
              <label>Action {i + 1}<select value={call.verb} onChange={e => {
                const verb = e.currentTarget.value;
                change(i, { verb, args: defaults(verb) });
              }}>
                {rule.verbs.map(v => <option value={v.verb}>{words(v.label, "Rule action")}</option>)}
              </select></label>
              <label>Run on tick<input type="number" min="1" max={ticks} required value={call.tick}
                onInput={e => change(i, { tick: e.currentTarget.value })} /></label>
            </div>
            <details><summary>Action inputs</summary>
              <label>Named values<textarea value={call.args} spellcheck={false} rows={4}
                onInput={e => change(i, { args: e.currentTarget.value })} /></label>
            </details>
            {!readArgs(call.args) && <p role="alert">Check the action inputs. Check for missing quotes, commas or brackets.</p>}
            <button type="button" onClick={() => {
              setCalls(calls.filter((_, j) => i !== j));
              show(undefined);
            }}>Remove action {i + 1}</button>
          </section>)}
          <div class="row">
            {!!rule.verbs.length && <button type="button" onClick={() => {
              const { verb } = rule.verbs[0];
              setCalls([...calls, { tick: "1", verb, args: defaults(verb) }]);
              show(undefined);
            }}>Add action</button>}
            <button class="primary" type="submit" disabled={!valid}>{test.busy ? "Running…" : "Test Preview"}</button>
          </div>
        </fieldset>
      </form>
    </details>
  </section>;
}

// UX-SPEC §§4.3 and 7.4. Keep the writer's rule list separate from its Worldbuilder controls.
import type { BlueprintGranularity } from "../../kernel/types";
import { displayText } from "../components";
import type { Blueprint, ConfigChange } from "./client";
import { words } from "./http";

const levels: Record<BlueprintGranularity, string> = {
  off: "Off", narrative: "Narrative", detailed: "Detailed", simulation: "Simulation",
};
function health(rule: Blueprint) {
  const paused = rule.hooks.filter(h => h.paused).length + rule.verbs.filter(v => v.paused).length;
  return !rule.mounted ? "Available" : paused ? paused + (paused === 1 ? " check paused" : " checks paused")
    : rule.granularity === "off" ? "Off" : "Active";
}

export function BlueprintUpdate({ rule }: { rule: Blueprint }) {
  if (!rule.upgradeAvailable) return null;
  const version = words(rule.latestSemver ?? "", "");
  return <span class="pill" data-tone="warn">Update available{version && " · v" + version}</span>;
}

export function BlueprintRoster({ rules, selected, onSelect }: {
  rules: readonly Blueprint[]; selected?: string; onSelect(rule: Blueprint): void;
}) {
  return <nav aria-label="Blueprints" class="forge-roster">
    {[...rules].sort((a,b) => Number(!!b.favoritePinned) - Number(!!a.favoritePinned)).map(rule => <button key={rule.blueprintId} aria-current={rule.blueprintId === selected ? "page" : undefined}
      onClick={() => onSelect(rule)}>
      <strong>{rule.favoritePinned && "★ "}{words(rule.title, "World rule")}</strong>
      <span>v{words(rule.semver, "Unknown")} · {rule.bestiary.length} {rule.bestiary.length === 1 ? "stencil" : "stencils"}</span>
      <BlueprintUpdate rule={rule} />
      <span class="forge-health" data-tone={rule.hooks.some(h => h.paused) || rule.verbs.some(v => v.paused) ? "warn" :
        rule.mounted && rule.granularity !== "off" ? "pos" : undefined}>{health(rule)}</span>
    </button>)}
  </nav>;
}

export function BlueprintControls({ rule, busy, onUpdate }: {
  rule: Blueprint; busy: boolean; onUpdate(change: ConfigChange): void;
}) {
  return <section class="stack">
    {rule.clauses.map(clause => <p>{words(clause, "Check this rule in the code editor.")}</p>)}
    <fieldset disabled={busy} aria-busy={busy} class="forge-controls">
      <legend>Granularity</legend>
      <button type="button" aria-pressed={!!rule.favoritePinned} onClick={() => onUpdate({ favoritePinned: !rule.favoritePinned })}>
        {rule.favoritePinned ? "★ Unpin favorite" : "☆ Pin favorite"}</button>
      <div class="forge-levels">
        {(Object.keys(levels) as BlueprintGranularity[]).map(value =>
          <button type="button" aria-pressed={rule.granularity === value}
            onClick={() => onUpdate({ granularity: value })}>{levels[value]}</button>)}
      </div>
      <label>When a rule conflicts with the story
        <select value={rule.ruleBindingPolicy} onChange={e => {
          const ruleBindingPolicy = e.currentTarget.value as Blueprint["ruleBindingPolicy"];
          e.currentTarget.value = rule.ruleBindingPolicy;
          onUpdate({ ruleBindingPolicy });
        }}>
          <option value="log_and_reconcile">Log &amp; Reconcile</option>
          <option value="hard_stop_before_release">Pause Before Release</option>
        </select>
      </label>
      {rule.verbs.length > 0 && <fieldset><legend>Who approves each action?</legend>
        {rule.verbs.map(({ verb, label }) => <label key={verb}>{words(label, "Rule action")}
          <select value={rule.approvalPolicy[verb]} onChange={e => {
            const value = e.currentTarget.value as Blueprint["approvalPolicy"][string];
            e.currentTarget.value = rule.approvalPolicy[verb];
            onUpdate({ approvalPolicy: { ...rule.approvalPolicy, [verb]: value } });
          }}>
            <option value="auto">Automatic</option>
            <option value="preview_before_commit">Preview First</option>
            <option value="owner_confirm">Ask Owner</option>
          </select>
        </label>)}
      </fieldset>}
      {rule.verbs.filter(v => v.paused).map(v => <button key={v.verb}
        onClick={() => onUpdate({ hook: { hookOrVerb: v.verb, paused: false } })}>
        Resume {words(v.label, "paused action")}
      </button>)}
      {rule.hooks.filter(h => h.paused).map(h => <button key={h.id}
        onClick={() => onUpdate({ hook: { hookOrVerb: h.id, paused: false } })}>
        Resume {words(h.label, "paused check")}
      </button>)}
    </fieldset>
    <details>
      <summary>Archetype stencils · {rule.bestiary.length}</summary>
      {rule.bestiary.length ? rule.bestiary.map(stencil => <article class="forge-paper stack">
        <h4>{words(stencil.title, "Archetype")}</h4>
        <p>{words(stencil.summary, "A starting point for a new character or item.")}</p>
        <dl class="facts dense">{stencil.traits.map(trait => <div class="long">
          <dt>{words(trait.label, "Trait")}</dt><dd>{words(displayText(trait.value), "Details unavailable")}</dd>
        </div>)}</dl>
      </article>) : <p class="empty">This rule has no starting templates for people or items.</p>}
    </details>
  </section>;
}

// The Agents page's table (Q5: "bulk edit for agents, so users can easily change models and effort and providers across agents"): a
// row for every definition in force, with its connection, model and effort and where each comes from, its level, whether it is off
// and whether an update waits; rows chosen by a box each, every row the filter shows, or all; and one form that sets the connection,
// model and effort of the chosen rows at a level in one press (one write of that level's file), or takes their own settings away so
// the profile, else the definition, holds. What changed is said after it, agent by agent. A row's name opens the agent.

import type { ListedDefinition } from "rp-harness/contract";
import { useState } from "preact/hooks";
import { Badge, Banner, Button, SearchField, Section } from "../../../frontend/components";
import type { ConnectionShown, SettingView } from "../../../shared/api";
import { EFFORTS } from "../../halted";
import { errorWords, LEVEL_WORDS } from "../../words";
import { LevelBar } from "../settings/levelbar";
import { type ChangeLevel, SET_AT_WORDS } from "../settings/model";
import { agentMatches, backWrites, changedWords, chosenWrites, FIELDS, type Field, type FieldChoice, fieldWords, LEAVE, type LevelWrites, ownLevel, sourceWords } from "./profiles";

/** Each column as the table heads it. */
const FIELD_WORDS: Readonly<Record<Field, string>> = { connection: "Connection", model: "Model", effort: "Effort" };

/** What "back" brings, by field, as the form's last choice names it. */
const BACK_WORDS: Readonly<Record<Field, string>> = {
  connection: "as the profile, else its definition, says",
  model: "as the profile, else its connection, says",
  effort: "as the profile, its connection or its definition says",
};

/** What `~` means for the model and the effort: the connection's own, over the profile and the definition. */
const CONNECTION_OWN = "its connection's own";

export interface AgentsTableProps {
  chat: string | null;
  agents: readonly ListedDefinition[];
  settings: readonly SettingView[];
  connections: readonly ConnectionShown[];
  /** The agent open, by name. */
  open: string | null;
  /** Where an update waits for an agent's file, in words; null where none does. */
  waits(path: string): string | null;
  onOpen(name: string): void;
  /** Sends the writes, level by level, and answers the agents as they then stand. */
  onWrite(writes: readonly LevelWrites[]): Promise<readonly ListedDefinition[]>;
}

/** A choice of the form as its select holds it: `leave`, `set:<value>`, `name` (a model typed beside it), `none` or `back`. */
function choiceOf(held: string, typed: string): FieldChoice {
  if (held.startsWith("set:")) return { do: "set", value: held.slice(4) };
  if (held === "name") return typed.trim() === "" ? LEAVE : { do: "set", value: typed.trim() };
  if (held === "none") return { do: "none" };
  if (held === "back") return { do: "back" };
  return LEAVE;
}

export function AgentsTable(props: AgentsTableProps) {
  const { agents, settings } = props;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<Record<Field, string>>({ connection: "leave", model: "leave", effort: "leave" });
  const [model, setModel] = useState("");
  const [level, setLevel] = useState<ChangeLevel>("global");
  const [busy, setBusy] = useState<"set" | "back" | null>(null);
  const [said, setSaid] = useState<{ lead: string; lines: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = agents.filter((a) => agentMatches(a, query, settings));
  const names = agents.map((a) => a.name).filter((n) => chosen.has(n));
  const allShown = shown.length > 0 && shown.every((a) => chosen.has(a.name));
  const choices = { connection: choiceOf(held.connection, ""), model: choiceOf(held.model, model), effort: choiceOf(held.effort, "") };
  const anything = FIELDS.some((f) => choices[f].do !== "leave");
  const where = props.chat === null ? "global" : level;
  const models = [...new Set(props.connections.flatMap((c) => (c.model === undefined ? [] : [c.model])))].sort();
  const choose = (picked: readonly string[], on: boolean): void =>
    setChosen((was) => {
      const next = new Set(was);
      for (const name of picked) {
        if (on) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  const press = (what: "set" | "back"): void => {
    if (busy !== null || names.length === 0) return;
    const writes = what === "set" ? chosenWrites(names, choices) : backWrites(names);
    setBusy(what);
    setProblem(null);
    setSaid(null);
    props.onWrite([{ level: where, writes }]).then(
      (after) => {
        setBusy(null);
        const lines = changedWords(agents, after, names);
        const whom = `${names.length} ${names.length === 1 ? "agent" : "agents"}`;
        const lead = what === "set" ? `Written ${SET_AT_WORDS[where]} for ${whom}: ${writes.length} ${writes.length === 1 ? "setting" : "settings"}.` : `Their own settings ${SET_AT_WORDS[where]} are taken away for ${whom}.`;
        setSaid({ lead: lines.length === 0 ? `${lead} What they run on is as it was: a nearer level's own setting may stand over this one.` : lead, lines });
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  return (
    <div class="lre-stack" data-agents-table>
      <SearchField value={query} label="Find an agent" placeholder="Find an agent by its name, connection, model or effort" status={query.trim() === "" ? undefined : `${shown.length} shown`} onInput={setQuery} />
      <p class="rpe-line rpe-meta lre-inline" data-chosen>
        <span>{`${names.length} of ${agents.length} chosen.`}</span>
        <Button size="sm" variant="ghost" disabled={names.length === agents.length} onClick={() => choose(agents.map((a) => a.name), true)}>
          Choose all
        </Button>
        {query.trim() === "" ? null : (
          <Button size="sm" variant="ghost" disabled={allShown} onClick={() => choose(shown.map((a) => a.name), true)}>
            Choose those shown
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={names.length === 0} onClick={() => setChosen(new Set())}>
          Choose none
        </Button>
      </p>
      <div class="rpe-set-tablewrap">
        <table class="rpe-set-table" data-agents>
          <thead>
            <tr>
              <th scope="col">
                <label class="lre-inline">
                  <input type="checkbox" aria-label="Choose every agent shown" checked={allShown} disabled={shown.length === 0} onChange={() => choose(shown.map((a) => a.name), !allShown)} />
                  Agent
                </label>
              </th>
              {FIELDS.map((f) => (
                <th key={f} scope="col">
                  {FIELD_WORDS[f]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => {
              const waits = props.waits(a.path);
              return (
                <tr key={`${a.level}:${a.path}`} data-agent-row={a.name} aria-current={props.open === a.name ? "true" : undefined}>
                  <th scope="row">
                    <span class="lre-inline">
                      <input type="checkbox" aria-label={`Choose ${a.name}`} checked={chosen.has(a.name)} onChange={() => choose([a.name], !chosen.has(a.name))} />
                      <Button size="sm" variant="ghost" current={props.open === a.name} onClick={() => props.onOpen(a.name)}>
                        {a.name}
                      </Button>
                    </span>
                    <span class="lre-inline">
                      <Badge>{LEVEL_WORDS[a.level]}</Badge>
                      {a.off ? <Badge tone="warn">off</Badge> : null}
                      {waits === null ? null : <Badge tone="warn">{waits}</Badge>}
                    </span>
                  </th>
                  {FIELDS.map((f) => (
                    <td key={f} data-field={f}>
                      <span class="lre-stack">
                        <span>{fieldWords(a, f)}</span>
                        <span class="rpe-meta" data-from={a.runsOn.from[f].by}>
                          {sourceWords(a.runsOn.from[f], ownLevel(settings, a.name, f))}
                        </span>
                      </span>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shown.length === 0 && agents.length > 0 ? <p class="lre-muted rpe-line">No agent matches that.</p> : null}
      <Section id="bulk" title={names.length === 0 ? "Change the chosen agents" : `Change ${names.length === 1 ? names[0] : `${names.length} agents`}`}>
        {props.chat === null ? <p class="rpe-meta">A change here is for every chat; open a chat to make one for its character or for it alone.</p> : <LevelBar level={level} onLevel={setLevel} />}
        <div class="lre-inline rpe-wrap" data-bulk>
          <label class="lre-field">
            <span class="label">Connection</span>
            <select class="lre-input" value={held.connection} onChange={(e) => setHeld({ ...held, connection: (e.currentTarget as HTMLSelectElement).value })}>
              <option value="leave">as it is</option>
              <option value="set:default">your default connection</option>
              {props.connections.map((c) => (
                <option key={c.id} value={`set:${c.name}`}>
                  {c.name}
                  {c.model === undefined ? "" : ` · ${c.model}`}
                </option>
              ))}
              <option value="back">{BACK_WORDS.connection}</option>
            </select>
          </label>
          <label class="lre-field">
            <span class="label">Model</span>
            <select class="lre-input" value={held.model} onChange={(e) => setHeld({ ...held, model: (e.currentTarget as HTMLSelectElement).value })}>
              <option value="leave">as it is</option>
              <option value="name">this one…</option>
              <option value="none">{CONNECTION_OWN}</option>
              <option value="back">{BACK_WORDS.model}</option>
            </select>
          </label>
          {held.model === "name" ? (
            <label class="lre-field">
              <span class="label">Its id</span>
              <input class="lre-input" list="rpe-agent-models" value={model} spellcheck={false} onInput={(e) => setModel((e.currentTarget as HTMLInputElement).value)} />
              <datalist id="rpe-agent-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </label>
          ) : null}
          <label class="lre-field">
            <span class="label">Effort</span>
            <select class="lre-input" value={held.effort} onChange={(e) => setHeld({ ...held, effort: (e.currentTarget as HTMLSelectElement).value })}>
              <option value="leave">as it is</option>
              {EFFORTS.map((e) => (
                <option key={e} value={`set:${e}`}>
                  {e}
                </option>
              ))}
              <option value="none">{CONNECTION_OWN}</option>
              <option value="back">{BACK_WORDS.effort}</option>
            </select>
          </label>
        </div>
        <div class="lre-inline rpe-wrap">
          <Button busy={busy === "set"} disabled={names.length === 0 || !anything || (busy !== null && busy !== "set")} onClick={() => press("set")}>
            {names.length === 0 ? "Choose agents first" : `Set for ${names.length === 1 ? names[0] : `${names.length} agents`}`}
          </Button>
          <Button variant="ghost" busy={busy === "back"} disabled={names.length === 0 || (busy !== null && busy !== "back")} onClick={() => press("back")}>
            Back to what the profile and definition say
          </Button>
        </div>
        {said === null ? null : (
          <Banner tone="info" icon="check" title="Done">
            <span class="lre-stack" data-said>
              <span>{said.lead}</span>
              {said.lines.map((line) => (
                <span key={line} data-changed-line>
                  {line}
                </span>
              ))}
            </span>
          </Banner>
        )}
        {problem === null ? null : (
          <Banner tone="neg" icon="alert" title="Nothing was written">
            <span data-problem>{problem}</span>
          </Banner>
        )}
      </Section>
    </div>
  );
}

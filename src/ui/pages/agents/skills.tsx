// The Agents page's Skills (series 3.2.1's design of agents, item 5): how each skill stands before each agent, as RPH reads it for the
// chat open (or for none): off, listed, always, or when a rule puts it before the agent; where that comes from where it is not the
// shipped header's; and what `always` costs, the skill's whole text in tokens added to every call of that agent. A cell is changed in
// place, off, listed or always, by the setting `agents.<definition>.skills` written at the level the page is set to (every chat, this
// character's chats, this chat), the rest of that level's choices kept; "Back to the shipped choice" takes his choice for the cell
// away at every level of his that makes it. `when` is shown with the rules that give it and is changed on the Rules page. A skill of
// his own is in the grid as a shipped one is. Wide, a grid of skills down and agents across; in the drawer, one agent at a time.

import { useState } from "preact/hooks";
import { Badge, Banner, Button, Empty, Section } from "../../../frontend/components";
import type { AgentSkillsReply, DefinitionSkill, JsonValue, LayerLevel, SettingView } from "../../../shared/api";
import { isRecord } from "../../../shared/json";
import { num } from "../../words";
import { LevelBar } from "../settings/levelbar";
import { type ChangeLevel, levelFor } from "../settings/model";
import type { RowActions } from "../settings/row";

type Mode = DefinitionSkill["mode"];
type SkillRow = AgentSkillsReply["skills"][number];

/** The modes a cell is changed among here; `when` is a rule's, changed on the Rules page. */
export const SET_MODES: readonly Mode[] = ["off", "listed", "always"];

export const MODE_WORDS: Readonly<Record<Mode, string>> = { off: "Off", listed: "Listed", brief: "In brief", always: "Always", when: "When a rule puts it" };

/** The setting that holds an agent's choices of skills. */
export function skillsKey(definition: string): string {
  return `agents.${definition}.skills`;
}

/** What a level of his sets of an agent's choices of skills: its mapping, or none. */
export function levelChoices(setting: SettingView | undefined, level: LayerLevel): Record<string, JsonValue> {
  const at = setting?.set.find((s) => s.level === level)?.value;
  return isRecord(at) ? { ...at } : {};
}

/** A cell changed to `mode`: the level it is written at (the one the page is set to, where the setting is read there) and that level's choices with this one made. */
export function cellWrite(setting: SettingView | undefined, wanted: ChangeLevel, skill: string, mode: Mode): { level: LayerLevel; value: Record<string, JsonValue> } {
  const level = setting === undefined ? wanted : levelFor(setting, wanted);
  return { level, value: { ...levelChoices(setting, level), [skill]: mode } };
}

/** Back to the shipped choice for a cell: at every level of his that names the skill, that level's choices without it (null: none left, the key taken away there). */
export function backWrites(setting: SettingView | undefined, skill: string): { level: LayerLevel; value: Record<string, JsonValue> | null }[] {
  return (setting?.set ?? []).flatMap((at) => {
    if (at.level === "shipped" || !isRecord(at.value) || !Object.hasOwn(at.value, skill)) return [];
    const { [skill]: _gone, ...rest } = at.value;
    return [{ level: at.level, value: Object.keys(rest).length === 0 ? null : rest }];
  });
}

const SET_AT: Readonly<Record<LayerLevel, string>> = { shipped: "shipped", global: "your choice for every chat", character: "your choice for this character's chats", chat: "your choice for this chat" };

/** Where a cell's mode comes from, in words, where it is not the shipped header's (or, with no entry anywhere, the default, which is what ships). */
export function fromWords(cell: DefinitionSkill): string | null {
  const { from } = cell;
  if (from.by === "default") return null;
  const every = from.entry === "*" ? ", for every skill not named" : "";
  if (from.by === "setting") return `${SET_AT[from.level]}${every}`;
  if (from.level === "shipped") return null;
  return `its definition, ${from.level === "global" ? "your copy" : from.level === "character" ? "this character's copy" : "this chat's copy"}${every}`;
}

/** What `always` costs: the skill's whole text, added to every call of the agent. */
export function costWords(tokens: number): string {
  return `+${num(tokens)} tokens on every call`;
}

/** Whether "Back to the shipped choice" is offered: his setting names this skill itself (a `*` of his is changed on the Settings page). */
export function backOffered(cell: DefinitionSkill): boolean {
  return cell.from.by === "setting" && cell.from.entry !== "*";
}

export interface SkillsViewProps extends RowActions {
  chat: string | null;
  reply: AgentSkillsReply;
  /** The settings as read, among them each agent's `agents.<definition>.skills`. */
  settings: readonly SettingView[];
  level: ChangeLevel;
  onLevel(level: ChangeLevel): void;
  /** One agent at a time (the drawer), with `agent` the one shown; else the whole grid. */
  narrow: boolean;
  agent: string | null;
  onAgent(name: string): void;
  busy: string | null;
  refusal: { key: string; words: string } | null;
  /** Opens a rule on the Rules page; null, the Rules page itself. */
  onRule(name: string | null): void;
}

interface CellProps extends SkillsViewProps {
  cell: DefinitionSkill;
  skill: SkillRow;
}

/** One agent's one skill: its mode (changed in place, but for `when`), where it comes from, what `always` costs, the rules that put it before the agent, and the way back. */
function SkillCell(props: CellProps) {
  const { cell, skill } = props;
  const key = skillsKey(cell.definition);
  const setting = props.settings.find((s) => s.key === key);
  const from = fromWords(cell);
  const busy = props.busy === key;
  const label = `${cell.definition}, ${skill.name}`;
  const write = (mode: Mode) => {
    const { level, value } = cellWrite(setting, props.level, skill.name, mode);
    props.onWrite(key, level, value, false);
  };
  const back = () => {
    for (const w of backWrites(setting, skill.name)) {
      if (w.value === null) props.onTakeAway(key, w.level);
      else props.onWrite(key, w.level, w.value, false);
    }
  };
  return (
    <div class="lre-stack rpe-skill-cell" data-cell={`${cell.definition}/${skill.name}`} data-mode={cell.mode}>
      {cell.mode === "when" ? (
        <span class="rpe-line" data-when>
          <Badge tone="accent">{MODE_WORDS.when}</Badge>
        </span>
      ) : (
        <select class="lre-input" aria-label={label} disabled={busy || setting === undefined} onChange={(event) => write(event.currentTarget.value as Mode)}>
          {SET_MODES.map((m) => (
            <option key={m} value={m} selected={cell.mode === m}>
              {m === "always" ? `${MODE_WORDS.always} (${costWords(skill.tokens)})` : MODE_WORDS[m]}
            </option>
          ))}
        </select>
      )}
      {cell.mode === "always" ? <span class="rpe-meta" data-cost>{costWords(skill.tokens)}</span> : null}
      {from === null ? null : (
        <span class="rpe-meta" data-from>
          {from}
        </span>
      )}
      {cell.rules.length === 0 ? (
        cell.mode === "when" ? (
          <span class="lre-stack" data-rules>
            <span class="rpe-meta">No rule names it yet: a rule's skills put it before the agent.</span>
            <Button size="sm" variant="ghost" icon="scroll" onClick={() => props.onRule(null)}>
              Rules page
            </Button>
          </span>
        ) : null
      ) : (
        <span class="lre-stack" data-rules>
          <span class="rpe-meta">{cell.mode === "when" ? "Put before it by the rule" : "Also put before it by the rule"}</span>
          {cell.rules.map((r) => (
            <Button key={r.name} size="sm" variant="ghost" icon="scroll" title={`Open the rule ${r.name} on the Rules page`} onClick={() => props.onRule(r.name)}>
              {r.name}
            </Button>
          ))}
        </span>
      )}
      {backOffered(cell) ? (
        <Button size="sm" variant="ghost" icon="undo" busy={busy} onClick={back}>
          Back to the shipped choice
        </Button>
      ) : null}
      {props.refusal !== null && props.refusal.key === key ? <span class="lre-neg rpe-meta">{props.refusal.words}</span> : null}
    </div>
  );
}

/** What an agent that holds no tool to load skills is given of them. */
const NO_LOAD = "It holds no tool that loads skills: Listed shows it nothing, and a skill reaches it only Always or put before it by a rule.";

/** A skill as its row names it: its name, whether it is his, its size, and its description held to two lines (the whole of it on hover). */
function SkillName(props: { skill: SkillRow }) {
  const { skill } = props;
  const about = skill.description === "" ? "no description" : skill.description;
  return (
    <span class="lre-stack rpe-skill-name">
      <span class="rpe-strong">
        {skill.name} {skill.level === "shipped" ? null : <Badge>yours</Badge>}
      </span>
      <span class="rpe-meta">{`${num(skill.tokens)} tokens`}</span>
      <span class="rpe-meta rpe-skill-about" title={about}>
        {about}
      </span>
    </span>
  );
}

/** Every agent by every skill: skills down, agents across, the skill's column fixed while the agents scroll sideways. */
function Grid(props: SkillsViewProps & { cellOf(definition: string, skill: string): DefinitionSkill | undefined }) {
  const { reply } = props;
  return (
    <div class="rpe-set-tablewrap" data-skills-grid>
      <table class="rpe-set-table rpe-skills-table">
        <thead>
          <tr>
            <th scope="col">Skill</th>
            {reply.definitions.map((d) => (
              <th key={d.name} scope="col" data-agent={d.name} title={d.loads ? undefined : NO_LOAD}>
                {d.name}
                {d.loads ? null : <span class="rpe-meta" data-no-load> (cannot load skills)</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {reply.skills.map((skill) => (
            <tr key={skill.name} data-skill={skill.name}>
              <th scope="row">
                <SkillName skill={skill} />
              </th>
              {reply.definitions.map((d) => {
                const cell = props.cellOf(d.name, skill.name);
                return <td key={d.name}>{cell === undefined ? null : <SkillCell {...props} cell={cell} skill={skill} />}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One agent's skills, listed: the drawer's form of the grid. */
function OneAgent(props: SkillsViewProps & { cellOf(definition: string, skill: string): DefinitionSkill | undefined }) {
  const { reply } = props;
  const shown = reply.definitions.find((d) => d.name === props.agent) ?? reply.definitions[0];
  if (shown === undefined) return null;
  return (
    <div class="lre-stack" data-skills-agent={shown.name}>
      <label class="lre-field">
        <span class="lre-field-label">Agent</span>
        <select class="lre-input" aria-label="Agent" onChange={(event) => props.onAgent(event.currentTarget.value)}>
          {reply.definitions.map((d) => (
            <option key={d.name} value={d.name} selected={d.name === shown.name}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      {shown.loads ? null : (
        <p class="rpe-meta" data-no-load>
          {NO_LOAD}
        </p>
      )}
      <ul class="rpe-plain lre-stack">
        {reply.skills.map((skill) => {
          const cell = props.cellOf(shown.name, skill.name);
          return cell === undefined ? null : (
            <li key={skill.name} class="rpe-entry lre-stack" data-skill={skill.name}>
              <SkillName skill={skill} />
              <SkillCell {...props} cell={cell} skill={skill} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SkillsView(props: SkillsViewProps) {
  const { reply } = props;
  const cells = new Map(reply.cells.map((c) => [`${c.definition}\u0000${c.skill}`, c]));
  const cellOf = (definition: string, skill: string) => cells.get(`${definition}\u0000${skill}`);
  return (
    <div class="lre-stack" data-skills>
      <p class="rpe-meta">
        How each skill stands before each agent: Off, Listed (in its list, for an agent that loads skills), Always (its whole text in every call, which costs its tokens on every call) or When a rule puts it before the agent. A change is your
        own setting for the agent; the shipped choice stays in its definition.
      </p>
      {props.chat === null ? <p class="rpe-meta">A change here is for every chat; open a chat to make one for its character or for it alone.</p> : <LevelBar level={props.level} onLevel={props.onLevel} />}
      {reply.skills.length === 0 || reply.definitions.length === 0 ? <Empty icon="book">No skill is in force here.</Empty> : props.narrow ? <OneAgent {...props} cellOf={cellOf} /> : <Grid {...props} cellOf={cellOf} />}
    </div>
  );
}

export interface AgentSkillsProps extends RowActions {
  chat: string | null;
  reply: AgentSkillsReply | null;
  problem: string | null;
  loading: boolean;
  settings: readonly SettingView[];
  busy: string | null;
  refusal: { key: string; words: string } | null;
  narrow: boolean;
  onRule(name: string | null): void;
}

/** The Skills section, with its own level and, in the drawer, the agent shown. */
export function AgentSkills(props: AgentSkillsProps) {
  const [level, setLevel] = useState<ChangeLevel>("global");
  const [agent, setAgent] = useState<string | null>(null);
  return (
    <Section id="skills" title="Skills">
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The skills could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {props.reply === null ? (
        props.loading ? <p class="lre-muted rpe-line">Reading the skills…</p> : null
      ) : (
        <SkillsView {...props} reply={props.reply} level={level} onLevel={setLevel} agent={agent} onAgent={setAgent} />
      )}
    </Section>
  );
}

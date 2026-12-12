// The Agents page's Skills (series 3.2.1's design of agents, item 5; build 2's 2.11): how each skill stands before each agent, as RPH reads
// it for the chat open (or for none): off, listed, in brief, always, or when a rule puts it before the agent or it is loaded by name; where
// that comes from where it is not the shipped header's; and what each mode adds to every call of that agent (a brief's tokens, the whole
// text's). A cell is changed in place by the setting `agents.<definition>.skills` written at the level the page is set to (every chat, this
// character's chats, this chat), the rest of that level's choices kept; "Back to the shipped choice" takes his choice for the cell away at
// every level of his that makes it. A mode is set for a whole row (one skill for every agent, or for the agents chosen) or a whole column
// (every skill of one agent) in one write of that level's file. Each skill says where it is used: the agents it is listed, in brief or
// always for, the rules that put it before an agent and the workflows' phases that give it whole. A skill of his own is in the grid as a
// shipped one is. Wide, a grid of skills down and agents across; in the drawer, one agent at a time.

import { useState } from "preact/hooks";
import { Badge, Banner, Button, Empty, Section } from "../../../frontend/components";
import type { AgentSkillsReply, DefinitionSkill, JsonValue, LayerLevel, SettingView } from "../../../shared/api";
import { isRecord } from "../../../shared/json";
import { counted, errorWords, num } from "../../words";
import { LevelBar } from "../settings/levelbar";
import { type ChangeLevel, levelFor, SET_AT_WORDS } from "../settings/model";
import type { RowActions } from "../settings/row";

type Mode = DefinitionSkill["mode"];
type SkillRow = AgentSkillsReply["skills"][number];

/** The modes a cell is changed among. */
export const SET_MODES: readonly Mode[] = ["off", "listed", "brief", "always", "when"];

export const MODE_WORDS: Readonly<Record<Mode, string>> = { off: "Off", listed: "Listed", brief: "In brief", always: "Always", when: "When a rule puts it" };

/** Exact one-press label on the Skills view (`4.01-tasks.md` §5.5 line 644). */
export const LAY_BEFORE_CAST_LABEL = "Lay it before everyone who plays, leads, settles, tells or reads people";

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

/**
 * One press for many cells, as one write of the level's file: for each agent, its choices at that level with each skill set to `mode`, the
 * rest of its choices kept.
 */
export function manyWrites(settings: readonly SettingView[], level: LayerLevel, agents: readonly string[], skills: readonly string[], mode: Mode): { key: string; value: Record<string, JsonValue> }[] {
  return agents.map((agent) => {
    const key = skillsKey(agent);
    const value = levelChoices(settings.find((s) => s.key === key), level);
    for (const skill of skills) value[skill] = mode;
    return { key, value };
  });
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

/** What a mode adds to every call of an agent, in words: nothing, a line, its brief (or, with none written, its description in its place), or its whole text. */
export function modeCostWords(mode: Mode, skill: Pick<SkillRow, "tokens" | "briefTokens">): string {
  if (mode === "always") return costWords(skill.tokens);
  if (mode === "brief") return skill.briefTokens === undefined ? "no brief written: its description in every call, the whole on load" : `${costWords(skill.briefTokens)}, the whole on load`;
  if (mode === "listed") return "a line in its list of skills";
  if (mode === "when") return "nothing until a rule puts it before the agent or it is loaded by name";
  return "nothing";
}

/** Whether "Back to the shipped choice" is offered: his setting names this skill itself (a `*` of his is changed on the Settings page). */
export function backOffered(cell: DefinitionSkill): boolean {
  return cell.from.by === "setting" && cell.from.entry !== "*";
}

/** Where a skill is used, from its cells: the agents it stands before by mode, the rules that put it before an agent, and the workflows' phases that give it whole. */
export function usedWhere(cells: readonly DefinitionSkill[]): { listed: string[]; brief: string[]; always: string[]; rules: string[]; phases: string[] } {
  const by = (mode: Mode) => cells.filter((c) => c.mode === mode).map((c) => c.definition);
  return {
    listed: by("listed"),
    brief: by("brief"),
    always: by("always"),
    rules: [...new Set(cells.flatMap((c) => c.rules.map((r) => r.name)))],
    phases: [...new Set(cells.flatMap((c) => c.phases.map((p) => `${p.workflow}, its phase ${p.phase}`)))],
  };
}

/** A press of many cells: the agents and skills it sets, the mode, and what it is in words. */
export interface ManyPress {
  agents: string[];
  skills: string[];
  mode: Mode;
  words: string;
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
  /** The agents chosen together, whose cells a row's "for those chosen" sets. */
  chosen: ReadonlySet<string>;
  onChoose(names: readonly string[], on: boolean): void;
  onMany(press: ManyPress): void;
  /** One press on a skill row (`4.01-tasks.md` §4.64 (b)): writes `always` into `_tier.cast`, `director`, `co-writer`, `narrator`, `editor`, and `listed` into `_all` at the chosen level. */
  onLayBeforeCast?(skill: string): void;
  /** How the last press of many cells stands. */
  many: { busy: boolean; said: string | null; problem: string | null };
  busy: string | null;
  refusal: { key: string; words: string } | null;
  /** Opens a rule on the Rules page; null, the Rules page itself. */
  onRule(name: string | null): void;
}

interface CellProps extends SkillsViewProps {
  cell: DefinitionSkill;
  skill: SkillRow;
}

/** A mode as a choice offers it, with what it adds to every call where it adds tokens. */
function optionWords(mode: Mode, skill: SkillRow): string {
  if (mode === "always") return `${MODE_WORDS.always} (+${num(skill.tokens)})`;
  if (mode === "brief") return skill.briefTokens === undefined ? `${MODE_WORDS.brief} (no brief)` : `${MODE_WORDS.brief} (+${num(skill.briefTokens)})`;
  return MODE_WORDS[mode];
}

/** A choice that sets a mode for many cells at once: its first option names what it sets, and a pick presses. */
function ManyChoice(props: SkillsViewProps & { label: string; first: string; agents: readonly string[]; skills: readonly string[]; words: (mode: Mode) => string }) {
  return (
    <select
      class="lre-input"
      aria-label={props.label}
      disabled={props.many.busy || props.agents.length === 0 || props.skills.length === 0}
      onChange={(event) => {
        const mode = event.currentTarget.value as Mode | "";
        event.currentTarget.value = "";
        if (mode !== "") props.onMany({ agents: [...props.agents], skills: [...props.skills], mode, words: props.words(mode) });
      }}
    >
      <option value="" selected>
        {props.first}
      </option>
      {SET_MODES.map((m) => (
        <option key={m} value={m}>
          {MODE_WORDS[m]}
        </option>
      ))}
    </select>
  );
}

/** One agent's one skill: its mode (changed in place), what it adds to every call, where it comes from, the rules and phases that give it, and the way back. */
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
      <select class="lre-input" aria-label={label} disabled={busy || setting === undefined} onChange={(event) => write(event.currentTarget.value as Mode)}>
        {SET_MODES.map((m) => (
          <option key={m} value={m} selected={cell.mode === m}>
            {optionWords(m, skill)}
          </option>
        ))}
      </select>
      {cell.mode === "always" || cell.mode === "brief" ? (
        <span class="rpe-meta" data-cost>
          {modeCostWords(cell.mode, skill)}
        </span>
      ) : null}
      {from === null ? null : (
        <span class="rpe-meta" data-from>
          {from}
        </span>
      )}
      {cell.rules.length === 0 ? (
        cell.mode === "when" ? (
          <span class="lre-stack" data-rules>
            <span class="rpe-meta">No rule names it yet: a rule's skills put it before the agent, and it may load it by name.</span>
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
      {cell.phases.length === 0 ? null : (
        <span class="rpe-meta" data-phases>
          {`Given whole by ${cell.phases.map((p) => `${p.workflow}, its phase ${p.phase}`).join("; ")}`}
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
const NO_LOAD = "It holds no tool that loads skills: Listed shows it nothing, and a skill reaches it only Always, in brief, or put before it by a rule.";

/** A skill as its row names it: its name, whether it is his, its sizes, its description held to two lines (the whole of it on hover), where it is used, and the choices that set it for many agents. */
function SkillName(props: SkillsViewProps & { skill: SkillRow; cells: readonly DefinitionSkill[] }) {
  const { skill } = props;
  const about = skill.description === "" ? "no description" : skill.description;
  const used = usedWhere(props.cells);
  const all = props.reply.definitions.map((d) => d.name);
  const chosen = all.filter((n) => props.chosen.has(n));
  const where = SET_AT_WORDS[props.chat === null ? "global" : props.level];
  const lines = [
    used.listed.length === 0 ? null : `Listed for ${used.listed.join(", ")}`,
    used.brief.length === 0 ? null : `In brief for ${used.brief.join(", ")}`,
    used.always.length === 0 ? null : `Always for ${used.always.join(", ")}`,
    used.phases.length === 0 ? null : `Given whole by ${used.phases.join("; ")}`,
  ].filter((l) => l !== null);
  return (
    <span class="lre-stack rpe-skill-name">
      <span class="rpe-strong">
        {skill.name} {skill.level === "shipped" ? null : <Badge>yours</Badge>}
      </span>
      <span class="rpe-meta" data-sizes>{`${num(skill.tokens)} tokens whole${skill.briefTokens === undefined ? ", no brief" : `, ${num(skill.briefTokens)} in brief`}`}</span>
      <span class="rpe-meta rpe-skill-about" title={about}>
        {about}
      </span>
      <span class="rpe-meta" data-used>
        {lines.length === 0 ? "Before no agent." : `${lines.join(". ")}.`}
      </span>
      {used.rules.length === 0 ? null : (
        <span class="lre-inline rpe-wrap" data-used-rules>
          <span class="rpe-meta">Rules:</span>
          {used.rules.map((r) => (
            <Button key={r} size="sm" variant="ghost" icon="scroll" onClick={() => props.onRule(r)}>
              {r}
            </Button>
          ))}
        </span>
      )}
      <ManyChoice {...props} label={`${skill.name} for every agent`} first="Set for every agent…" agents={all} skills={[skill.name]} words={(m) => `${skill.name} ${MODE_WORDS[m]} for every agent, ${where}`} />
      {props.onLayBeforeCast === undefined ? null : (
        <Button size="sm" variant="ghost" disabled={props.many.busy} data-lay-before-cast={skill.name} onClick={() => props.onLayBeforeCast?.(skill.name)}>
          {LAY_BEFORE_CAST_LABEL}
        </Button>
      )}
      {chosen.length === 0 ? null : (
        <ManyChoice
          {...props}
          label={`${skill.name} for the agents chosen`}
          first={`Set for the ${counted(chosen.length, "agent")} chosen…`}
          agents={chosen}
          skills={[skill.name]}
          words={(m) => `${skill.name} ${MODE_WORDS[m]} for ${chosen.join(", ")}, ${where}`}
        />
      )}
    </span>
  );
}

/** Every agent by every skill: skills down, agents across, the skill's column fixed while the agents scroll sideways. */
function Grid(props: SkillsViewProps & { cellOf(definition: string, skill: string): DefinitionSkill | undefined }) {
  const { reply } = props;
  const names = reply.skills.map((s) => s.name);
  const where = SET_AT_WORDS[props.chat === null ? "global" : props.level];
  return (
    <div class="rpe-set-tablewrap" data-skills-grid>
      <table class="rpe-set-table rpe-skills-table">
        <thead>
          <tr>
            <th scope="col">Skill</th>
            {reply.definitions.map((d) => (
              <th key={d.name} scope="col" data-agent={d.name} title={d.loads ? undefined : NO_LOAD}>
                <span class="lre-stack">
                  <span>
                    {d.name}
                    {d.loads ? null : <span class="rpe-meta" data-no-load> (cannot load skills)</span>}
                  </span>
                  <ManyChoice {...props} label={`Every skill of ${d.name}`} first="Every skill…" agents={[d.name]} skills={names} words={(m) => `every skill ${MODE_WORDS[m]} for ${d.name}, ${where}`} />
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {reply.skills.map((skill) => (
            <tr key={skill.name} data-skill={skill.name}>
              <th scope="row">
                <SkillName {...props} skill={skill} cells={reply.cells.filter((c) => c.skill === skill.name)} />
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
  const where = SET_AT_WORDS[props.chat === null ? "global" : props.level];
  return (
    <div class="lre-stack" data-skills-agent={shown.name}>
      <div class="lre-inline rpe-wrap">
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
        <ManyChoice {...props} label={`Every skill of ${shown.name}`} first="Every skill…" agents={[shown.name]} skills={reply.skills.map((s) => s.name)} words={(m) => `every skill ${MODE_WORDS[m]} for ${shown.name}, ${where}`} />
      </div>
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
              <SkillName {...props} skill={skill} cells={reply.cells.filter((c) => c.skill === skill.name)} />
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
  const names = reply.definitions.map((d) => d.name);
  return (
    <div class="lre-stack" data-skills>
      <p class="rpe-meta">
        How each skill stands before each agent: Off; Listed (a line in its list, for an agent that loads skills); In brief (its brief in every call, its whole text on load); Always (its whole text in every call); or When a rule puts it before
        the agent, or it loads it by name. The tokens beside a mode are what it adds to every call of that agent. A change is your own setting for the agent; the shipped choice stays in its definition.
      </p>
      {props.chat === null ? <p class="rpe-meta">A change here is for every chat; open a chat to make one for its character or for it alone.</p> : <LevelBar level={props.level} onLevel={props.onLevel} />}
      {names.length === 0 ? null : (
        <fieldset class="lre-stack" data-skills-choose>
          <legend class="rpe-meta">{`Agents chosen together, which a skill's "Set for the agents chosen" sets: ${props.chosen.size === 0 ? "none" : counted(names.filter((n) => props.chosen.has(n)).length, "agent")}`}</legend>
          <div class="lre-inline rpe-wrap">
            {names.map((n) => (
              <label key={n} class="lre-inline">
                <input type="checkbox" checked={props.chosen.has(n)} onChange={() => props.onChoose([n], !props.chosen.has(n))} /> {n}
              </label>
            ))}
            <Button size="sm" variant="ghost" disabled={props.chosen.size === 0} onClick={() => props.onChoose(names, false)}>
              Choose none
            </Button>
          </div>
        </fieldset>
      )}
      {props.many.said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-many-said>{props.many.said}</span>
        </Banner>
      )}
      {props.many.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Nothing was written">
          <span data-many-problem>{props.many.problem}</span>
        </Banner>
      )}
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
  /** Writes many settings at one level in one write of its file. */
  onWriteMany(level: LayerLevel, writes: { key: string; value: JsonValue }[]): Promise<unknown>;
  /** Lays a skill before everyone who plays, leads, settles, tells or reads people at `level`. */
  onLayBeforeCast?(level: LayerLevel, skill: string): Promise<unknown>;
  onRule(name: string | null): void;
}

/** The Skills section, with its own level, the agents chosen, the press of many cells and, in the drawer, the agent shown. */
export function AgentSkills(props: AgentSkillsProps) {
  const [level, setLevel] = useState<ChangeLevel>("global");
  const [agent, setAgent] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [many, setMany] = useState<{ busy: boolean; said: string | null; problem: string | null }>({ busy: false, said: null, problem: null });
  const onChoose = (names: readonly string[], on: boolean): void =>
    setChosen((was) => {
      const next = new Set(was);
      for (const name of names) {
        if (on) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  const onMany = (press: ManyPress): void => {
    if (many.busy) return;
    const where: LayerLevel = props.chat === null ? "global" : level;
    setMany({ busy: true, said: null, problem: null });
    props.onWriteMany(where, manyWrites(props.settings, where, press.agents, press.skills, press.mode)).then(
      () => setMany({ busy: false, said: `Set: ${press.words}.`, problem: null }),
      (error: unknown) => setMany({ busy: false, said: null, problem: errorWords(error) }),
    );
  };
  const { onLayBeforeCast: layHandler, ...viewProps } = props;
  const onLayBeforeCast =
    layHandler === undefined
      ? undefined
      : (skill: string): void => {
          if (many.busy) return;
          const where: LayerLevel = props.chat === null ? "global" : level;
          setMany({ busy: true, said: null, problem: null });
          layHandler(where, skill).then(
            () => setMany({ busy: false, said: `Laid ${skill} before everyone who plays, leads, settles, tells or reads people (${SET_AT_WORDS[where]}).`, problem: null }),
            (error: unknown) => setMany({ busy: false, said: null, problem: errorWords(error) }),
          );
        };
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
        <SkillsView {...viewProps} reply={props.reply} level={level} onLevel={setLevel} agent={agent} onAgent={setAgent} chosen={chosen} onChoose={onChoose} many={many} onMany={onMany} {...(onLayBeforeCast === undefined ? {} : { onLayBeforeCast })} />
      )}
    </Section>
  );
}

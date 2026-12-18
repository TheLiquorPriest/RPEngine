// Scenario-aware six-part inspector for an agent (`4.01-definitions.md` §4, §6; `4.01-tasks.md`
// §4.64 (a), §5.5 lines 639-641):
// - Lists the agent's files by name (`"from {level}"`).
// - Offers a scenario switcher (`General`, `as.<way>`, `for.<purpose>`, `playing.user`, `session.<key>`).
// - Shows all six parts: "What it is" (`agent.yml`), "What it runs on" (`config.yml`), "Tools"
//   (`tools.yml`), "Skills" (`skills.yml`), "Rights" (`permissions.yml`), and "What is laid before it"
//   (`context.yml`), with exact state words, twelve right labels + `draw`, `"from {file}, {level}"`
//   beside every value, `"Does not reach: {scenarios}."` beside shadowed general keys, tool/right
//   disagreement lines (`"Held, and its right is closed"` / `"Its right is open, and it is off"`),
//   and inline single-key edit / take-away controls.
// - Shows `"Runs that fell to general keys"` as `"{how it was run}, for {purpose}"`.

import { useState } from "preact/hooks";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import type { AgentDetailReply, DefinitionKeySource, GeneralRunShown, JsonValue, LayerLevel } from "../../../shared/api";
import { DRAW_RIGHT_WORDS, drawRightOf } from "../../../shared/picture-failures";
import { errorWords } from "../../words";
import { type WriteLevel, writeLevels } from "../files/model";

/** The six parts of an agent definition in exact §5.5 order and titles. */
export const SIX_PARTS = [
  { file: "agent", title: "What it is", filename: "agent.yml" },
  { file: "config", title: "What it runs on", filename: "config.yml" },
  { file: "tools", title: "Tools", filename: "tools.yml" },
  { file: "skills", title: "Skills", filename: "skills.yml" },
  { file: "permissions", title: "Rights", filename: "permissions.yml" },
  { file: "context", title: "What is laid before it", filename: "context.yml" },
] as const;

export type AgentPartFileKind = (typeof SIX_PARTS)[number]["file"];

/** Exact state words for tools (§5.5 line 640). */
export const TOOL_STATE_WORDS: Readonly<Record<string, string>> = {
  held: "held",
  reach: "within reach",
  off: "off",
};

/** Exact state words for tool families (§5.5 line 640). */
export const FAMILY_STATE_WORDS: Readonly<Record<string, string>> = {
  reach: "within reach",
  out: "out of reach",
};

/** Exact state words for skills (§5.5 line 640). */
export const SKILL_STATE_WORDS: Readonly<Record<string, string>> = {
  off: "off",
  listed: "listed",
  brief: "in brief",
  always: "whole",
  when: "loaded when asked for",
};

/** Exact state words for rights (§5.5 line 640). */
export const RIGHT_STATE_WORDS: Readonly<Record<string, string>> = {
  yes: "open",
  write: "open",
  read: "open",
  no: "closed",
  lent: "lent",
  merge: "merge only",
  own: "its own person's",
  perceive: "what reached a person",
  "own-table": "its own table",
  reply: "open",
};

/** Exact state words for items laid before an agent (§5.5 line 640). */
export const LAID_STATE_WORDS: Readonly<Record<string, string>> = {
  on: "on",
  off: "off",
  first: "at its first piece",
  "at-hand": "at hand",
  "first-at-hand": "at hand at its first piece",
};

/** The twelve named rights (§5.5 line 641), plus `draw` (`4.107`). */
export const RIGHT_LABELS: readonly { key: string; label: string; kind: "map" | "scalar"; values: readonly string[] }[] = [
  { key: "speak", label: "Whom it may speak to", kind: "map", values: ["yes", "no"] },
  { key: "start", label: "Whom it may start", kind: "map", values: ["yes", "no"] },
  { key: "windows", label: "Shared windows", kind: "map", values: ["read", "write", "lent"] },
  { key: "reply.mend", label: "Mending the reply", kind: "scalar", values: ["yes", "no", "lent"] },
  { key: "reply.release", label: "Releasing the reply", kind: "scalar", values: ["yes", "no"] },
  { key: "sessions.read", label: "Reading another session's work", kind: "scalar", values: ["yes", "no", "own-table"] },
  { key: "sessions.pause", label: "Pausing another session", kind: "scalar", values: ["yes", "no", "own-table"] },
  { key: "sessions.stop", label: "Stopping another session", kind: "scalar", values: ["yes", "no", "own-table"] },
  { key: "sessions.tidy", label: "Tidying another session", kind: "scalar", values: ["yes", "no"] },
  { key: "records.world", label: "Writing the world's record", kind: "scalar", values: ["yes", "merge", "no"] },
  { key: "records.story", label: "Writing the story's record", kind: "scalar", values: ["yes", "no"] },
  { key: "records.cast", label: "Writing a person's record", kind: "scalar", values: ["yes", "no", "own", "perceive"] },
];

/** Exact provenance phrase beside a value (§5.5 line 639): `"from {file}, {level}"`. */
export function fromSourceWords(source: Pick<DefinitionKeySource, "path" | "level">): string {
  return `from ${source.path}, ${source.level}`;
}

/** Exact phrase beside a general key overridden by one or more scenarios (§5.5 line 639). */
export function shadowedWords(scenarios: readonly string[]): string {
  return `Does not reach: ${scenarios.join(", ")}.`;
}

/** Exact phrase for a run that fell to general keys (§5.5 line 639): `"{how it was run}, for {purpose}"`. */
export function generalRunWords(run: Pick<GeneralRunShown, "ways" | "purpose">): string {
  const how = run.ways.length > 0 ? run.ways.join(" + ") : "general";
  if (run.purpose !== undefined && run.purpose !== "") return `${how}, for ${run.purpose}`;
  return how;
}

/** Classifies a `DefinitionKeySource.key` into one of the six YAML files. */
export function fileOfSourceKey(key: string): AgentPartFileKind {
  const bare = key.replace(/^(?:as\.[^.]+|for\.[^.]+|playing\.user|session\.[^.]+)\./, "");
  if (bare === "description" || bare === "tier" || bare === "lane" || bare === "standing" || bare === "hearsAtWork" || bare === "writer" || bare === "enabled") {
    return "agent";
  }
  if (
    bare === "connection" ||
    bare === "model" ||
    bare === "effort" ||
    bare === "toolsAs" ||
    bare === "cacheRetention" ||
    bare === "deferred" ||
    bare === "profile" ||
    bare === "weightyProfile" ||
    bare.startsWith("limits.") ||
    bare.startsWith("sampling.") ||
    bare.startsWith("jobs.")
  ) {
    return "config";
  }
  if (bare.startsWith("tools.") || bare.startsWith("families.") || bare.startsWith("settings.")) {
    return "tools";
  }
  if (bare.startsWith("skills.")) {
    return "skills";
  }
  if (
    bare.startsWith("speak.") ||
    bare.startsWith("start.") ||
    bare.startsWith("windows.") ||
    bare.startsWith("reply.") ||
    bare.startsWith("sessions.") ||
    bare.startsWith("records.") ||
    bare === "draw"
  ) {
    return "permissions";
  }
  return "context";
}

/** Formats a resolved value for display according to which file and key it belongs to. */
export function formatSourceValue(file: AgentPartFileKind, key: string, value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "~";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return JSON.stringify(value);
  const bare = key.replace(/^(?:as\.[^.]+|for\.[^.]+|playing\.user|session\.[^.]+)\./, "");
  if (file === "tools") {
    if (bare.startsWith("tools.")) return TOOL_STATE_WORDS[value] ?? value;
    if (bare.startsWith("families.")) return FAMILY_STATE_WORDS[value] ?? value;
  }
  if (file === "skills" && bare.startsWith("skills.")) {
    return SKILL_STATE_WORDS[value] ?? value;
  }
  if (file === "permissions") {
    if (bare === "draw") {
      const words = DRAW_RIGHT_WORDS[value as "no" | "yes" | "reply"];
      return words !== undefined ? `${RIGHT_STATE_WORDS[value] ?? value} (${words.label})` : value;
    }
    return RIGHT_STATE_WORDS[value] ?? value;
  }
  if (file === "context") {
    if (bare.startsWith("prompt.") || bare.startsWith("reads.") || bare.startsWith("opening.") || bare.startsWith("given.") || bare.startsWith("pins.")) {
      return LAID_STATE_WORDS[value] ?? value;
    }
  }
  return value;
}

/** Strips outer quotes from a key segment for readable display (`given."story:brief"` -> `given.story:brief`). */
function cleanKey(key: string): string {
  return key.replace(/^((?:as\.[^.]+|for\.[^.]+|playing\.user|session\.[^.]+)\.)?/, "").replaceAll('"', "");
}

export interface AgentKeyWrite {
  level: WriteLevel;
  file: AgentPartFileKind;
  key: string;
  section?: string;
  value?: JsonValue;
  remove?: boolean;
}

export interface AgentInspectorProps {
  chat: string | null;
  detail: AgentDetailReply;
  scenarioId: string;
  onScenario(id: string): void;
  onWriteKey(write: AgentKeyWrite): Promise<void>;
  onFile(path: string): void;
}

export function AgentInspectorView(props: AgentInspectorProps) {
  const { detail, scenarioId, chat } = props;
  const { agent } = detail;
  const [level, setLevel] = useState<WriteLevel>(chat === null ? "global" : "chat");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const isGeneral = scenarioId === "";
  const section = isGeneral ? undefined : scenarioId;

  const sources = (agent.sources ?? []).filter((s) => s.heldBy === undefined);
  const heldSources = (agent.sources ?? []).filter((s) => s.heldBy !== undefined);
  const byFile = new Map<AgentPartFileKind, DefinitionKeySource[]>();
  for (const p of SIX_PARTS) byFile.set(p.file, []);
  for (const s of sources) {
    const f = fileOfSourceKey(s.key);
    byFile.get(f)!.push(s);
  }

  const shadowedMap = new Map<string, string[]>();
  if (isGeneral) {
    for (const sh of detail.shadowed) {
      shadowedMap.set(`${sh.file}\0${sh.key}`, sh.scenarios);
      shadowedMap.set(`${sh.file}\0${sh.key.replaceAll('"', "")}`, sh.scenarios);
    }
  }

  const disagreementsByTool = new Map(detail.disagreements.map((d) => [d.tool, d]));

  const runWrite = (tag: string, write: AgentKeyWrite, doneMsg: string): void => {
    if (busy !== null) return;
    setBusy(tag);
    setProblem(null);
    setSaid(null);
    props.onWriteKey(write).then(
      () => {
        setBusy(null);
        setSaid(doneMsg);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };

  const draw = drawRightOf({ sources: agent.sources });

  return (
    <div class="lre-stack" data-agent-inspector={agent.name} data-scenario={scenarioId || "general"}>
      <Section id="files" title="Its files">
        {detail.files.length === 0 ? (
          <p class="rpe-meta">
            <code>{agent.path}</code> — from {agent.level}
          </p>
        ) : (
          <ul class="rpe-plain lre-stack" data-agent-files>
            {detail.files.map((f) => (
              <li key={`${f.level}:${f.path}`} class="rpe-line" data-agent-file={f.path}>
                <Button size="sm" variant="ghost" onClick={() => props.onFile(f.path)}>
                  <code>{f.name}</code>
                </Button>{" "}
                <span class="rpe-meta">{`from ${f.level}`}</span>
                {f.shared ? <Badge>shared</Badge> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <div class="lre-inline rpe-wrap" data-scenario-bar>
        <label class="lre-field">
          <span class="label">Scenario</span>
          <select class="lre-input" aria-label="Scenario" value={scenarioId} onChange={(e) => props.onScenario((e.currentTarget as HTMLSelectElement).value)}>
            {detail.scenarios.map((sc) => (
              <option key={sc.id} value={sc.id}>
                {sc.label}
              </option>
            ))}
          </select>
        </label>
        <label class="lre-field">
          <span class="label">Write changes at</span>
          <select class="lre-input" aria-label="Write changes at" value={level} onChange={(e) => setLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
            {writeLevels(chat).map((l) => (
              <option key={l} value={l}>
                {l === "global" ? "every chat (global)" : l === "chat" ? "this chat (chat)" : "this character (character)"}
              </option>
            ))}
          </select>
        </label>
      </div>

      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-inspector-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not written">
          <span data-inspector-problem>{problem}</span>
        </Banner>
      )}

      {/* 1. What it is (agent.yml) */}
      <Section id="part-agent" title="What it is">
        <ul class="rpe-plain lre-stack" data-part="agent">
          {(byFile.get("agent") ?? []).map((src) => {
            const k = cleanKey(src.key);
            const isStanding = k === "standing";
            const isEnabled = k === "enabled";
            return (
              <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                <code>{k}</code>: <strong>{formatSourceValue("agent", src.key, src.value)}</strong>{" "}
                <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                {isStanding || isEnabled ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `agent:${k}`}
                      onClick={() => runWrite(`agent:${k}`, { level, file: "agent", key: k, value: !(src.value === true) }, `Set ${k} in agent.yml at ${level}.`)}
                    >
                      {src.value === true ? "Set false" : "Set true"}
                    </Button>
                  </>
                ) : null}
                {src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:agent:${k}`}
                      onClick={() => runWrite(`rm:agent:${k}`, { level, file: "agent", key: k, remove: true }, `Removed ${k} from agent.yml at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {!(byFile.get("agent") ?? []).some((s) => cleanKey(s.key) === "standing") ? (
            <li class="rpe-line" data-key="standing">
              <code>standing</code>: <strong>{agent.standing === true ? "true" : "false"}</strong>{" "}
              <span class="rpe-meta">{`from ${agent.path}, ${agent.level}`}</span>
            </li>
          ) : null}
        </ul>
      </Section>

      {/* 2. What it runs on (config.yml) */}
      <Section id="part-config" title="What it runs on">
        <ul class="rpe-plain lre-stack" data-part="config">
          {(byFile.get("config") ?? []).map((src) => {
            const k = cleanKey(src.key);
            const shadowed = shadowedMap.get(`config\0${src.key}`) ?? shadowedMap.get(`config\0${k}`);
            return (
              <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                <code>{k}</code>: <strong>{formatSourceValue("config", src.key, src.value)}</strong>{" "}
                <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                {shadowed !== undefined && shadowed.length > 0 ? (
                  <span class="rpe-meta" data-shadowed={k}>{` · ${shadowedWords(shadowed)}`}</span>
                ) : null}
                {src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:config:${k}`}
                      onClick={() => runWrite(`rm:config:${k}`, { level, file: "config", key: k, section, remove: true }, `Removed ${k} from config.yml at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {(byFile.get("config") ?? []).length === 0 ? <li class="rpe-meta">No keys set in config.yml for this scenario.</li> : null}
        </ul>
      </Section>

      {/* 3. Tools (tools.yml) */}
      <Section id="part-tools" title="Tools">
        {detail.disagreements.length > 0 ? (
          <div class="lre-stack" data-tool-disagreements>
            {detail.disagreements.map((d) => (
              <Banner key={`${d.tool}:${d.right}`} tone="warn" icon="alert" title={`${d.tool} (${d.right})`}>
                <span data-disagreement={d.tool}>{d.message}</span>
              </Banner>
            ))}
          </div>
        ) : null}
        <ul class="rpe-plain lre-stack" data-part="tools">
          {(byFile.get("tools") ?? []).map((src) => {
            const k = cleanKey(src.key);
            const shadowed = shadowedMap.get(`tools\0${src.key}`) ?? shadowedMap.get(`tools\0${k}`);
            const isTool = k.startsWith("tools.");
            const isFamily = k.startsWith("families.");
            const toolName = isTool ? k.slice("tools.".length) : null;
            const disagree = toolName !== null ? disagreementsByTool.get(toolName) : undefined;
            const choices = isTool ? (["held", "reach", "off"] as const) : isFamily ? (["reach", "out"] as const) : null;
            return (
              <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                <code>{k}</code>: <strong>{formatSourceValue("tools", src.key, src.value)}</strong>{" "}
                <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                {shadowed !== undefined && shadowed.length > 0 ? (
                  <span class="rpe-meta" data-shadowed={k}>{` · ${shadowedWords(shadowed)}`}</span>
                ) : null}
                {disagree !== undefined ? (
                  <Badge tone="warn" data-disagreement-badge={disagree.tool}>{disagree.message}</Badge>
                ) : null}
                {choices !== null ? (
                  <>
                    {" "}
                    <select
                      class="lre-input"
                      aria-label={`State of ${k}`}
                      value={typeof src.value === "string" ? src.value : ""}
                      disabled={busy !== null}
                      onChange={(e) => {
                        const v = (e.currentTarget as HTMLSelectElement).value;
                        if (v !== "") runWrite(`tools:${k}`, { level, file: "tools", key: k, section, value: v }, `Set ${k} to ${v} at ${level}.`);
                      }}
                    >
                      {choices.map((c) => (
                        <option key={c} value={c}>
                          {isTool ? TOOL_STATE_WORDS[c] : FAMILY_STATE_WORDS[c]}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
                {src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:tools:${k}`}
                      onClick={() => runWrite(`rm:tools:${k}`, { level, file: "tools", key: k, section, remove: true }, `Removed ${k} from tools.yml at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {(byFile.get("tools") ?? []).length === 0 ? <li class="rpe-meta">No tool entries set in tools.yml for this scenario.</li> : null}
        </ul>
      </Section>

      {/* 4. Skills (skills.yml) */}
      <Section id="part-skills" title="Skills">
        <ul class="rpe-plain lre-stack" data-part="skills">
          {(byFile.get("skills") ?? []).map((src) => {
            const k = cleanKey(src.key);
            const shadowed = shadowedMap.get(`skills\0${src.key}`) ?? shadowedMap.get(`skills\0${k}`);
            return (
              <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                <code>{k}</code>: <strong>{formatSourceValue("skills", src.key, src.value)}</strong>{" "}
                <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                {shadowed !== undefined && shadowed.length > 0 ? (
                  <span class="rpe-meta" data-shadowed={k}>{` · ${shadowedWords(shadowed)}`}</span>
                ) : null}
                {k.startsWith("skills.") ? (
                  <>
                    {" "}
                    <select
                      class="lre-input"
                      aria-label={`Mode of ${k}`}
                      value={typeof src.value === "string" ? src.value : ""}
                      disabled={busy !== null}
                      onChange={(e) => {
                        const v = (e.currentTarget as HTMLSelectElement).value;
                        if (v !== "") runWrite(`skills:${k}`, { level, file: "skills", key: k, section, value: v }, `Set ${k} to ${v} at ${level}.`);
                      }}
                    >
                      {(["off", "listed", "brief", "always", "when"] as const).map((m) => (
                        <option key={m} value={m}>
                          {SKILL_STATE_WORDS[m]}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
                {src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:skills:${k}`}
                      onClick={() => runWrite(`rm:skills:${k}`, { level, file: "skills", key: k, section, remove: true }, `Removed ${k} from skills.yml at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {(byFile.get("skills") ?? []).length === 0 ? <li class="rpe-meta">No skill entries set in skills.yml for this scenario.</li> : null}
        </ul>
      </Section>

      {/* 5. Rights (permissions.yml) */}
      <Section id="part-permissions" title="Rights">
        <ul class="rpe-plain lre-stack" data-part="permissions">
          {RIGHT_LABELS.map((right) => {
            const permSources = byFile.get("permissions") ?? [];
            if (right.kind === "map") {
              const entries = permSources.filter((s) => cleanKey(s.key).startsWith(`${right.key}.`));
              return (
                <li key={right.key} class="lre-stack" data-right={right.key}>
                  <span class="rpe-line">
                    <strong>{right.label}</strong> <code class="rpe-meta">{right.key}</code>
                  </span>
                  {entries.length === 0 ? (
                    <span class="rpe-meta">
                      {right.key === "speak" && agent.speaks !== undefined
                        ? `${agent.speaks.join(", ")} (from ${agent.path}, ${agent.level})`
                        : right.key === "start" && agent.starts !== undefined
                          ? `${agent.starts.join(", ")} (from ${agent.path}, ${agent.level})`
                          : right.key === "speak" || right.key === "start"
                            ? "open (as shipped)"
                            : "closed"}
                    </span>
                  ) : (
                    <ul class="rpe-plain lre-stack">
                      {entries.map((src) => {
                        const k = cleanKey(src.key);
                        const shadowed = shadowedMap.get(`permissions\0${src.key}`) ?? shadowedMap.get(`permissions\0${k}`);
                        return (
                          <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                            <code>{k.slice(right.key.length + 1)}</code>: <strong>{formatSourceValue("permissions", src.key, src.value)}</strong>{" "}
                            <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                            {shadowed !== undefined && shadowed.length > 0 ? (
                              <span class="rpe-meta" data-shadowed={k}>{` · ${shadowedWords(shadowed)}`}</span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            }
            const src = permSources.find((s) => cleanKey(s.key) === right.key);
            const currentVal = typeof src?.value === "string" ? src.value : "no";
            const shadowed = src !== undefined ? (shadowedMap.get(`permissions\0${src.key}`) ?? shadowedMap.get(`permissions\0${right.key}`)) : undefined;
            return (
              <li key={right.key} class="rpe-line" data-right={right.key} data-key={right.key}>
                <strong>{right.label}</strong>: <strong>{RIGHT_STATE_WORDS[currentVal] ?? currentVal}</strong>{" "}
                <span class="rpe-meta" data-key-from>{src !== undefined ? fromSourceWords(src) : "closed as shipped"}</span>
                {shadowed !== undefined && shadowed.length > 0 ? (
                  <span class="rpe-meta" data-shadowed={right.key}>{` · ${shadowedWords(shadowed)}`}</span>
                ) : null}{" "}
                <select
                  class="lre-input"
                  aria-label={right.label}
                  value={currentVal}
                  disabled={busy !== null}
                  onChange={(e) => {
                    const v = (e.currentTarget as HTMLSelectElement).value;
                    runWrite(`perm:${right.key}`, { level, file: "permissions", key: right.key, section, value: v }, `Set ${right.label} to ${RIGHT_STATE_WORDS[v] ?? v} at ${level}.`);
                  }}
                >
                  {right.values.map((v) => (
                    <option key={v} value={v}>
                      {RIGHT_STATE_WORDS[v] ?? v}
                    </option>
                  ))}
                </select>
                {src !== undefined && src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:perm:${right.key}`}
                      onClick={() => runWrite(`rm:perm:${right.key}`, { level, file: "permissions", key: right.key, section, remove: true }, `Removed ${right.label} at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {/* Draw right (4.107) */}
          <li class="rpe-line" data-right="draw" data-key="draw">
            <strong>Drawing pictures</strong>: <strong>{DRAW_RIGHT_WORDS[draw.value].label}</strong>{" "}
            <span class="rpe-meta" data-key-from>{draw.source !== undefined ? fromSourceWords(draw.source) : "closed as shipped"}</span>{" "}
            <select
              class="lre-input"
              aria-label="Drawing pictures"
              value={draw.value}
              disabled={busy !== null}
              onChange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                runWrite("perm:draw", { level, file: "permissions", key: "draw", section, value: v }, `Set Drawing pictures to ${v} at ${level}.`);
              }}
            >
              {(["no", "yes", "reply"] as const).map((v) => (
                <option key={v} value={v}>
                  {DRAW_RIGHT_WORDS[v].label}
                </option>
              ))}
            </select>
          </li>
        </ul>
      </Section>

      {/* 6. What is laid before it (context.yml) */}
      <Section id="part-context" title="What is laid before it">
        <ul class="rpe-plain lre-stack" data-part="context">
          {(byFile.get("context") ?? []).map((src) => {
            const k = cleanKey(src.key);
            const shadowed = shadowedMap.get(`context\0${src.key}`) ?? shadowedMap.get(`context\0${k}`);
            const isGiven = k.startsWith("given.");
            const isToggle = k.startsWith("reads.") || k.startsWith("opening.") || k.startsWith("pins.") || k.startsWith("prompt.");
            return (
              <li key={`${src.key}:${src.path}`} class="rpe-line" data-key={k}>
                <code>{k}</code>: <strong>{formatSourceValue("context", src.key, src.value)}</strong>{" "}
                <span class="rpe-meta" data-key-from>{fromSourceWords(src)}</span>
                {shadowed !== undefined && shadowed.length > 0 ? (
                  <span class="rpe-meta" data-shadowed={k}>{` · ${shadowedWords(shadowed)}`}</span>
                ) : null}
                {isGiven ? (
                  <>
                    {" "}
                    <select
                      class="lre-input"
                      aria-label={`State of ${k}`}
                      value={typeof src.value === "string" ? src.value : ""}
                      disabled={busy !== null}
                      onChange={(e) => {
                        const v = (e.currentTarget as HTMLSelectElement).value;
                        if (v !== "") runWrite(`ctx:${k}`, { level, file: "context", key: k, section, value: v }, `Set ${k} to ${LAID_STATE_WORDS[v] ?? v} at ${level}.`);
                      }}
                    >
                      {(["on", "off", "first", "at-hand", "first-at-hand"] as const).map((s) => (
                        <option key={s} value={s}>
                          {LAID_STATE_WORDS[s]}
                        </option>
                      ))}
                    </select>
                  </>
                ) : isToggle ? (
                  <>
                    {" "}
                    <select
                      class="lre-input"
                      aria-label={`State of ${k}`}
                      value={typeof src.value === "string" ? src.value : ""}
                      disabled={busy !== null}
                      onChange={(e) => {
                        const v = (e.currentTarget as HTMLSelectElement).value;
                        if (v !== "") runWrite(`ctx:${k}`, { level, file: "context", key: k, section, value: v }, `Set ${k} to ${v} at ${level}.`);
                      }}
                    >
                      <option value="on">on</option>
                      <option value="off">off</option>
                    </select>
                  </>
                ) : null}
                {src.level === level ? (
                  <>
                    {" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === `rm:ctx:${k}`}
                      onClick={() => runWrite(`rm:ctx:${k}`, { level, file: "context", key: k, section, remove: true }, `Removed ${k} from context.yml at ${level}.`)}
                    >
                      Take away
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
          {(byFile.get("context") ?? []).length === 0 ? <li class="rpe-meta">No entries set in context.yml for this scenario.</li> : null}
        </ul>
      </Section>

      {/* Keys held back by a whole-file definition */}
      {heldSources.length > 0 ? (
        <Section id="held-keys" title="Held back by an earlier whole-file definition">
          <ul class="rpe-plain lre-stack" data-held-keys>
            {heldSources.map((src) => (
              <li key={`${src.key}:${src.path}`} class="rpe-line">
                <code>{cleanKey(src.key)}</code> <span class="rpe-meta">{`${fromSourceWords(src)} — not in force while ${src.heldBy} stands`}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {/* Runs that fell to general keys */}
      {detail.generalRuns.length > 0 ? (
        <Section id="general-runs" title="Runs that fell to general keys">
          <ul class="rpe-plain lre-stack" data-general-runs>
            {detail.generalRuns.map((r, i) => (
              <li key={`${r.at}-${i}`} class="rpe-line" data-general-run>
                {generalRunWords(r)}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

// The open agent's words and single-key editor (`4.01-definitions.md` §6; `4.01-tasks.md` §4.64 (a),
// §5.5 line 642):
// - Never saves a whole-file copy of a definition.
// - For an agent's words, offers in this exact order:
//   1. **Add your own words** (`<name>.md`), with "Laid after ours. Ours stay, and so do their updates."
//   2. **Replace ours** (`identity.md`, `system-prompt.md`, or a named shipped part), with "Your text
//      stands in place of ours. An update to ours waits for you."
// - Offers a single-key YAML writer (`PUT /api/v1/agents/:agent/key`) for adding, changing, or taking
//   away one key in one YAML file (`agent.yml`, `config.yml`, `tools.yml`, `skills.yml`,
//   `permissions.yml`, `context.yml`) at a chosen level (`global`, `character`, `chat`), optionally for
//   a scenario section.
// - Offers "Apply now", "Open its file on Files", and "Make a copy" (which creates a folder
//   `@global/.agents/<newName>/`, never a whole-file copy).

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { useState } from "preact/hooks";
import type { AgentDetailReply, ConnectionShown, JsonValue } from "../../../shared/api";
import { useApp } from "../../app";
import { Banner, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { EffortSelect, effortsForModel, ModelPicker } from "../../model-picker";
import { useUiSetting } from "../../ui-settings";
import { errorWords } from "../../words";
import { filesCalls, readWhole, type WriteLevel, writeLevels } from "../files/model";
import { type AgentPartFileKind, SIX_PARTS } from "./inspector";

/** Exact wording constants from `4.01-tasks.md` §5.5 line 642. */
export const ADD_OWN_WORDS_TITLE = "Add your own words";
export const ADD_OWN_WORDS_HINT = "Laid after ours. Ours stay, and so do their updates.";
export const REPLACE_OURS_TITLE = "Replace ours";
export const REPLACE_OURS_HINT = "Your text stands in place of ours. An update to ours waits for you.";

/** Parses a typed scalar value for the single-key YAML writer (`true`/`false`, integer/decimal, `~` as null, else string). */
export function parseSingleKeyValue(raw: string): JsonValue {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export interface AgentWordsViewProps {
  chat: string | null;
  agent: ListedDefinition;
  detail: AgentDetailReply | null;
  ownText: string;
  onOwnText(text: string): void;
  ownLevel: WriteLevel;
  onOwnLevel(level: WriteLevel): void;
  onSaveOwn(): void;
  replacePart: string;
  onReplacePart(part: string): void;
  replaceText: string;
  onReplaceText(text: string): void;
  replaceLevel: WriteLevel;
  onReplaceLevel(level: WriteLevel): void;
  onLoadReplacePart(part: string): void;
  onSaveReplace(): void;
  busy: string | null;
}

/** Pure words editor view showing "Add your own words" first, then "Replace ours" (§5.5 line 642). */
export function AgentWordsView(props: AgentWordsViewProps) {
  const { agent, detail, chat } = props;
  const partChoices = (detail?.shippedParts ?? []).length > 0 ? detail!.shippedParts.map((p) => p.name) : ["identity", "system-prompt"];
  return (
    <div class="lre-stack" data-agent-words={agent.name}>
      {/* 1. Add your own words (FIRST per §5.5 line 642) */}
      <Section id="words-own" title={ADD_OWN_WORDS_TITLE}>
        <p class="rpe-meta" data-words-own-hint>{ADD_OWN_WORDS_HINT}</p>
        <p class="rpe-meta">
          Writes <code>{`${agent.name}.md`}</code> inside <code>{`${agent.name}/`}</code>. Leave blank and save to take your own words away at that level.
        </p>
        <label class="lre-field">
          <span class="label">{`Your own words (${agent.name}.md)`}</span>
          <textarea class="lre-input rpe-editor" rows={5} value={props.ownText} spellcheck={false} onInput={(e) => props.onOwnText((e.currentTarget as HTMLTextAreaElement).value)} />
        </label>
        <div class="lre-inline rpe-wrap">
          <label class="lre-field">
            <span class="label">At</span>
            <select class="lre-input" value={props.ownLevel} onChange={(e) => props.onOwnLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
              {writeLevels(chat).map((l) => (
                <option key={l} value={l}>
                  {l === "global" ? "every chat" : l === "chat" ? "this chat" : "this character"}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" busy={props.busy === "own"} onClick={props.onSaveOwn}>
            {ADD_OWN_WORDS_TITLE}
          </Button>
        </div>
      </Section>

      {/* 2. Replace ours (SECOND per §5.5 line 642) */}
      <Section id="words-replace" title={REPLACE_OURS_TITLE}>
        <p class="rpe-meta" data-words-replace-hint>{REPLACE_OURS_HINT}</p>
        <div class="lre-inline rpe-wrap">
          <label class="lre-field">
            <span class="label">Part</span>
            <select class="lre-input" value={props.replacePart} onChange={(e) => props.onReplacePart((e.currentTarget as HTMLSelectElement).value)}>
              {partChoices.map((p) => (
                <option key={p} value={p}>
                  {`${p}.md`}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="ghost" busy={props.busy === "load-part"} onClick={() => props.onLoadReplacePart(props.replacePart)}>
            Load current text
          </Button>
        </div>
        <label class="lre-field">
          <span class="label">{`Replacement text (${props.replacePart}.md)`}</span>
          <textarea class="lre-input rpe-editor" rows={6} value={props.replaceText} spellcheck={false} onInput={(e) => props.onReplaceText((e.currentTarget as HTMLTextAreaElement).value)} />
        </label>
        <div class="lre-inline rpe-wrap">
          <label class="lre-field">
            <span class="label">At</span>
            <select class="lre-input" value={props.replaceLevel} onChange={(e) => props.onReplaceLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
              {writeLevels(chat).map((l) => (
                <option key={l} value={l}>
                  {l === "global" ? "every chat" : l === "chat" ? "this chat" : "this character"}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="ghost" busy={props.busy === "replace"} onClick={props.onSaveReplace}>
            {REPLACE_OURS_TITLE}
          </Button>
        </div>
      </Section>
    </div>
  );
}

export interface AgentFormProps {
  chat: string | null;
  agent: ListedDefinition;
  detail: AgentDetailReply | null;
  agents: readonly ListedDefinition[];
  connections: readonly ConnectionShown[];
  onChanged(): void;
  onFile(path: string): void;
}

/** Single-key writer, words editor (Add your own words -> Replace ours), Apply now, and Make a copy (as folder). */
export function AgentForm(props: AgentFormProps) {
  const app = useApp();
  const { chat, agent, detail } = props;
  const files = filesCalls(app.client, chat);
  const piece = useUiSetting("filePieceBytes");
  const defaultLevel: WriteLevel = chat === null ? "global" : "chat";

  // Words state
  const existingOwn = detail?.ownWords.find((w) => w.level === defaultLevel)?.text ?? detail?.ownWords.at(-1)?.text ?? "";
  const [ownText, setOwnText] = useState<string | null>(null);
  const [ownLevel, setOwnLevel] = useState<WriteLevel>(defaultLevel);
  const [replacePart, setReplacePart] = useState("identity");
  const [replaceText, setReplaceText] = useState("");
  const [replaceLevel, setReplaceLevel] = useState<WriteLevel>(defaultLevel);

  // Single-key YAML writer state
  const [keyFile, setKeyFile] = useState<AgentPartFileKind>("config");
  const [keyName, setKeyName] = useState("");
  const effortConnection = agent.runsOn.connection?.id ?? "default";
  const efforts = useRead(keyFile !== "config" || keyName.trim() !== "effort" ? null : () =>
    app.client.call("GET /api/v1/connections/:id/models", { id: effortConnection }, { query: { of: "chat" } }), [effortConnection]);
  const [keySection, setKeySection] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [effort, setEffort] = useState<string>(agent.runsOn.effort ?? "");
  const [keyLevel, setKeyLevel] = useState<WriteLevel>(defaultLevel);

  // Copy state
  const [copyAs, setCopyAs] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const press = (what: string, go: () => Promise<void>): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    setSaid(null);
    go().then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };

  const saveOwn = (): void =>
    press("own", async () => {
      const text = ownText ?? existingOwn;
      const done = await app.client.call("PUT /api/v1/agents/:agent/part", { agent: agent.name }, { body: { chat, level: ownLevel, part: "own", text } });
      setSaid(done.removed ? `Removed your own words (${done.path}).` : `Saved your own words to ${done.path}.`);
      setOwnText(null);
      props.onChanged();
    });

  const loadReplacePart = (part: string): void =>
    press("load-part", async () => {
      const found = detail?.shippedParts.find((p) => p.name === part);
      if (found === undefined) throw new Error(`No ${part}.md file is in force for ${agent.name}.`);
      const text = await readWhole(files, found.path, piece);
      setReplaceText(text);
    });

  const saveReplace = (): void =>
    press("replace", async () => {
      const done = await app.client.call("PUT /api/v1/agents/:agent/part", { agent: agent.name }, { body: { chat, level: replaceLevel, part: replacePart, text: replaceText } });
      setSaid(done.removed ? `Removed your replacement ${done.path}; the shipped part is in force again.` : `Saved ${done.path}. An update to ours waits for you.`);
      props.onChanged();
    });

  const writeKey = (remove: boolean): void =>
    press("key", async () => {
      const k = keyName.trim();
      if (k === "") throw new Error("Name the key to write.");
      const sec = keySection.trim();
      const res = await app.client.call(
        "PUT /api/v1/agents/:agent/key",
        { agent: agent.name },
        {
          body: {
            chat,
            level: keyLevel,
            file: keyFile,
            key: k,
            ...(sec !== "" ? { section: sec } : {}),
            ...(remove ? { remove: true } : { value: parseSingleKeyValue(keyFile === "config" && k === "effort" ? effort : keyValue) }),
          },
        },
      );
      const shadowNote = res.shadowedBy.length > 0 ? ` Does not reach: ${res.shadowedBy.join(", ")}.` : "";
      setSaid(`${remove ? "Removed" : "Wrote"} ${k} in ${res.path}.${shadowNote}`);
      props.onChanged();
    });

  const copy = (): void =>
    press("copy", async () => {
      const name = copyAs.trim();
      if (name === "") throw new Error("Name the new agent.");
      if (props.agents.some((a) => a.name === name)) throw new Error(`An agent named ${name} is in force already: choose another name.`);
      const done = await app.client.call("POST /api/v1/agents/:agent/copy", { agent: agent.name }, { body: { chat, name } });
      setSaid(`Copied to ${done.folder}: a new agent of yours named ${done.name}.`);
      setCopyAs("");
      props.onChanged();
    });

  const apply = (): void =>
    press("apply", async () => {
      const done = await files.applyNow();
      setSaid(done.note);
    });

  return (
    <div class="lre-stack" data-form>
      <AgentWordsView
        chat={chat}
        agent={agent}
        detail={detail}
        ownText={ownText ?? existingOwn}
        onOwnText={setOwnText}
        ownLevel={ownLevel}
        onOwnLevel={setOwnLevel}
        onSaveOwn={saveOwn}
        replacePart={replacePart}
        onReplacePart={setReplacePart}
        replaceText={replaceText}
        onReplaceText={setReplaceText}
        replaceLevel={replaceLevel}
        onReplaceLevel={setReplaceLevel}
        onLoadReplacePart={loadReplacePart}
        onSaveReplace={saveReplace}
        busy={busy}
      />

      <Section id="change-key" title="Change one key">
        <p class="rpe-meta">Writes one key into one YAML file of this agent's folder at the level chosen, leaving every other line and comment as it is.</p>
        <div class="lre-inline rpe-wrap">
          <label class="lre-field">
            <span class="label">File</span>
            <select class="lre-input" value={keyFile} onChange={(e) => setKeyFile((e.currentTarget as HTMLSelectElement).value as AgentPartFileKind)}>
              {SIX_PARTS.map((p) => (
                <option key={p.file} value={p.file}>
                  {`${p.filename} (${p.title})`}
                </option>
              ))}
            </select>
          </label>
          <label class="lre-field">
            <span class="label">Section (optional)</span>
            <input class="lre-input" value={keySection} spellcheck={false} placeholder="as.job, for.table, playing.user" onInput={(e) => setKeySection((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <label class="lre-field">
            <span class="label">Key</span>
            <input class="lre-input" value={keyName} spellcheck={false} placeholder="effort, model, connection, tools.say" onInput={(e) => setKeyName((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <div class="lre-field">
            <span class="label">Value</span>
            {keyFile === "config" && keyName.trim() === "model" ? (
              <ModelPicker
                client={app.client}
                connection={agent.runsOn.connection?.id ?? agent.runsOn.connection?.name ?? "default"}
                useDefaultWhenEmpty
                value={keyValue}
                placeholder="Pick a model or type an id"
                ariaLabel="Value"
                onInput={(next) => setKeyValue(next)}
              />
            ) : keyFile === "config" && keyName.trim() === "effort" ? (
              <div class="rpe-model-picker" data-effort-picker>
                <EffortSelect
                  value={effort}
                  supported={effortsForModel(efforts.value?.models ?? [], agent.runsOn.model ?? "")}
                  emptyLabel="Pick an effort…"
                  ariaLabel="Effort choices"
                  onChange={setEffort}
                />
              </div>
            ) : keyFile === "config" && keyName.trim() === "connection" ? (
              <div class="rpe-model-picker" data-connection-picker>
                <select
                  class="lre-input"
                  aria-label="Connection choices"
                  value={keyValue.trim() === "default" || props.connections.some((c) => c.name === keyValue.trim()) ? keyValue.trim() : ""}
                  onChange={(e) => {
                    const next = (e.currentTarget as HTMLSelectElement).value;
                    if (next !== "") setKeyValue(next);
                  }}
                >
                  <option value="">Pick a connection…</option>
                  <option value="default">default (your default connection)</option>
                  {props.connections.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                      {c.model === undefined ? "" : ` · ${c.model}`}
                    </option>
                  ))}
                </select>
                <input class="lre-input" value={keyValue} spellcheck={false} placeholder="default or a connection name" onInput={(e) => setKeyValue((e.currentTarget as HTMLInputElement).value)} />
              </div>
            ) : (
              <input class="lre-input" value={keyValue} spellcheck={false} placeholder="high, held, yes, true" onInput={(e) => setKeyValue((e.currentTarget as HTMLInputElement).value)} />
            )}
          </div>
          <label class="lre-field">
            <span class="label">At</span>
            <select class="lre-input" value={keyLevel} onChange={(e) => setKeyLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
              {writeLevels(chat).map((l) => (
                <option key={l} value={l}>
                  {l === "global" ? "every chat" : l === "chat" ? "this chat" : "this character"}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div class="lre-inline rpe-wrap">
          <Button size="sm" busy={busy === "key"} disabled={keyFile === "config" && keyName.trim() === "effort" && !effort} onClick={() => writeKey(false)}>
            Write key
          </Button>
          <Button size="sm" variant="ghost" busy={busy === "key"} onClick={() => writeKey(true)}>
            Take key away
          </Button>
        </div>
      </Section>

      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{problem}</span>
        </Banner>
      )}

      <div class="lre-inline rpe-wrap">
        {chat === null ? null : (
          <Button size="sm" variant="ghost" busy={busy === "apply"} onClick={apply}>
            Apply now
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => props.onFile(agent.path)}>
          Open its file on Files
        </Button>
      </div>

      <div class="lre-inline rpe-wrap">
        <label class="lre-field">
          <span class="label">A new agent as a copy of this one, named</span>
          <input class="lre-input" value={copyAs} spellcheck={false} onInput={(e) => setCopyAs((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <Button size="sm" busy={busy === "copy"} onClick={copy}>
          Make a copy
        </Button>
      </div>
    </div>
  );
}

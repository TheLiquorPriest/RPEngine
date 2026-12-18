// What the open agent is handed before it does anything (plan §2.0 "What an agent is handed, counted"; build 2's 2.11), as RPH counts it
// (`GET /api/v1/agents/:agent/handed`): every part of its opening block in order, with its kind, its file and level, its characters and
// tokens; each tool of its fixed list with its tokens, one nobody registers marked, and the list whole, the share of it left out of the
// count held against `tools.fixedTokens` (the tools that write the reply, `toolMark`) and that count, marked where it passes the mark and
// refused nothing; the sum; the families of tools it reaches by search (the registry's, less those its
// `out_of_reach:` names); what the briefing is handed, with the situations that hand it, not counted; the parts of its stack left out and
// the files pinned for it; and for a lead whose session in this chat is open, what that session still sends, with Apply now. A prompt
// part or a tool's description among them is written as his own, for this chat or for every chat, starting from the text in force.

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { useState } from "preact/hooks";
import type { Handed, LayerLevel, RegisteredTool, StackPartKind, StackReply } from "../../../shared/api";
import { overMark, toolMark } from "../../../shared/tool-mark";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { counted, errorWords, LEVEL_WORDS, num } from "../../words";
import { filesCalls, readWhole } from "../files/model";
import { Handed as Pinned } from "../files/stack";
import { SettingName } from "../settings/names";

/** What each kind of part is, in words. */
export const PART_KIND_WORDS: Readonly<Record<StackPartKind, string>> = {
  definition: "its definition",
  instruction: "an instruction file",
  rule: "an always-on rule",
  contract: "the reply contract",
  guide: "a guide to tools it holds",
  description: "a tool's description",
  skills: "its list of skills",
  given: "given as its session opens",
  workflows: "its list of workflows",
  workflow: "a workflow",
};

/** Why a part of its stack is left out, in words. */
const LEFT_WORDS: Readonly<Record<string, string>> = {
  missing: "no level holds its file",
  off: "switched off",
  empty: "nothing in it but headings and comments",
  broken: "its header or its text does not read",
  needs: "a file it needs is not in force",
};

/** A tool of the definition's fixed list with where it stands in the registry. */
export function toolStanding(name: string, registered: readonly RegisteredTool[]): { tool: RegisteredTool | null; text: string } {
  const tool = registered.find((t) => t.name === name) ?? null;
  return { tool, text: tool === null ? "nobody registers it, so it is not offered" : `${tool.family}, ${tool.from === "rph" ? "RPH's own" : tool.from === "host" ? "the host's" : "your own"}` };
}

/** The kind of text of his own a file is, by its folder: a prompt part (`.prompts/`, `prompts/`) or a tool's description (`.tools/`, `tools/`); null for any other file. */
export function ownKindOf(path: string): "prompt" | "tool" | null {
  const [folder = ""] = path.replace(/^@[a-z]+\//, "").split("/");
  if (folder === ".prompts" || folder === "prompts") return "prompt";
  if (folder === ".tools" || folder === "tools") return "tool";
  return null;
}

/**
 * Where a tool's description may stand for an agent, the nearest first: at each level its own wording for the agent's definition
 * (`<folder>/<definition>/<tool>.md`), then the general one; this chat's (with a chat open), then his own for every chat, then the shipped.
 */
export function toolPlaces(chat: string | null, definition: string, tool: string): string[] {
  const at = (root: string) => [`${root}/${definition}/${tool}.md`, `${root}/${tool}.md`];
  return [...(chat === null ? [] : at("tools")), ...at("@global/.tools"), ...at("@shipped/.tools")];
}

/** The level a path of the view stands at, by its mount: a path with none is the chat's. */
export function levelOfPath(path: string): LayerLevel {
  const mount = /^@(shipped|global|character)\//.exec(path)?.[1];
  return mount === undefined ? "chat" : (mount as LayerLevel);
}

/** The families of tools an agent reaches by search: every family the registry holds a tool of that its list leaves out, less those its `out_of_reach:` names; none where it holds no `tool_search`. */
export function reachedFamilies(agent: Pick<ListedDefinition, "tools" | "outOfReach">, registered: readonly RegisteredTool[]): { family: string; tools: number }[] {
  if (!agent.tools.includes("tool_search")) return [];
  const out = new Map<string, number>();
  for (const tool of registered) {
    if (agent.tools.includes(tool.name) || agent.outOfReach.includes(tool.family)) continue;
    out.set(tool.family, (out.get(tool.family) ?? 0) + 1);
  }
  return [...out].map(([family, tools]) => ({ family, tools })).sort((a, b) => a.family.localeCompare(b.family));
}

/** A size as a row says it. */
function sizeWords(chars: number, tokens: number): string {
  return `${counted(chars, "character")}, ${counted(tokens, "token")}`;
}

/** What one of his own texts is written from: a part's file, or a tool's description, whose file in force is found when it is opened. */
export type OwnTarget = { kind: "part"; path: string } | { kind: "tool"; name: string };

/** A text of his own being written: what it is for, the file in force it starts from (null while it is found), the text, and how the writing stands. */
export interface OwnWriting {
  key: string;
  label: string;
  from: { path: string; level: LayerLevel } | null;
  text: string | null;
  busy: "chat" | "global" | null;
  problem: string | null;
  said: string | null;
}

export interface HandedViewProps {
  chat: string | null;
  agent: ListedDefinition;
  handed: Handed | null;
  problem: string | null;
  /** Every tool the registry holds, for the tools nobody registers and the families reached by search; null before it is read. */
  registered: readonly RegisteredTool[] | null;
  /** Its stack as the Files page reads it, for the parts left out and the files pinned for it. */
  stack: StackReply | null;
  writing: OwnWriting | null;
  onOwn(key: string, label: string, target: OwnTarget): void;
  onText(text: string): void;
  onSave(level: "chat" | "global"): void;
  onClose(): void;
  apply: { busy: boolean; note: string | null };
  onApply(): void;
}

/** The writing of a text of his own, under the part or the tool it is for. */
function OwnEditor(props: HandedViewProps & { writing: OwnWriting }) {
  const { writing, chat } = props;
  return (
    <div class="lre-stack" data-own={writing.key}>
      {writing.from === null ? (
        <p class="lre-muted rpe-line">{writing.problem === null ? "Reading the text in force…" : ""}</p>
      ) : (
        <>
          <p class="rpe-meta">
            {`Starting from ${writing.from.path} (${LEVEL_WORDS[writing.from.level].toLowerCase()}). `}
            {chat === null ? "Saved for every chat, it stands over the shipped text." : "For this chat, it stands over every other level here; for every chat, over the shipped text, and under a chat's own."}
          </p>
          <label class="lre-field">
            <span class="label">{writing.label}</span>
            <textarea class="lre-input rpe-editor" value={writing.text ?? ""} spellcheck={false} disabled={writing.text === null} onInput={(e) => props.onText((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <div class="lre-inline rpe-wrap">
            {chat === null ? null : (
              <Button size="sm" busy={writing.busy === "chat"} disabled={writing.text === null || (writing.busy !== null && writing.busy !== "chat")} onClick={() => props.onSave("chat")}>
                Save for this chat
              </Button>
            )}
            <Button size="sm" variant={chat === null ? "secondary" : "ghost"} busy={writing.busy === "global"} disabled={writing.text === null || (writing.busy !== null && writing.busy !== "global")} onClick={() => props.onSave("global")}>
              Save for every chat
            </Button>
            <Button size="sm" variant="ghost" onClick={props.onClose}>
              Close
            </Button>
          </div>
        </>
      )}
      {writing.said === null ? null : <p class="rpe-meta" data-own-said>{writing.said}</p>}
      {writing.problem === null ? null : <p class="lre-neg rpe-meta" data-own-problem>{writing.problem}</p>}
    </div>
  );
}

/** A button that opens the writing of a text of his own, or the writing itself where it is the one open. */
function Own(props: HandedViewProps & { own: string; label: string; target: OwnTarget; button: string }) {
  if (props.writing?.key === props.own) return <OwnEditor {...props} writing={props.writing} />;
  return (
    <span>
      <Button size="sm" variant="ghost" icon="edit" onClick={() => props.onOwn(props.own, props.label, props.target)}>
        {props.button}
      </Button>
    </span>
  );
}

export function HandedView(props: HandedViewProps) {
  const { agent, handed, registered } = props;
  const opening = handed?.opening.parts.filter((p) => p.where === "opening") ?? [];
  const briefing = handed?.opening.parts.filter((p) => p.where === "briefing") ?? [];
  const mark = toolMark(handed?.tools.list ?? [], handed?.tools.tokens ?? 0);
  const over = handed === null ? 0 : overMark(mark.held, handed.tools.most);
  const reached = registered === null ? [] : reachedFamilies(agent, registered);
  const left = (props.stack?.parts ?? []).filter((p) => p.left !== undefined);
  return (
    <Section id="handed" title="What it is handed">
      {props.problem === null ? null : <p class="rpe-line">{props.problem}</p>}
      {handed === null ? (
        props.problem === null ? <p class="lre-muted rpe-line">Counting what it is handed…</p> : null
      ) : (
        <>
          <p class="rpe-line" data-handed-total={handed.total}>
            Before it does anything it is handed <strong>{counted(handed.total, "token")}</strong>: its opening block, {counted(handed.opening.tokens, "token")}, and its tools, {counted(handed.tools.tokens, "token")}.{" "}
            <span class="rpe-meta">{props.chat === null ? "As a new chat would hand it." : "In this chat, as a run starting now would hand it."} Counted as a call counts them.</span>
          </p>
          {handed.kept === undefined ? null : (
            <div class="lre-stack" data-kept>
              <p class="rpe-line">
                {`Its session in this chat is open, and its runs still send the opening block and the list it opened with: ${num(handed.kept.opening)} and ${counted(handed.kept.tools, "token")}`}
                {handed.kept.opening === handed.opening.tokens && handed.kept.tools === handed.tools.tokens ? ", as now." : ", until Apply now or a new session."}
              </p>
              <span>
                <Button size="sm" variant="ghost" busy={props.apply.busy} onClick={props.onApply}>
                  Apply now
                </Button>
              </span>
              {props.apply.note === null ? null : <p class="rpe-meta">{props.apply.note}</p>}
            </div>
          )}
          <span class="rpe-caption">Its opening, in order</span>
          <ol class="rpe-plain lre-stack" data-handed-parts>
            {opening.map((part, i) => {
              const own = ownKindOf(part.path);
              return (
                <li key={`${part.part}-${i}`} class="rpe-entry lre-stack" data-handed-part={part.part} data-kind={part.kind}>
                  <span class="rpe-line">
                    <code>{part.part}</code> <Badge>{PART_KIND_WORDS[part.kind]}</Badge>
                  </span>
                  <span class="rpe-meta">
                    {part.kind === "given" ? `named by ${part.path}` : `${part.path} · ${LEVEL_WORDS[part.level]}`} · <span data-tokens={part.tokens}>{sizeWords(part.chars, part.tokens)}</span>
                  </span>
                  {own === null ? null : <Own {...props} own={`part:${part.path}`} label={`The text of ${part.part}`} target={{ kind: "part", path: part.path }} button="Write it as yours" />}
                </li>
              );
            })}
          </ol>
          <p class="rpe-meta">Its opening block whole: {sizeWords(handed.opening.chars, handed.opening.tokens)}.</p>
          <span class="rpe-caption">Its tools</span>
          <ul class="rpe-plain lre-stack" data-handed-tools>
            {handed.tools.list.map((tool) => {
              const unregistered = registered !== null && toolStanding(tool.name, registered).tool === null;
              return (
                <li key={tool.name} class="rpe-entry lre-stack" data-handed-tool={tool.name}>
                  <span class="rpe-line">
                    <code>{tool.name}</code> <span class="rpe-meta">{tool.family}</span> {unregistered ? <Badge tone="warn">not registered</Badge> : null}
                  </span>
                  <span class="rpe-meta" data-tokens={tool.tokens}>
                    {sizeWords(tool.chars, tool.tokens)}
                  </span>
                  <Own {...props} own={`tool:${tool.name}`} label={`The description of ${tool.name}`} target={{ kind: "tool", name: tool.name }} button="Write its description as yours" />
                </li>
              );
            })}
          </ul>
          <p class="rpe-meta" data-handed-list data-held={mark.held}>
            {`Its list whole: ${counted(handed.tools.list.length, "tool")}, ${counted(handed.tools.tokens, "token")}, all of it sent with every call. `}
            {mark.left.names.length === 0
              ? `All of it counts against your mark: ${num(mark.held)} of the ${num(handed.tools.most)} you allow (`
              : `The tools that write the reply (${mark.left.names.join(", ")}), ${counted(mark.left.tokens, "token")}, do not count against your mark, since every lead holds them; the rest counts: ${num(mark.held)} of the ${num(handed.tools.most)} you allow (`}
            <SettingName settingKey="tools.fixedTokens" />
            {" on the Settings page). "}
            {over > 0 ? <Badge tone="warn">{`${num(over)} over`}</Badge> : null}
            {over > 0 ? " It is marked here and refused nothing: it is sent whole." : ""}
          </p>
          <p class="rpe-meta" data-reached>
            {!agent.tools.includes("tool_search")
              ? "It holds no tool_search, so it reaches no tool beyond its list."
              : registered === null
                ? ""
                : reached.length === 0
                  ? "Its search reaches no family beyond its list."
                  : `With tool_search${agent.tools.includes("tool_use") ? " and tool_use" : ""} it reaches the rest of ${reached.map((r) => `${r.family} (${r.tools})`).join(", ")}.`}
            {agent.outOfReach.length === 0 ? "" : ` Out of its reach: ${agent.outOfReach.join(", ")}.`}
          </p>
          {briefing.length === 0 ? null : (
            <>
              <span class="rpe-caption">With the briefing, not counted above</span>
              <ul class="rpe-plain lre-stack" data-handed-briefing>
                {briefing.map((part, i) => (
                  <li key={`${part.part}-${i}`} class="rpe-entry lre-stack" data-handed-part={part.part}>
                    <span class="rpe-line">
                      <code>{part.part}</code> <Badge>{PART_KIND_WORDS[part.kind]}</Badge> <span class="rpe-meta">{part.situations === undefined || part.situations.length === 0 ? "every turn" : `when the turn is ${part.situations.join(", ")}`}</span>
                    </span>
                    <span class="rpe-meta">
                      {part.path} · {LEVEL_WORDS[part.level]} · {sizeWords(part.chars, part.tokens)}
                    </span>
                    {ownKindOf(part.path) === null ? null : <Own {...props} own={`part:${part.path}`} label={`The text of ${part.part}`} target={{ kind: "part", path: part.path }} button="Write it as yours" />}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {left.length === 0 ? null : (
        <>
          <span class="rpe-caption">Left out</span>
          <ul class="rpe-plain lre-stack" data-handed-left>
            {left.map((part, i) => (
              <li key={`${part.part}-${i}`} class="rpe-line" data-part={part.part} data-left={part.left}>
                <code>{part.part}</code> <span class="rpe-meta">{part.path} · {LEFT_WORDS[part.left ?? ""] ?? part.left}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <Pinned agent={agent.name} handed={(props.stack?.handed ?? []).filter((h) => h.from === "pin")} />
    </Section>
  );
}

/** The section with its reads and the writing of his own texts. */
export function HandedSection(props: { chat: string | null; agent: ListedDefinition; changed: number; onChanged(): void }) {
  const app = useApp();
  const { chat, agent } = props;
  const files = filesCalls(app.client, chat);
  const piece = useUiSetting("filePieceBytes");
  const query = chat === null ? {} : { chat };
  const handed = useRead(() => app.client.call("GET /api/v1/agents/:agent/handed", { agent: agent.name }, { query }), [agent.name, chat, props.changed]);
  const tools = useRead(() => app.client.call("GET /api/v1/agents/:agent/tools", { agent: agent.name }, { query }), [agent.name, chat, props.changed]);
  const stack = useRead<StackReply>(() => files.stack(agent.name), [agent.name, chat, props.changed]);
  const [writing, setWriting] = useState<OwnWriting | null>(null);
  const [apply, setApply] = useState<{ busy: boolean; note: string | null }>({ busy: false, note: null });
  const patch = (key: string, next: Partial<OwnWriting>): void => setWriting((held) => (held === null || held.key !== key ? held : { ...held, ...next }));
  /** The file in force for a target: a part's own path; for a tool, the nearest of its places that reads. */
  const found = async (target: OwnTarget): Promise<{ path: string; text: string }> => {
    if (target.kind === "part") return { path: target.path, text: await readWhole(files, target.path, piece) };
    for (const path of toolPlaces(chat, agent.name, target.name)) {
      try {
        return { path, text: await readWhole(files, path, piece) };
      } catch {
        // Not at this place: the next one farther out.
      }
    }
    throw new Error(`No level holds a description of ${target.name} as a file: it is written in its code, so there is no text to start from.`);
  };
  const onOwn = (key: string, label: string, target: OwnTarget): void => {
    setWriting({ key, label, from: null, text: null, busy: null, problem: null, said: null });
    found(target).then(
      (got) => patch(key, { from: { path: got.path, level: levelOfPath(got.path) }, text: got.text }),
      (error: unknown) => patch(key, { problem: errorWords(error) }),
    );
  };
  const onSave = (level: "chat" | "global"): void => {
    const now = writing;
    if (now === null || now.from === null || now.text === null || now.busy !== null) return;
    const from = now.from;
    patch(now.key, { busy: level, problem: null, said: null });
    files.save(from.path, level, now.text).then(
      (written) => {
        const under = level === "global" && from.level === "chat" ? " This chat's own stands over it here." : "";
        patch(now.key, { busy: null, said: `Saved as your own ${level === "chat" ? "for this chat" : "for every chat"}${written.file === null ? "" : `: ${written.file.path}`}. A lead's open session takes it at Apply now or its next session.${under}` });
        props.onChanged();
      },
      (error: unknown) => patch(now.key, { busy: null, problem: errorWords(error) }),
    );
  };
  const onApply = (): void => {
    setApply({ busy: true, note: null });
    files.applyNow().then(
      (done) => {
        setApply({ busy: false, note: done.note });
        handed.again();
      },
      (error: unknown) => setApply({ busy: false, note: errorWords(error) }),
    );
  };
  return (
    <>
      <HandedView
        chat={chat}
        agent={agent}
        handed={handed.value}
        problem={handed.problem}
        registered={tools.value?.registered ?? null}
        stack={stack.value}
        writing={writing}
        onOwn={onOwn}
        onText={(text) => setWriting((held) => (held === null ? held : { ...held, text }))}
        onSave={onSave}
        onClose={() => setWriting(null)}
        apply={apply}
        onApply={onApply}
      />
      {stack.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Its stack could not be read">
          <span>{stack.problem}</span>
        </Banner>
      )}
    </>
  );
}

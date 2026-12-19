// The file open on the Files page: its text in the editor (the kept chunk's CodeMirror, with the file's own problems on their lines),
// the text saved as it was read (a save that finds the file changed since is refused, and the file as it now is shown beside his text, to keep
// his or to take the file's), what RPH does with it beside the editor, and what can be done with it by what it is: yours edited or saved at a
// level, a shipped file edited as yours, a file of yours deleted (which for one in place of a default is the reset), a name switched off and on
// again, and a file compared with the default (side by side, or line by line) and with each change an update made to it, and with each earlier
// version of it, any of which can be restored as a new save.

import { wallTime as when } from "../usage/presentation";
import type { ComponentChildren } from "preact";
import type { DiffRow, LayerLevel, TreeFileRow } from "../../../shared/api";
import { Badge, Banner, Button, Pre } from "../../../frontend/components";
import { languageOf } from "../../kept/code-editor/types";
import { bytesWords, counted, LEVEL_WORDS, problemWords } from "../../words";
import { EditorHost } from "./editor";
import type { FilesShown, OpenFile, WriteLevel } from "./model";
import { placesMarked, unsaved, writeLevels } from "./model";
import { PinPanel } from "./pins";
import { isPart, PartPreview } from "./preview";
import { standingOf } from "./standing";
import { ownWordingOf } from "./kinds";
import { namesOf, ruleFileOf } from "../rules/header";
import { listWords } from "../../../shared/words";

export const WRITE_WORDS: Readonly<Record<WriteLevel, string>> = { global: "Yours, for every chat", character: "This character's", chat: "This chat's" };
export const KIND_WORDS: Readonly<Record<TreeFileRow["kind"], string>> = { yours: "guidance", notes: "agents' notes", generated: "generated" };

/** A kind of file by where it lies, as its row names it and what it is for in one line. */
export interface FileKindShown {
  words: string;
  about: string | null;
}

const FOLDER_KINDS: Readonly<Record<string, FileKindShown>> = {
  rules: { words: "rule", about: "A rule: text put before the agents it is for while its trigger holds." },
  agents: { words: "agent's definition", about: "An agent's definition: what the agent does, the tools it holds, what it reads and what it is handed." },
  prompts: { words: "prompt part", about: "A prompt part: a piece of what an agent is handed, filled in for each call." },
  hooks: { words: "hook file", about: "Hooks: commands run at moments of a run, once the server allows them." },
  workflows: { words: "workflow", about: "A workflow: the steps of one kind of turn, followed phase by phase when its situation holds." },
};

/** What a file is, by where it lies in its level: a rule, a skill, an agent's definition, a prompt part, a tool's text…; else the kind the listing gives it. */
export function fileKindOf(path: string, entry: Pick<TreeFileRow, "kind" | "isConfig">): FileKindShown {
  const below = path.replace(/^@[a-z]+\//, "");
  const [top = "", second = "", ...rest] = below.split("/");
  const folder = top.replace(/^\./, "");
  if (below.startsWith("workspace/")) return { words: "lasting workspace", about: "A working file its agents keep across swipes, turns and sessions." };
  if (entry.isConfig === true) return { words: "config of its level", about: "The config of its level: what is switched off and pinned there, and its settings for the agents." };
  if (entry.kind !== "yours") return { words: KIND_WORDS[entry.kind], about: null };
  if (below === "AGENTS.md") return { words: "AGENTS.md", about: "Guidance read by each agent whose definition lists AGENTS." };
  if (below === "ALL-AGENTS.md") return { words: "guidance for every agent", about: "Guidance every agent of a turn reads." };
  if (folder === "rules" && second === "examples") return { words: "example rule", about: "An example of a rule: never in force where it is; copy it into rules/ to use it." };
  if (folder === "skills") return rest.length === 1 && rest[0] === "SKILL.md" ? { words: "skill", about: "A skill: know-how an agent loads when its work needs it." } : { words: second === "" ? "skill's file" : `file of the skill ${second}`, about: null };
  if (folder === "tools") return below.endsWith(".json") ? { words: "tool manifest", about: "A tool of yours: how RPE reaches it and what it takes." } : { words: "tool's description", about: "What an agent is told about a tool: what it does and what each of its arguments is." };
  const known = FOLDER_KINDS[folder];
  if (known !== undefined && second !== "") return known;
  if (second === "" && /^[A-Z][A-Z0-9-]*\.md$/.test(top)) return { words: "instruction file", about: "An instruction file: guidance the agents whose definitions read it by name are given." };
  return { words: KIND_WORDS[entry.kind], about: null };
}

/** What a file's own header says it is for: its description, a workflow's `when:` and the situations it is handed in; none where it has no header. */
export function purposeOf(text: string): { description: string | null; when: string | null; situations: string[] } {
  const fields = ruleFileOf(text).fields;
  return { description: fields.get("description") || null, when: fields.get("when") || null, situations: namesOf(fields.get("situations")) };
}

const MARKS: Readonly<Record<DiffRow["op"], string>> = { same: "  ", added: "+ ", removed: "- " };

/** A difference, line by line: `+` only in the second text, `-` only in the first. */
export function DiffLines(props: { lines: readonly DiffRow[] }) {
  return (
    <pre class="rpe-pre rpe-diff">
      {props.lines.map((line, i) => (
        <span key={i} class={`rpe-diff-${line.op}`} data-op={line.op}>
          {MARKS[line.op]}
          {line.text}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

function DiffShown(props: { diff: NonNullable<OpenFile["diff"]>; onCompareUpdate(at: number): void }) {
  const { answer, problem } = props.diff;
  if (problem !== null) {
    return (
      <Banner tone="neg" icon="alert" title="The difference could not be read">
        <span>{problem}</span>
      </Banner>
    );
  }
  if (answer === null) return <p class="lre-muted rpe-line">Comparing with the default…</p>;
  const changed = answer.lines.some((line) => line.op !== "same");
  return (
    <div class="lre-stack" data-diff={answer.path}>
      {answer.shipped === null ? (
        <p class="rpe-line">There is no shipped file of its name.</p>
      ) : changed ? (
        <>
          <p class="rpe-line">From the shipped {answer.shipped} to this file:</p>
          <DiffLines lines={answer.lines} />
        </>
      ) : (
        <p class="rpe-line">It is the same as the shipped {answer.shipped}.</p>
      )}
      {(answer.updates ?? (answer.update === null ? [] : [answer.update])).map((update) => (
        <div key={update.at} class="lre-stack" data-update={update.at}>
          <p class="rpe-line">What the update of {when(update.at)} changed in the shipped default:</p>
          <DiffLines lines={update.lines} />
          <Button size="sm" variant="ghost" onClick={() => props.onCompareUpdate(update.at)}>
            Compare with the default as this update left it
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Whose `stack.off` list a level's is, as a sentence names it. */
const OFF_LIST_WORDS: Readonly<Record<LayerLevel, string>> = { shipped: "the shipped config", global: "your own config", character: "this character's config", chat: "this chat's config" };

/** The levels whose `stack.off` list this page writes: the user's own, and the chat's with one open. */
export const switchLevels = (chat: string | null): ("global" | "chat")[] => (chat === null ? ["global"] : ["global", "chat"]);

/**
 * Switching a name off, in the user's own config with no chat open and in theirs or the chat's with one; and on again where a
 * `stack.off` list names it, and only there: at a level whose list does not name it, the route writes nothing and the name stays off.
 */
function SwitchButtons(props: { entry: TreeFileRow; chat: string | null; busy: boolean; onSwitch(path: string, level: "global" | "chat", off: boolean): void }) {
  const { entry } = props;
  const levels = entry.off ? switchLevels(props.chat).filter((level) => entry.offIn.includes(level)) : switchLevels(props.chat);
  const verb = entry.off ? "Switch on" : "Switch off";
  return (
    <>
      {levels.map((level) => (
        <Button key={level} size="sm" busy={props.busy} onClick={() => props.onSwitch(entry.path, level, !entry.off)}>
          {props.chat === null ? verb : level === "global" ? `${verb} for every chat` : `${verb} in this chat`}
        </Button>
      ))}
    </>
  );
}

/** For a name switched off: which lists name it, where more than one does or one this page does not write does, so that a Switch on that leaves it off is not a surprise. */
function OffWhere(props: { entry: TreeFileRow; chat: string | null }) {
  const { offIn } = props.entry;
  const here = switchLevels(props.chat);
  const elsewhere = offIn.filter((level) => !here.some((l) => l === level));
  if (offIn.length < 2 && elsewhere.length === 0) return null;
  const named = offIn.map((level) => OFF_LIST_WORDS[level]).join(" and ");
  return (
    <p class="rpe-meta" data-off-in={offIn.join(" ")}>
      {`The off: list of ${named} names it. It is on again once no list does${elsewhere.length === 0 ? "" : `, and this page does not change ${elsewhere.map((level) => OFF_LIST_WORDS[level]).join(" or ")}`}.`}
    </p>
  );
}

export interface OpenActions {
  /** Back to the folder: the tabs stay open. */
  onClose(): void;
  onMode(mode: OpenFile["mode"]): void;
  onDraft(draft: OpenFile["draft"]): void;
  onSave(): void;
  /** After a refused save: save the text over the file as it now is; take the file's own text instead. */
  onKeepMine(): void;
  onTakeTheirs(): void;
  onRemove(): void;
  onSwitch(path: string, level: "global" | "chat", off: boolean): void;
  onPin(path: string, level: "global" | "chat", agents: readonly string[], pinned: boolean): void;
  onPinning(next: FilesShown["pinning"]): void;
  onDiff(): void;
  onPiece(): void;
  onCompareShipped(): void;
  onCompareUpdate(at: number): void;
  onCompareVersion(at: number): void;
  onCompareOff(): void;
  onVersions(): void;
  onRestore(at: number): void;
  /** Gives the file whole for download. */
  onDownload(path: string): void;
  /** Whether long lines wrap in the editor (a choice of the page), and the choice. */
  wrap: boolean;
  onWrap(wrap: boolean): void;
  /** Leaves an update's merge being settled in this file: the editor holds his file's own text again. */
  onLeaveSettling(): void;
}

/** Why a file is shown and cannot be changed, in the page's own words; null for one he can. */
export function readOnlyWhy(open: OpenFile, entry: TreeFileRow | undefined): string | null {
  const file = open.file;
  if (file === null) return null;
  if (!(file.editable || file.level === "shipped")) {
    const where = entry?.editedOn === undefined || entry.editedOn === null ? "" : `; what it shows is edited on the ${entry.editedOn} page`;
    return file.kind === "generated" ? `Read only: RPE generates this file, so it cannot be changed here${where}.` : "Read only: RPE does not let this file be changed.";
  }
  return file.more === true ? "Load the full file to edit it." : null;
}

/** A file's earlier versions, each with when it was kept and its size, to compare with the text or to restore as a new save. */
function VersionsList(props: { versions: NonNullable<OpenFile["versions"]>; busy: boolean; onCompare(at: number): void; onRestore(at: number): void }) {
  const { versions } = props;
  if (versions.problem !== null) {
    return (
      <Banner tone="neg" icon="alert" title="The earlier versions could not be read">
        <span>{versions.problem}</span>
      </Banner>
    );
  }
  if (versions.list === null) return <p class="lre-muted rpe-line">Reading the earlier versions…</p>;
  if (versions.list.length === 0) return <p class="rpe-meta" data-versions="none">No earlier version of it is kept yet: each save keeps the text it replaces.</p>;
  return (
    <ul class="rpe-plain lre-stack" data-versions>
      {versions.list.map((version) => (
        <li key={version.at} class="rpe-entry lre-spread" data-version={version.at}>
          <span class="rpe-line">
            {when(version.at)} <span class="rpe-meta">· {bytesWords(version.bytes)}</span>
          </span>
          <span class="lre-inline rpe-wrap">
            <Button size="sm" variant="ghost" onClick={() => props.onCompare(version.at)}>
              Compare
            </Button>
            <Button size="sm" busy={props.busy} onClick={() => props.onRestore(version.at)}>
              Restore this version
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What a line that opens a place to settle says in the editor, on that line. */
const PLACE_WORDS = "A place to settle: your lines, then the update's after the ======= line. Keep the lines you want and take the three marker lines out.";

/**
 * The file open: its text in the editor, and what can be done with it; for a file no agent reads, how it comes into force. `updateNote`:
 * what stands in the side panel for a file of his that an update waits for, in place of the one line that says the default changed.
 * While the tab holds an update's merge to settle (`open.settling`), the editor's text is the merged text with each place marked, his
 * file as it is stands beside it, and Save writes it as settled.
 */
export function OpenPanel(props: OpenActions & { chat: string | null; shown: FilesShown; open: OpenFile; entry: TreeFileRow | undefined; unread: boolean; updateNote?: ComponentChildren }) {
  const { open, entry, shown } = props;
  const file = open.file;
  const levels = writeLevels(props.chat);
  // A shipped file is not written where it is; it is saved as yours at a level.
  const changeable = file !== null && (file.editable || file.level === "shipped");
  const switchable = entry !== undefined && entry.item !== null && (entry.off || entry.level === "shipped");
  const standing = entry === undefined ? null : standingOf(entry, props.unread);
  const why = readOnlyWhy(open, entry);
  const readOnly = !changeable || file?.more === true;
  const dirty = unsaved(open);
  const compare = open.compare?.text == null ? null : { text: open.compare.text, label: open.compare.label, ownLabel: open.compare.kind === "conflict" ? "Your text" : open.compare.kind === "settle" ? "With the update brought in" : "Yours" };
  const settling = open.settling;
  const marked = settling === null ? [] : placesMarked(open.draft.text);
  const conflict = open.conflict;
  /** The definition this file is the own wording of, where it is one. */
  const wordedFor = ownWordingOf(open.path);
  const kind = fileKindOf(open.path, entry ?? file ?? { kind: "yours" });
  // What the file's own header says it is for, from the text as it was last read or saved; a file of no header says nothing.
  const purpose = open.path.endsWith(".md") ? purposeOf(open.saved) : { description: null, when: null, situations: [] };
  return (
    <div class="lre-stack rpe-open" data-open={open.path}>
      <div class="lre-spread">
        <span class="lre-inline rpe-wrap">
          <code class="lre-id">{open.path}</code>
          {dirty ? <Badge tone="warn">unsaved</Badge> : null}
        </span>
        <Button size="sm" variant="ghost" onClick={props.onClose}>
          Back to the folder
        </Button>
      </div>
      <div class="rpe-open-grid">
        <div class="lre-stack rpe-open-main">
          {entry?.problems === undefined || entry.problems.length === 0 ? null : (
            <ul class="rpe-reports" data-problems>
              {entry.problems.map((problem, i) => (
                <li key={i}>{problemWords(problem)}</li>
              ))}
            </ul>
          )}
          {shown.refusal === null || shown.refusal.at !== "file" ? null : (
            <Banner tone="neg" icon="alert" title="RPE did not make that change">
              <span>{shown.refusal.words}</span>
            </Banner>
          )}
          {conflict === null ? null : (
            <Banner
              tone="warn"
              icon="alert"
              title={conflict.hash === null ? `${open.path} was deleted since you opened it` : `${open.path} changed since you opened it`}
              actions={
                <>
                  <Button variant="primary" busy={shown.busy} onClick={props.onKeepMine}>
                    {conflict.hash === null ? "Save my text as a new file" : "Keep my text and save over it"}
                  </Button>
                  {conflict.hash === null ? null : (
                    <Button busy={shown.busy} disabled={conflict.text === null} onClick={props.onTakeTheirs}>
                      Take the file's text
                    </Button>
                  )}
                </>
              }
            >
              <span data-conflict={conflict.hash === null ? "gone" : "changed"}>
                {conflict.hash === null ? "Nothing was written. Your text is still here." : "Nothing was written. The file as it is now is shown beside your text."}
              </span>
              {conflict.problem === null ? null : <span class="rpe-line">{conflict.problem}</span>}
            </Banner>
          )}
          {open.problem !== null && !file ? (
            <Banner tone="neg" icon="alert" title="The file could not be read">
              <span>{open.problem}</span>
            </Banner>
          ) : (
            <>
              {file === null ? (
                <p class="lre-muted rpe-line">Reading {open.path}…</p>
              ) : (
                <>
                  <p class="rpe-meta">
                    {LEVEL_WORDS[file.level]} · {kind.words} · {bytesWords(file.bytes)}
                    {file.lines === undefined ? "" : ` · ${counted(file.lines, "line")}`}
                  </p>
                  {file.more ? (
                    <div class="lre-inline rpe-wrap" data-preview>
                      {open.problem && <span role="alert">{open.problem}</span>}
                      <span>{`Showing first ${bytesWords(file.to ?? 0).replace(".0 ", " ")} of ${bytesWords(file.bytes).replace(".0 ", " ")} ·`}</span>
                      <Button size="sm" busy={open.piece} disabled={shown.busy} onClick={props.onPiece}>Load full file</Button>
                    </div>
                  ) : null}
                  {why === null ? null : (
                    <p class="rpe-line" data-read-only>
                      {why}
                    </p>
                  )}
                  {settling === null ? null : (
                    <Banner
                      tone="info"
                      title="Settle the update for this file"
                      actions={
                        <Button variant="ghost" onClick={props.onLeaveSettling}>
                          Leave my file as it is
                        </Button>
                      }
                    >
                      <span data-settling={marked.length}>
                        The editor holds your file with the update's changes brought in. {settling.places === 1 ? "One place" : `${counted(settling.places, "place")}`} both you and the update changed {settling.places === 1 ? "is" : "are"} marked in it: your lines follow the line that begins <code class="lre-id">{"<<<<<<<"}</code>, the update's follow <code class="lre-id">=======</code>,
                        down to the line that begins <code class="lre-id">{">>>>>>>"}</code>. Keep the lines you want, take the three marker lines out, and save. Your file as it is now stands beside it, and saving keeps it as an earlier version.
                      </span>
                      <span class="rpe-line">{marked.length === 0 ? "No place is marked any more: save it when it reads as you want." : `${counted(marked.length, "place")} still marked.`}</span>
                    </Banner>
                  )}
                  <div class="lre-inline rpe-wrap" data-toolbar>
                    {readOnly ? null : (
                      <>
                        {/* A merge settled is written as the file it was made for: no other level is offered. */}
                        {settling !== null ? null : (
                          <label class="lre-field lre-inline">
                            <span class="label">Save it as</span>
                            {/* A select's starting choice is its option marked selected: Preact gives a select no defaultValue. */}
                            <select class="lre-input" onChange={(event) => props.onDraft({ ...open.draft, level: levels.find((l) => l === event.currentTarget.value) ?? open.draft.level })}>
                              {levels.map((level) => (
                                <option key={level} value={level} selected={level === open.draft.level}>
                                  {WRITE_WORDS[level]}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <Button variant="primary" busy={shown.busy} onClick={props.onSave}>
                          {settling === null ? "Save" : "Save it as settled"}
                        </Button>
                      </>
                    )}
                    <label class="lre-check">
                      <input type="checkbox" checked={props.wrap} onChange={(event) => props.onWrap(event.currentTarget.checked)} /> <span>Wrap long lines</span>
                    </label>
                  </div>
                </>
              )}
              {/* The editor stays while the next file is read, so it is mounted once however many files are opened. */}
              <EditorHost
                id={open.id}
                revision={open.revision}
                text={open.draft.text}
                language={languageOf(open.path)}
                problems={settling === null ? (entry?.problems ?? []) : [...(entry?.problems ?? []), ...marked.map((line) => ({ line, message: PLACE_WORDS }))]}
                readOnly={readOnly}
                wrap={props.wrap}
                compare={compare}
                onChange={(text) => props.onDraft({ ...open.draft, text })}
                onSave={() => props.onSave()}
              />
              {file === null ? null : (
                <>
                  {open.compare === null ? null : (
                    <div class="lre-inline rpe-wrap" data-comparing={open.compare.kind}>
                      <span class="rpe-meta">{open.compare.problem === null ? (open.compare.text === null ? "Reading it to compare…" : `Beside your text: ${open.compare.label}.`) : open.compare.problem}</span>
                      {open.compare.kind === "conflict" ? null : (
                        <Button size="sm" variant="ghost" onClick={props.onCompareOff}>
                          Stop comparing
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {open.mode === "delete" && entry !== undefined ? (
            <div class="lre-inline rpe-wrap">
              <span>{entry.shipped === null ? `Delete ${entry.path}? Its earlier versions are kept.` : `Delete ${entry.path}? It takes the place of the shipped ${entry.shipped}, so deleting it is the reset to the default.`}</span>
              <Button size="sm" variant="danger" busy={shown.busy} onClick={props.onRemove}>
                Delete it
              </Button>
              <Button size="sm" variant="ghost" onClick={() => props.onMode("read")}>
                Keep it
              </Button>
            </div>
          ) : (
            <div class="lre-inline rpe-wrap">
              {entry?.editable === true ? (
                <Button size="sm" variant="ghost" onClick={() => props.onMode("delete")}>
                  {entry.shipped === null ? "Delete" : "Reset to the default"}
                </Button>
              ) : null}
              {switchable && entry !== undefined ? <SwitchButtons entry={entry} chat={props.chat} busy={shown.busy} onSwitch={props.onSwitch} /> : null}
              {entry !== undefined && entry.shipped !== null && file !== null ? (
                <>
                  <Button size="sm" variant="ghost" current={open.compare?.kind === "shipped"} onClick={props.onCompareShipped}>
                    Compare with the shipped file
                  </Button>
                  <Button size="sm" variant="ghost" onClick={props.onDiff}>
                    What the updates changed
                  </Button>
                </>
              ) : null}
              {file === null ? null : (
                <Button size="sm" variant="ghost" onClick={() => props.onDownload(open.path)}>
                  Download
                </Button>
              )}
              {entry?.editable === true && file !== null ? (
                <Button size="sm" variant="ghost" current={open.versions !== null} onClick={props.onVersions}>
                  Earlier versions
                </Button>
              ) : null}
            </div>
          )}
          {open.mode !== "delete" && switchable && entry !== undefined && entry.off ? <OffWhere entry={entry} chat={props.chat} /> : null}
          {open.versions === null ? null : <VersionsList versions={open.versions} busy={shown.busy || open.piece} onCompare={props.onCompareVersion} onRestore={props.onRestore} />}
          {open.diff === null ? null : <DiffShown diff={open.diff} onCompareUpdate={props.onCompareUpdate} />}
        </div>
        <aside class="lre-stack rpe-open-side" data-rph>
          <span class="rpe-caption">What it is for</span>
          <p class="rpe-line" data-kind>
            {kind.about ?? `${kind.words.charAt(0).toUpperCase()}${kind.words.slice(1)}.`}
          </p>
          {purpose.description === null ? null : <p class="rpe-line" data-for-what>{purpose.description}</p>}
          {purpose.when === null ? null : <p class="rpe-line" data-when>When it fits: {purpose.when}</p>}
          {purpose.situations.length === 0 ? null : <p class="rpe-line" data-situations>Handed whole in these situations: {purpose.situations.join(", ")}.</p>}
          <span class="rpe-caption">Where it is used</span>
          {standing === null || entry === undefined ? null : (
            <p class="lre-inline rpe-wrap" data-standing>
              <Badge tone={standing.tone}>{standing.words}</Badge>
              {wordedFor === null ? null : <span class="rpe-meta" data-own-wording>for {wordedFor}: its agents read it in place of the general file of its name</span>}
              {entry.defaultChanged === null ? null : <Badge tone="warn">the default changed</Badge>}
            </p>
          )}
          {entry?.joins === undefined || entry.joins.length === 0 ? null : <p class="rpe-line" data-joins>{`It is in the stack of ${listWords(entry.joins)}.`}</p>}
          {props.updateNote ?? (
            <>
              {entry === undefined || entry.defaultChanged === null ? null : (
                <p class="rpe-line" data-default-changed="true">
                  An update changed the shipped default on {when(entry.defaultChanged)}, after this file was last written. Your file is as you left it.
                </p>
              )}
              {entry?.defaultRemoved === undefined || entry.defaultRemoved === null ? null : (
                <p class="rpe-line" data-default-removed="true">
                  An update took away the default this file stands in place of, on {when(entry.defaultRemoved)}.
                </p>
              )}
            </>
          )}
          {entry === undefined ? null : <PinPanel entry={entry} chat={props.chat} agents={shown.agents} busy={shown.busy} pinning={shown.pinning} onPin={props.onPin} onPinning={props.onPinning} />}
          {props.unread ? (
            <p class="rpe-line" data-unread="true">
              To put it in force, move it to where its kind is read from at the same level, or copy from it.
            </p>
          ) : null}
          {isPart(open.path) && file !== null ? <PartPreview chat={props.chat} path={open.path} text={open.draft.text} /> : null}
        </aside>
      </div>
    </div>
  );
}

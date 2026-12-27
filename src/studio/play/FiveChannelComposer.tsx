// UX §§5.3, 10–11, API §§3, 10–11 and CORE §6.2. Highlight the literal draft without
// rewriting what the server parses. An unfinished thought stays private through the end of input.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { NewestInputMode } from "../../kernel/types";
import { Dialog } from "../components";
import { explain, words } from "../workshop/http";
import { useAction, useRead, usePages, ReadStatus, PageButtons } from "../workshop/state";
import type { TurnInput, PlayClient, AuthorChannels } from "./client";
import type { Snippet } from "./ReadingComfort";

interface Props {
  client: PlayClient;
  head: number;
  drafts: ReturnType<typeof import("./window").usePlayerDraft>;
  delegated: boolean;
  hold: boolean;
  setHold(value: boolean): void;
  tools?: import("preact").ComponentChildren;
  book?: boolean;
  stageMove?: boolean;
  value: string;
  update(value: string): void;
  prefill: string;
  clearPrefill(): void;
  owner: boolean;
  seatId?: string;
  disabled: boolean;
  snippets: readonly Snippet[];
  send(input: TurnInput, author: AuthorChannels, accepted: () => void): Promise<void>;
  upload(file: File): Promise<string>;
  command(name: string, args: string): Promise<void>;
  canWhisper: boolean;
  canRoll: boolean;
}

const channels = [
  ["Action", "", ""], ["Speech", '"', '"'], ["Inner Thought", "**", "**"],
  ["Your Director's Note", "[", "]"], ["OOC", "(((OOC: ", ")))"],
] as const;
type Workflow = { id: string; label: string; requiresOutline: boolean };
type Target = { entityId: string; canonicalName: string; seatTier?: string; castLineTrusted?: boolean };
type Page<T> = { items: T[]; nextCursor?: string | null };
const modes: Workflow[] = ["Auto", "Line", "Scene", "Production", "Skip", "Ruling"].map(label =>
  ({ id: label.toLowerCase(), label, requiresOutline: !["Line", "Ruling"].includes(label) }));

function WorkflowPicker({client, selected, choose}: {client: PlayClient; selected: Workflow; choose(item: Workflow): void}) {
  const pages = usePages();
  const [query, search] = useState("");
  const read = useRead(signal => {
    const params = new URLSearchParams({ limit: "25" });
    if (pages.cursor) params.set("cursor", pages.cursor);
    if (query.trim()) params.set("q", query.trim());
    return client.get<Page<Workflow>>("/guidance/workflows?" + params, signal);
  }, [client, query, pages.cursor], query ? 180 : 0);
  const loaded = useRef(false);
  if (read.data) loaded.current = true;
  const choices = new Map((read.data?.items ?? (read.error && !loaded.current ? modes : [])).map(item => [item.id, item]));
  return <fieldset class="stack">
    <legend>Workflow</legend>
    <input type="search" aria-label="Find custom workflows" placeholder="Find a workflow" value={query}
      onInput={e => { search(e.currentTarget.value); pages.reset(); }}/>
    <select aria-label="Workflow" disabled={!choices.size} value={choices.has(selected.id) ? selected.id : ""}
      onChange={e => choose(choices.get(e.currentTarget.value)!)}>
      {!choices.has(selected.id) && <option value="" disabled>{choices.size ? "Choose a workflow" :
        read.error ? "Workflows unavailable" : read.data ? "No matching workflows" : "Loading workflows…"}</option>}
      {[...choices.values()].map(item => <option key={item.id} value={item.id}>{words(item.label, "Custom workflow")}</option>)}
    </select>
    {!read.data && <ReadStatus label="Custom workflows" {...read}/>}
    <PageButtons {...pages} next={read.data?.nextCursor ?? null}/>
  </fieldset>;
}
function CastPicker({ client, head, selected, choose, trusted, optional }: {
  client: PlayClient; head: number; selected?: Target; choose(target?: Target): void; trusted: boolean; optional?: boolean;
}) {
  const [query, search] = useState("");
  const pages = usePages();
  const read = useRead(signal => {
    const params = new URLSearchParams(trusted ? "trustedOnly=true&limit=100" : "limit=25");
    params.set("asOfStateSeq", String(head));
    if (query.trim()) params.set("q", query.trim());
    if (pages.cursor) params.set("cursor", pages.cursor);
    return client.get<Page<Target>>("/cast?" + params, signal);
  }, [client, head, trusted, query, pages.cursor], query ? 180 : 0);
  const choices = new Map<string,Target>();
  for (const actor of [...selected ? [selected] : [], ...read.data?.items ?? []]) {
    if (!trusted || (actor.seatTier === "principal" || actor.seatTier === "supporting") && actor.castLineTrusted === true) choices.set(actor.entityId, actor);
  }
  return <div class="stack">
    <input type="search" aria-label="Search cast" placeholder="Find a character" value={query}
      onInput={e => { search(e.currentTarget.value); pages.reset(); }}/>
    <label>{trusted ? "Cast seat" : "Reply to"} <select value={selected?.entityId ?? ""}
      onChange={e => choose(choices.get(e.currentTarget.value))}>
      <option value="">{optional ? "Let Author choose the speaker" : trusted ? "Choose an eligible character" : "No specific seat"}</option>
      {[...choices.values()].map(person => <option key={person.entityId} value={person.entityId}>
        {words(person.canonicalName, "Character")}</option>)}
    </select></label>
    {read.data && !choices.size && <small>No matching {trusted ? "trusted speakers" : "characters"} on this page.</small>}
    {!read.data && <ReadStatus label="Cast" {...read}/>}
    <PageButtons {...pages} next={read.data?.nextCursor ?? null}/>
  </div>;
}
const mobile = () => matchMedia("(max-width: 767px), (pointer: coarse)").matches;
export function highlight(input: string) {
  const token = /\(\(\(\s*OOC\s*(?::\s*)?([\s\S]*?)(?:\)\)\)|$)|\*\*([\s\S]*?)(?:\*\*|$)|\[([^\]]*)(?:\]|$)|"((?:\\.|[^"\\])*)"|“([^”]*)”/gi;
  let end = 0;
  const spans: { channel: string; text: string; content?: string }[] = [];
  for (const match of input.matchAll(token)) {
    if (end < match.index) spans.push({ channel: "action", text: input.slice(end, match.index) });
    const channel = match[1] != null ? "ooc" : match[2] != null ? "thought" : match[3] != null ? "cue" : "speech";
    spans.push({ channel, text: match[0], content: match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] });
    end = match.index + match[0].length;
  }
  if (end < input.length) spans.push({ channel: "action", text: input.slice(end) });
  return spans;
}

export function FiveChannelComposer(props: Props) {
  const { value, update, owner, snippets, client, head, drafts, hold, setHold } = props;
  const [sheet, show] = useState(false);
  const [early, pace] = useState(true);
  const [mode, change] = useState<NewestInputMode>(props.book ? "directive" : "normal");
  const [workflow, choose] = useState<Workflow>(modes[0]);
  const [pass, direct] = useState<"off" | "narrator" | "cast">("off");
  const [actor, pick] = useState<Target>();
  const [reply, target] = useState<Target>();
  const [leaveOut, exclude] = useState(false);
  const [ooc, ask] = useState<TurnInput["oocMode"]>();
  const [modified, configure] = useState(false);
  const [files, attach] = useState<{ title: string; hash: string }[]>([]);
  const [warning, warn] = useState("");
  const action = useAction(), upload = useAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const currentDraft = useRef(value);
  currentDraft.current = value;
  const tokens = useMemo(() => highlight(value), [value]);
  const thought = tokens.some(t => t.channel === "thought");
  const outside = tokens.some(t => t.channel === "ooc");
  const commands = [props.canRoll && "/roll", props.canWhisper && "/whisper", "/ooc",
    props.canRoll && "/branch", props.canRoll && "/rehearse"]
    .filter((x): x is string => !!x);
  const cmd = /^\/(\w+)\b\s*([\s\S]*)$/.exec(value);
  const ruling = workflow.id === "ruling" || !!(outside || cmd?.[1] === "ooc") &&
    (ooc === "pure_ruling" || !ooc && (!!cmd || tokens.every(t => t.channel === "ooc" || !t.text.trim())));
  const canHold = props.canRoll && !props.stageMove && pass === "off" && !ruling && workflow.requiresOutline;
  const needsSeat = pass === "cast";
  const blocked = props.disabled || !!drafts.other || !props.stageMove && needsSeat && !actor || action.busy || upload.busy || !value.trim() && !files.length;
  useLayoutEffect(() => {
    const area = field.current!;
    const size = () => {
      if (!area.clientWidth) return;
      if (!value) {
        area.style.height = "";
        mirror.current!.scrollTop = 0;
        return;
      }
      area.style.height = "auto";
      area.style.height = area.scrollHeight + 2 + "px";
      mirror.current!.scrollTop = area.scrollTop;
    };
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [value]);
  function insert(left: string, right = "", replace = false) {
    const area = field.current!;
    const start = replace ? 0 : area.selectionStart;
    const end = replace ? value.length : area.selectionEnd;
    const before = value.slice(0, start), selected = replace ? "" : value.slice(start, end);
    const text = before + left + selected + right + value.slice(end);
    update(text);
    show(false);
    requestAnimationFrame(() => {
      area.focus();
      const at = start + left.length;
      area.setSelectionRange(at, at + selected.length);
    });
  }
  function quick(name: string) {
    if (name === "/ooc") insert("(((OOC: ", ")))", value.startsWith("/"));
    else insert(name + (name === "/whisper" ? " @" : " "), "", value.startsWith("/"));
  }
  function submit() {
    if (blocked) return;
    warn("");
    void action.run(async () => {
      if (cmd && cmd[1].toLowerCase() !== "ooc") {
        if (!commands.includes("/" + cmd[1])) return warn("Choose an available command in Channels & Pacing.");
        if (!cmd[2].trim()) return warn("Add a roll, recipient or name after the command.");
        if (files.length || props.prefill) return warn("Remove the opening and attachments before running a command.");
        await props.command(cmd[1], cmd[2].trim());
        if (currentDraft.current === value) update("");
      } else {
        const plainRuling = workflow.id === "ruling" && !outside && !cmd;
        const rawInput = cmd || plainRuling ? "(((OOC: " + (cmd ? cmd[2] : value) + ")))" : value;
        if ((outside || cmd) && ruling && !cmd && tokens.some(t => t.channel !== "ooc" && t.text.trim())) {
          return warn("Send your question separately or choose Steer Next Beat.");
        }
        const override = owner && !props.stageMove;
        const workflowOverride = override && workflow.id !== "auto" ? workflow.id : undefined;
        if (ruling && (pass !== "off" || workflowOverride && workflowOverride !== "ruling"))
          return warn("Choose Auto or Ruling and turn off Direct Pass-Through for an out-of-character ruling.");
        const channel = (name: string) => tokens.filter(t => t.channel === name)
          .map(t => (t.content ?? t.text).trim()).filter(Boolean).join("\n") || undefined;
        const oocMode = ruling ? "pure_ruling" : outside || cmd ? ooc ?? "turn_direction" : undefined;
        const normal = mode === "normal" && !ruling;
        const author: AuthorChannels = {
          action: normal && !cmd ? channel("action") : undefined, speech: normal ? channel("speech") : undefined,
          thought: normal ? channel("thought") : undefined, directorsNote: !normal && !cmd && !ruling ? rawInput : channel("cue"),
          ooc: cmd ? cmd[2] : plainRuling ? value : channel("ooc"), oocMode,
          targetedReplySeatId: reply?.entityId, targetedReplySeatName: reply?.canonicalName,
        };
        const accepted = drafts.submitted();
        // Keep the original until acceptance. Never erase typing during a slow acknowledgement.
        await props.send({ rawInput, newestInputMode: props.stageMove ? "normal" : mode, oocMode,
          leaveOut: override && leaveOut || undefined, holdAtOutline: canHold && hold || undefined,
          directPassThroughSeatId: !override || pass === "off" ? undefined : pass === "narrator" ? pass : actor?.entityId,
          targetedReplySeatId: override ? reply?.entityId : undefined,
          pacingPolicy: early ? "reply_first_stream_early" : "full_table_before_release",
          workflowOverride, lineActorId: workflowOverride === "line" ? actor?.entityId : undefined,
          prefillPrefix: props.prefill || undefined, attachmentMediaHashes: files.length ? files.map(f => f.hash) : undefined }, author, () => {
          accepted();
          if (canHold && hold) setHold(false);
          if (leaveOut) exclude(false);
          if (pass !== "off") direct("off");
          if (reply) target(undefined);
          attach(old => old.filter(f => !files.includes(f)));
          if (props.prefill) props.clearPrefill();
        });
      }
    });
  }
  return <div class="play-composer">
    <div class="play-compose-extras">
      <div class="play-options row">
        <button disabled={action.busy} aria-label="Channels & Pacing" onClick={() => show(true)}>+ Channels &amp; Pacing</button>
        {owner && !props.stageMove && <button aria-pressed={leaveOut} onClick={() => exclude(!leaveOut)}
          disabled={action.busy} title="Guide this turn, then omit your input from future prompts. The story reply stays.">Leave Out</button>}
        {props.delegated && <span class="pill" data-tone="warn">Delegated · Auto-playing PC</span>}
        {canHold && hold && <button aria-pressed="true" onClick={() => setHold(false)}>Hold at Outline ×</button>}
        {pass !== "off" && <button onClick={() => direct("off")}>Direct · {pass === "narrator" ? "Narrator" : words(actor?.canonicalName ?? "", "Choose seat")} ×</button>}
        {workflow.id !== "auto" && <button disabled={action.busy} onClick={() => show(true)}>{words(workflow.label, "Custom workflow")}</button>}
        {reply && <button onClick={() => target(undefined)}>Reply to {words(reply.canonicalName, "Character")} ×</button>}
        {props.tools}
        {thought && <span class="pill" data-tone="info">Private to your character</span>}
        {outside && <span class="pill">{ooc === "turn_direction" ? "Steer Next Beat" :
          ooc === "pure_ruling" ? "Ask GM / Table" : "OOC"}</span>}
        {mode !== "normal" && <span class="pill">Your Director's Note</span>}
        {props.prefill && <button onClick={props.clearPrefill}>Remove opening</button>}
        {files.map((f, i) => <button key={f.hash} onClick={() => attach(files.filter((_, j) => j !== i))}>
          {words(f.title, "Attachment")} ×</button>)}
      </div>
      {/^\/\w*$/.test(value) && <div class="play-commands row">{commands.filter(c => c.startsWith(value)).map(c =>
        <button key={c} onClick={() => quick(c)}>{c}</button>)}</div>}
      {props.prefill && <p class="play-prefix">{props.prefill}</p>}
      {drafts.other && <div class="row play-draft-conflict" role="alert">Another tab changed this draft.
        {!!drafts.other.text && <button onClick={() => drafts.resolve(true)}>Keep other tab's draft as copy</button>}
        <button onClick={() => drafts.resolve(false)}>Keep my draft</button></div>}
      {drafts.warning && <p role="status">{drafts.warning}</p>}
      {(warning || action.error) && <p role="alert">{warning || explain(action.error)}</p>}
    </div>
    <div class="play-compose-line">
      <div class="play-editor">
        <div class="play-mirror" ref={mirror} aria-hidden="true">
          {tokens.map((token, i) => <span key={i} data-channel={token.channel}>{token.text}</span>)}{"\n"}
        </div>
        <textarea ref={field} rows={1} value={value} placeholder={props.book ? "Direct the next scene…" : "What do you do?"} aria-label="Your turn"
          onInput={e => { update(e.currentTarget.value); warn(""); }}
          onScroll={e => { mirror.current!.scrollTop = e.currentTarget.scrollTop; }}
          onKeyDown={e => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowUp" && !value && drafts.last && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
              e.preventDefault();
              update(drafts.last);
              return;
            }
            if (e.key !== "Enter" || e.isComposing || mobile() || e.shiftKey || e.altKey) return;
            if (modified && !(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            if (!e.repeat) submit();
          }} />
      </div>
      <button class="primary" disabled={blocked} onClick={submit}>{props.stageMove ? "Ready ✓" : "Send"}</button>
    </div>
    {sheet && <Dialog title="Channels & Pacing" drawer close={() => show(false)}>
      <div class="play-sheet stack">
        <div class="row">{channels.map(([label, left, right]) =>
          <button key={label} onClick={() => insert(left || (value && !/\s$/.test(value) ? " " : ""), right)}>{label}</button>)}</div>
        <small>Inner Thought · Private to your character</small>
        <button disabled={!!value || !drafts.last} onClick={() => { update(drafts.last); show(false); }}>↑ Recall Last Sent</button>
        <fieldset>
          <legend>Out of character</legend>
          <div class="row">
            <button aria-pressed={ooc === "pure_ruling"} onClick={() => ask("pure_ruling")}>Ask GM / Table (Instant · No story time)</button>
            <button aria-pressed={ooc === "turn_direction"} onClick={() => ask("turn_direction")}>Steer Next Beat</button>
          </div>
          <small>Ask separately to pause story time. Steer to guide the next reply.</small>
        </fieldset>
        {!props.stageMove && <label class="stack">Newest input<select value={mode} onChange={e => change(e.currentTarget.value as NewestInputMode)}>
          <option value="normal">Normal</option><option value="directive">Your Director's Note</option>
        </select></label>}
        <label class="row"><input type="checkbox" checked={early} onChange={e => pace(e.currentTarget.checked)} />Reply-First Pacing</label>
        {owner && !props.stageMove && <>
          <WorkflowPicker {...{client,selected:workflow}} choose={item => { choose(item); direct("off"); pick(undefined); }}/>
          <label class="stack">Direct Pass-Through<select value={pass} onChange={e => {
            direct(e.currentTarget.value as typeof pass); choose(modes[0]); pick(undefined);
          }}>
            <option value="off">Off · Use workflow</option><option value="narrator">Narrator</option>
            <option value="cast">Eligible Cast seat</option>
          </select></label>
          {(needsSeat || workflow.id === "line") && <CastPicker {...{client,head}} selected={actor} choose={pick} trusted optional={!needsSeat}/>}
          <details><summary>Replies{reply && " · " + words(reply.canonicalName, "Character")}</summary>
            <CastPicker {...{client,head}} selected={reply} choose={target} trusted={false}/></details>
          {props.canRoll && <>
            <label><input type="checkbox" disabled={!canHold} checked={canHold && hold}
              onChange={e => setHold(e.currentTarget.checked)}/>Hold at Outline</label>
            {!canHold && <small>This turn has no outline to hold.</small>}
          </>}
          <small>Leave Out guides this turn, then hides your input from future prompts. The story reply stays.</small>
        </>}
        {!mobile() && <label class="stack">Send shortcut<select value={modified ? "modified" : "enter"}
          onChange={e => configure(e.currentTarget.value === "modified")}>
          <option value="enter">Enter</option><option value="modified">Cmd/Ctrl+Enter</option>
        </select></label>}
        <fieldset><legend>Quick commands</legend><div class="row">
          {commands.map(c => <button key={c} onClick={() => quick(c)}>{c}</button>)}
        </div></fieldset>
        {!!snippets.length && <fieldset><legend>Quick Snippets</legend>
          <div class="row">{snippets.map(s => <button key={s.id} onClick={() => insert(s.text)}>{words(s.label, "Insert snippet")}</button>)}</div>
        </fieldset>}
        {owner && <label class="stack">Attach an image<input type="file" accept="image/png,image/jpeg,image/gif,image/webp"
          disabled={upload.busy} onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void upload.run(async () => {
              const hash = await props.upload(file);
              attach(prev => prev.some(f => f.hash === hash) ? prev : [...prev, { hash, title: file.name }]);
            });
          }} /></label>}
        {upload.busy && <p role="status">Adding attachment…</p>}
        {upload.error && <p role="alert">{explain(upload.error)}</p>}
        <button class="primary" onClick={() => show(false)}>Done</button>
      </div>
    </Dialog>}
  </div>;
}

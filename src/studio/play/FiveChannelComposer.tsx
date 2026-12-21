// UX §§5.3, 10–11, API §§3, 10–11 and CORE §6.2. Highlight the literal draft without
// rewriting what the server parses. An unfinished thought stays private through the end of input.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { NewestInputMode, TurnWorkflowKind } from "../../kernel/types";
import { Dialog } from "../components";
import { explain, words } from "../workshop/http";
import { useAction } from "../workshop/state";
import type { TurnInput } from "./client";
import type { Snippet } from "./ReadingComfort";

interface Props {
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
  send(input: TurnInput): Promise<void>;
  upload(file: File): Promise<string>;
  command(name: string, args: string): Promise<void>;
  canWhisper: boolean;
  canRoll: boolean;
}

const channels = [
  ["Action", "", ""], ["Speech", '"', '"'], ["Inner Thought", "**", "**"],
  ["Director Cue", "[", "]"], ["OOC", "(((OOC: ", ")))"],
] as const;
const modes = ["Auto", "Line", "Scene", "Production"] as const;
const mobile = () => matchMedia("(max-width: 767px), (pointer: coarse)").matches;
export function highlight(input: string) {
  const token = /\(\(\(\s*OOC\s*(?::\s*)?([\s\S]*?)(?:\)\)\)|$)|\*\*([\s\S]*?)(?:\*\*|$)|\[([^\]]*)(?:\]|$)|"((?:\\.|[^"\\])*)"|“([^”]*)”/gi;
  let end = 0;
  const spans: { channel: string; text: string }[] = [];
  for (const match of input.matchAll(token)) {
    if (end < match.index) spans.push({ channel: "action", text: input.slice(end, match.index) });
    const channel = match[1] != null ? "ooc" : match[2] != null ? "thought" : match[3] != null ? "cue" : "speech";
    spans.push({ channel, text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < input.length) spans.push({ channel: "action", text: input.slice(end) });
  return spans;
}

export function FiveChannelComposer(props: Props) {
  const { value, update, owner, seatId, snippets } = props;
  const [sheet, show] = useState(false);
  const [early, pace] = useState(true);
  const [mode, change] = useState<NewestInputMode>(props.book ? "directive" : "normal");
  const [workflow, direct] = useState<typeof modes[number]>("Auto");
  const [ooc, ask] = useState<TurnInput["oocMode"]>();
  const [modified, configure] = useState(false);
  const [files, attach] = useState<{ title: string; hash: string }[]>([]);
  const [warning, warn] = useState("");
  const [unsent, restore] = useState<string>();
  const action = useAction(), upload = useAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const currentDraft = useRef(value);
  currentDraft.current = value;
  const tokens = useMemo(() => highlight(value), [value]);
  const thought = tokens.some(t => t.channel === "thought");
  const outside = tokens.some(t => t.channel === "ooc");
  const commands = [props.canRoll && "/roll", props.canWhisper && "/whisper", "/ooc", owner && "/branch", owner && "/rehearse"]
    .filter((x): x is string => !!x);
  const cmd = /^\/(\w+)\b\s*([\s\S]*)$/.exec(value);
  const blocked = props.disabled || action.busy || upload.busy || !value.trim() && !files.length;
  useLayoutEffect(() => {
    const area = field.current!;
    const size = () => {
      if (!area.clientWidth) return;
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
        const rawInput = cmd ? "(((OOC: " + cmd[2] + ")))" : value;
        if ((outside || cmd) && ooc === "pure_ruling" && !cmd && tokens.some(t => t.channel !== "ooc" && t.text.trim())) {
          return warn("Send your question separately or choose Steer Next Beat.");
        }
        const workflowOverride = owner && workflow !== "Auto" ? workflow.toLowerCase() as TurnWorkflowKind : undefined;
        // Free the editor for the next draft now. A late response must never erase work in progress.
        currentDraft.current = "";
        update("");
        try {
          await props.send({ rawInput, newestInputMode: mode, oocMode: outside || cmd ? ooc : undefined,
            pacingPolicy: early ? "reply_first_stream_early" : "full_table_before_release",
            workflowOverride, lineActorId: workflowOverride === "line" ? seatId : undefined,
            prefillPrefix: props.prefill || undefined, attachmentMediaHashes: files.length ? files.map(f => f.hash) : undefined });
          attach(old => old.filter(f => !files.includes(f)));
        } catch (error) {
          if (currentDraft.current) restore(old => old ? old + "\n" + value : value);
          else update(value);
          throw error;
        }
      }
    });
  }
  return <div class="play-composer">
    <div class="play-options row">
      <button aria-label="Channels & Pacing" onClick={() => show(true)}>+ Channels &amp; Pacing</button>
      {props.tools}
      {unsent && <button onClick={() => {
        update(unsent + (value ? "\n" + value : ""));
        restore(undefined);
      }}>Restore previous draft</button>}
      {thought && <span class="pill" data-tone="info">Private to your character</span>}
      {outside && <span class="pill">{ooc === "turn_direction" ? "Steer Next Beat" :
        ooc === "pure_ruling" ? "Ask GM / Table" : "OOC"}</span>}
      {mode !== "normal" && <span class="pill">{mode === "directive" ? "Director Note" : "Leave Out"}</span>}
      {props.prefill && <button onClick={props.clearPrefill}>Remove opening</button>}
      {files.map((f, i) => <button key={f.hash} onClick={() => attach(files.filter((_, j) => j !== i))}>
        {words(f.title, "Attachment")} ×</button>)}
    </div>
    {/^\/\w*$/.test(value) && <div class="play-commands row">{commands.filter(c => c.startsWith(value)).map(c =>
      <button key={c} onClick={() => quick(c)}>{c}</button>)}</div>}
    {props.prefill && <p class="play-prefix">{props.prefill}</p>}
    {(warning || action.error) && <p role="alert">{warning || explain(action.error)}</p>}
    <div class="play-compose-line">
      <div class="play-editor">
        <div class="play-mirror" ref={mirror} aria-hidden="true">
          {tokens.map((token, i) => <span key={i} data-channel={token.channel}>{token.text}</span>)}{"\n"}
        </div>
        <textarea ref={field} rows={1} value={value} placeholder={props.book ? "Direct the next scene…" : "What do you do?"} aria-label="Your turn"
          onInput={e => { update(e.currentTarget.value); warn(""); }}
          onScroll={e => { mirror.current!.scrollTop = e.currentTarget.scrollTop; }}
          onKeyDown={e => {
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
        <fieldset>
          <legend>Out of character</legend>
          <div class="row">
            <button aria-pressed={ooc === "pure_ruling"} onClick={() => ask("pure_ruling")}>Ask GM / Table (Instant · No story time)</button>
            <button aria-pressed={ooc === "turn_direction"} onClick={() => ask("turn_direction")}>Steer Next Beat</button>
          </div>
          <small>Ask separately to pause story time. Steer to guide the next reply.</small>
        </fieldset>
        <label class="stack">Newest input<select value={mode} onChange={e => change(e.currentTarget.value as NewestInputMode)}>
          <option value="normal">Normal</option><option value="directive">Director Note</option><option value="leave_out">Leave Out</option>
        </select></label>
        <label class="row"><input type="checkbox" checked={early} onChange={e => pace(e.currentTarget.checked)} />Reply-First Pacing</label>
        {owner && <label class="stack">Turn Mode<select value={workflow} onChange={e => direct(e.currentTarget.value as typeof workflow)}>
          {modes.map(m => <option key={m} disabled={m === "Line" && !seatId}>{m}</option>)}
        </select></label>}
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

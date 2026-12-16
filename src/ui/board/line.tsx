// Live §5.4, §5.6. The pinned desktop prompt and the phone's Quick Steer
// sheet share dispatch, but the sheet brings direct controls to the recipient.
import { commandWords as words } from "./command-words";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button } from "../../frontend/components";
import { address, identity, one, type Recipient } from "./command-menu";
import { commands, parse } from "./command-parse";
import { Controls } from "./controls";
import type { Focus, Steering } from "./steer";

interface Props {
  steer: Steering;
  focus: Focus | null;
  onExit(): void;
}
export function CommandLine(props: Props) {
  return <Compose {...props} />;
}
export function QuickSteer(props: Props & { onWaiting(): void }) {
  return <section aria-label={words.quick} class="lre-stack rpe-quick">
    <div class="lre-inline rpe-wrap">
      <strong>{words.quick}</strong>
      <Button onClick={props.onWaiting}>{words.waiting} ({props.steer.menu.decisions.length})</Button>
      <Button variant="ghost" onClick={props.onExit}>{words.back}</Button>
    </div>
    <Compose {...props} compact />
  </section>;
}

function Compose({ steer, focus, onExit, compact }: Props & { compact?: boolean }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const picked = steer.picked;
  const [help, explain] = useState(false);
  const [wakeFor, wake] = useState<string>();
  const scope = JSON.stringify(focus);
  const { menu } = steer;
  const choices = menu.recipients.slice(0, steer.limit);
  const recipient = picked?.scope === scope ? one(choices.filter(t => identity(t) === picked.id)) : menu.recipient(focus);
  const id = recipient ? identity(recipient) : "";
  const draft = "line" + (picked?.scope === scope ? picked.id : scope);
  const saved = steer.drafts.get(draft);
  const text = saved?.text ?? "";
  const chosen = picked?.scope === scope ? focusFor(recipient) : focus;
  const make = (line: string) => parse(steer, chosen, recipient, line, wakeFor);
  const parsed = make(text);
  const target = "action" in parsed ? parsed.action.target : "stop" in parsed ? parsed.stop : undefined;
  const pin = target && identity(target);
  const stale = !!saved?.pin && !!target && pin !== saved.pin;
  const blocked = steer.stale || stale || "problem" in parsed || (!!target && steer.blocked(target));
  const say = "action" in parsed && parsed.action.kind === "tell" ? parsed.action.target : recipient;
  const edit = (line: string) => {
    const next = make(line);
    const item = "action" in next ? next.action.target : "stop" in next ? next.stop : undefined;
    // Pin numbered answers as soon as the number is present, before the words.
    const selector = (value: string) => {
      const [verb, to] = value.trim().split(/\s+/);
      if (verb === "/answer" || verb === "/go") return "question " + (/^\d+$/.test(to) ? to : "1");
      if (verb.startsWith("/")) return verb + " " + (to ?? "");
      return /^[@#]/.test(verb) ? verb : "message";
    };
    const key = selector(line);
    const question = key.startsWith("question ") ? menu.decisions[Number(key.slice(9)) - 1] : undefined;
    const direct = /^[@#]/.test(key) ? one(choices.filter(t => address(t) === key)) : undefined;
    const observed = item ?? question ?? direct;
    const freeze = key.startsWith("question ") || key === "message" || /^[@#]/.test(key) && /\s/.test(line.trimStart());
    const bound = observed ? identity(observed) : freeze ? "unavailable" : undefined;
    steer.save(draft, { text: line, pin: key === selector(text) && saved?.pin ? saved.pin : bound });
  };
  useLayoutEffect(() => {
    steer.line = prefix => {
      if (!text) edit(prefix);
      input.current?.focus();
    };
    return () => { steer.line = undefined; };
  });
  const send = () => {
    if ("help" in parsed) { explain(true); steer.save(draft, { text: "" }); return; }
    if (blocked) return steer.issue(stale ? words.change :
      "problem" in parsed ? parsed.problem : words.busy);
    if ("stop" in parsed) steer.show({ kind: "stop", target: parsed.stop, draft });
    if ("action" in parsed) steer.send(parsed.action, draft);
  };
  const parts = text.split(/\s+/);
  const partial = parts.at(-1) ?? "";
  const forAgent = parts.length === 2 && ["/model", "/effort", "/retry"].includes(parts[0]);
  const options = forAgent && partial.startsWith("@") ? menu.choices.flatMap(t => {
    if (t.kind !== "agent" || !(parts[0] === "/retry" ? t.retry : t.change)) return [];
    const key = menu.head(t.press)?.agents?.find(a => a.id === t.agent)?.key;
    return key && menu.model(null, key) === t ? ["@" + key] : [];
  }) : partial.startsWith("/") && parts.length === 1 ? commands :
    /^[@#]/.test(partial) && (parts.length === 1 || parts.length === 2 && text.startsWith("/"))
      ? choices.map(address) : parts.length === 2 && partial.startsWith("lane:")
        ? menu.choices.filter(t => t.kind === "lane").map(address) : [];
  const matches = [...new Set(options.filter(s => s.startsWith(partial)))].slice(0, steer.limit);
  const complete = (s: string) => { edit(text.slice(0, -partial.length) + s + " "); input.current?.focus(); };
  const actor = say && (say !== recipient || chosen === null) ? focusFor(say) : chosen;
  return <div role="region" aria-label={words.line} class="rpe-command lre-stack">
    <div class="lre-inline rpe-wrap">
      <label>{words.recipient}
        <select aria-label={words.recipient} class="lre-input" value={id} disabled={steer.stale} onChange={e => {
          steer.picked = { scope, id: e.currentTarget.value };
          steer.redraw();
          wake(undefined);
        }}>
          <option value="">{words.pick}</option>
          {choices.map(t => <option key={identity(t)} value={identity(t)}>{address(t)} · {t.press.run ?? t.press.generation}
            {t.kind === "session" ? t.idle ? words.idle : words.active : ""}</option>)}
        </select>
      </label>
      {say?.kind === "session" || say?.kind === "window" ? <>
        <label>{words.timing} <select aria-label={words.timing} class="lre-input" value={steer.urgent ? "next" : "after"} onChange={e => {
          steer.timing(e.currentTarget.value === "next");
        }}><option value="next">{words.next}</option><option value="after">{words.after}</option></select></label>
        {say.kind === "window" || say.idle ? <label><input type="checkbox" checked={wakeFor === identity(say)}
          onChange={e => wake(e.currentTarget.checked ? identity(say) : undefined)} /> {say.kind === "window" ? words.wakeMany : words.wake}</label> : null}
      </> : null}
      <Button variant="ghost" size="sm" onClick={() => explain(!help)}>{words.help}</Button>
    </div>
    <div class="rpe-command-entry">
      <textarea ref={input} class="lre-input" aria-label={words.lineLabel} rows={compact ? 3 : 1}
        placeholder={words.hint} value={text} disabled={steer.stale}
        onInput={e => edit(e.currentTarget.value)} onKeyDown={e => {
          if (e.isComposing || e.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
          if (e.key === "Enter") { if (!e.repeat) send(); }
          else if (e.key === "Escape") { if (help) explain(false); else onExit(); }
          else if (e.key === "Tab" && matches.length === 1 && e.currentTarget.selectionStart === text.length) complete(matches[0]);
          else if (e.key === "ArrowUp" && !text && steer.history.has(draft)) edit(steer.history.get(draft) ?? "");
          else return;
          e.preventDefault(); e.stopPropagation();
        }} />
      <Button variant="primary" disabled={blocked} onClick={send}>{"stop" in parsed ? words.review : words.send}</Button>
      {text && <Button variant="ghost" onClick={() => edit("")}>{words.clear}</Button>}
    </div>
    {!!matches.length && <div class="lre-inline rpe-wrap">{matches.map(s =>
      <Button size="sm" key={s} onClick={() => complete(s)}>{s}</Button>)}</div>}
    <div class="rpe-meta">{steer.stale ? words.stale : stale ? words.change :
      text && "problem" in parsed ? parsed.problem : target ? address(target) + " · " + (target.press.run ?? target.press.generation) :
      recipient ? address(recipient) : words.choose}</div>
    {help && <div class="rpe-meta">
      <p>{words.keys}</p>
      <p>{words.verbs}</p>
      <p>{words.answers}</p>
    </div>}
    {compact && actor !== undefined && <div class="lre-stack">{(["session", "lane", "run", "agent"] as const).map(kind =>
      <Controls key={kind} kind={kind} focus={actor} steer={steer} />)}</div>}
  </div>;
}

function focusFor(t: Recipient | undefined): Focus | undefined {
  if (!t?.press.run) return;
  return { run: t.press.run, generation: t.press.generation, ...(t.kind === "session" && { key: t.key }),
    ...(t.kind === "lead" && { agent: t.agent }) };
}

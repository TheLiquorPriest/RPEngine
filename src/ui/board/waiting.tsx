// Live §5.6. Keep the selected question by its full identity, including
// while a receipt is missing. Only a player answer has an empty Go on.
import { commandWords as words } from "./command-words";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button } from "../../frontend/components";
import { address, identity } from "./command-menu";
import type { Decision, Steering } from "./steer";

export function Waiting({ steer, compact, onExit }: { steer: Steering; compact?: boolean; onExit(): void }) {
  const [selected, select] = useState<string>();
  const root = useRef<HTMLElement>(null);
  const questions = steer.menu.decisions.slice(0, steer.limit);
  const pending = steer.pendingAnswer?.pin;
  const chosen = pending?.key ?? selected;
  const current = chosen ? questions.find(q => chosen === identity(q)) : questions.find(q => !steer.blocked(q));
  useLayoutEffect(() => {
    steer.waiting = () => { select(undefined); root.current?.focus(); };
    return () => { steer.waiting = undefined; };
  }, [steer]);
  const done = () => {
    if (!root.current || !current) return;
    const next = steer.menu.decisions.slice(0, steer.limit).find(q => !steer.blocked(q));
    if (next) { select(identity(next)); root.current.focus(); }
    else { select(undefined); onExit(); }
  };
  return <section tabIndex={-1} ref={root} aria-label={words.waiting} class={"rpe-command lre-stack" + (compact ? " rpe-quick" : "")}>
    <div class="lre-inline rpe-wrap">
      <strong>{words.waiting} · {questions.length}</strong>
      <Button variant="ghost" size="sm" onClick={onExit}>{words.back}</Button>
    </div>
    {steer.stale ? <div role="status">{words.stale}</div> : <>
      {questions.length > 0 && <label>{words.question}
        <select class="lre-input" disabled={!!pending} value={current ? identity(current) : ""} onChange={e => select(e.currentTarget.value)}>
          {!current && <option value="">{words.pickQuestion}</option>}
          {questions.map((q, index) => <option key={identity(q)} value={identity(q)}>{index + 1} · {address(q)}</option>)}
        </select>
      </label>}
      {current ? <Answer key={identity(current)} steer={steer} item={current} resolved={done} /> :
        <div role="status">{pending ? pending.label + words.checking : selected ? words.closed : steer.source.waiting?.rev === steer.source.waitingRev ?
          words.empty : words.incomplete}</div>}
    </>}
  </section>;
}

function Answer({ steer, item, resolved }: { steer: Steering; item: Decision; resolved(): void }) {
  const id = identity(item);
  const draft = steer.drafts.get(id)?.text ?? "";
  const edit = (text: string) => steer.save(id, { text });
  const blocked = steer.blocked(item);
  const askAt = draft ? Number(draft) : undefined;
  const time = new Date(item.at);
  const pin = () => steer.waiting && !steer.stale && !steer.blocked(item);
  return <div class="lre-stack">
    <span class="rpe-meta">{item.kind} · {item.press.run} · <time dateTime={time.toISOString()}>{time.toLocaleString()}</time></span>
    <div class="rpe-command-text">{item.text}</div>
    {item.kind === "threshold" ? <>
      <span>{words.spending(item.spent, item.threshold)}</span>
      <label>{words.askAt} <input type="number" min={1} class="lre-input" value={draft} disabled={blocked}
        onInput={e => edit(e.currentTarget.value)} /></label>
      <div class="lre-inline rpe-wrap">
        <Button disabled={blocked || (askAt !== undefined && (!Number.isSafeInteger(askAt) || askAt < 1))}
          onClick={() => steer.send({ kind: "answerJob", target: item, go: "on", askAt }, id, resolved)}>{words.proceed}</Button>
        <Button variant="danger" disabled={blocked}
          onClick={() => steer.send({ kind: "answerJob", target: item, go: "end" }, id, resolved)}>{words.end}</Button>
      </div>
    </> : item.kind === "approval" ? <>
      <span>{item.agent} · {item.lane} · {item.tool} · {item.call}</span>
      <pre class="rpe-command-text">{item.args}</pre>
      <label>{words.reason} <textarea class="lre-input" disabled={blocked} value={draft} onInput={e => edit(e.currentTarget.value)} /></label>
      <div class="lre-inline rpe-wrap">
        <Button disabled={blocked} onClick={() => steer.send({ kind: "approval", target: item, go: true }, id, resolved)}>{words.allow}</Button>
        <Button variant="danger" disabled={blocked}
          onClick={() => steer.send({ kind: "approval", target: item, go: false, reason: draft }, id, resolved)}>{words.refuse}</Button>
      </div>
    </> : <>
      {item.attach?.slice(0, steer.limit).map(ref => <Button key={ref} disabled={!steer.source.attachment || blocked}
        onClick={() => { if (pin()) steer.source.attachment?.(item, ref); }}>{ref}{!steer.source.attachment && words.missingViewer}</Button>)}
      <label>{words.answer} {item.agent}<textarea class="lre-input" disabled={blocked} value={draft} onInput={e => edit(e.currentTarget.value)} /></label>
      <div class="lre-inline rpe-wrap">
        <Button variant="primary" disabled={blocked || !draft.trim()}
          onClick={() => steer.send({ kind: "answer", target: item, text: draft }, id, resolved)}>{words.answer}</Button>
        <Button disabled={blocked || !!draft}
          onClick={() => steer.send({ kind: "answer", target: item, text: "" }, id, resolved)}>{words.go}</Button>
      </div>
    </>}
  </div>;
}

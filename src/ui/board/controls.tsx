// Live §5.4, §5.6. Run, lane and session holds have distinct owners.
// The confirmation always names the cut the user saw before pressing Stop.
import { commandWords as words } from "./command-words";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Button } from "../../frontend/components";
import { address, identity, safeStop } from "./command-menu";
import { RunsOn, settings } from "./runs-on";
import type { Focus, Steering } from "./steer";

export function Controls({ steer, kind, focus }: { steer: Steering; focus: Focus | null; kind: "session" | "lane" | "run" | "agent" }) {
  const { menu } = steer;
  const label = kind.charAt(0).toUpperCase() + kind.slice(1);
  if (kind === "agent") {
    const target = menu.model(focus);
    const disabled = steer.blocked(target);
    return <div class="rpe-command lre-inline rpe-wrap" role="group" aria-label={label}>
      <Button size="sm" disabled={disabled || !target?.retry}
        onClick={() => target && steer.send({ kind: "retry", target })}>{words.retry} {target?.retry}</Button>
      <Button size="sm" disabled={disabled || !target?.change}
        onClick={() => target && steer.show({ kind: "model", target })}>{words.model}</Button>
      <span class="rpe-meta">{target ? settings(target.current) : words.noAgent}
        {target?.pending && words.pending + settings(target.pending)}
        {target?.applied && words.applied + settings(target.applied)}
        {!target?.retry && words.noRetry}
        {!target?.change && words.noChange}</span>
    </div>;
  }
  const choice = kind === "lane" ? menu.lane(focus) : kind === "session" ? menu.session(focus) : menu.run(focus);
  const hold = choice?.kind === "run" || choice?.kind === "lane" || choice?.kind === "session" ? choice : undefined;
  const stop = kind === "run" ? menu.stop(focus) : hold?.kind === "run" ? undefined : hold;
  const canStop = stop && safeStop(stop) && !steer.blocked(stop);
  const held = hold?.held;
  const name = hold ? address(hold) : stop ? address(stop) : label;
  return <div class="rpe-command lre-inline rpe-wrap" role="group" aria-label={label + " controls"}>
    <strong>{name}</strong>
    <Button size="sm" disabled={held === undefined || steer.blocked(hold)} label={(held ? words.resume : words.pause) + " " + name}
      onClick={() => hold && steer.send({ kind: held ? "resume" : "pause", target: hold })}>{held ? words.resume : words.pause}</Button>
    <Button size="sm" variant="danger" label={words.stop + " " + name} disabled={!canStop}
      onClick={() => stop && steer.show({ kind: "stop", target: stop })}>{words.stop}</Button>
    <span class="rpe-meta">{held === undefined ? words.unknownHold : held ? words.held : words.before}
      {!canStop && words.noStop}</span>
  </div>;
}

export function CommandStatus({ steer }: { steer: Steering }) {
  const { panel, lastResult } = steer;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (panel) ref.current?.focus(); }, [panel]);
  const result = lastResult?.result;
  const receipt = result?.receipt;
  const changed = panel && (steer.blocked(panel.target) ||
    JSON.stringify(steer.menu.current(panel.target)) !== JSON.stringify(panel.target));
  if (steer.stale) return <div role="status">{steer.problem ?? words.stale}</div>;
  return <div class="rpe-command lre-stack">
    {panel && <div ref={ref} tabIndex={-1} role="dialog" aria-label={panel.kind === "stop" ? words.confirm : words.runsOn}
      class="lre-stack rpe-command-panel" onKeyDown={e => {
        if (e.isComposing || e.keyCode === 229 || e.repeat || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
        if (e.key === "Escape") steer.dismiss();
        else if (e.key === "y" && panel.kind === "stop" && !changed && !window.getSelection?.()?.toString()) steer.confirm(panel);
        else return;
        e.stopPropagation(); e.preventDefault();
      }}>
      {changed ? <div role="alert">{words.selected}</div> :
        panel.kind === "model" ? <RunsOn key={identity(panel.target)} target={panel.target} steer={steer} /> :
        <div class="lre-stack">
          <strong>{words.stop} {address(panel.target)} · run {panel.target.press.run}?</strong>
          {panel.target.stop?.lead && <strong class="lre-neg">{words.leadImpact(panel.target.stop.lead.turn)}</strong>}
          <span>{words.affected} · {panel.target.stop?.affected.join(", ")}</span>
          <span>{words.continues} · {panel.target.stop?.survivors.join(", ") || words.none}</span>
          <Button variant="danger" onClick={() => steer.confirm(panel)}>{words.confirmKey}</Button>
        </div>}
      <Button onClick={() => steer.dismiss()}>{words.cancel}</Button>
    </div>}
    {steer.problem && <div role="alert">{steer.problem}</div>}
    <div role="status" class="rpe-meta">
      {[...steer.entries.values()].map(entry => <div key={entry.pin.op} class="lre-inline rpe-wrap">
        <span>{entry.pin.label} · {entry.pin.request} · {entry.problem ?? entry.result?.receipt.state ?? words.sending}</span>
        <Button size="sm" disabled={!!entry.controller} onClick={() => steer.check(entry)}>{words.receipt}</Button>
      </div>)}
      {receipt && result && <div>{lastResult.pin.label} · {receipt.requested} · {receipt.state === "refused" ? words.rejected :
        result.done === false || result.answered === false || result.did === null || result.became === null ? words.noEffect :
        result.became === "inbox" ? words.queued : result.became === "at-work" ? words.atWork :
        result.became === "window" ? words.window : result.became === "woken" ? words.woken :
        result.did ? words.retry + " " + result.did : words.effective}
        {receipt.reason && " · " + receipt.reason}
        {!!receipt.affected.length && " · " + words.affected + " " + receipt.affected.join(", ")}
        {!!receipt.survivors.length && " · " + words.continues + " " + receipt.survivors.join(", ")}</div>}
    </div>
  </div>;
}

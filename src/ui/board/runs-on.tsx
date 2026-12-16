// Live §5.6. List models only for an open editor and its actual connection.
// Keep listings within this view's lifetime and grant, outside the shared cache.
import { commandWords as words } from "./command-words";
import { useEffect, useState } from "preact/hooks";
import { Button } from "../../frontend/components";
import type { ConnectionShown } from "../../shared/api";
import { RpeError } from "../client";
import { useApp } from "../app";
import { ALL_EFFORTS, EffortSelect, ModelPicker, effortsForModel, type ModelPickerModel } from "../model-picker";
import type { ModelTarget } from "./command-menu";
import type { RunOn } from "./command-types";
import type { Steering } from "./steer";

export function settings(on?: RunOn) {
  return [on?.connection, on?.model, on?.effort].filter(Boolean).join(" · ") || words.unavailable;
}

function useListing<T>(steer: Steering, key: string, load: (signal: AbortSignal) => Promise<readonly T[]>) {
  const [result, set] = useState<{ key: string; rows: readonly T[]; failed?: boolean }>();
  useEffect(() => {
    if (!key) return;
    const cancel = new AbortController();
    const timer = steer.timers.setTimeout(() => cancel.abort(), steer.timeout);
    const signal = AbortSignal.any([cancel.signal, steer.signal]);
    let active = true;
    load(signal).then(rows => {
      if (active && !signal.aborted) set({ key, rows: rows.slice(0, steer.limit) });
    }, error => {
      if (!active || steer.signal.aborted) return;
      if (error instanceof RpeError && (error.status === 401 || error.status === 403)) steer.revoke();
      else set({ key, rows: [], failed: true });
    }).finally(() => steer.timers.clearTimeout(timer));
    return () => { active = false; steer.timers.clearTimeout(timer); cancel.abort(); };
  }, [key, steer]);
  return result?.key === key ? result : undefined;
}

export function RunsOn({ steer, target }: { steer: Steering; target: ModelTarget }) {
  const app = useApp();
  const [connection, select] = useState("");
  const [model, type] = useState("");
  const [effort, choose] = useState("");
  const [version, reload] = useState(0);
  const connections = useListing<ConnectionShown>(steer, String(version), async signal =>
    (await app.client.call("GET /api/v1/connections", {}, { signal })).connections);
  const id = connection || target.current?.connection;
  const selected = connections?.rows.find(c => c.id === id);
  const listing = useListing<ModelPickerModel>(steer, selected ? JSON.stringify([version, id]) : "", async signal => {
    if (!selected) return [];
    const response = await app.client.call("GET /api/v1/connections/:id/models", { id: selected.id }, { query: { of: "chat" }, signal });
    if (response.connection !== selected.id) throw new Error("Connection changed.");
    return response.models;
  });
  const models = listing?.rows ?? [];
  const effective = model.trim() || (connection ? selected?.model : target.current?.model);
  const choice = models.find(m => m.id === effective);
  const fallback = effective && effective === selected?.model ? selected?.limitsInForce : null;
  const own = effective ? selected?.limits?.[effective] : undefined;
  const provider = effective ? selected?.reported?.[effective] : undefined;
  const limit = own?.maxTokens ?? choice?.maxReply ?? fallback?.maxTokens?.tokens ?? provider?.maxTokens;
  const source = own?.maxTokens ? "override" : choice?.maxReplySource ?? fallback?.maxTokens?.from ?? (provider?.maxTokens ? "provider" : undefined);
  const context = own?.contextWindow ?? fallback?.contextWindow?.tokens ?? provider?.contextWindow;
  const supported = effortsForModel(models, effective ?? "");
  const level = ALL_EFFORTS.find(v => v === effort);
  const invalid = level && supported && !supported.includes(level);
  const agent = steer.menu.head(target.press)?.agents?.find(a => a.id === target.agent);
  const chat = target.press.chat;
  return <div class="lre-stack">
    <strong>{words.runsOn} · {target.agent} · {target.press.run}</strong>
    <div>{words.current} · {settings(target.current)}</div>
    {target.pending && <div>{words.pendingLabel} · {settings(target.pending)}</div>}
    {target.applied && <div>{words.appliedLabel} · {settings(target.applied)}</div>}
    <label>{words.connection} <select class="lre-input" value={connection} onChange={e => {
      select(e.currentTarget.value); type(""); choose("");
    }}>
      <option value="">{words.keep}</option>
      {connections?.rows.map(c => <option value={c.id} key={c.id}>{c.name} · {c.id} {c.model}</option>)}
    </select></label>
    <ModelPicker fallbackModels={models} value={model} ariaLabel={words.model} placeholder={effective ?? words.modelID} onInput={type} />
    <div class="lre-inline rpe-wrap">
      <Button onClick={() => reload(version + 1)}>{words.reload}</Button>
      <span role="status">{connections?.failed || listing?.failed ? words.failed :
        !connections || selected && !listing ? words.loading : null}</span>
      <span>{limit === undefined ? words.unknown :
        words.longest(limit, source ?? words.unknownSource)}
        {context !== undefined && words.context(context)}</span>
    </div>
    <EffortSelect value={effort} onChange={choose} supported={supported} ariaLabel={words.effort} emptyLabel={words.keepEffort} />
    {invalid && <div role="alert">{words.unsupported}</div>}
    <div class="lre-inline rpe-wrap">
      <Button variant="primary" disabled={steer.blocked(target) || !!invalid || (!!connection && !selected) || !(model.trim() || connection || level)}
        onClick={() => {
          steer.dismiss();
          steer.send({ kind: "runOn", target, on: { ...(connection && { connection }),
            ...(model.trim() && { model: model.trim() }), ...(level && { effort: level }) } });
        }}>{words.apply}</Button>
      {agent && <Button onClick={() => app.go({ page: "agents", chat, at: [agent.definition] })}>{words.definition}</Button>}
      {target.character && chat && <Button onClick={() => {
        if (target.character) app.go({ page: "cast", chat, at: [target.character] });
      }}>{words.character}</Button>}
    </div>
  </div>;
}

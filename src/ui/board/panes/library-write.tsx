// A command owns one attempt. Once dispatched, even cancellation leaves a
// receipt to resolve. A read of that receipt never executes the command.
import { libraryWords as words } from "./library-words";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Ref } from "../../../shared/api";
import { newNonce } from "../../../shared/page-proof";
import type { PaneCommand, PaneDefinition, PaneReceipt, PaneResult, PaneRevision } from "../../../shared/panes";
import { isJoined, replyOf, RpeError } from "../../client";
import { Check } from "./library-checks";
import { type Draft, Fields } from "./library-fields";
import { Reference, requireCurrent, Rows } from "./library-read";
import { type Reader, same } from "./library-routes";

export type Send = (id: string, body: PaneCommand) => void;
interface Operation {
  op: string;
  busy?: boolean;
  receipt?: PaneReceipt;
  result?: PaneResult;
}

export function useCommand(reader: Reader, refresh: () => void) {
  const [state, update] = useState<Operation | undefined>(reader.pending ? { op: reader.pending } : undefined);
  const active = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if ((reader.stale || reader.frozen) && active.current) {
      active.current.abort();
      active.current = undefined;
      update(previous => previous && { op: previous.op });
    }
  }, [reader.stale, reader.frozen]);
  const closed = state?.receipt && ["committed", "declined", "refused", "conflict", "superseded", "reversed"].includes(state.receipt.state);
  async function request(op: string, write?: { id: string; body: PaneCommand }) {
    if (active.current || reader.stale || (write && (reader.frozen || state))) return;
    const ctrl = active.current = new AbortController();
    const { signal } = ctrl;
    const query = reader.location;
    update({ op, busy: true });
    try {
      let result: PaneResult | undefined;
      let receipt: PaneReceipt;
      if (write) {
        reader.onReceipt?.(op);
        const answer = await reader.call("POST /api/v1/artifacts/:id/commands", { id: write.id },
          { query, body: write.body, signal, singleAttempt: true });
        requireCurrent(!isJoined(answer));
        result = answer;
        receipt = answer.receipt;
        if (answer.ok) requireCurrent(receipt.state === "committed" && "revision" in answer
          && answer.revision.artifact === write.id && same(answer.revision.definition, write.body.definition)
          && (answer.revision.parent ?? null) === write.body.expectedRev);
        else requireCurrent(receipt.state !== "committed");
      } else {
        receipt = replyOf(await reader.call("GET /api/v1/artifacts/receipts/:op", { op }, { query, signal }));
      }
      requireCurrent(receipt.op === op && receipt.index === 0);
      if (!signal.aborted) update({ op, receipt, result });
    } catch (error) {
      if (signal.aborted) return;
      update({ op });
      if (error instanceof RpeError) reader.refuse(error.status);
    } finally {
      ctrl.abort();
      if (active.current === ctrl) active.current = undefined;
    }
  }
  const send: Send | undefined = state || reader.frozen || reader.stale ? undefined :
    (id, body) => void request(body.op, { id, body });
  const result = state?.result;
  const notice = state && <div class="lib-row">
    <div role="status" aria-busy={!!state.busy}>{words.receipt} · {state.op} · {state.busy ? words.waiting : state.receipt?.state ?? words.uncertain}</div>
    {result?.ok && "revision" in result && <div>{result.revision.artifact} · {result.revision.rev}</div>}
    {result && !result.ok && <>
      <strong>{result.status}</strong>
      <Rows items={result.checks}>{(c, i) => <Check key={i} result={c} />}</Rows>
    </>}
    {closed ? <button onClick={() => { update(undefined); refresh(); }}>{words.refresh}</button> :
      <button disabled={state.busy || reader.stale} onClick={() => void request(state.op)}>{words.lookup}</button>}
  </div>;
  return { send, notice };
}

export function Editor({ reader, schema, definition, current, lock, send }: {
  reader: Reader; schema: PaneDefinition; definition: Ref; current?: PaneRevision; lock?: Ref; send?: Send;
}) {
  const [open, show] = useState(false);
  const [name, rename] = useState("");
  const [parts, change] = useState<Draft[]>([]);
  const [reason, choose] = useState<Ref>();
  if (!send || current?.state === "unverified") return null;
  const permit = reader.permits?.find(p => current ? p.kind === (lock ? "amend" : "revise")
    && p.artifact === current.artifact && p.rev === current.rev && p.aclRev === current.aclRev
    : p.kind === "create" && same(p.definition, definition));
  if (!permit) return null;
  const reasons = permit.kind === "amend" ? permit.reasons?.filter(r => r.space === reader.location.space) : undefined;
  if (lock && !reasons?.length) return null;
  const id = current?.artifact ?? name.trim();
  const reasonRef = reasons?.find(r => reason && same(r, reason));
  const title = current ? lock ? words.amend : words.revise : words.create;
  function submit() {
    if (!id || !parts.length || !send) return;
    const base = { op: newNonce(), definition, parts: parts.map(p => ({ ...p, sources: [] })) };
    if (!current) return send(id, { ...base, kind: "create", expectedRev: null });
    const target = { ...base, expectedRev: current.rev, aclRev: current.aclRev };
    if (!lock) send(id, { ...target, kind: "revise" });
    else if (reasonRef) send(id, { ...target, kind: "amend", lock, reasonRef });
  }
  return <>
    <button aria-expanded={open} onClick={() => show(!open)}>{title} {words.artifact}</button>
    {open && <div class="lib-row">
      {current ? <div>{current.artifact} · {words.base} {current.rev} · {words.access} {current.aclRev}</div> :
        <label>{words.name}<input value={name} onInput={e => rename(e.currentTarget.value)} /></label>}
      {lock && <>
        <h4>{words.lock}</h4><Reference value={lock} />
        <h4>{words.reason}</h4>
        <Rows items={reasons ?? []}>{(r, i) => <button key={i} aria-pressed={r === reasonRef} onClick={() => choose(r)}>
          {r.id} · {r.rev}{r.part && " / " + r.part}
        </button>}</Rows>
      </>}
      <p>{words.replacement}</p>
      <Fields definition={schema} parts={parts} change={change} />
      <button disabled={!parts.length || !id || (!!lock && !reasonRef)} onClick={submit}>{title} {id}</button>
    </div>}
  </>;
}

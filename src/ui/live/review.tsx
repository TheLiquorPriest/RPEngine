// 4.1.1 PLAN §§2B, 4. The newest indexed turn slice and a single
// selected ledger. Full detail remains on the turn's own page.
import { useSessionSnapshot } from "rp-harness/ui";
import type { RphSessionClient } from "rp-harness/client";
import { useEffect, useState } from "preact/hooks";
import type { TurnLedgerReply, TurnRow } from "../../shared/api";
import { actorLabel } from "../rph/actors";
import { useApp } from "../app";
import { replyOf } from "../client";
import { useUiSetting } from "../ui-settings";
import { counted, tokenWords, when, errorWords } from "../words";
import { statusWords, TURN_KIND_WORDS } from "./turn-words";

export function Ledger({ ledger, open }: { ledger: TurnLedgerReply; open(): void }) {
  return <section>
    <small>Turn review · {ledger.state}</small>
    <h2>{TURN_KIND_WORDS[ledger.message.kind]}</h2>
    <p>{ledger.message.text}</p>
    <div class="g-check"><strong>{ledger.message.workflow || "Turn"}</strong>
      <span>{counted(ledger.usage.calls, "call")} · {tokenWords(ledger.usage)}</span></div>
    {ledger.outline.beats.map(beat => <article><strong>Beat {beat.order}</strong><p>{beat.firstLine}</p></article>)}
    {ledger.trials.map(item => <article><strong>{item.name} · {item.status}</strong>
      {item.draws.map(draw => <p>{draw.what} · {draw.result}</p>)}</article>)}
    {ledger.parts.map(part => <article><strong>Part {part.order} · {part.releasedAt ? "Released" : "Draft"}</strong>
      <p>{part.writerWords || counted(part.length, "character")}</p></article>)}
    {ledger.owed.map(item => <p>{item.item} · {item.status}</p>)}
    <button onClick={open}>Open full turn</button>
  </section>;
}

/** The live company is separate from the immutable, selected ledger. */
export function CompanyReview({ session, names }: { session: RphSessionClient; names: ReadonlyMap<string, string> }) {
  const live = useSessionSnapshot(session);
  return <details>
    <summary>Current company · {counted(live.actors.length, "actor")} · {counted(Object.keys(live.taskGraph.tasks).length, "task")}</summary>
    {live.actors.map(actor => <p key={actor.id}>{actorLabel(actor.id, names, actor.name)}</p>)}
    <p>{counted(live.pendingApprovals.length + live.pendingQuestions.length, "pending decision")}</p>
  </details>;
}

export function Review({ chat, turn, revision }: { chat: string; turn?: string; revision: number }) {
  const { client, go } = useApp();
  const limit = useUiSetting("turnsAtATime");
  const [selected, select] = useState(turn);
  const [rows, set] = useState<TurnRow[]>();
  const [ledger, show] = useState<TurnLedgerReply>();
  const [problem, fail] = useState("");
  const [error, refuse] = useState("");
  const id = selected ?? rows?.[0]?.id;
  useEffect(() => {
    const owner = new AbortController();
    const { signal } = owner;
    void client.call("GET /api/v1/chats/:chat/turns", { chat }, { signal, query: { limit } })
      .then(replyOf).then(page => { if (!signal.aborted) { set(page.turns); fail(""); } })
      .catch(e => { if (!signal.aborted) fail(errorWords(e)); });
    return () => owner.abort();
  }, [client, chat, limit, revision]);
  useEffect(() => {
    if (!id) return;
    const owner = new AbortController();
    const { signal } = owner;
    refuse("");
    void client.call("GET /api/v1/chats/:chat/turns/:turn/ledger", { chat, turn: id }, { signal }).then(replyOf)
      .then(result => {
        if (result.chat !== chat || result.turn !== id) throw Error("That turn is no longer available.");
        if (!signal.aborted) show(result);
      }).catch(e => { if (!signal.aborted) refuse(errorWords(e)); });
    return () => owner.abort();
  }, [client, chat, id, revision]);
  const open = () => go({ page: "turns", chat, at: id ? [id] : [] });
  return <div class="g-columns">
    <div>{error && <p role="alert">{error} <button onClick={open}>Open turn</button></p>}
      {ledger && ledger.turn === id && <Ledger {...{ ledger, open }} />}</div>
    <section class="g-review">
      <small>Recent turns</small>
      {problem && <p role="alert">{problem}</p>}
      {rows?.map(row => <button key={row.id} aria-pressed={row.id === id} onClick={() => select(row.id)}>
        <strong>{TURN_KIND_WORDS[row.kind]} · {statusWords(row.kind, row.status).words}</strong>
        <p>{when(row.timings.received)}{!row.onPath && " · Alternate"}</p>
      </button>)}
      {rows?.length === 0 && <p>No turns yet.</p>}
      <button onClick={() => go({ page: "turns", chat })}>All turns</button>
    </section>
  </div>;
}

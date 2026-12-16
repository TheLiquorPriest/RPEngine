// §5.4. Display only evidence disclosed for this reader and attempt.
import { libraryWords as words } from "./library-words";
import { useState } from "preact/hooks";
import type { Ref } from "../../../shared/api";
import type { PaneCheck, PaneUse } from "../../../shared/panes";
import { replyOf } from "../../client";
import { Pages, Read, Reference, requireCurrent, Rows, When } from "./library-read";
import type { Reader } from "./library-routes";

function Evidence({ label, refs }: { label: string; refs?: Ref[] }) {
  return <div>{label}
    {refs?.length ? <Rows items={refs}>{(r, i) => <Reference key={i} value={r} />}</Rows>
      : refs ? words.none : words.unknown}
  </div>;
}

export function Check({ result: c }: { result: PaneCheck }) {
  return <div class="lib-row">
    <strong>{c.action} · {c.status}</strong>
    <span class="rpe-meta">{words.binding} {c.bindingRev} · <When at={c.checkedAt} /></span>
    <div>{words.owner} · {c.owner ?? words.unavailable}</div>
    <div>{words.repair} · {c.fixers.length ? c.fixers.join(", ") : words.noFixers}</div>
    {c.source && <Reference value={c.source} />}
    <Evidence label={words.expected} refs={c.expected} />
    <Evidence label={words.actual} refs={c.actual} />
    <Rows items={c.missing}>{(m, i) => <div key={i}>
      {m.field} · {m.code} · {m.remedy}
      {m.ref && <Reference value={m.ref} />}
    </div>}</Rows>
  </div>;
}

export function Requirement({ use }: { use: PaneUse }) {
  return <div>
    <strong>{use.id} · {use.definition}</strong>
    <div>{use.role} · {use.scope} · {use.fresh} · {use.require}</div>
    {use.window && <div>{words.window} · {use.window}</div>}
    {use.signer && <div>{words.signer} · {use.signer}</div>}
    {use.when && <div>{words.when} {use.when.field} {use.when.op} {JSON.stringify(use.when.value)}</div>}
    {use.before.length > 0 && <div>{words.before} · {use.before.join(", ")}</div>}
  </div>;
}

export function Bindings({ reader }: { reader: Reader }) {
  const [action, choose] = useState("");
  const { work, location } = reader;
  if (!work || work.attempt !== (location.attempt ?? location.generation) || (reader.frozen && !work.at)) return <p>{words.noWork}</p>;
  const { assignment, attempt, piece, at } = work;
  const query = { ...location, attempt, piece };
  return <>
    <h3>{assignment} · {attempt}{piece && " / " + piece}</h3>
    <Pages reader={reader} load={async (signal, cursor) => {
      const p = replyOf(await reader.call("GET /api/v1/work/:assignment/contracts", { assignment }, { query: { ...query, at, cursor }, signal }));
      requireCurrent((!at || p.bindingRev === at) && p.asOf === (p.bindingRev ?? "") && p.items.every(r =>
        r.work.assignment === assignment && r.work.attempt === attempt && r.work.piece === piece && r.rev === p.bindingRev));
      return p;
    }}>{p => {
      const bindingRev = p.bindingRev;
      if (!bindingRev) return <p>{words.noneBound}</p>;
      const actions = new Set(p.items.flatMap(r => r.state === "empty" ? [] : r.use.before));
      return <>
        <p>{words.binding} {bindingRev}</p>
        <Rows items={p.items}>{r => <div class="lib-row" key={r.id}>
          <strong>{r.state}</strong>
          <Reference value={r.workflow} /><code>{r.contractDigest}</code>
          {r.state === "empty" ? <Reference value={r.proof} /> : <Requirement use={r.use} />}
          {r.state === "bound" && <Reference value={r.artifact} />}
        </div>}</Rows>
        {!reader.frozen && <>
          <Rows items={[...actions]}>{key => <button key={key} aria-pressed={action === key} onClick={() => choose(key)}>{words.check} {key}</button>}</Rows>
          {actions.has(action) && <Read key={action} reader={reader} load={async signal => {
            const c = replyOf(await reader.call("GET /api/v1/work/:assignment/contracts/check", { assignment },
              { query: { ...query, bindingRev, action }, signal }));
            requireCurrent(c.action === action && c.bindingRev === bindingRev);
            return c;
          }}>{result => <Check result={result} />}</Read>}
        </>}
      </>;
    }}</Pages>
  </>;
}

import { useEffect, useRef, useState } from "preact/hooks";
import { Button, Disclosure } from "../../../frontend/components";
import { compareVersions, isChangeEntry, tagOf, type ChangeEntry, type NamedBuild } from "../../../shared/build-identity";
import { RpeError, type RpeClient } from "../../client";
import { buildWords as words } from "./build-words";
import type { Selection } from "./identity";

export interface HistoryReader {
  client: Pick<RpeClient, "call">;
  stale(): void;
}

interface Walk extends HistoryReader {
  slot: Selection;
  /** Stop before this version for an upgrade. Otherwise read just the running release. */
  after?: NamedBuild;
  /** Earlier releases are mounted only on opening the disclosure. */
  earlier?: { cursor: string; previous: ChangeEntry };
}

function Entries(props: { entries: ChangeEntry[]; only?: "cautions" | "changes" }) {
  return <>{props.entries.map(entry => {
    const sections = entry.sections.filter(part => !props.only || (part.kind === "upgrade") === (props.only === "cautions"));
    if (!sections.length) return null;
    return (
      <article key={tagOf(entry)} class="rpe-notes">
        <strong>{entry.build} · {entry.version} · {entry.type}</strong>
        <div class="rpe-meta">{entry.date}</div>
        {sections.map(part => (
          <div class="rpe-note-body" data-kind={part.kind}>
            {part.kind !== "text" && <strong>{words.sections[part.kind]}</strong>}
            <p class="rpe-line" dir="auto">{part.text}</p>
          </div>
        ))}
      </article>
    );
  })}</>;
}

/** Keyed by the exact selection and running version. A press continues a bounded walk,
 * never a request for all releases. Discard the whole walk when the server loses its place. */
export function History(props: Walk) {
  const { client, slot, after, earlier } = props;
  const [batch, setBatch] = useState(0);
  const seen = useRef(new Set<string>());
  const [page, setPage] = useState<{ entries: ChangeEntry[]; next: string | null; busy: boolean; failed: boolean }>({
    entries: [], next: earlier?.cursor ?? null, busy: true, failed: false,
  });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const entries = [...page.entries];
      let cursor = page.next;
      let previous = entries.at(-1) ?? earlier?.previous;
      for (let i = 0; i < (after ? 5 : 1); ++i) {
        if (cursor) seen.current.add(cursor);
        const result = await client.call("GET /api/v1/status/changelog", {}, {
          query: { build: slot.key, ...(cursor ? { cursor } : {}) }, signal,
        });
        if (signal.aborted) return;
        const entry = result?.items?.[0];
        if (!Array.isArray(result?.items) || result.items.length !== 1 || !isChangeEntry(entry) ||
          (previous ? compareVersions(entry, previous) !== -1 : compareVersions(entry, slot.identity) !== 0 || entry.build !== slot.identity.build) ||
          (result.next !== null && (typeof result.next !== "string" || !result.next.trim() || seen.current.has(result.next)))) {
          throw new Error(words.unavailable);
        }
        if (after && compareVersions(entry, after) !== 1) {
          cursor = null;
          break;
        }
        entries.push(entry);
        previous = entry;
        cursor = result.next;
        if (!cursor) break;
      }
      setPage({ entries, next: cursor, busy: false, failed: false });
    }
    read().catch((error: unknown) => {
      if (signal.aborted) return;
      setPage({ entries: [], next: null, busy: false, failed: true });
      if (error instanceof RpeError && (error.status === 400 || error.status === 404)) props.stale();
    });
    return () => controller.abort();
  }, [batch]);
  const { entries, next, busy, failed } = page;
  const current = !after && !earlier;
  const [first] = entries;
  if (failed) return <p class="rpe-line" role="status">{words.unavailable}</p>;
  return (
    <div class="lre-stack" data-notes={after ? "upgrade" : current ? "running" : "earlier"}>
      {after ? (
        <>
          {entries.some(e => e.sections.some(s => s.kind === "upgrade")) && <div class="rpe-cautions">
            <strong>{words.cautions}</strong>
            <Entries entries={entries} only="cautions" />
          </div>}
          {next && <p class="rpe-line" role="status">{words.partial}</p>}
          {entries.some(e => e.sections.some(s => s.kind !== "upgrade")) && <strong>{words.changes}</strong>}
          <Entries entries={entries} only="changes" />
        </>
      ) : (
        <>
          {current && <strong>{words.current}</strong>}
          <Entries entries={entries} />
        </>
      )}
      {busy && <p class="rpe-meta" role="status">{words.loading}</p>}
      {next && (current && first ? (
        <Disclosure summary={words.earlier}>
          <History {...props} earlier={{ cursor: next, previous: first }} />
        </Disclosure>
      ) : (
        <Button busy={busy} onClick={() => {
          setPage({ ...page, busy: true });
          setBatch(batch + 1);
        }}>{words.more}</Button>
      ))}
    </div>
  );
}

// §5.5. Draft activity, actual output, release and observations of the
// destination are independent. The existing ReplyBox owns output formatting.
import { libraryWords as words } from "./library-words";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { ReplyBox, replyPartWords } from "../../trace-view";
import { useUiSetting } from "../../ui-settings";
import type { WindowPanes } from "./fold";
import { Reference, Rows, When } from "./library-read";
import type { Reader } from "./library-routes";

function TextPages({ text, draw }: { text: string; draw?(part: string): ComponentChildren }) {
  const size = useUiSetting("filePieceBytes");
  const [start, move] = useState(0);
  const from = start > text.length ? 0 : start;
  let end = Math.min(text.length, from + size);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++;
  const part = text.slice(from, end);
  return <>
    {draw ? draw(part) : <pre class="rpe-pre prose">{part}</pre>}
    <div class="lib-actions">
      {from > 0 && <button onClick={() => move(0)}>{words.start}</button>}
      {end < text.length && <button onClick={() => move(end)}>{words.more}</button>}
    </div>
  </>;
}

export function ReplyPanel({ reader, panes, draft }: { reader: Reader; panes: WindowPanes; draft(): void }) {
  const { run } = panes;
  const [released, inspect] = useState<number>();
  const [observation, view] = useState<string>();
  const lines = useUiSetting("boardStreamLines");
  const limit = useUiSetting("briefChars");
  const saved = reader.saved?.filter(s => s.ref.space === reader.location.space);
  const parts = panes.ordered.flatMap(({ event, seq, at }) => event.kind === "part_released" ? [{ event, seq, at }] : []);
  return <>
    <h3>{words.reply}</h3>
    {run ? <>
      {run.reply.held.length > 0 && <p role="status">{words.streamGap}</p>}
      <TextPages text={run.reply.text} draw={text => <ReplyBox run={{ ...run, reply: { ...run.reply, text,
        progress: run.reply.progress.slice(-lines).map(s => s.length > limit ? s.slice(0, limit).toWellFormed() + "…" : s),
      } }} />} />
      {run.released ? <p>{words.released} · {run.released.by.key ?? run.released.by.id} · {run.released.form} · {run.released.length} {words.characters}</p>
        : <p class="rpe-meta">{words.noRelease}</p>}
      <Rows items={parts}>{({ event, seq, at }) => <div class="lib-row" key={seq}>
        <button aria-expanded={seq === released} onClick={() => inspect(seq === released ? undefined : seq)}>
          {words.partReleased} {event.order} · {event.part}
        </button>
        <span class="rpe-meta">{event.by && (event.by.key ?? event.by.id) + " · "}<When at={at} /></span>
        {seq === released && <TextPages text={event.text} />}
      </div>}</Rows>
      <h4>{words.draft}</h4>
      {!run.parts.length && <p class="rpe-meta">{words.noDraft}</p>}
      <Rows items={run.parts}>{({ event, at }, i) => <div class="lib-row" key={i}>
        {replyPartWords(event)}<span class="rpe-meta">{event.by.key ?? event.by.id} · <When at={at} /></span>
      </div>}</Rows>
      <Rows items={run.windows.get("reply") ?? []}>{({ event, seq, at }) => event.version !== undefined &&
        <div class="lib-row" key={seq}>{event.part} · v{event.version} · {event.op}<When at={at} /></div>}</Rows>
      {panes.names.includes("reply") && !reader.frozen && <button onClick={draft}>{words.inspect}</button>}
    </> : <p>{words.noOutput}</p>}
    <h4>{words.message}</h4>
    {saved?.length ? <Rows items={saved}>{s => {
      const key = JSON.stringify([s.kind, s.ref, s.at]);
      return <div class="lib-row" key={key}>
        <strong>{s.kind === "saved" ? words.saved : words.corrected}</strong><When at={s.at} />
        <Reference value={s.ref} />
        {s.text !== undefined && <>
          <button aria-expanded={observation === key} onClick={() => view(observation === key ? undefined : key)}>{words.read} {s.ref.rev}</button>
          {observation === key && <TextPages text={s.text} />}
        </>}
      </div>;
    }}</Rows> : <p class="rpe-meta">{words.unverified}</p>}
  </>;
}

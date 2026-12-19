// The web shell's first page: the chats RPE plays, the most recently played first, and the user's jobs
// of every chat, with Cancel. In Lumiverse's drawer the chat is the one Lumiverse shows, so this page is
// the web shell's alone.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ChatRow } from "../../shared/api";
import { replyOf } from "../client";
import { useApp } from "../app";
import { Badge, Banner, Button, Empty, PageHeader } from "../../frontend/components";
import { errorWords, when } from "../words";
import { type JobsReader, type JobsShown, JobsView, NO_JOBS, readJobs } from "./jobs";
import type { PageEntry } from "../page-entry";

export interface ChatsViewProps {
  current?: string | null;
  counts?: boolean;
  chats: readonly ChatRow[] | null;
  problem: string | null;
  onOpen(chat: string): void;
  /** The chat's panels, on the Play page: offered beside every chat the list does not say has no world (Play says so of one that has none). */
  onPlay(chat: string): void;
  onRead(): void;
  /** The user's jobs of every chat, with Cancel. */
  jobs?: { shown: JobsShown; onCancel(job: string): void };
}

export function ChatsView(props: ChatsViewProps) {
  return (
    <div class="lre-stack rpe-page" data-page="chats">
      <PageHeader title="Chats" subtitle="The chats RPE plays. Pick one to watch its turns." />
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The chats could not be read" actions={<Button onClick={props.onRead}>Try again</Button>}>
          <span>{props.problem}</span>
        </Banner>
      )}
      {props.chats === null ? (
        props.problem === null ? <p class="lre-muted rpe-line">Reading the chats…</p> : null
      ) : props.chats.length === 0 ? (
        <Empty icon="message" title="No chats yet">
          <span>A chat shows here once RPE plays a reply in it.</span>
        </Empty>
      ) : (
        <div class="lre-section flush">
          <ul class="lre-section-body lre-rowlist">
            {props.chats.map((chat) => (
              <li key={chat.id} class="lre-listrow rpe-chat-row" aria-current={props.current === chat.id || undefined}>
                <span class="lre-listrow-text">
                  <span class="lre-listrow-title">{chat.name} {props.current === chat.id && <Badge tone="accent">Current</Badge>}
                    {chat.running && <Badge tone="accent">Running</Badge>}</span>
                  <span class="lre-listrow-sub">{chat.lastTurnAt === null ? "Imported, not played on RPE yet" : <>
                    {props.counts && <PathCount key={chat.lastTurnAt} chat={chat.id} />}Last activity {when(chat.lastTurnAt)}
                  </>}</span>
                </span>
                <button type="button" class="lre-btn" onClick={() => props.onOpen(chat.id)} data-chat={chat.id}>Open</button>
                {chat.world && <Button size="sm" variant="primary" title={`Play ${chat.name}`} onClick={() => props.onPlay(chat.id)}>Play</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {props.jobs === undefined ? null : <JobsView shown={props.jobs.shown} everyChat onCancel={props.jobs.onCancel} />}
    </div>
  );
}

// ChatRow omits the path length. Read only the visible, played rows and
// discard in-flight reads on scroll. The overview's n excludes other swipes.
function PathCount({ chat }: { chat: string }) {
  const { client } = useApp();
  const ref = useRef<HTMLSpanElement>(null);
  const [count, set] = useState<number>();
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver !== "function") return;
    let request: AbortController | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) { request?.abort(); request = undefined; return; }
      if (request) return;
      request = new AbortController();
      const { signal } = request;
      void client.call("GET /api/v1/chats/:chat/state/overview", { chat }, { query: { tokens: 0 }, signal, singleAttempt: true }).then(replyOf)
        .then(({ n }) => { if (!signal.aborted) { set(n); observer.disconnect(); } })
        .catch(() => { if (!signal.aborted) observer.disconnect(); });
    });
    observer.observe(ref.current);
    return () => { observer.disconnect(); request?.abort(); };
  }, [chat, client]);
  return <span ref={ref}>{count !== undefined && `${count} turn${count === 1 ? "" : "s"} on path · `}</span>;
}

export function ChatsPage({ current }: { current?: string | null }) {
  const app = useApp();
  const [state, setState] = useState<{ chats: ChatRow[] | null; problem: string | null; reads: number }>({ chats: null, problem: null, reads: 0 });
  useEffect(() => {
    let alive = true;
    app.client.call("GET /api/v1/chats", {}).then(
      (list) => {
        if (alive) setState((s) => ({ ...s, chats: list.chats, problem: null }));
      },
      (error: unknown) => {
        if (alive) setState((s) => ({ ...s, problem: errorWords(error) }));
      },
    );
    return () => {
      alive = false;
    };
  }, [state.reads]);
  const [jobs, setJobs] = useState<JobsShown>(NO_JOBS);
  const jobsReader = useRef<JobsReader | null>(null);
  useEffect(() => {
    // Read when the page opens, again on Try again, and after a Cancel.
    const reading = readJobs(app.client, null, setJobs);
    jobsReader.current = reading;
    return () => reading.stop();
  }, [state.reads]);
  return (
    <ChatsView
      current={current} counts chats={state.chats}
      problem={state.problem}
      onOpen={(chat) => app.go({ page: "live", chat })}
      onPlay={(chat) => app.go({ page: "play", chat })}
      onRead={() => setState((s) => ({ ...s, reads: s.reads + 1 }))}
      jobs={{ shown: jobs, onCancel: (job) => jobsReader.current?.cancel(job) }}
    />
  );
}

export const entry: PageEntry = { id: "chats", title: "Chats", icon: "message", shells: ["web", "drawer"], needsChat: false, often: true, order: 10, render: route => <ChatsPage current={route.chat} /> };

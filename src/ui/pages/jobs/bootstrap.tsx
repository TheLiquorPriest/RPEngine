// The bootstrap on the Jobs page (plan §12, §14 Jobs; PlanPages-35): the chat's bootstrap for any chat, the one open or any he picks: the six facts of
// "done enough", the start with his own token limit, the jobs of the chat and the question of one that waits for his word, all of `bootstrap.tsx`'s own
// parts; a bootstrap job marked as one in the jobs' list with its limit and its brief folded under the skill's name, not printed whole; and, on a bootstrap
// job that asks at its limit, the same question with the six facts as they stand now. Nothing polls: the parts read again when the chat's live view says
// a run or its state changed.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ChatsReply, JobView } from "../../../shared/api";
import { useApp } from "../../app";
import { Section } from "../../../frontend/components";
import { useCatalogRevision, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { useJobRead } from "./requests";
import { type AnswerWord, type BootstrapReader, type BootstrapShown, BootstrapView, NO_BOOTSTRAP, QuestionView, readBootstrap } from "../bootstrap";

/** The bootstrap of one chat: read, started, answered and read again on the live view's word. */
function ChatBootstrap(props: { chat: string }) {
  const app = useApp();
  const { chat } = props;
  const [shown, setShown] = useState<BootstrapShown>(NO_BOOTSTRAP);
  const reader = useRef<BootstrapReader | null>(null);
  const daemon = useRpeDaemon(app.client);
  const revision = useCatalogRevision(daemon.catalog, "job", chat);
  const previous = useRef(revision);
  useEffect(() => {
    setShown(NO_BOOTSTRAP);
    const reading = readBootstrap(app.client, chat, setShown);
    reader.current = reading;
    previous.current = revision;
    return () => {
      reading.stop();
      reader.current = null;
    };
  }, [chat]);
  useEffect(() => {
    if (revision && previous.current && previous.current !== revision) reader.current?.refresh();
    previous.current = revision;
  }, [revision]);
  return <BootstrapView shown={shown} onStart={(choice) => reader.current?.start(choice)} onAnswer={(job, word) => reader.current?.answer(job, word)} onOlder={() => reader.current?.older()} />;
}

/** The bootstrap of the chat open, or of any chat he picks. */
export function BootstrapPart(props: { chat: string | null; chats?: ChatsReply | null; problem?: string | null }) {
  const { client } = useApp();
  // Jobs owns the list even while it is loading (null). Only the standalone route omits it.
  const own = useJobRead(props.chats === undefined ? signal => client.call("GET /api/v1/chats", {}, { signal, singleAttempt: true }) : null, []);
  const { chats = own.value, problem = own.problem } = props;
  const [picked, setPicked] = useState<string | null>(null);
  const chat = picked ?? props.chat;
  return (
    <Section id="bootstrap-chat" title="Bootstrap, for a chat">
      <label class="lre-field">
        <span class="label">The chat</span>
        <select class="lre-input" value={chat ?? ""} onChange={(e) => setPicked((e.currentTarget as HTMLSelectElement).value || null)}>
          <option value="">choose a chat</option>
          {(chats?.chats ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name === "" ? c.id : c.name}
            </option>
          ))}
        </select>
      </label>
      {problem === null ? null : <p class="rpe-line">{problem}</p>}
      {chat === null ? <p class="lre-muted rpe-line">Pick a chat to see how far its record stands and to start a bootstrap job for it.</p> : <ChatBootstrap key={chat} chat={chat} />}
    </Section>
  );
}

/** The question of a bootstrap job that asks at its limit, with what it spent and the six facts as they stand now, and his answer. */
export function BootstrapAsk(props: { chat: string; job: JobView; stamp: number; busy: boolean; onAnswer(go: "on" | "end", askAt?: number): void }) {
  const app = useApp();
  const { chat, job } = props;
  const answer = useJobRead(signal => app.client.call("GET /api/v1/chats/:chat/bootstrap", { chat }, { signal, singleAttempt: true }), [chat, job.id, job.state, props.stamp]);
  const question = answer.value?.questions.find(q => q.job === job.id && q.at === job.asks?.at && q.tokens === job.asks.tokens);
  const answered = (word: AnswerWord): void => {
    if (props.busy || !question) return;
    props.onAnswer(word.go, word.go === "on" ? question.tokens + (word.more ?? question.more) : undefined);
  };
  if (answer.problem !== null) return <p class="rpe-line" data-problem>{answer.problem}</p>;
  if (!question) return answer.loading ? <p class="lre-muted rpe-line">Reading its question…</p> : null;
  return (
    <div class="lre-stack" data-bootstrap-ask>
      <QuestionView question={question} chat={chat} busy={props.busy} onAnswer={answered} />
    </div>
  );
}

// Build 5 §5.3. A thread at rest may have no activity snapshot at all.
import { expect, test } from "bun:test";
import { emptyWork } from "../../src/shared/talk-work";
import type { ThreadShown } from "../../src/ui/pages/assistant/desk";
import { NO_TAIL } from "../../src/ui/pages/assistant/model";
import { AssistantView } from "../../src/ui/pages/assistant/view";
import { expand, textOf } from "./vnodes";

test("only a running thread reports missing activity and settled helpers keep their results", () => {
  const list = { items: [], next: null, loading: false, problem: null };
  const thread: ThreadShown = {
    talk: { id: "one", generation: "g", chat: null, run: null, agent: "assistant", state: "open", opened: 1, last: 2, first: "A harbour" },
    before: null, entries: [], problem: null, loading: false, tail: NO_TAIL, work: emptyWork(null), clockOffset: 0,
    workProblem: "unknown", undone: {}, busy: [], said: null,
  };
  const noop = () => {};
  const view = (wide: boolean) => textOf(expand(<AssistantView wide={wide} starting={false} draft="" inChat={false} offline={null}
    shown={{ thread, open: "one", chat: null, lists: { chat: list, none: list }, unavailable: null, sending: false, sendProblem: null }}
    enterMode="device" touch enterProblem={null} drafting={false} whileBusy={null} behind={false} onDraft={noop} onInChat={noop}
    onOpen={noop} onStart={noop} onSend={noop} onMore={noop} onEarlier={noop} onStop={noop} onClose={noop} onUndo={noop}
    onAnswer={noop} onEnterMode={noop} onDrafting={noop} onLatest={noop} />));
  for (const wide of [false, true]) {
    thread.talk.run = null;
    thread.work = emptyWork(null);
    expect(view(wide)).not.toContain("Work ·");
    thread.talk.run = "run";
    expect(view(wide)).toContain("Work · Current activity unknown.");
    thread.talk.run = null;
    thread.work = { ...emptyWork("run"), generation: "g", ended: true, agents: [{
      id: "reader", stint: "one", name: "Reader", parent: { run: "run", agent: "assistant", call: "read" },
      status: "done", model: null, tools: [], summary: null, partial: null, result: "Found it", failure: null,
    }] };
    expect(view(wide)).toContain("Work · 1 helper · 1 done");
  }
});

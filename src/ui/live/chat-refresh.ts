// PLAN §2B. Share chat invalidations with record pages.
import type { LiveEvent } from "../../shared/api";
import { isRecord } from "../../shared/json";
import type { RpeClient } from "../client";

/** Whether a live event is a run of its turn beginning or ending, or a job of the chat changing (one held for his word among them). */
function turning(event: LiveEvent): boolean {
  if (event.kind !== "trace" || !isRecord(event.data) || !isRecord(event.data.event)) return false;
  return event.data.event.kind === "run_started" || event.data.event.kind === "run_ended" || event.data.event.kind === "job";
}

/**
 * Calls `onChange` each time what a page shows of a chat beside its turns may have changed: a run of it
 * began or ended, the chat's state changed, or the page is told to read afresh (following began, or
 * events were lost on the way). The Cast, Story and Turns pages read again then; nothing polls.
 */
export function onChatChange(client: Pick<RpeClient, "follow">, chat: string, onChange: () => void, startOnAttach = false): () => void {
  let needsRead = startOnAttach;
  const refresh = () => {
    needsRead = false;
    onChange();
  };
  return client.follow(chat, {
    retain: true,
    suspended() { needsRead = true; },
    attached() { if (needsRead) refresh(); },
    events(events, missed) {
      if (missed !== null || events.some((event) => event.kind === "state" || turning(event))) refresh();
    },
    reset: refresh,
    refused: () => undefined,
  });
}

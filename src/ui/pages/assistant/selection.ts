// Only one owner page is retained. The message key, revision coordinates
// and sealed continuation belong to the desk, never to the draft or route.
import type { ApiRoutes } from "../../../shared/api";
import type { AssistantShown, DeskClient } from "./desk";
import { sameThread } from "./proof";

const list = "GET /api/v1/chats/:chat/evidence";
const impact = "GET /api/v1/chats/:chat/evidence/:id/impact";
type Catalog = ApiRoutes[typeof list]["reply"];
type RecordType = Extract<Catalog["items"][number]["type"], "input" | "release" | "saved">;
type Item = ApiRoutes[typeof impact]["reply"]["items"][number];
type Link = Item["edges"][number];
type Source = Pick<Catalog["items"][number], "id" | "rev">;
export type RecordAction = "open" | "cancel" | "attach" | "next" | RecordType;
export type Selection =
  | { kind: "loading" | "checking" }
  | { kind: "problem"; reason: "changed" | "unavailable" | "uncertain" }
  | { kind: "choices"; types: RecordType[] }
  | { kind: "attached"; type: RecordType }
  | { kind: "preview"; type: RecordType; focus: Item["focus"]["type"]; missing: boolean;
      links: (Pick<Link, "direction" | "relation" | "strength" | "category"> & Omit<Link["related"], "ref">)[];
      active: number; owed: number; unknown: boolean; truncated: boolean; uncertain: boolean; more: boolean };

export function canSelect(s: AssistantShown) {
  const t = s.thread;
  return !!t && !s.history && !s.sending && !t.recent && !t.loading && !t.problem && t.stale === false &&
    !!s.chat && t.talk.chat === s.chat && s.open === t.talk.id && t.talk.state === "open" &&
    t.talk.run === null && !t.talk.stoppable && !t.busy.length && !t.displaced &&
    !!t.pageGeneration && !!t.asOf && !!t.talk.generation && !!t.talk.rev && !!t.talk.epoch &&
    // The signed head owns the idle state. A partial work projection
    // after a finished tool call cannot establish a current run.
    !t.tail.content && (t.work.ended || !t.work.run && t.entries.at(-1)?.kind === "agent");
}

const supported = (type: Item["source"]["type"]): type is RecordType =>
  type === "input" || type === "release" || type === "saved";

export function recordPicker(client: DeskClient, state: () => AssistantShown,
  show: (value?: Selection) => void, rows: () => number) {
  let catalog: Catalog | undefined;
  let next: string | null = null;
  let request: AbortController | undefined;

  function clear() {
    request?.abort();
    request = undefined;
    catalog = undefined;
    next = null;
  }
  function invalidate() {
    const current = state().selection;
    if (!current || current.kind === "problem") return;
    clear();
    show({ kind: "problem", reason: "changed" });
  }
  async function read(action: Exclude<RecordAction, "cancel" | "attach">, before?: Selection) {
    const { chat } = state();
    if (!chat || request || !canSelect(state())) return;
    const mine = request = new AbortController();
    const options = { signal: mine.signal, singleAttempt: true };
    show({ kind: "loading" });
    try {
      if (action === "open") {
        const page = await client.call(list, { chat }, options);
        if (mine !== request) return;
        if (!page.message || !page.items.length || page.items.length > 3) throw Error();
        const types = page.items.map(item => item.type).filter(supported);
        if (types.length !== page.items.length || new Set(types).size !== types.length ||
            page.items.some(item => !item.id || !item.rev)) throw Error();
        catalog = page;
        show({ kind: "choices", types });
        return;
      }
      const type = action === "next" ? before?.kind === "preview" && before.type : action;
      const chosen = catalog?.items.find(item => item.type === type);
      if (!type || !chosen || action === "next" && !next) throw Error();
      const page = await client.call(impact, { chat, id: chosen.id }, {
        ...options, query: { rev: chosen.rev, ...(next && { cursor: next }) },
      });
      if (mine !== request) return;
      const item = page.items[0];
      if (!item || page.items.length !== 1 || item.source.unavailable || item.source.type !== type ||
          item.source.ref.id !== chosen.id || item.source.ref.rev !== chosen.rev ||
          (page.next !== null && (!page.next || page.next === next))) throw Error();
      next = page.next;
      show({ kind: "preview", type, focus: item.focus.type, missing: item.focus.unavailable,
        links: item.edges.slice(0, rows()).map(({ direction, relation, strength, category, related }) =>
          ({ direction, relation, strength, category, type: related.type, unavailable: related.unavailable })),
        active: item.active.length, owed: item.owed.length,
        unknown: item.coverageUnknown || [item.active, item.owed].some(group => group.length > rows() ||
          group.some(w => !w.delivery || w.delivery.status === "unknown" || w.delivery.form !== "whole")),
        truncated: item.truncated || item.edges.length > rows(), uncertain: item.uncertain, more: next !== null });
    } catch {
      if (mine !== request) return;
      clear();
      show({ kind: "problem", reason: "unavailable" });
    } finally {
      if (mine === request) request = undefined;
    }
  }
  return {
    clear, invalidate,
    // Even a reused thread identifier must have the same signed detail.
    reconcile(after: AssistantShown): AssistantShown {
      const a = state().thread, b = after.thread;
      if (after.selection && (!b || after.open !== state().open)) {
        clear();
        return { ...after, selection: undefined };
      }
      if (!after.selection || after.selection.kind === "problem" || a && b && canSelect(after) &&
          sameThread(a.talk, b.talk) && a.talk.rev === b.talk.rev && a.talk.epoch === b.talk.epoch &&
          a.talk.generation === b.talk.generation && a.pageGeneration === b.pageGeneration && a.asOf === b.asOf) return after;
      clear();
      return { ...after, selection: { kind: "problem", reason: "changed" } };
    },
    act(action: RecordAction, before?: Selection) {
      if (before !== state().selection) return;
      if (action === "cancel") {
        clear();
        show();
      } else if (action === "attach") {
        if (before?.kind === "preview" && canSelect(state())) {
          next = null;
          show({ kind: "attached", type: before.type });
        }
      } else if (action === "open" ? !before : action === "next" ? before?.kind === "preview" && before.more
        : before?.kind === "choices" && before.types.includes(action)) void read(action, before);
    },
    // Recheck the observed message and revision at Send. Owner access
    // cannot establish whether the separate Assistant read is allowed.
    async check(before: Selection, post: (source: Source) => void) {
      const { chat, selection } = state();
      if (!chat || request || before !== selection || before.kind !== "attached" || !canSelect(state())) return;
      const chosen = catalog?.items.find(item => item.type === before.type);
      if (!chosen) return invalidate();
      const mine = request = new AbortController();
      show({ kind: "checking" });
      try {
        const fresh = await client.call(list, { chat }, { signal: mine.signal, singleAttempt: true });
        if (mine !== request) return;
        if (fresh.items.length > 3) return invalidate();
        const matches = fresh.items.filter(item => item.type === chosen.type);
        if (fresh.message !== catalog?.message || matches.length !== 1 ||
            matches[0].id !== chosen.id || matches[0].rev !== chosen.rev) return invalidate();
      } catch {
        if (mine !== request) return;
        clear();
        show({ kind: "problem", reason: "unavailable" });
        return;
      }
      clear();
      post({ id: chosen.id, rev: chosen.rev });
    },
  };
}

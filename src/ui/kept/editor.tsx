// The GM's editor over a kept App, which the World page's things browser (`things.tsx`) and the GM page's sections (`gm/mount.tsx`)
// both send through (plan §14 l.1539; PlanChatUI-P6, -P7): the GM view's parts a view reads, loaded as the World page loaded them
// (`useGmParts`) and again when the chat moves on; every change his own edit through the taps route, sent in edits of at most
// `engine.maxEditOps` operations each, with one Undo for all of them; after one applies, a notice says what it did with that Undo.
// The bounds its controls hold to are RPE's settings, read when the view mounts (`mountKept`), which also makes the kept App the view
// runs over and takes it away with all it started.

import type { ComponentChildren, VNode } from "preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { AppContext as TodayContext, useApp as useToday } from "../../frontend/app";
import { chunks } from "../../frontend/batch";
import { Toasts, useBusy } from "../../frontend/components";
import { setCurrency } from "../../frontend/format";
import { type BulkEditor, editNotice, type EditNotice, noticeStands, sendEdits } from "../../frontend/gm/editor";
import { EditNoticeBar } from "../../frontend/gm/ui";
import { gmReloadKey, type GmPartsPage, useGmParts } from "../../frontend/gm/use-gm-parts";
import type { GmSectionProps } from "../../frontend/registry";
import { editRequest } from "../../frontend/requests";
import type { EditOp } from "../../shared/edit-ops";
import type { GmReadPart } from "../../shared/gm-parts";
import { DEFAULT_CURRENCY } from "../../shared/world";
import type { RpeClient } from "../client";
import { createStore, useSelect } from "../store";
import { keptApp } from "./app";
import { CATALOG } from "./catalog";
import type { PlayMount } from "./play/mount";
import { usePlayStyle } from "./play/styles";

export type Limits = BulkEditor["limits"];

/** Give a section its own GM view without reading the editor's lazy limits while settings load. */
export function withEditorGm(editor: BulkEditor, gm: BulkEditor["gm"]): BulkEditor {
  return Object.create(editor, { gm: { value: gm, enumerable: true } });
}

/** The bounds as RPE's settings give them for the chat: one edit's operations, one move's things, and the fewest a Tidy up run shows. */
export async function limitsOf(client: Pick<RpeClient, "call">, chat: string): Promise<Limits> {
  const read = await client.call("GET /api/v1/settings/values", {}, {
    query: { chat, under: "engine.maxEditOps,taps.maxThingsPerFix,things.maxTidyFindings", meta: true },
  });
  const whole = (key: string): number => {
    const value = read.values[key];
    if (typeof value !== "number") throw new Error(`RPE gave no value for ${key}.`);
    return value;
  };
  const takes = read.meta?.["things.maxTidyFindings"]?.takes;
  const least = (takes !== undefined && "least" in takes ? takes.least : undefined) ?? 1;
  return { editOps: whole("engine.maxEditOps"), thingsMost: whole("taps.maxThingsPerFix"), tidyRunLeast: least };
}

/** What a view gets of the editor: the editor once the parts it reads have landed (null before), what a pack's GM tab gets of the same, the notice with its Undo, and the parts as kept. */
export interface KeptEditor {
  editor: BulkEditor | null;
  /** A pack's GM view's props over the same editor (`GmHub`'s controls, an organization's GM tabs); null while `editor` is. */
  gm: GmSectionProps | null;
  /** The notice of the last edit, with its Undo, while it still reaches all it made; null for none. */
  notice: VNode | null;
  page: GmPartsPage;
}

/**
 * The editor over the kept App for `chat`, reading `parts` of the GM view (`edits` always, which the notice reads). While the view is
 * `looking` into another reality than the scene's, it stands busy, so no control that changes anything is offered.
 */
export function useKeptEditor(chat: string, limits: Limits | null, parts: readonly GmReadPart[], looking = false): KeptEditor {
  const app = useToday();
  const view = useSelect(app.sync, (s) => s.view);
  const changes = useSelect(app.sync, s => s.stateChanges ?? 0);
  const [notice, setNotice] = useState<EditNotice | null>(null);
  const [sending, run] = useBusy();
  // Busy while an edit is sent, and all the while the view looks into another reality: the GM's controls offer nothing while busy.
  const busy = sending || looking;
  const read = parts.includes("edits") ? parts : [...parts, "edits" as const];
  const page = useGmParts(app, chat, true, read, view === null ? "" : (view.gmKey ?? `${changes}:${gmReloadKey(view)}`), view?.status ?? "idle");
  // A paged picker may not contain the player. Its place, party and controls still
  // need to work no matter which page is open.
  const pov = !parts.includes("roster") && parts.includes("places") ? view?.hud?.fixes.place?.entity : undefined;
  useEffect(() => pov ? page.need({ entities: [pov] }) : undefined, [chat, pov]);
  if (page.gm === null) return { editor: null, gm: null, notice: null, page };
  const commit = (sendAll: (send: (ops: EditOp[]) => Promise<boolean>) => Promise<{ applied: number; of: number }>, done?: (count: number) => string) => {
    if (!limits) {
      app.toast("The chat’s edit settings are still loading. Try again when they arrive.");
      return Promise.resolve({ applied: 0, of: 0 });
    }
    const { promise, resolve } = Promise.withResolvers<{ applied: number; of: number }>();
    run(async () => {
      const sent = await sendEdits(sendAll, (ops) => app.request(editRequest(chat, ops)));
      if (sent.applied > 0) {
        const loaded = await page.load();
        if (sent.undo.length > 0) setNotice(editNotice(sent.undo, loaded?.edits ?? [], done?.(sent.count)));
      }
      resolve({ applied: sent.applied, of: sent.of });
    });
    return promise;
  };
  function bounds(): Limits {
    if (!limits) throw Error("Waiting for the chat’s edit settings.");
    return limits;
  }
  const sendAll = (ops: readonly EditOp[]) => async (send: (ops: EditOp[]) => Promise<boolean>) => {
    const all = chunks(ops, bounds().editOps);
    let applied = 0;
    for (const chunk of all) {
      if (!(await send(chunk))) break;
      applied++;
    }
    return { applied, of: all.length };
  };
  const undo = (edits: readonly string[]) =>
    run(async () => {
      for (const chip of edits) if (!(await app.request({ type: "lre.chip", chatId: chat, chip, choice: "undo" }))) break;
      setNotice(null);
      await page.load();
    });
  const editor: BulkEditor = {
    gm: page.gm,
    currency: view?.currency ?? DEFAULT_CURRENCY,
    busy: busy || !limits,
    looking,
    reloadKey: page.reloadKey,
    need: page.need,
    get limits() { return bounds(); },
    edit: (ops, done) => commit(sendAll(ops), done === undefined ? undefined : () => done).then((outcome) => outcome.applied > 0),
    editAll: (ops, done) => commit(sendAll(ops), done),
  };
  const gm: GmSectionProps = {
    chatId: chat,
    gm: editor.gm,
    currency: editor.currency,
    reloadKey: editor.reloadKey,
    busy,
    edit: (ops) => editor.edit(ops),
    reload: async () => {
      await page.load();
    },
    changed: async (text, result) => {
      await page.load();
      if (result.undo !== undefined && result.undo !== null) setNotice({ text, undo: [result.undo] });
      else if (result.pending === true) app.toast(text);
    },
    send: app.send,
    need: page.need,
  };
  const shown = notice !== null && noticeStands(notice, page.gm) ? notice : null;
  return { editor, gm, notice: shown ? <EditNoticeBar notice={shown} busy={busy} onUndo={() => undo(shown.undo)} onDismiss={() => setNotice(null)} /> : null, page };
}

/** What a view over the editor is given to mount: what the Play view is, and the reality its App shows (`KeptDeps.reality`), where it names one. */
export type KeptEditorMount = PlayMount & { reality?: string | null };

/** Start the selected section and its limits together. Only edits need limits. */
export function mountKept(root: HTMLElement, mount: KeptEditorMount, failed: string, view: (limits: Limits | null) => ComponentChildren): () => void {
  let live = true;
  const removeStyle = usePlayStyle(mount.host);
  const owned = mount.shared ? undefined : keptApp({ ...mount, chat: createStore<string | null>(mount.chat), mode: "play", catalog: CATALOG });
  const app = { ...(mount.shared ?? owned!).app, catalog: CATALOG };
  const offCurrency = app.sync.subscribe(held => setCurrency(held.view?.currency ?? null));
  const draw = (limits: Limits | null) => {
    if (!live) return;
    render(<TodayContext.Provider value={app}>
      <div class="lre">{view(limits)}<Toasts surface="drawer" /></div>
    </TodayContext.Provider>, root);
  };
  draw(null);
  void limitsOf(mount.client, mount.chat).then(draw, (error: unknown) => {
    if (live) app.toast(`${failed}: ${error instanceof Error ? error.message : String(error)}`);
  });
  return () => {
    live = false;
    render(null, root);
    owned?.stop();
    offCurrency();
    mount.host.dispose();
    removeStyle();
  };
}

// The realities a chat holds, as the World, GM and Map pages offer them (plan §6.6): a picker of them, the scene's first, where the chat
// holds more than one; the name of the one shown, where a page keeps its picker behind a press (the Map); and the note a page shows while
// it looks into another than the scene's. A page only looks there: what it changes is changed where the scene is, so its edits are not
// offered while it shows another, and the note says so. A chat of one reality shows none of them.

import { useEffect, useState } from "preact/hooks";
import type { RealityShown } from "../shared/api";
import type { RealitiesHeld } from "../shared/state-view";
import { Banner, Button, Field } from "./components";

/** A reality as RPE offers it (`GET /api/v1/chats/:chat/realities`): its id and name, the name of its world, and whether the scene is in it. */
export type RealityOffered = RealityShown;

/** What a page shows of the realities: those offered, and the one it shows (an id, or null for the scene's). */
export interface RealityLook {
  /** The reality shown, by its id; null where the chat holds one alone, or its realities are not read yet. */
  shown: string | null;
  /** Whether the reality shown is another than the scene's: the page only looks, and offers no edit. */
  looking: boolean;
  /** The reality shown and the scene's, for the note; null where there is no other. */
  named: { shown: RealityOffered; scene: RealityOffered } | null;
}

/**
 * What a page shows, from the realities offered and the one he picked (null: none, so the scene's): a pick the chat no longer holds
 * (a turn shown where it was not open yet) falls back to the scene's.
 */
export function realityLook(offered: readonly RealityOffered[], picked: string | null): RealityLook {
  const scene = offered.find((r) => r.scene);
  if (scene === undefined || offered.length < 2) return { shown: null, looking: false, named: null };
  const shown = offered.find((r) => r.id === picked) ?? scene;
  return { shown: shown.id, looking: shown.id !== scene.id, named: { shown, scene } };
}

/** No realities offered: the same list each time, so what depends on it does not change. */
const NONE: readonly RealityOffered[] = [];

/**
 * The realities a page offers: read with `read` only where what the page already reads says the chat holds more than one (`held`),
 * once, and again only when their count, the scene's reality or `scope` (the chat, the turn shown) changes. None, and no request, for a
 * chat of one reality.
 */
export function useOffered(held: RealitiesHeld | null | undefined, read: () => Promise<RealityOffered[]>, scope: string): readonly RealityOffered[] {
  const key = held === null || held === undefined ? null : `${scope}\u0000${held.count}\u0000${held.scene}`;
  const [offered, setOffered] = useState<{ key: string; list: readonly RealityOffered[] } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    read().then(
      (list) => {
        if (live) setOffered({ key, list });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [key]);
  return key !== null && offered?.key === key ? offered.list : NONE;
}

/** A reality as the picker names it: its name, with its world's where that differs, and the scene's marked. */
function optionWords(r: RealityOffered): string {
  return `${r.name}${r.world !== "" && r.world !== r.name ? ` · ${r.world}` : ""}${r.scene ? " (the scene)" : ""}`;
}

/** The reality a page shows, named as the picker names it, for a page that keeps its picker behind a press (the Map's bar); nothing where the chat holds one alone. */
export function RealityNamed(props: { look: RealityLook }) {
  const named = props.look.named;
  if (named === null) return null;
  return (
    <span class="lre-world-pill" data-reality-shown={named.shown.id} title="The reality this map is of">
      {optionWords(named.shown)}
    </span>
  );
}

/** The picker of the realities a chat holds, the scene's first; nothing where it holds one alone. */
export function RealityPicker(props: { offered: readonly RealityOffered[]; look: RealityLook; onPick(id: string): void }) {
  if (props.look.shown === null) return null;
  return (
    <div data-reality-picker>
      <Field label="Reality">
        <select class="lre-input" aria-label="Reality" value={props.look.shown} onChange={(event) => props.onPick(event.currentTarget.value)}>
          {props.offered.map((r) => (
            <option key={r.id} value={r.id}>
              {optionWords(r)}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/** What a page says while it looks into another reality than the scene's: that it only looks, and where changes are made. */
export function LookingNote(props: { look: RealityLook; onScene?(): void }) {
  const named = props.look.named;
  if (!props.look.looking || named === null) return null;
  return (
    <div data-reality-looking={named.shown.id}>
      <Banner
        tone="info"
        icon="eye"
        title={`Looking at ${named.shown.name}`}
        actions={
          props.onScene === undefined ? undefined : (
            <Button size="sm" onClick={props.onScene}>
              {`Back to ${named.scene.name}`}
            </Button>
          )
        }
      >
        <span>{`The scene is in ${named.scene.name}. Here you only look: nothing in ${named.shown.name} is changed from this page, and what changes things is not offered. Pick ${named.scene.name} to change anything.`}</span>
      </Banner>
    </div>
  );
}

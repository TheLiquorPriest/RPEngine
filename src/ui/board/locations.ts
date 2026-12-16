// §5.4. Only the active layout mounts. The parent keeps view positions in
// memory for the lifetime of this reader, including while a layout is away.
import { createContext } from "preact";
import { useContext, useLayoutEffect, useRef } from "preact/hooks";
import { identity } from "./command-menu";
import type { Pane } from "./desktop-words";
import type { Screen } from "./mobile/navigation";
import { selectionPin } from "./selection";
import type { Focus, Steering } from "./steer";

export interface Place {
  screen: Screen;
  head?: string;
  id?: string;
  selected?: string;
  selectedPin?: string;
  anchor?: string;
  top?: number;
  pin?: string;
  cut?: string;
}

interface Binding {
  scope: string;
  id: string;
  filter?: string;
  pin: string;
  recipient?: { id: string; head: string; pin: string };
}

export interface Locations {
  desktop?: {
    filter?: string;
    width?: number;
    expanded: boolean;
    feed: boolean;
    pane: Pane;
    pin?: { id: string; head?: string; stamp?: string };
    comparison?: string;
    composePin: boolean;
    offset: number;
    top: number;
  };
  phone?: {
    place: Place;
    history: Place[];
    spectator: "campfire" | "tabletop";
    pinned: Map<string, string>;
    top: number;
  };
  pane?: Exclude<Pane, "compare">;
  bindings: Map<string, Binding>;
  panel?: { value: Steering["panel"]; id: string; pin?: string };
}

export const Positions = createContext<Locations | null>(null);

export function useLocations() {
  const shared = useContext(Positions);
  const local = useRef<Locations>({ bindings: new Map() });
  return shared ?? local.current;
}

// Revalidate inactive locations too. A member disappearing for a single
// complete cut must retire Back and comparison even if it returns before
// the next resize.
export function retireHidden(view: Locations, steer: Steering, mobile: boolean) {
  const { phone, desktop } = view;
  if (mobile && desktop?.pin?.stamp) {
    const { id, head, stamp } = desktop.pin;
    if (selectionPin(steer, id, head) !== stamp) desktop.pin = { id };
  }
  if (!mobile && phone) {
    for (const place of [phone.place, ...phone.history]) {
      if (place.id && selectionPin(steer, place.id, place.head) !== place.pin) place.pin = undefined;
      if (place.selected && selectionPin(steer, place.selected) !== place.selectedPin) place.selectedPin = undefined;
    }
    for (const [id, pin] of phone.pinned) {
      if (selectionPin(steer, id) !== pin) phone.pinned.delete(id);
    }
  }
}

// The command owner keeps text by Focus or recipient. Neither key includes
// every member's enrolled attempt. Retire just the text bound to lost work,
// including an inactive line. Receipt recovery belongs to Steering.
export function useBindings(view: Locations, steer: Steering, focus?: Focus | null, id?: string, filter?: string) {
  useLayoutEffect(() => {
    if (steer.stale) return;
    const { drafts, history, picked, panel } = steer;
    let changed = false;
    for (const [key, binding] of view.bindings) {
      const { recipient } = binding;
      if (selectionPin(steer, binding.id, binding.filter) !== binding.pin ||
        recipient && selectionPin(steer, recipient.id, recipient.head) !== recipient.pin) {
        drafts.delete(key);
        history.delete(key);
        if (picked?.scope === binding.scope) steer.picked = undefined;
        view.bindings.delete(key);
        changed = true;
      } else if (!drafts.has(key) && !history.has(key) && picked?.scope !== binding.scope) view.bindings.delete(key);
    }
    if (focus) {
      const scope = JSON.stringify(focus);
      const key = "line" + (steer.picked?.scope === scope ? steer.picked.id : scope);
      const head = steer.menu.heads.find(h => h.run === focus.run && h.generation === focus.generation);
      const target = id ?? head?.id;
      if (target && (drafts.has(key) || history.has(key) || steer.picked?.scope === scope)) {
        const pin = selectionPin(steer, target, filter);
        // An explicit recipient can belong to another execution. Its
        // observation must still match as well as the selected record.
        const address = drafts.get(key)?.pin ?? (steer.picked?.scope === scope ? steer.picked.id : undefined);
        const choice = address && steer.menu.recipients.find(t => identity(t) === address);
        const other = choice && steer.menu.head(choice.press);
        const member = choice && other && steer.board.sessions.find(s => s.heads.some(h => h.id === other.id) &&
          (choice.kind === "session" && s.key === choice.key || choice.kind === "lead" && s.agents.some(a => a.id === choice.agent)));
        const to = other && (member ? member.id : other.id);
        const stamp = other && to && selectionPin(steer, to, other.id);
        const recipient = other && to && stamp ? { id: to, head: other.id, pin: stamp } : undefined;
        if (pin) view.bindings.set(key, { scope, id: target, filter, pin, recipient });
      }
    }
    for (const decision of steer.menu.decisions) {
      const key = identity(decision);
      if (!drafts.has(key)) continue;
      const head = steer.menu.head(decision.press);
      const pin = head && selectionPin(steer, head.id);
      if (head && pin) view.bindings.set(key, { scope: key, id: head.id, pin });
    }
    if (panel && view.panel?.value === panel) {
      if (!view.panel.pin || selectionPin(steer, view.panel.id) !== view.panel.pin) steer.dismiss();
    } else {
      const head = panel && steer.menu.head(panel.target.press);
      view.panel = head && { value: panel, id: head.id, pin: selectionPin(steer, head.id) };
    }
    if (changed) steer.redraw();
  });
}

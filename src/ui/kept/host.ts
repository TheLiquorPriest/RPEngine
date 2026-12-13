// What the kept views (Build, Play, the chat's surfaces) are given of the page they run in
// (`HostBridge`, `frontend/app.ts`), in each shell. In Lumiverse's drawer it is Lumiverse's own
// context, made into the bridge as today (`frontend/host.ts`, `lumiverseHost`, which the extension
// shell's mount calls: no file here takes Spindle's context). In the web shell it is the page's own: a
// confirm, a download, the window's size, the four controls the kept views mount through the bridge
// (a switch, a select, a slider and a model picker), drawn by the page itself, and the floats the chat's
// sheets open in, fixed over the page. There, Lumiverse has no books and no connections to list, and no
// chat in which to regenerate or show a reply: each answers as the bridge says it does when the host has
// none.

import type { ControlTarget, HostBridge, HostControls, ModelPickerOptions, SelectOptions, SliderOptions, SwitchOptions } from "../../frontend/app";
import type { Viewport } from "../../frontend/layout";
import type { SheetHost } from "../../frontend/overlays";
import type { FloatWidgetOptions } from "../../spindle-augment";
import type { SpindleFloatWidgetHandle } from "lumiverse-spindle-types";
import { createStore } from "../store";

/** The bridge, with what the kept views need of the page besides. */
export interface KeptHost extends HostBridge {
  /** Puts a stylesheet in the page; the returned function takes it out. */
  addStyle(css: string): () => void;
  /** Where the chat's sheets (the map, the actions sheet, the World sheet) open over the page: Lumiverse's float widgets in the drawer, the page's own floats in the web shell. */
  ui: SheetHost["ui"];
  /** Stops following the page (its size, the drawer). */
  dispose(): void;
}

/** What the web shell's bridge reads of the page's settings, at each use. */
export interface WebHostOptions {
  /** How long a download's link is kept before the browser lets it go (ms): `pages.downloadRevokeMs`. */
  revokeMs(): number;
  /** The connections RPE lists (`GET /api/v1/connections`), for the model picker's choice of one; none where the page lists none. */
  connections?(): Promise<{ id: string; name: string; model: string | null }[]>;
  /** His books as Build's pickers list them (`GET /api/v1/build/lore/books`); none where the page lists none. */
  worldBooks?(): Promise<{ id: string; name: string }[]>;
}

/** Where a control is mounted: the element itself, or the one a selector names. */
function slotOf(target: ControlTarget): HTMLElement {
  const slot = typeof target === "string" ? document.querySelector(target) : target;
  if (!(slot instanceof HTMLElement)) throw new Error(`No element to mount a control in: ${String(target)}`);
  return slot;
}

let mounted = 0;

/** A control's handle over the options it holds: `update` merges a patch and draws again, `destroy` empties its place. */
function handleOf<O>(element: HTMLElement, held: { value: O }, draw: () => void, stop: () => void) {
  mounted += 1;
  return {
    componentId: `rpe-kept-${mounted}`,
    element,
    update(patch: Partial<O>): void {
      held.value = { ...held.value, ...patch };
      draw();
    },
    destroy(): void {
      stop();
      element.replaceChildren();
    },
  };
}

/** The page's own controls: the four the kept views mount through the bridge (`HostSwitch`, `HostSelect`, `HostSlider`, `HostModelPicker` in `frontend/components.tsx`). */
export const PAGE_CONTROLS: HostControls = {
  mountSwitch(target, options = {}) {
    const element = slotOf(target);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "rpe-kept-switch";
    input.setAttribute("role", "switch");
    const held = { value: options as SwitchOptions };
    const draw = (): void => {
      input.checked = held.value.checked === true;
      input.disabled = held.value.disabled === true;
      if (held.value.ariaLabel !== undefined) input.setAttribute("aria-label", held.value.ariaLabel);
    };
    const changed = (): void => held.value.onChange?.(input.checked);
    draw();
    input.addEventListener("change", changed);
    element.replaceChildren(input);
    return { ...handleOf(element, held, draw, () => input.removeEventListener("change", changed)), getValue: () => input.checked };
  },
  mountSelect(target, options) {
    const element = slotOf(target);
    const select = document.createElement("select");
    select.className = "lre-input";
    const held = { value: options as SelectOptions };
    const draw = (): void => {
      // As Lumiverse's select: no value shows the placeholder, which cannot be picked again.
      const placeholder = held.value.placeholder === undefined ? [] : [Object.assign(document.createElement("option"), { value: "", disabled: true, textContent: held.value.placeholder })];
      const choices = (held.value.options ?? []).map((choice) => Object.assign(document.createElement("option"), { value: choice.value, disabled: choice.disabled === true, textContent: choice.label, title: choice.sublabel ?? "" }));
      select.replaceChildren(...placeholder, ...choices);
      select.value = held.value.value ?? "";
      select.disabled = held.value.disabled === true;
      if (held.value.ariaLabel !== undefined) select.setAttribute("aria-label", held.value.ariaLabel);
    };
    const changed = (): void => held.value.onChange?.(select.value);
    draw();
    select.addEventListener("change", changed);
    element.replaceChildren(select);
    return { ...handleOf(element, held, draw, () => select.removeEventListener("change", changed)), getValue: () => select.value };
  },
  mountRangeSlider(target, options) {
    const element = slotOf(target);
    const wrap = document.createElement("div");
    wrap.className = "rpe-kept-slider";
    const head = document.createElement("div");
    head.className = "rpe-kept-slider-head";
    const name = document.createElement("span");
    const shown = document.createElement("span");
    shown.className = "rpe-kept-slider-value";
    head.append(name, shown);
    const input = document.createElement("input");
    input.type = "range";
    input.className = "rpe-kept-slider-input";
    const hint = document.createElement("div");
    hint.className = "lre-muted";
    wrap.append(head, input, hint);
    const held = { value: options as SliderOptions };
    const words = (value: number): string => `${held.value.integer === true ? Math.round(value) : value}${held.value.format?.suffix ?? ""}`;
    const draw = (): void => {
      const o = held.value;
      input.min = String(o.min);
      input.max = String(o.max);
      input.step = String(o.step ?? 1);
      input.value = String(o.value ?? o.min);
      input.disabled = o.disabled === true;
      if (o.label !== undefined) input.setAttribute("aria-label", o.label);
      name.textContent = o.label ?? "";
      hint.textContent = o.hint ?? "";
      hint.hidden = o.hint === undefined;
      shown.textContent = words(Number(input.value));
    };
    // A gesture's live value shows beside the label and goes to `onDragValue`; its end commits.
    const moved = (): void => {
      shown.textContent = words(Number(input.value));
      held.value.onDragValue?.(Number(input.value));
    };
    const committed = (): void => {
      const value = Number(input.value);
      held.value = { ...held.value, value };
      held.value.onDragValue?.(null);
      held.value.onCommit?.(value);
    };
    draw();
    input.addEventListener("input", moved);
    input.addEventListener("change", committed);
    element.replaceChildren(wrap);
    return {
      ...handleOf(element, held, draw, () => {
        input.removeEventListener("input", moved);
        input.removeEventListener("change", committed);
      }),
      getValue: () => Number(input.value),
    };
  },
  mountModelCombobox(target, options) {
    const element = slotOf(target);
    const wrap = document.createElement("div");
    wrap.className = "rpe-model-picker";
    const select = document.createElement("select");
    select.className = "lre-input rpe-model-select";
    select.setAttribute("data-model-select", "");
    select.setAttribute("aria-label", "Loaded models");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "lre-input";
    input.autocomplete = "off";
    input.spellcheck = false;
    const datalist = document.createElement("datalist");
    const listId = `rpe-kept-models-${mounted + 1}`;
    datalist.id = listId;
    wrap.append(select, input, datalist);
    const held = { value: options as ModelPickerOptions };
    const draw = (): void => {
      const ids = held.value.models ?? [];
      const labels = held.value.modelLabels;
      const labelOf = (id: string): string => {
        const name = labels?.[id];
        return name !== undefined && name !== "" && name !== id ? `${name} (${id})` : id;
      };
      if (document.activeElement !== input) input.value = held.value.value ?? "";
      if (ids.length > 0) {
        input.setAttribute("list", listId);
        datalist.replaceChildren(
          ...ids.map((id) => Object.assign(document.createElement("option"), { value: id, label: labelOf(id) })),
        );
        const current = input.value.trim();
        const inList = current !== "" && ids.includes(current);
        const placeholder = Object.assign(document.createElement("option"), {
          value: "",
          textContent: current !== "" && !inList ? "Custom typed model" : "Pick a loaded model…",
        });
        select.replaceChildren(
          placeholder,
          ...ids.map((id) => Object.assign(document.createElement("option"), { value: id, textContent: labelOf(id) })),
        );
        select.value = inList ? current : "";
        select.hidden = false;
      } else {
        input.removeAttribute("list");
        datalist.replaceChildren();
        select.replaceChildren();
        select.hidden = true;
      }
    };
    const changed = (): void => {
      const next = input.value.trim();
      held.value.onChange?.(next);
      draw();
    };
    const picked = (): void => {
      if (select.value === "") return;
      input.value = select.value;
      held.value.onChange?.(select.value);
    };
    draw();
    input.addEventListener("change", changed);
    select.addEventListener("change", picked);
    element.replaceChildren(wrap);
    return handleOf(element, held, draw, () => {
      input.removeEventListener("change", changed);
      select.removeEventListener("change", picked);
    });
  },
};

function windowViewport(): Viewport {
  return { width: Math.round(window.innerWidth), height: Math.round(window.innerHeight), coarse: window.matchMedia?.("(pointer: coarse)").matches === true };
}

let floats = 0;

/**
 * One of the page's own floats, as a float widget of Lumiverse is one over its chat: a box fixed over the page at the place and size
 * asked, hidden until shown, filling the window while full screen, and gone once destroyed. The sheet drawn in it brings its own frame
 * and its own Close, so the box has none.
 */
function pageFloat(options: FloatWidgetOptions = {}): SpindleFloatWidgetHandle {
  floats += 1;
  const box = document.createElement("div");
  box.className = "rpe-float";
  const root = document.createElement("div");
  box.append(root);
  let at = { x: options.initialPosition?.x ?? 0, y: options.initialPosition?.y ?? 0 };
  let size = { width: options.width ?? 320, height: options.height ?? 240 };
  let full = false;
  let shown = false;
  const lay = (): void => {
    Object.assign(box.style, { position: "fixed", zIndex: "1000", display: shown ? "block" : "none" }, full ? { left: "0px", top: "0px", width: "100vw", height: "100dvh" } : { left: `${at.x}px`, top: `${at.y}px`, width: `${size.width}px`, height: `${size.height}px` });
  };
  lay();
  document.body.append(box);
  return {
    root,
    widgetId: `rpe-float-${floats}`,
    moveTo(x, y) {
      at = { x, y };
      lay();
    },
    getPosition: () => ({ ...at }),
    setSize(width, height) {
      size = { width, height };
      lay();
    },
    setVisible(visible) {
      shown = visible;
      lay();
    },
    isVisible: () => shown,
    setFullscreen(next) {
      full = next;
      lay();
    },
    isFullscreen: () => full,
    setTouchScrollMode: () => undefined,
    destroy: () => box.remove(),
    onDragEnd: () => () => undefined,
  };
}

/** In the web shell: the page's own confirm, download, size, controls and floats. The page is the surface the kept views are shown on, so it is always open; and nothing of it covers its floats, so there is never a drawer to close for one. */
export function webHost(options: WebHostOptions): KeptHost {
  const viewport = createStore<Viewport>(windowViewport());
  const resized = (): void => {
    const next = windowViewport();
    const now = viewport.get();
    if (next.width !== now.width || next.height !== now.height || next.coarse !== now.coarse) viewport.set(next);
  };
  window.addEventListener("resize", resized);
  return {
    viewport,
    drawer: createStore({ open: true }),
    components: PAGE_CONTROLS,
    confirm: async (title, message) => window.confirm(`${title}\n\n${message}`),
    worldBooks: options.worldBooks ?? (async () => []),
    connections: options.connections ?? (async () => []),
    download(fileName, text) {
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const anchor = Object.assign(document.createElement("a"), { href: url, download: fileName });
      anchor.style.display = "none";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      // Long enough for the browser to start the download.
      setTimeout(() => URL.revokeObjectURL(url), options.revokeMs());
    },
    activeChat: () => null,
    generate: async () => false,
    closeDrawer: async () => true,
    revealMessage: async () => false,
    addStyle(css) {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      return () => style.remove();
    },
    ui: { createFloatWidget: pageFloat },
    dispose() {
      window.removeEventListener("resize", resized);
    },
  };
}
